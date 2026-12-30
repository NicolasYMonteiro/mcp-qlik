import { config as loadEnv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTestAppId } from './qix/testApp.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
/** Arquivo de credenciais. No contêiner, QLIK_ENV_PATH aponta para o .env montado. */
export const envPath = process.env.QLIK_ENV_PATH?.trim() || join(root, '.env');
if (existsSync(envPath)) {
  loadEnv({ path: envPath });
}

export type QlikConfig = {
  host: string;
  prefix: string;
  cookie: string;
  /** Token CSRF (Nov 2024+) exigido no handshake WSS — query `qlik-csrf-token`. */
  csrfToken: string;
  timeoutMs: number;
  catalogPath: string;
  /** App sandbox closed-loop (do_save / hipercubo / OSUser). */
  testAppId: string;
};

/**
 * Aceita o header Cookie completo (`X-Qlik-Session=...; ...`)
 * ou só o valor hex da sessão (32 chars) — nesse caso monta `X-Qlik-Session=<valor>`.
 */
export function normalizeSessionCookie(raw: string): string {
  const cookie = raw.trim();
  if (!cookie) return '';
  if (cookie.includes('=')) return cookie;
  // Valor puro (GUID/hex sem nome) — formato comum ao copiar só o Value no DevTools
  if (/^[0-9A-Fa-f-]{16,64}$/.test(cookie)) {
    return `X-Qlik-Session=${cookie}`;
  }
  return cookie;
}

export function getConfig(): QlikConfig {
  const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
  const prefix = (process.env.QLIK_PREFIX || '').replace(/^\/+|\/+$/g, '');
  const cookie = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '');
  const csrfToken = (process.env.QLIK_CSRF_TOKEN || '').trim();
  const timeoutMs = Number(process.env.QLIK_TIMEOUT_MS || 30000);
  return {
    host,
    prefix,
    cookie,
    csrfToken,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000,
    catalogPath: join(root, 'data', 'painel-catalog.json'),
    testAppId: getTestAppId(),
  };
}

/**
 * URL WSS do engine.
 * Com `appId`: conecta em `/app/{appId}` (sessão = Doc) — permite vários apps
 * em paralelo sem "App already open" no mesmo cookie.
 * Sem `appId`: `/app/engineData` (só status/diagnóstico).
 */
export function engineUrl(
  host: string,
  prefix: string,
  csrfToken?: string,
  appId?: string,
): string {
  const p = prefix ? `/${prefix}` : '';
  const pathApp = appId
    ? `/app/${encodeURIComponent(appId)}`
    : '/app/engineData';
  const base = `wss://${host}${p}${pathApp}`;
  const token = (csrfToken || '').trim();
  if (!token) return base;
  return `${base}?qlik-csrf-token=${encodeURIComponent(token)}`;
}

export function logErr(...args: unknown[]): void {
  console.error('[mcp-qlik]', ...args);
}
