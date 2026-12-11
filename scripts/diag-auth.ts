/**
 * Diagnóstico de auth (não imprime o cookie).
 */
import { config as loadEnv } from 'dotenv';
import { existsSync } from 'node:fs';
import https from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { engineUrl, normalizeSessionCookie } from '../src/config.js';

loadEnv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const prefix = (process.env.QLIK_PREFIX || '').replace(/^\/+|\/+$/g, '');
const raw = (process.env.QLIK_SESSION_COOKIE || '').trim();
const cookie = normalizeSessionCookie(raw);

function httpGet(path: string, cookieHeader: string): Promise<{ status: number; location?: string; snippet: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        path,
        method: 'GET',
        headers: {
          Cookie: cookieHeader,
          Accept: 'text/html,application/json',
          'User-Agent': 'mcp-qlik-diag/1.0',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode || 0,
            location: res.headers.location,
            snippet: body.slice(0, 120).replace(/\s+/g, ' '),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function tryWs(url: string, cookieHeader: string): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, {
      headers: {
        Cookie: cookieHeader,
        Origin: `https://${host}`,
        'User-Agent': 'mcp-qlik-diag/1.0',
      },
    });
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      resolve({ ok: false, detail: 'timeout' });
    }, 8000);
    ws.on('open', () => {
      clearTimeout(timer);
      ws.close();
      resolve({ ok: true, detail: 'open' });
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: `http ${res.statusCode}` });
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: err.message });
    });
  });
}

async function main(): Promise<void> {
  console.log({
    host,
    prefix: prefix || null,
    cookieLen: cookie.length,
    cookieHasName: cookie.includes('='),
    envExists: existsSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.env')),
  });

  const paths = ['/hub/', '/sense/', '/qps/user'];
  for (const p of paths) {
    try {
      const r = await httpGet(p, cookie);
      console.log('GET', p, { status: r.status, location: r.location, snippet: r.snippet.slice(0, 80) });
    } catch (err) {
      console.log('GET', p, 'err', err instanceof Error ? err.message : err);
    }
  }

  const base = engineUrl(host, prefix);
  const appUrl = `wss://${host}${prefix ? '/' + prefix : ''}/app/2a77545d-4013-4be8-a89e-5c22bb94392b`;
  const variants = [
    cookie,
    raw.includes('=') ? raw : `X-Qlik-Session-http=${raw}`,
    raw.includes('=') ? raw : `X-Qlik-Session=${raw}; Path=/`,
  ];

  for (const c of variants) {
    const label = c.startsWith('X-Qlik-Session-http')
      ? 'X-Qlik-Session-http'
      : c.includes('Path=')
        ? 'X-Qlik-Session+Path'
        : 'normalized';
    const a = await tryWs(base, c);
    const b = await tryWs(appUrl, c);
    console.log('WS', label, { engineData: a, appUrl: b });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
