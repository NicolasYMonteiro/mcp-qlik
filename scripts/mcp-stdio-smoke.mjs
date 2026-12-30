import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const EXPECTED = {
  all: 41,
  read: 23,
  write: 22,
};

async function withServer(profile, fn) {
  const child = spawn('npx', ['tsx', 'src/index.ts'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true,
    env: { ...process.env, QLIK_MCP_PROFILE: profile },
  });

  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;

  child.stderr.on('data', (buf) => {
    process.stderr.write(buf);
  });

  rl.on('line', (line) => {
    const text = line.trim();
    if (!text.startsWith('{')) return;
    try {
      const msg = JSON.parse(text);
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    } catch {
      /* ignore non-json */
    }
  });

  function request(method, params) {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout ${method}`));
      }, 15000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(payload + '\n');
    });
  }

  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  try {
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'mcp-stdio-smoke', version: '1.0.0' },
    });
    notify('notifications/initialized', {});
    const tools = await request('tools/list', {});
    const names = (tools.result?.tools || []).map((t) => t.name).sort();
    return await fn({ init, names, request });
  } finally {
    child.kill();
  }
}

try {
  const byProfile = {};

  for (const profile of ['all', 'read', 'write']) {
    await withServer(profile, async ({ init, names, request }) => {
      console.log(`profile=${profile}`, init.result?.serverInfo || init.error);
      console.log(`tools[${profile}]`, names.length, names);
      const expected = EXPECTED[profile];
      if (names.length !== expected) {
        throw new Error(
          `profile ${profile}: esperava ${expected} tools, veio ${names.length}`,
        );
      }
      byProfile[profile] = names;

      if (profile === 'all') {
        const status = await request('tools/call', {
          name: 'qlik_status',
          arguments: {},
        });
        console.log(
          'qlik_status',
          (status.result?.content?.[0]?.text || '').slice(0, 300),
        );

        const catalog = await request('tools/call', {
          name: 'qlik_catalog',
          arguments: { keyContains: 'tuberculose' },
        });
        const catalogText = catalog.result?.content?.[0]?.text || '';
        console.log('qlik_catalog', catalogText.slice(0, 400));
        if (!catalogText.includes('lib:RAsCqu')) {
          throw new Error('catalog sem RAsCqu');
        }
      }
    });
  }

  const union = new Set([...byProfile.read, ...byProfile.write]);
  console.log('union unique', union.size);
  if (union.size !== EXPECTED.all) {
    throw new Error(`união read∪write deveria ter ${EXPECTED.all} tools, veio ${union.size}`);
  }

  console.log('MCP_STDIO_SMOKE OK');
  process.exit(0);
} catch (err) {
  console.error('MCP_STDIO_SMOKE FAIL', err);
  process.exit(1);
}
