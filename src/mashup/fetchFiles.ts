/**
 * Leitura de arquivos publicados da extensão mashup via HTTPS
 * (GET /extensions/{name}/{file}). Sem Playwright. Cookie nunca logado.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, normalizeSessionCookie } from '../config.js';
import { warmCookieJar } from '../qix/cookieJar.js';
import {
  encodeExternalPath,
  sanitizeExtensionName,
  sanitizeExternalPath,
} from './upload.js';

const mcpRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = join(mcpRoot, '..');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const DEFAULT_EXTENSION = 'Painel_Geral_do_Secretario';

export const DEFAULT_EXTENSION_FILES = [
  'Painel_Geral_do_Secretario.qext',
  'Painel_Geral_do_Secretario.html',
  'Painel_Geral_do_Secretario.js',
  'Painel_Geral_do_Secretario.css',
];

function resolveLocalPath(localPath: string): string {
  const raw = String(localPath || '').trim();
  if (!raw) throw new Error('localPath vazio');
  if (isAbsolute(raw)) return raw;
  return resolve(repoRoot, raw);
}

async function httpsGet(
  host: string,
  path: string,
  cookie: string,
  timeoutMs: number,
  method: 'GET' | 'HEAD' = 'GET',
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolvePromise, reject) => {
    const req = https.request(
      {
        host,
        path,
        method,
        headers: {
          Cookie: cookie,
          Origin: `https://${host}`,
          Referer: `https://${host}/extensions/`,
          'User-Agent': UA,
          Accept: '*/*',
        },
        timeout: timeoutMs,
      },
      (r) => {
        const chunks: Buffer[] = [];
        r.on('data', (d) => chunks.push(d));
        r.on('end', () => {
          resolvePromise({
            status: r.statusCode || 0,
            headers: r.headers as Record<string, string | string[] | undefined>,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`fetch timeout ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

function headerStr(
  headers: Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  const v = headers[key] ?? headers[key.toLowerCase()];
  if (Array.isArray(v)) return v[0] || null;
  return v != null ? String(v) : null;
}

function extensionFileUrlPath(
  pathPrefix: string,
  extensionName: string,
  fileName: string,
): string {
  return `${pathPrefix}/extensions/${encodeURIComponent(extensionName)}/${encodeExternalPath(fileName)}`;
}

/**
 * Valida corpo .qext: JSON com type mashup (rejeita HTML de login/WAF).
 */
export function validateQextBody(body: Buffer | string): {
  ok: boolean;
  type: string | null;
  reason: string;
} {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, type: null, reason: 'qext vazio' };
  }
  if (/^<!DOCTYPE|^<html/i.test(trimmed) || /internal_forms|login/i.test(trimmed)) {
    return {
      ok: false,
      type: null,
      reason: 'corpo .qext parece HTML/login — não é JSON de mashup',
    };
  }
  try {
    const json = JSON.parse(trimmed) as { type?: unknown };
    const type = typeof json.type === 'string' ? json.type : null;
    if (!type) {
      return { ok: false, type: null, reason: 'qext JSON sem campo type' };
    }
    if (String(type).toLowerCase() !== 'mashup') {
      return {
        ok: false,
        type,
        reason: `qext type="${type}" (esperado mashup)`,
      };
    }
    return { ok: true, type, reason: 'ok' };
  } catch {
    return {
      ok: false,
      type: null,
      reason: 'qext não é JSON válido',
    };
  }
}

export type FetchExtensionResult = {
  ok: boolean;
  extensionName: string;
  fileName: string;
  httpStatus: number;
  urlPath: string;
  bytes: number;
  contentType: string | null;
  sha256: string | null;
  localPath: string | null;
  content: string | null;
  contentTruncated: boolean;
  reason: string;
  qextType?: string | null;
};

export async function fetchExtensionFile(opts: {
  extensionName?: string;
  fileName: string;
  localPath?: string;
  includeContent?: boolean;
  maxContentChars?: number;
}): Promise<FetchExtensionResult> {
  const cfg = getConfig();
  const extensionName = sanitizeExtensionName(
    opts.extensionName || DEFAULT_EXTENSION,
  );
  const fileName = sanitizeExternalPath(opts.fileName);
  const pathPrefix = cfg.prefix ? `/${cfg.prefix}` : '';
  const urlPath = extensionFileUrlPath(pathPrefix, extensionName, fileName);
  const query = `v=${Date.now()}`;

  const baseCookie = normalizeSessionCookie(cfg.cookie);
  if (!baseCookie) {
    throw new Error(
      'QLIK_SESSION_COOKIE ausente. Rode `npm run login:capture` em mcp-qlik/',
    );
  }
  const cookie = await warmCookieJar(cfg.host, cfg.prefix, baseCookie);

  let status = 0;
  let body: Buffer = Buffer.alloc(0);
  let headers: Record<string, string | string[] | undefined> = {};
  let lastNetErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await httpsGet(
        cfg.host,
        `${urlPath}?${query}&a=${attempt}`,
        cookie,
        Math.max(cfg.timeoutMs, 60_000),
        'GET',
      );
      status = res.status;
      body = Buffer.from(res.body);
      headers = res.headers;
      lastNetErr = '';
      break;
    } catch (err) {
      lastNetErr = err instanceof Error ? err.message : String(err);
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
        continue;
      }
      return {
        ok: false,
        extensionName,
        fileName,
        httpStatus: 0,
        urlPath,
        bytes: 0,
        contentType: null,
        sha256: null,
        localPath: null,
        content: null,
        contentTruncated: false,
        reason: `falha de rede no fetch (${lastNetErr})`,
      };
    }
  }

  const contentType = headerStr(headers, 'content-type');
  let ok = status >= 200 && status < 300 && body.length > 0;
  let reason = ok
    ? 'ok'
    : status === 401 || status === 403
      ? `HTTP ${status}: sessão rejeitada (renove com npm run login:capture)`
      : `HTTP ${status}: fetch falhou`;
  let qextType: string | null | undefined;

  if (ok && fileName.toLowerCase().endsWith('.qext')) {
    const v = validateQextBody(body);
    qextType = v.type;
    if (!v.ok) {
      ok = false;
      reason = v.reason;
    }
  }

  const sha256 = body.length
    ? createHash('sha256').update(body).digest('hex')
    : null;

  let localPath: string | null = null;
  if (ok && opts.localPath) {
    localPath = resolveLocalPath(opts.localPath);
    const dir = dirname(localPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(localPath, body);
  }

  let content: string | null = null;
  let contentTruncated = false;
  if (ok && opts.includeContent) {
    const max = Math.min(100_000, Math.max(100, opts.maxContentChars ?? 100_000));
    const text = body.toString('utf8');
    contentTruncated = text.length > max;
    content = contentTruncated ? text.slice(0, max) : text;
  }

  return {
    ok,
    extensionName,
    fileName,
    httpStatus: status,
    urlPath,
    bytes: body.length,
    contentType,
    sha256,
    localPath,
    content,
    contentTruncated,
    reason,
    qextType,
  };
}

export type ListExtensionFileItem = {
  fileName: string;
  ok: boolean;
  httpStatus: number;
  bytes: number;
  contentType: string | null;
  reason: string;
  qextType?: string | null;
};

function listReason(status: number, bytes: number): string {
  if (status === 401 || status === 403) {
    return `HTTP ${status}: sessão rejeitada`;
  }
  if (status === 404) return `HTTP 404: arquivo não publicado em /extensions/`;
  if (status >= 200 && status < 300 && bytes <= 0) {
    return `HTTP ${status} bytes=0 (corpo vazio)`;
  }
  return `HTTP ${status} bytes=${bytes}`;
}

async function probeExtensionFile(
  host: string,
  urlPath: string,
  cookie: string,
  timeoutMs: number,
  fileName: string,
): Promise<ListExtensionFileItem> {
  const pathsToTry = [`${urlPath}?v=${Date.now()}`, urlPath];
  let lastErr: string | null = null;

  for (let i = 0; i < pathsToTry.length; i++) {
    const path = pathsToTry[i]!;
    try {
      const res = await httpsGet(host, path, cookie, timeoutMs, 'GET');
      const lenHeader = headerStr(res.headers, 'content-length');
      const bytes =
        lenHeader && Number.isFinite(Number(lenHeader)) && Number(lenHeader) > 0
          ? Number(lenHeader)
          : res.body.length;
      let ok = res.status >= 200 && res.status < 300 && bytes > 0;
      let reason = ok ? 'ok' : listReason(res.status, bytes);
      let qextType: string | null | undefined;

      if (ok && fileName.toLowerCase().endsWith('.qext')) {
        const v = validateQextBody(res.body);
        qextType = v.type;
        if (!v.ok) {
          ok = false;
          reason = v.reason;
        }
      }

      return {
        fileName,
        ok,
        httpStatus: res.status,
        bytes,
        contentType: headerStr(res.headers, 'content-type'),
        reason,
        qextType,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (
        i === 0 &&
        (fileName.endsWith('.qext') ||
          /socket|ECONN|hang up|timeout/i.test(lastErr))
      ) {
        continue;
      }
      break;
    }
  }

  return {
    fileName,
    ok: false,
    httpStatus: 0,
    bytes: 0,
    contentType: null,
    reason: lastErr || 'falha desconhecida no probe HTTP',
  };
}

export async function listExtensionFiles(opts: {
  extensionName?: string;
  files?: string[];
}): Promise<{
  extensionName: string;
  count: number;
  files: ListExtensionFileItem[];
  mashupOk: boolean;
}> {
  const extensionName = sanitizeExtensionName(
    opts.extensionName || DEFAULT_EXTENSION,
  );

  const fileNames =
    opts.files && opts.files.length > 0
      ? opts.files.map(sanitizeExternalPath)
      : [
          `${extensionName}.qext`,
          `${extensionName}.html`,
          `${extensionName}.js`,
          `${extensionName}.css`,
        ];

  const cfg = getConfig();
  const pathPrefix = cfg.prefix ? `/${cfg.prefix}` : '';
  const baseCookie = normalizeSessionCookie(cfg.cookie);
  if (!baseCookie) {
    throw new Error(
      'QLIK_SESSION_COOKIE ausente. Rode `npm run login:capture` em mcp-qlik/',
    );
  }
  const cookie = await warmCookieJar(cfg.host, cfg.prefix, baseCookie);

  const files: ListExtensionFileItem[] = [];
  for (const fileName of fileNames) {
    const urlPath = extensionFileUrlPath(pathPrefix, extensionName, fileName);
    const item = await probeExtensionFile(
      cfg.host,
      urlPath,
      cookie,
      cfg.timeoutMs,
      fileName,
    );
    files.push(item);
  }

  const qext = files.find((f) => f.fileName.toLowerCase().endsWith('.qext'));
  const mashupOk = !!(qext && qext.ok && qext.qextType === 'mashup');

  return {
    extensionName,
    count: files.length,
    files,
    mashupOk,
  };
}
