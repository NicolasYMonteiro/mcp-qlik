// Teste de fumaça do mcp-qlik no Docker. Não imprime credenciais.
// Use --live para leituras no Qlik com a sessão atual.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE = process.env.QLIK_DOCKER_IMAGE || 'mcp-qlik:local';
const EXPECTED = { all: 41, read: 23, write: 22 };
const live = process.argv.includes('--live');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function containers() {
  const out = spawnSync('docker', ['ps', '-a', '--filter', 'name=^mcp-qlik-', '--format', '{{.Names}}'], {
    encoding: 'utf8',
  });
  assert.equal(out.status, 0, 'docker indisponível');
  return out.stdout.split(/\r?\n/).filter(Boolean);
}

const mountDir = mkdtempSync(join(dirname(root), 'mcp-qlik-smoke-'));
const mountName = basename(mountDir);
process.on('exit', () => rmSync(mountDir, { recursive: true, force: true }));

function checkMounts(name, profile) {
  const out = spawnSync('docker', ['inspect', '--format', '{{json .Mounts}}', name], { encoding: 'utf8' });
  const mounts = JSON.parse(out.stdout).filter((m) => m.Destination.startsWith('/workspace'));
  const env = `/workspace/${basename(root)}/.env`;
  const expected = profile === 'read' ? [env] : [env, `/workspace/${mountName}`];
  assert.deepEqual(mounts.map((m) => m.Destination).sort(), expected.sort(), `montagens em ${profile}`);
  assert.equal(mounts.find((m) => m.Destination === env).RW, profile !== 'read');
  console.log(`montagens[${profile}] ok`);
}

async function withServer(profile, fn) {
  const before = new Set(containers());
  const child = spawn(process.execPath, [join(root, 'bin', 'run-mcp-docker.mjs')], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, QLIK_MCP_PROFILE: profile, QLIK_DOCKER_NO_BROWSER: '1', QLIK_DOCKER_MOUNTS: `${mountName},..` },
  });
  const exited = new Promise((r) => child.once('exit', r));
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += b));

  const pending = new Map();
  let nextId = 1;
  let badLines = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return;
    try {
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    } catch {
      badLines++;
    }
  });

  const request = (method, params, timeout = 60000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), timeout);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  const call = async (name, args = {}, timeout) => {
    const res = await request('tools/call', { name, arguments: args }, timeout);
    const text = res.result?.content?.[0]?.text || '{}';
    return { isError: Boolean(res.error || res.result?.isError), data: JSON.parse(text) };
  };

  let name;
  try {
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'mcp-docker-smoke', version: '1.0.0' },
    });
    assert.ok(init.result?.serverInfo, 'initialize falhou');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    name = containers().find((c) => !before.has(c));
    assert.ok(name, 'contêiner não encontrado');
    const tools = await request('tools/list', {});
    await fn({ tools: tools.result.tools.map((t) => t.name), call, stderr: () => stderr, name });
    assert.equal(badLines, 0, 'stdout recebeu saída fora do protocolo MCP');
  } finally {
    child.stdin.end();
    const code = await Promise.race([exited, sleep(20000).then(() => 'timeout')]);
    if (code === 'timeout') {
      child.kill();
      if (name) spawnSync('docker', ['rm', '-f', name]);
      throw new Error(`profile ${profile}: launcher não encerrou após fechar o stdin`);
    }
    if (name) assert.ok(!containers().includes(name), 'contêiner não foi removido');
  }
}

function inContainer(script, extra = []) {
  const out = spawnSync(
    'docker',
    ['run', '--rm', '--init', '--ipc=host', '--pull=never', ...extra, IMAGE, 'node', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 180000 },
  );
  if (out.status !== 0) {
    const err = (out.stderr || '').replace(/qlik-csrf-token=[^&\s"']+/g, 'qlik-csrf-token=***');
    throw new Error(`falha no contêiner: ${err.slice(-800)}`);
  }
  return out.stdout.trim();
}

function checkImage() {
  const out = inContainer(`
    import { existsSync, readdirSync } from 'node:fs';
    console.log(JSON.stringify({
      uid: process.getuid(),
      files: readdirSync('/app').sort(),
      env: existsSync('/app/.env'),
      channel: process.env.PW_CHANNEL,
      ts: existsSync('/app/node_modules/typescript'),
    }));
  `);
  const info = JSON.parse(out);
  assert.notEqual(info.uid, 0, 'contêiner roda como root');
  assert.equal(info.env, false, '.env presente na imagem');
  assert.equal(info.ts, false, 'dependências de desenvolvimento na imagem');
  assert.equal(info.channel, 'chromium');
  assert.deepEqual(info.files, ['.env.example', 'data', 'dist', 'node_modules', 'package.json']);
  console.log('imagem ok');
}

function checkPaths() {
  const ws = mkdtempSync(join(tmpdir(), 'mcp-qlik-ws-'));
  try {
    mkdirSync(join(ws, 'mcp-qlik'));
    mkdirSync(join(ws, 'app'));
    writeFileSync(join(ws, 'app', 'a.js'), 'x');
    writeFileSync(join(ws, 'mcp-qlik', 'b.js'), 'x');
    inContainer(
      `
      import assert from 'node:assert/strict';
      import { resolveLocalPath as r, displayLocalPath as d } from '/app/dist/mashup/localPaths.js';
      assert.equal(r('C:\\\\Projetos\\\\app\\\\a.js', 'read'), '/workspace/app/a.js');
      assert.equal(r('c:/projetos/app/a.js', 'read'), '/workspace/app/a.js');
      assert.equal(r('app/a.js', 'read'), '/workspace/app/a.js');
      assert.equal(r('app\\\\a.js', 'write'), '/workspace/app/a.js');
      assert.equal(r('b.js', 'read'), '/workspace/mcp-qlik/b.js');
      assert.equal(r('/workspace/app/a.js', 'read'), '/workspace/app/a.js');
      assert.equal(d('/workspace/app/a.js'), 'C:\\\\Projetos\\\\app\\\\a.js');
      for (const bad of [
        'C:\\\\Windows\\\\win.ini', 'D:\\\\Projetos\\\\a.js', 'C:\\\\Projetos2\\\\a.js',
        'C:\\\\Projetos\\\\..\\\\x', '../x', '/etc/passwd', '\\\\\\\\srv\\\\share\\\\x',
        'mcp-qlik/.env', 'mcp-qlik/.ENV.local', 'C:\\\\Projetos\\\\app\\\\.git\\\\config',
      ]) {
        assert.throws(() => r(bad, 'write'), undefined, bad);
      }
      `,
      ['--mount', `type=bind,source=${ws},target=/workspace`, '-e', 'QLIK_WORKSPACE_HOST=C:\\Projetos'],
    );
    inContainer(
      `
      import assert from 'node:assert/strict';
      import { resolveLocalPath as r } from '/app/dist/mashup/localPaths.js';
      assert.equal(r('app/a.js', 'write'), '/workspace/app/a.js');
      assert.throws(() => r('outro/a.js', 'write'), /QLIK_DOCKER_MOUNTS/);
      assert.throws(() => r('app/../outro/a.js', 'read'), /QLIK_DOCKER_MOUNTS/);
      `,
      ['--mount', `type=bind,source=${ws},target=/workspace`, '-e', 'QLIK_WORKSPACE_HOST=C:\\Projetos',
        '-e', 'QLIK_WORKSPACE_MOUNTS=["app"]'],
    );
    console.log('caminhos ok');
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

async function checkNoVnc({ call, stderr, name }) {
  const ports = spawnSync('docker', ['port', name, '6080'], { encoding: 'utf8' }).stdout.trim();
  assert.match(ports, /^127\.0\.0\.1:\d+$/, 'noVNC deve escutar só em 127.0.0.1');

  const login = call('qlik_login_capture', { timeoutMs: 30000 }, 180000);
  login.catch(() => undefined);
  let url;
  for (let i = 0; i < 60 && !url; i++) {
    url = stderr().match(/login via noVNC: (\S+)/)?.[1];
    if (!url) await sleep(500);
  }
  assert.ok(url, 'noVNC não subiu');
  const page = await fetch(url.split('#')[0]);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /noVNC/i);

  const result = await login;
  assert.equal(result.isError, true, 'login sem interação deveria falhar por timeout');
  assert.match(String(result.data.error), /sem login/, 'login falhou antes do timeout');
  await assert.rejects(fetch(url.split('#')[0]), 'noVNC continuou ativo após o login');
  console.log('noVNC ok');
}

async function checkLive({ call }) {
  const status = (await call('qlik_status')).data;
  assert.ok(status.cookiePresent && status.csrfPresent, 'sessão ausente no .env');
  const app = await call('qlik_app_info', { appId: status.testAppId }, 90000);
  assert.equal(app.isError, false, 'leitura no Qlik falhou; renove a sessão');
  console.log('leitura Qlik ok');

  const smoke = await call('qlik_mashup_smoke', {}, 120000);
  assert.equal(smoke.isError, false, 'qlik_mashup_smoke falhou');
  console.log(`qlik_mashup_smoke ok=${smoke.data.ok}`);
  assert.equal(smoke.data.ok, true, 'qlik_mashup_smoke retornou ok=false');

  const create = await call(
    'qlik_mashup_create',
    { extensionName: 'Painel_Geral_do_Secretario', dryRun: true },
    240000,
  );
  assert.equal(create.isError, false, 'qlik_mashup_create dryRun falhou');
  assert.equal(create.data.created, false);
  console.log(`qlik_mashup_create dryRun ok=${create.data.ok} alreadyExists=${create.data.alreadyExists}`);
}

try {
  checkImage();
  checkPaths();
  inContainer(`
    import { chromium } from 'playwright';
    import { playwrightChannel } from '/app/dist/mashup/browserSession.js';
    const b = await chromium.launch({ headless: true, channel: playwrightChannel() });
    const p = await b.newPage();
    await p.setContent('<p>ok</p>');
    await b.close();
  `);
  console.log('Chromium headless ok');

  for (const profile of ['all', 'read', 'write']) {
    await withServer(profile, async (srv) => {
      assert.equal(srv.tools.length, EXPECTED[profile], `contagem de tools em ${profile}`);
      console.log(`tools[${profile}] ${srv.tools.length}`);
      checkMounts(srv.name, profile);
      if (profile === 'read') {
        const cat = await srv.call('qlik_catalog', { keyContains: 'tuberculose' });
        assert.ok(JSON.stringify(cat.data).includes('lib:RAsCqu'), 'catálogo sem RAsCqu');
        const ports = spawnSync('docker', ['port', srv.name], { encoding: 'utf8' }).stdout.trim();
        assert.equal(ports, '', 'perfil read não deve publicar portas');
        console.log('catálogo ok');
      }
      if (profile === 'write') {
        if (live) await checkLive(srv);
        await checkNoVnc(srv);
      }
    });
    console.log(`encerramento[${profile}] ok`);
  }
  console.log('MCP_DOCKER_SMOKE OK');
  process.exit(0);
} catch (err) {
  console.error('MCP_DOCKER_SMOKE FAIL', err instanceof Error ? err.message : err);
  process.exit(1);
}
