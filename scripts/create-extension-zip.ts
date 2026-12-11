/**
 * Cria extensão mashup via POST /qrs/extension/upload (zip).
 * Uso: npx tsx scripts/create-extension-zip.ts <zipPath> [extensionName]
 */
import { config as loadEnv } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSessionCookie } from '../src/config.js';
import { warmCookieJar } from '../src/qix/cookieJar.js';

loadEnv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const prefix = (process.env.QLIK_PREFIX || '').replace(/^\/+|\/+$/g, '');
const zipPath = resolve(process.argv[2] || '');
const extensionHint = (process.argv[3] || '').trim();

if (!zipPath) {
  console.error('Uso: tsx scripts/create-extension-zip.ts <zipPath>');
  process.exit(1);
}

const zipBuf = readFileSync(zipPath);
const cookie0 = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '');
if (!cookie0) {
  console.error('QLIK_SESSION_COOKIE ausente');
  process.exit(1);
}

function xrfkey() {
  return randomBytes(8).toString('hex').slice(0, 16);
}

async function post(pathWithQuery: string, body: Buffer, contentType: string) {
  const cookie = await warmCookieJar(host, prefix, cookie0);
  const key = xrfkey();
  const sep = pathWithQuery.includes('?') ? '&' : '?';
  const fullPath = `${pathWithQuery}${sep}xrfkey=${key}`;
  return new Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }>(
    (resolvePromise, reject) => {
      const req = https.request(
        {
          host,
          path: fullPath,
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: `https://${host}`,
            Referer: `https://${host}/dev-hub/`,
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'application/json',
            'Content-Type': contentType,
            'Content-Length': body.length,
            'X-Qlik-Xrfkey': key,
          },
          timeout: 60000,
        },
        (r) => {
          const chunks: Buffer[] = [];
          r.on('data', (d) => chunks.push(d));
          r.on('end', () => {
            resolvePromise({
              status: r.statusCode || 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: r.headers as Record<string, string | string[] | undefined>,
            });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.write(body);
      req.end();
    },
  );
}

async function main() {
  const pathPrefix = prefix ? `/${prefix}` : '';
  // Tentativa 1: upload zip (cria extensão)
  const boundary = '----QlikExt' + randomBytes(8).toString('hex');
  const filename = extensionHint
    ? `${extensionHint}.zip`
    : zipPath.split(/[/\\]/).pop() || 'extension.zip';
  const multipart = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: application/zip\r\n\r\n`,
    ),
    zipBuf,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const url1 = `${pathPrefix}/qrs/extension/upload`;
  console.log('POST', url1, 'bytes', zipBuf.length);
  const res1 = await post(url1, multipart, `multipart/form-data; boundary=${boundary}`);
  console.log('status', res1.status);
  console.log(res1.body.slice(0, 800));

  if (res1.status >= 200 && res1.status < 300) {
    console.log('OK: extensão criada/atualizada via /qrs/extension/upload');
    return;
  }

  // Tentativa 2: raw zip body (alguns sites aceitam)
  const res2 = await post(
    `${pathPrefix}/qrs/extension/upload?pwd=`,
    zipBuf,
    'application/zip',
  );
  console.log('retry status', res2.status);
  console.log(res2.body.slice(0, 800));
  if (res2.status < 200 || res2.status >= 300) {
    process.exit(2);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
