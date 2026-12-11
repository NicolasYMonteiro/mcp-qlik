/**
 * Publish de arquivos do mashup via o mesmo endpoint do Dev Hub
 * (`POST /qrs/extension/{name}/uploadfile`). Devolve log estruturado
 * (WAF/proxy incluso). Nunca loga cookie.
 *
 * Canal: Node https (padrão) ou Playwright/browser (fallback / JS grande).
 */
import { randomBytes } from 'node:crypto';
import https from 'node:https';
import { getConfig, normalizeSessionCookie } from '../config.js';
import { warmCookieJar } from '../qix/cookieJar.js';

export type WafInfo = {
  pageTitle: string | null;
  displayMessage: string | null;
  attackId: string | null;
  messageId: string | null;
  clientIp: string | null;
  url: string | null;
};

export type UploadChannel = 'node' | 'browser';

export type TransportMode = 'auto' | 'node' | 'browser';

export type UploadResult = {
  ok: boolean;
  fileName: string;
  extensionName: string;
  httpStatus: number;
  urlPath: string;
  reason: string;
  waf: WafInfo | null;
  responseSnippet: string;
  bytesSent: number;
  channel: UploadChannel;
};

export type UploadFileInput = {
  host?: string;
  prefix?: string;
  cookie?: string;
  extensionName: string;
  fileName: string;
  content: string | Buffer;
  timeoutMs?: number;
};

/** Limiar: arquivos >= este tamanho preferem browser no modo auto. */
export const BROWSER_FIRST_BYTES = 50_000;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function makeXrfkey(): string {
  return randomBytes(8).toString('hex').slice(0, 16);
}

/** Nome da extensão: sem path aninhado. */
export function sanitizeExtensionName(name: string): string {
  const n = String(name || '').trim();
  if (!n || n.includes('..') || n.includes('/') || n.includes('\\')) {
    throw new Error(`nome de extensão inválido: ${name}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(n)) {
    throw new Error(`nome de extensão inválido: ${name}`);
  }
  return n;
}

/**
 * externalpath remoto: permite subpastas (`assets/index-xxx.js`).
 * Rejeita `..`, absoluto e `\`.
 */
export function sanitizeExternalPath(name: string): string {
  const raw = String(name || '').trim().replace(/\\/g, '/');
  if (!raw) {
    throw new Error(`nome de arquivo inválido: ${name}`);
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new Error(`nome de arquivo inválido (absoluto): ${name}`);
  }
  if (raw.includes('..')) {
    throw new Error(`nome de arquivo inválido (..): ${name}`);
  }
  const parts = raw.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new Error(`nome de arquivo inválido: ${name}`);
  }
  for (const p of parts) {
    if (p === '.' || p === '..') {
      throw new Error(`nome de arquivo inválido: ${name}`);
    }
    if (!/^[A-Za-z0-9._-]+$/.test(p)) {
      throw new Error(`nome de arquivo inválido (caractere): ${name}`);
    }
  }
  return parts.join('/');
}

/** @deprecated use sanitizeExtensionName / sanitizeExternalPath */
export function sanitizeName(name: string): string {
  if (String(name || '').includes('/')) {
    return sanitizeExternalPath(name);
  }
  return sanitizeExtensionName(name);
}

function pickJsonField(body: string, key: string): string | null {
  const re = new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`, 'i');
  const m = body.match(re);
  return m?.[1] ?? null;
}

export function parseUploadBody(
  status: number,
  body: string,
): {
  ok: boolean;
  reason: string;
  waf: WafInfo | null;
  responseSnippet: string;
} {
  const snippet = body.replace(/\s+/g, ' ').trim().slice(0, 500);
  const blocked =
    /web page blocked/i.test(body) ||
    /attack_ID/i.test(body) ||
    /display_message/i.test(body);

  if (blocked) {
    const waf: WafInfo = {
      pageTitle: pickJsonField(body, 'page_title'),
      displayMessage: pickJsonField(body, 'display_message'),
      attackId: pickJsonField(body, 'attack_ID'),
      messageId: pickJsonField(body, 'message_ID'),
      clientIp: pickJsonField(body, 'client_IP'),
      url: pickJsonField(body, 'URL'),
    };
    const attack = waf.attackId ? ` (attack_ID=${waf.attackId})` : '';
    const msg = waf.displayMessage || waf.pageTitle || 'Web Page Blocked';
    return {
      ok: false,
      reason: `WAF bloqueou upload${attack}: ${msg}`,
      waf,
      responseSnippet: snippet,
    };
  }

  if (status >= 200 && status < 300) {
    return {
      ok: true,
      reason: 'upload ok',
      waf: null,
      responseSnippet: snippet,
    };
  }

  if (status === 401 || status === 403) {
    return {
      ok: false,
      reason: `HTTP ${status}: sessão rejeitada ou sem permissão (renove com npm run login:capture)`,
      waf: null,
      responseSnippet: snippet,
    };
  }

  return {
    ok: false,
    reason: `HTTP ${status}: upload falhou`,
    waf: null,
    responseSnippet: snippet,
  };
}

function encodeExternalPath(fileName: string): string {
  return fileName
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export function prefersBrowserFirst(
  fileName: string,
  bytes: number,
): boolean {
  const lower = fileName.toLowerCase();
  return lower.endsWith('.js') || bytes >= BROWSER_FIRST_BYTES;
}

export function isTransientUploadFailure(r: UploadResult): boolean {
  if (r.ok) return false;
  if (r.httpStatus === 0) return true;
  return /hang up|ECONNRESET|ETIMEDOUT|timeout|rede\/proxy|falha de rede/i.test(
    r.reason,
  );
}

export async function uploadExtensionFile(
  input: UploadFileInput,
): Promise<UploadResult> {
  const cfg = getConfig();
  const host = (input.host || cfg.host).trim();
  const prefix = (input.prefix ?? cfg.prefix).replace(/^\/+|\/+$/g, '');
  const extensionName = sanitizeExtensionName(input.extensionName);
  const fileName = sanitizeExternalPath(input.fileName);
  const timeoutMs = input.timeoutMs ?? cfg.timeoutMs;

  const baseCookie = normalizeSessionCookie(input.cookie || cfg.cookie);
  if (!baseCookie) {
    throw new Error(
      'QLIK_SESSION_COOKIE ausente. Rode `npm run login:capture` em mcp-qlik/',
    );
  }
  const cookie = await warmCookieJar(host, prefix, baseCookie);
  const bodyBuf = Buffer.isBuffer(input.content)
    ? input.content
    : Buffer.from(input.content, 'utf8');

  const xrfkey = makeXrfkey();
  const pathPrefix = prefix ? `/${prefix}` : '';
  const urlPath = `${pathPrefix}/qrs/extension/${encodeURIComponent(extensionName)}/uploadfile`;
  const query = `externalpath=${encodeURIComponent(fileName)}&overwrite=true&xrfkey=${xrfkey}`;

  let status = 0;
  let body = '';
  try {
    const res = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = https.request(
          {
            host,
            path: `${urlPath}?${query}`,
            method: 'POST',
            headers: {
              Cookie: cookie,
              Origin: `https://${host}`,
              Referer: `https://${host}/dev-hub/mashup-editor/`,
              'User-Agent': UA,
              Accept: '*/*',
              'Content-Type': 'application/octet-stream',
              'Content-Length': bodyBuf.length,
              'X-Qlik-Xrfkey': xrfkey,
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
        req.on('timeout', () => {
          req.destroy(new Error(`upload timeout ${timeoutMs}ms`));
        });
        req.on('error', reject);
        req.write(bodyBuf);
        req.end();
      },
    );
    status = res.status;
    body = res.body;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const hang = /hang up|ECONNRESET|ETIMEDOUT|timeout/i.test(msg);
    return {
      ok: false,
      fileName,
      extensionName,
      httpStatus: 0,
      urlPath,
      reason: hang
        ? `rede/proxy encerrou a conexão durante o upload (${msg})`
        : `falha de rede no upload (${msg})`,
      waf: null,
      responseSnippet: msg.slice(0, 500),
      bytesSent: bodyBuf.length,
      channel: 'node',
    };
  }

  const parsed = parseUploadBody(status, body);
  return {
    ok: parsed.ok,
    fileName,
    extensionName,
    httpStatus: status,
    urlPath,
    reason: parsed.reason,
    waf: parsed.waf,
    responseSnippet: parsed.responseSnippet,
    bytesSent: bodyBuf.length,
    channel: 'node',
  };
}

function summarizeResults(
  results: UploadResult[],
): { ok: boolean; summary: string } {
  const ok = results.every((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const byChannel = results.reduce(
    (acc, r) => {
      acc[r.channel] = (acc[r.channel] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );
  const channelHint = Object.entries(byChannel)
    .map(([c, n]) => `${c}:${n}`)
    .join(', ');
  const summary = ok
    ? `${results.length} arquivo(s) publicados com sucesso (${channelHint})`
    : `${failed.length}/${results.length} falhou(aram): ${failed
        .map((f) => `${f.fileName}→${f.reason} [${f.channel}]`)
        .join('; ')}`;
  return { ok, summary };
}

/** Upload sequencial só via Node (compat). */
export async function uploadExtensionFiles(opts: {
  extensionName: string;
  files: Array<{ fileName: string; content: string | Buffer }>;
  host?: string;
  cookie?: string;
}): Promise<{ ok: boolean; results: UploadResult[]; summary: string }> {
  const results: UploadResult[] = [];
  for (const f of opts.files) {
    const r = await uploadExtensionFile({
      host: opts.host,
      cookie: opts.cookie,
      extensionName: opts.extensionName,
      fileName: f.fileName,
      content: f.content,
    });
    results.push(r);
  }
  const { ok, summary } = summarizeResults(results);
  return { ok, results, summary };
}

/**
 * Publish com estratégia de canal:
 * - browser: só Playwright fetch octet-stream
 * - node: só https.request
 * - auto: .js / >=50KB → browser; demais Node com fallback browser em hang
 */
export async function uploadExtensionFilesWithStrategy(opts: {
  extensionName: string;
  files: Array<{ fileName: string; content: string | Buffer }>;
  transport?: TransportMode;
  host?: string;
  cookie?: string;
}): Promise<{
  ok: boolean;
  results: UploadResult[];
  summary: string;
  transport: TransportMode;
}> {
  const transport: TransportMode = opts.transport || 'auto';
  const extensionName = sanitizeExtensionName(opts.extensionName);
  const normalized = opts.files.map((f) => {
    const content = Buffer.isBuffer(f.content)
      ? f.content
      : Buffer.from(f.content, 'utf8');
    return {
      fileName: sanitizeExternalPath(f.fileName),
      content,
    };
  });

  if (normalized.length === 0) {
    return {
      ok: true,
      results: [],
      summary: '0 arquivo(s)',
      transport,
    };
  }

  if (transport === 'browser') {
    const { uploadFilesViaBrowser } = await import('./browserUpload.js');
    const results = await uploadFilesViaBrowser({
      extensionName,
      files: normalized,
    });
    const { ok, summary } = summarizeResults(results);
    return { ok, results, summary, transport };
  }

  if (transport === 'node') {
    const uploaded = await uploadExtensionFiles({
      extensionName,
      files: normalized,
      host: opts.host,
      cookie: opts.cookie,
    });
    return { ...uploaded, transport };
  }

  // auto
  const browserQueue: Array<{ fileName: string; content: Buffer }> = [];
  const resultByName = new Map<string, UploadResult>();

  for (const f of normalized) {
    if (prefersBrowserFirst(f.fileName, f.content.length)) {
      browserQueue.push(f);
      continue;
    }
    const r = await uploadExtensionFile({
      host: opts.host,
      cookie: opts.cookie,
      extensionName,
      fileName: f.fileName,
      content: f.content,
    });
    if (isTransientUploadFailure(r)) {
      browserQueue.push(f);
    } else {
      resultByName.set(f.fileName, r);
    }
  }

  if (browserQueue.length > 0) {
    const { uploadFilesViaBrowser } = await import('./browserUpload.js');
    const br = await uploadFilesViaBrowser({
      extensionName,
      files: browserQueue,
    });
    for (const r of br) {
      resultByName.set(r.fileName, r);
    }
  }

  const results = normalized.map((f) => {
    const r = resultByName.get(f.fileName);
    if (r) return r;
    return {
      ok: false,
      fileName: f.fileName,
      extensionName,
      httpStatus: 0,
      urlPath: `/qrs/extension/${extensionName}/uploadfile`,
      reason: 'resultado ausente após estratégia auto',
      waf: null,
      responseSnippet: '',
      bytesSent: f.content.length,
      channel: 'node' as const,
    };
  });

  const { ok, summary } = summarizeResults(results);
  return { ok, results, summary, transport };
}

// re-export helper used by URL builders elsewhere
export { encodeExternalPath };
