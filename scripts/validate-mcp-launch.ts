/**
 * Valida os modos de launch que o Cursor usa/usa-va.
 * Uso: npx tsx scripts/validate-mcp-launch.ts
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';

type Case = {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  profile: 'read' | 'write';
};

const LOCAL = process.env.LOCALAPPDATA || '';
const JUNCTION = `${LOCAL}\\mcp-qlik\\app`;
const WS = 'C:\\Users\\nicolasmonteiro\\Projetos\\Painel com Agente de IA';

const cases: Case[] = [
  {
    name: 'junction-absolute (mcp.json atual)',
    command: 'node',
    args: [`${JUNCTION}\\dist\\index.js`],
    cwd: JUNCTION,
    profile: 'write',
  },
  {
    name: 'workspace-shim (config antigo node dist/index.js)',
    command: 'node',
    args: ['dist/index.js'],
    cwd: WS,
    profile: 'read',
  },
  {
    name: 'localappdata-run.cmd',
    command: `${LOCAL}\\mcp-qlik\\run.cmd`,
    args: [],
    cwd: WS,
    profile: 'write',
  },
];

async function probe(c: Case): Promise<void> {
  if (c.command.endsWith('.js') || c.args.some((a) => a.includes('dist'))) {
    const target = c.args[0]?.includes('dist')
      ? c.args[0]
      : `${c.cwd}\\${c.args[0]}`;
    if (target && !existsSync(target) && !c.name.includes('shim')) {
      // junction path
    }
  }

  const child = spawn(c.command, c.args, {
    cwd: c.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      QLIK_MCP_PROFILE: c.profile,
      QLIK_MCP_BUILD: 'validate-launch',
    },
    windowsHide: true,
  });

  const rl = createInterface({ input: child.stdout });
  let id = 1;
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  let stderr = '';
  child.stderr.on('data', (b) => {
    stderr += String(b);
  });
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

  const req = (method: string, params: unknown) => {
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
  };

  try {
    await req('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'validate-mcp-launch', version: '1' },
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
      (toolsMsg.result as { tools?: Array<{ name: string }> })?.tools || [];
    const names = tools.map((t) => t.name);
    const needWrite = [
      'qlik_mashup_create',
      'qlik_evaluate',
      'qlik_session_user',
    ];
    const okReady = /server ready/.test(stderr);
    const okCount =
      c.profile === 'write' ? names.length === 22 : names.length === 23;
    const okNew =
      c.profile === 'write'
        ? needWrite.every((n) => names.includes(n))
        : true;
    if (!okReady || !okCount || !okNew) {
      throw new Error(
        `fail ready=${okReady} count=${names.length} new=${okNew} stderr=${stderr.slice(0, 300)}`,
      );
    }
    console.log(`OK  ${c.name}  profile=${c.profile} tools=${names.length}`);
  } finally {
    child.kill();
  }
}

async function main() {
  console.log('junction exists', existsSync(`${JUNCTION}\\dist\\index.js`));
  console.log('shim exists', existsSync(`${WS}\\dist\\index.js`));
  for (const c of cases) {
    await probe(c);
  }
  console.log('VALIDATE_MCP_LAUNCH_OK');
}

main().catch((err) => {
  console.error('VALIDATE_MCP_LAUNCH_FAIL', err);
  process.exit(1);
});
