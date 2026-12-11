/**
 * Explora headers/cookies para o WSS (não imprime valores de cookie).
 */
import { config as loadEnv } from 'dotenv';
import https from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { normalizeSessionCookie } from '../src/config.js';

loadEnv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const cookie = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '');

function request(
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; setCookieNames: string[]; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host, path, method: 'GET', headers },
      (res) => {
        const raw = res.headers['set-cookie'] || [];
        const setCookieNames = raw.map((c) => c.split('=')[0]);
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            setCookieNames,
            body: Buffer.concat(chunks).toString('utf8').slice(0, 200),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function tryWs(
  url: string,
  headers: Record<string, string>,
): Promise<{ ok: boolean; detail: string; www?: string }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      resolve({ ok: false, detail: 'timeout' });
    }, 10000);
    ws.on('open', () => {
      clearTimeout(timer);
      ws.close();
      resolve({ ok: true, detail: 'open' });
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      const www = res.headers['www-authenticate'];
      resolve({
        ok: false,
        detail: `http ${res.statusCode}`,
        www: Array.isArray(www) ? www.join(',') : www,
      });
      res.resume();
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: err.message });
    });
  });
}

async function main(): Promise<void> {
  const baseHeaders = {
    Cookie: cookie,
    Accept: '*/*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Origin: `https://${host}`,
    Referer: `https://${host}/sense/`,
  };

  const hub = await request('/hub/', baseHeaders);
  console.log('hub', { status: hub.status, setCookieNames: hub.setCookieNames });

  const xrfkey = 'abcdefghijklmnop';
  const qps = await request(`/qps/user?xrfkey=${xrfkey}`, {
    ...baseHeaders,
    'X-Qlik-Xrfkey': xrfkey,
  });
  console.log('qps/user', {
    status: qps.status,
    body: qps.body.slice(0, 160),
    setCookieNames: qps.setCookieNames,
  });

  const urls = [
    `wss://${host}/app/engineData`,
    `wss://${host}/app/engineData?reloadUri=https://${host}/sense/`,
    `wss://${host}/app/2a77545d-4013-4be8-a89e-5c22bb94392b`,
    `wss://${host}/app/2a77545d-4013-4be8-a89e-5c22bb94392b?reloadUri=https://${host}/sense/app/2a77545d-4013-4be8-a89e-5c22bb94392b`,
  ];

  for (const url of urls) {
    const r = await tryWs(url, baseHeaders);
    console.log('WS', url.replace(host, '<host>'), r);
  }

  // Tenta com Xrfkey no upgrade (alguns proxies exigem)
  const withXrf = await tryWs(`wss://${host}/app/engineData`, {
    ...baseHeaders,
    'X-Qlik-Xrfkey': xrfkey,
  });
  console.log('WS engineData+xrfkey', withXrf);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
