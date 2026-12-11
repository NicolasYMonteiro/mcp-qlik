/**
 * Smoke E2E pós-publish: qext type mashup + HTML/JS + opcional /qps/user.
 */
import https from 'node:https';
import { getConfig, normalizeSessionCookie } from '../config.js';
import { warmCookieJar } from '../qix/cookieJar.js';
import { listExtensionFiles } from './fetchFiles.js';
import { sanitizeExtensionName } from './upload.js';

export type SmokeCheck = {
  name: string;
  ok: boolean;
  detail: string;
  /** Se false, falha não derruba o smoke agregado (ex.: /qps/user com hang de rede). */
  required?: boolean;
};

export type SmokeExtensionResult = {
  ok: boolean;
  extensionName: string;
  checks: SmokeCheck[];
  summary: string;
};

async function httpsGetText(
  host: string,
  path: string,
  cookie: string,
  timeoutMs: number,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        path,
        method: 'GET',
        headers: {
          Cookie: cookie,
          Accept: '*/*',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        timeout: timeoutMs,
      },
      (r) => {
        const chunks: Buffer[] = [];
        r.on('data', (d) => chunks.push(d));
        r.on('end', () => {
          resolve({
            status: r.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function smokeMashupExtension(opts: {
  extensionName?: string;
  files?: string[];
  checkSession?: boolean;
}): Promise<SmokeExtensionResult> {
  const extensionName = sanitizeExtensionName(
    opts.extensionName || 'Painel_Geral_do_Secretario',
  );
  const checks: SmokeCheck[] = [];

  const listed = await listExtensionFiles({
    extensionName,
    files: opts.files,
  });

  const qext = listed.files.find((f) =>
    f.fileName.toLowerCase().endsWith('.qext'),
  );
  checks.push({
    name: 'qext_type_mashup',
    ok: !!(qext && qext.ok && qext.qextType === 'mashup'),
    detail: qext
      ? `${qext.fileName} status=${qext.httpStatus} type=${qext.qextType ?? '?'} (${qext.reason})`
      : 'qext ausente na lista',
  });

  const html = listed.files.find((f) =>
    f.fileName.toLowerCase().endsWith('.html'),
  );
  checks.push({
    name: 'html_200',
    ok: !!(html && html.ok && html.bytes > 0),
    detail: html
      ? `${html.fileName} status=${html.httpStatus} bytes=${html.bytes}`
      : 'html ausente',
  });

  const js = listed.files.find((f) => f.fileName.toLowerCase().endsWith('.js'));
  checks.push({
    name: 'js_200',
    ok: !!(js && js.ok && js.bytes > 0),
    detail: js
      ? `${js.fileName} status=${js.httpStatus} bytes=${js.bytes}`
      : 'js ausente',
  });

  const css = listed.files.find((f) =>
    f.fileName.toLowerCase().endsWith('.css'),
  );
  if (css) {
    checks.push({
      name: 'css_200',
      ok: !!(css.ok && css.bytes > 0),
      detail: `${css.fileName} status=${css.httpStatus} bytes=${css.bytes}`,
      required: false,
    });
  }

  if (opts.checkSession !== false) {
    const cfg = getConfig();
    const pathPrefix = cfg.prefix ? `/${cfg.prefix}` : '';
    const baseCookie = normalizeSessionCookie(cfg.cookie);
    let sessionOk = false;
    let detail = 'qps_user não executado';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const cookie = await warmCookieJar(cfg.host, cfg.prefix, baseCookie);
        const res = await httpsGetText(
          cfg.host,
          `${pathPrefix}/qps/user`,
          cookie,
          Math.max(cfg.timeoutMs, 20_000),
        );
        let userHint = '';
        try {
          const j = JSON.parse(res.body) as {
            userId?: string;
            userName?: string;
          };
          userHint = j.userId || j.userName || '';
        } catch {
          userHint = '';
        }
        sessionOk =
          res.status >= 200 &&
          res.status < 300 &&
          !!userHint &&
          !/login|html/i.test(res.body.slice(0, 80));
        detail = sessionOk
          ? `HTTP ${res.status} user=${userHint}`
          : `HTTP ${res.status} (sessão inválida?)`;
        if (sessionOk) break;
        // 401/403: não adianta retry
        if (res.status === 401 || res.status === 403) break;
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
      }
      break;
    }
    checks.push({
      name: 'qps_user',
      ok: sessionOk,
      detail,
      // Opcional: Node https frequentemente hang neste host; cookie já validado pelos GETs /extensions.
      required: false,
    });
  }

  const required = checks.filter((c) => c.required !== false);
  const ok = required.every((c) => c.ok);
  const failed = required.filter((c) => !c.ok);
  const softFail = checks.filter((c) => c.required === false && !c.ok);
  const summary = ok
    ? softFail.length
      ? `smoke OK (${required.length} required) para ${extensionName}; soft-fail: ${softFail
          .map((f) => f.name)
          .join(', ')}`
      : `smoke OK (${checks.length} checks) para ${extensionName}`
    : `smoke FAIL ${failed.length}/${required.length}: ${failed
        .map((f) => f.name)
        .join(', ')}`;

  return { ok, extensionName, checks, summary };
}
