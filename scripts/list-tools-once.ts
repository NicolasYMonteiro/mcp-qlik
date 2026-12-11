import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const profile = (process.argv[2] || 'write') as string;
const child = spawn('node', ['dist/index.js'], {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
  env: {
    ...process.env,
    QLIK_MCP_PROFILE: profile,
    QLIK_MCP_BUILD: 'v2-check',
  },
});

const rl = createInterface({ input: child.stdout });
let id = 1;
const pending = new Map<number, (msg: Record<string, unknown>) => void>();
child.stderr.on('data', (b) => process.stderr.write(b));
rl.on('line', (line) => {
  const text = line.trim();
  if (!text.startsWith('{')) return;
  try {
    const msg = JSON.parse(text) as { id?: number };
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)!(msg as Record<string, unknown>);
      pending.delete(msg.id);
    }
  } catch {
    /* ignore */
  }
});

function req(method: string, params: unknown) {
  const i = id++;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(i);
      reject(new Error(`timeout ${method}`));
    }, 20000);
    pending.set(i, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n',
    );
  });
}

async function main() {
  await req('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'list-tools-once', version: '1' },
  });
  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      params: {},
    }) + '\n',
  );
  const toolsMsg = await req('tools/list', {});
  const tools =
    (
      toolsMsg.result as {
        tools?: Array<{ name: string; inputSchema?: unknown }>;
      }
    )?.tools || [];
  const names = tools.map((t) => t.name).sort();
  console.log(`profile=${profile} count=${names.length}`);
  const need = [
    'qlik_mashup_create',
    'qlik_mashup_smoke',
    'qlik_login_capture',
    'qlik_evaluate',
    'qlik_session_user',
  ];
  for (const n of need) {
    console.log(`${n}: ${names.includes(n) ? 'OK' : 'MISSING'}`);
  }
  const save = tools.find((t) => t.name === 'qlik_mashup_save');
  const schema = JSON.stringify(save?.inputSchema || {});
  console.log(`mashup_save.localDir: ${schema.includes('localDir')}`);
  console.log(`mashup_save.transport: ${schema.includes('transport')}`);
  child.kill();
}

main().catch((err) => {
  console.error(err);
  child.kill();
  process.exit(1);
});
