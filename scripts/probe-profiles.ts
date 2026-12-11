/**
 * Probe live dos perfis read/write (sem depender do Cursor recarregar MCP).
 * Uso: npx tsx scripts/probe-profiles.ts
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

async function callProfile(
  profile: 'read' | 'write',
  calls: Array<{ name: string; args: Record<string, unknown> }>,
): Promise<void> {
  const child = spawn('npx', ['tsx', 'src/index.ts'], {
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true,
    env: { ...process.env, QLIK_MCP_PROFILE: profile },
  });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map<number, (msg: unknown) => void>();
  let nextId = 1;
  child.stderr.on('data', (b) => process.stderr.write(b));
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text.startsWith('{')) return;
    try {
      const msg = JSON.parse(text) as { id?: number };
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)!(msg);
        pending.delete(msg.id);
      }
    } catch {
      /* ignore */
    }
  });

  const request = (method: string, params: unknown) => {
    const id = nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout ${method}`));
      }, 30000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg as Record<string, unknown>);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  };

  try {
    await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'probe-profiles', version: '1.0.0' },
    });
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) +
        '\n',
    );
    const toolsMsg = await request('tools/list', {});
    const result = toolsMsg.result as { tools?: Array<{ name: string }> } | undefined;
    const names = (result?.tools || []).map((t) => t.name).sort();
    console.log(`profile=${profile} count=${names.length}`);
    if (profile === 'read' && !names.includes('qlik_catalog')) {
      throw new Error('read sem qlik_catalog');
    }
    if (profile === 'write' && !names.includes('qlik_do_save')) {
      throw new Error('write sem qlik_do_save');
    }
    if (profile === 'read' && names.includes('qlik_do_save')) {
      throw new Error('read não deveria expor qlik_do_save');
    }
    for (const call of calls) {
      const res = await request('tools/call', {
        name: call.name,
        arguments: call.args,
      });
      const content = (res.result as { content?: Array<{ text?: string }> })?.content;
      const text = content?.[0]?.text || JSON.stringify(res.error || res);
      console.log(call.name, text.slice(0, 280));
    }
  } finally {
    child.kill();
  }
}

async function main(): Promise<void> {
  await callProfile('read', [{ name: 'qlik_status', args: {} }]);
  await callProfile('write', [{ name: 'qlik_mashup_list_files', args: {} }]);
  console.log('LIVE_PROFILE_PROBES_OK');
}

main().catch((err) => {
  console.error('LIVE_PROFILE_PROBES_FAIL', err);
  process.exit(1);
});
