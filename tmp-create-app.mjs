/**
 * Cria app via Global.createApp (enigma) usando cookie do mcp-qlik .env
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import enigma from 'enigma.js';
import schema from 'enigma.js/schemas/12.612.0.json' with { type: 'json' };
import WebSocket from 'ws';

const appName = process.argv[2] || 'VigilaAPS - Sifilis';
const mcpRoot = join(process.env.LOCALAPPDATA || '', 'mcp-qlik', 'app');
const painelEnv = join(
  process.cwd(),
  '..',
  'Painel com Agente de IA',
  'mcp-qlik',
  '.env'
);
const envPath = existsSync(join(mcpRoot, '.env'))
  ? join(mcpRoot, '.env')
  : painelEnv;

const env = {};
for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2];
}

const host = env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br';
let cookie = env.QLIK_SESSION_COOKIE || '';
if (cookie && !cookie.includes('=')) cookie = `X-Qlik-Session=${cookie}`;
const csrf = env.QLIK_CSRF_TOKEN || '';
if (!cookie || !csrf) {
  console.error('Cookie/CSRF ausentes no .env do mcp-qlik');
  process.exit(1);
}

const url = `wss://${host}/app/engineData?qlik-csrf-token=${encodeURIComponent(csrf)}`;

const session = enigma.create({
  schema,
  url,
  createSocket: (u) =>
    new WebSocket(u, {
      headers: { Cookie: cookie, 'qlik-csrf-token': csrf },
    }),
});

try {
  const global = await session.open();
  const result = await global.createApp(appName);
  console.log(JSON.stringify(result, null, 2));
  await session.close();
} catch (e) {
  console.error(String(e));
  try {
    await session.close();
  } catch {
    /* ignore */
  }
  process.exit(1);
}
