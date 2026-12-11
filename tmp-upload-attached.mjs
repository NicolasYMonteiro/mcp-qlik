/**
 * Upload CSV para App content / AttachedFiles via QRS (sessão do .env local).
 */
import { readFileSync, existsSync, createReadStream } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';

const appId = process.argv[2];
const filePath = process.argv[3];
if (!appId || !filePath) {
  console.error('Usage: node tmp-upload-attached.mjs <appId> <filePath>');
  process.exit(1);
}

const root = dirname(fileURLToPath(import.meta.url));
const envPath = existsSync(join(root, '.env'))
  ? join(root, '.env')
  : join(
      process.env.USERPROFILE || '',
      'Projetos',
      'Painel com Agente de IA',
      'mcp-qlik',
      '.env'
    );

const env = {};
for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2];
}

const host = env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br';
let cookie = env.QLIK_SESSION_COOKIE || '';
if (cookie && !cookie.includes('=')) cookie = `X-Qlik-Session=${cookie}`;
const csrf = env.QLIK_CSRF_TOKEN || '';
const fileName = basename(filePath);
const xrf = '0123456789abcdef';

function request(method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: host,
        path,
        method,
        headers: {
          Cookie: cookie,
          'qlik-csrf-token': csrf,
          'X-Qlik-Xrfkey': xrf,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) {
      if (typeof body.pipe === 'function') body.pipe(req);
      else {
        req.write(body);
        req.end();
      }
    } else req.end();
  });
}

const buf = readFileSync(filePath);
const paths = [
  `/qrs/appcontent/${appId}/uploadfile?externalpath=${encodeURIComponent(fileName)}&overwrite=true&xrfkey=${xrf}`,
  `/qrs/app/content/${appId}/uploadfile?externalpath=${encodeURIComponent(fileName)}&overwrite=true&xrfkey=${xrf}`,
];

for (const p of paths) {
  console.log('TRY', p.split('?')[0]);
  const res = await request('POST', p, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': buf.length,
  }, buf);
  console.log('STATUS', res.status);
  console.log('BODY', res.body.toString('utf8').slice(0, 500));
  if (res.status >= 200 && res.status < 300) {
    console.log('UPLOAD_OK', fileName);
    process.exit(0);
  }
}

console.error('UPLOAD_FAILED');
process.exit(1);
