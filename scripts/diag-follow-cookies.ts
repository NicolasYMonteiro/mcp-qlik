import { config as loadEnv } from 'dotenv';
import https from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { normalizeSessionCookie } from '../src/config.js';

loadEnv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env') });
const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
let jar = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '');

function merge(setCookies: string[]): string[] {
  const names: string[] = [];
  for (const sc of setCookies) {
    const first = sc.split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    names.push(name);
    const map = new Map(
      jar
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const i = p.indexOf('=');
          return [p.slice(0, i), p.slice(i + 1)] as [string, string];
        }),
    );
    map.set(name, value);
    jar = [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  return names;
}

function get(path: string): Promise<{ status: number; location?: string; names: string[] }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        path,
        method: 'GET',
        headers: {
          Cookie: jar,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
      },
      (res) => {
        const names = merge(res.headers['set-cookie'] || []);
        res.resume();
        resolve({
          status: res.statusCode || 0,
          location: res.headers.location,
          names,
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function wsOpen(url: string): Promise<string> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, {
      headers: {
        Cookie: jar,
        Origin: `https://${host}`,
        Referer: `https://${host}/sense/app/2a77545d-4013-4be8-a89e-5c22bb94392b`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });
    const t = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* */
      }
      resolve('timeout');
    }, 8000);
    ws.on('open', () => {
      clearTimeout(t);
      ws.close();
      resolve('open');
    });
    ws.on('unexpected-response', (_r, res) => {
      clearTimeout(t);
      resolve(`http ${res.statusCode}`);
      res.resume();
    });
    ws.on('error', (e) => {
      clearTimeout(t);
      resolve(e.message);
    });
  });
}

const hits = ['/hub/', '/sense/', '/sense/app/2a77545d-4013-4be8-a89e-5c22bb94392b'];
for (const p of hits) {
  const r = await get(p);
  console.log(p, r);
}
console.log('jarNames', jar.split(';').map((c) => c.trim().split('=')[0]));
console.log('WS', await wsOpen(`wss://${host}/app/engineData`));
console.log(
  'WS app',
  await wsOpen(`wss://${host}/app/2a77545d-4013-4be8-a89e-5c22bb94392b`),
);
