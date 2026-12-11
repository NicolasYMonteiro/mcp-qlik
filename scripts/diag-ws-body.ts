import { config as loadEnv } from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { normalizeSessionCookie } from '../src/config.js';

loadEnv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const cookie = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '');

async function probe(url: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(url, {
      headers: {
        Cookie: cookie,
        Origin: `https://${host}`,
        Referer: `https://${host}/sense/`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });
    const done = (payload: unknown) => {
      console.log(JSON.stringify(payload, null, 2));
      resolve();
    };
    const timer = setTimeout(() => done({ url, detail: 'timeout' }), 10000);
    ws.on('open', () => {
      clearTimeout(timer);
      ws.close();
      done({ url, ok: true });
    });
    ws.on('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        clearTimeout(timer);
        done({
          url,
          ok: false,
          status: res.statusCode,
          headerKeys: Object.keys(res.headers),
          contentType: res.headers['content-type'],
          body: Buffer.concat(chunks).toString('utf8').slice(0, 800),
        });
      });
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      done({ url, ok: false, error: err.message });
    });
  });
}

await probe(`wss://${host}/app/engineData`);
await probe(`wss://${host}/app/engineData?qlikTicket=`);
