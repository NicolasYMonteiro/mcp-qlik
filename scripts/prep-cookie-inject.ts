import { config as loadEnv } from 'dotenv';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSessionCookie } from '../src/config.js';
import { warmCookieJar } from '../src/qix/cookieJar.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadEnv({ path: join(root, '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const prefix = (process.env.QLIK_PREFIX || '').replace(/^\/+|\/+$/g, '');
const base = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '');
const cookie = await warmCookieJar(host, prefix, base);
const cookies = cookie
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i).trim(), value: p.slice(i + 1).trim() };
  })
  .filter((c) => c.name && c.value);

const outPath = join(root, 'scripts', '.cookie-inject.json');
writeFileSync(outPath, JSON.stringify({ host, cookies }, null, 2));
console.log(
  JSON.stringify({
    wrote: outPath,
    count: cookies.length,
    names: cookies.map((c) => c.name),
    lengths: cookies.map((c) => c.value.length),
  }),
);
