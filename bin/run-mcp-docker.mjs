#!/usr/bin/env node
// Inicia o mcp-qlik em contêiner, mantendo o stdio do cliente MCP.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IMAGE = process.env.QLIK_DOCKER_IMAGE || 'mcp-qlik:local';
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = dirname(repo);
const repoName = basename(repo);
const profile = (process.env.QLIK_MCP_PROFILE || 'all').trim().toLowerCase();
const name = `mcp-qlik-${profile.replace(/[^a-z]/g, '') || 'x'}-${randomBytes(4).toString('hex')}`;

const log = (msg) => process.stderr.write(`[mcp-qlik-docker] ${msg}\n`);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.on('error', (err) => log(`não foi possível abrir o navegador: ${err.message}`));
  child.unref();
}

const canWrite = profile === 'write' || profile === 'all';
const envFile = join(repo, '.env');
if (!existsSync(envFile)) writeFileSync(envFile, '');

// Só as pastas listadas em QLIK_DOCKER_MOUNTS entram no contêiner, e apenas nos perfis de escrita.
const mounts = [];
if (canWrite) {
  for (const raw of (process.env.QLIK_DOCKER_MOUNTS || '').split(new RegExp(`[${delimiter},]`))) {
    const entry = raw.trim();
    if (!entry) continue;
    const valid = !/[\\/:]/.test(entry) && entry !== '.' && entry !== '..' &&
      entry.toLowerCase() !== repoName.toLowerCase();
    if (!valid || !statSync(join(workspace, entry), { throwIfNoEntry: false })?.isDirectory()) {
      log(`QLIK_DOCKER_MOUNTS: pasta ignorada: ${entry}`);
      continue;
    }
    if (!mounts.includes(entry)) mounts.push(entry);
  }
}

const args = [
  'run', '-i', '--rm', '--init', '--ipc=host', '--pull=never',
  '--name', name,
  '--mount', `type=bind,source=${envFile},target=/workspace/${repoName}/.env${canWrite ? '' : ',readonly'}`,
  ...mounts.flatMap((m) => ['--mount', `type=bind,source=${join(workspace, m)},target=/workspace/${m}`]),
  '-e', `QLIK_WORKSPACE_MOUNTS=${JSON.stringify(mounts)}`,
  '-e', 'PW_CHANNEL=chromium',
  '-e', `QLIK_ENV_PATH=/workspace/${repoName}/.env`,
  '-e', `QLIK_WORKSPACE_HOST=${workspace}`,
  '-e', 'QLIK_WORKSPACE_ROOT=/workspace',
  '-e', `QLIK_WORKSPACE_REPO=${repoName}`,
];

for (const key of ['QLIK_HOST', 'QLIK_MCP_PROFILE', 'QLIK_MCP_BUILD']) {
  if (process.env[key]) args.push('-e', key);
}

let signalDir = null;
let watcher = null;

if (canWrite) {
  const port = await freePort();
  signalDir = mkdtempSync(join(tmpdir(), 'mcp-qlik-signal-'));
  args.push(
    '-p', `127.0.0.1:${port}:6080`,
    '--mount', `type=bind,source=${signalDir},target=/run/mcp-qlik`,
    '-e', `QLIK_NOVNC_PORT=${port}`,
    '-e', 'QLIK_SIGNAL_DIR=/run/mcp-qlik',
  );

  const expected = `http://127.0.0.1:${port}/vnc.html#`;
  let opened = null;
  watcher = setInterval(() => {
    let signal;
    try {
      signal = JSON.parse(readFileSync(join(signalDir, 'login.json'), 'utf8'));
    } catch {
      return;
    }
    if (signal.startedAt === opened) return;
    opened = signal.startedAt;
    if (typeof signal.url !== 'string' || !signal.url.startsWith(expected)) {
      log('sinal de login ignorado: URL inesperada');
      return;
    }
    if (process.env.QLIK_DOCKER_NO_BROWSER !== '1') openBrowser(signal.url);
  }, 500);
  watcher.unref();
}

args.push(IMAGE);

const child = spawn('docker', args, { stdio: 'inherit', windowsHide: true });

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  if (watcher) clearInterval(watcher);
  spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
  if (signalDir) rmSync(signalDir, { recursive: true, force: true, maxRetries: 3 });
}

child.on('error', (err) => {
  log(`falha ao executar docker: ${err.message}`);
  cleanup();
  process.exit(1);
});
child.on('exit', (code) => {
  cleanup();
  process.exit(code ?? 1);
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
    cleanup();
    process.exit(0);
  });
}
