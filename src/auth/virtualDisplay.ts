/**
 * Tela virtual (Xvfb + x11vnc + noVNC) usada pelo login dentro do contêiner.
 * A saída dos processos filhos nunca vai para o stdout, reservado ao MCP.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logErr } from '../config.js';

const DISPLAY_NUM = 99;
const VNC_PORT = 5900;
const NOVNC_PORT = 6080;
const NOVNC_WEB = '/usr/share/novnc';

export type VirtualDisplay = {
  display: string;
  url: string;
  stop: () => Promise<void>;
};

let active: VirtualDisplay | null = null;
let starting = false;

export function usesVirtualDisplay(): boolean {
  return process.env.QLIK_MCP_DOCKER === '1';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function waitFor(
  label: string,
  child: ChildProcess,
  ready: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${label} encerrou durante a inicialização`);
    }
    if (await ready()) return;
    await sleep(100);
  }
  throw new Error(`timeout ao iniciar ${label}`);
}

async function kill(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
  await exited;
  clearTimeout(timer);
}

export async function startVirtualDisplay(): Promise<VirtualDisplay> {
  if (active || starting) throw new Error('já existe um login em andamento');
  const hostPort = Number(process.env.QLIK_NOVNC_PORT);
  const signalDir = process.env.QLIK_SIGNAL_DIR?.trim();
  if (!Number.isInteger(hostPort) || hostPort <= 0 || !signalDir) {
    throw new Error(
      'noVNC indisponível: inicie o contêiner por bin/run-mcp-docker.mjs com perfil write ou all',
    );
  }

  starting = true;
  const display = `:${DISPLAY_NUM}`;
  const children: ChildProcess[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'mcp-qlik-vnc-'));
  const signalFile = join(signalDir, 'login.json');
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    rmSync(signalFile, { force: true });
    for (const child of [...children].reverse()) await kill(child);
    rmSync(dir, { recursive: true, force: true });
    rmSync(`/tmp/.X${DISPLAY_NUM}-lock`, { force: true });
    rmSync(`/tmp/.X11-unix/X${DISPLAY_NUM}`, { force: true });
    active = null;
  };

  const run = (cmd: string, args: string[]): ChildProcess => {
    const child = spawn(cmd, args, {
      stdio: 'ignore',
      env: { ...process.env, DISPLAY: display },
    });
    child.on('error', (err) => logErr(`${cmd}: ${err.message}`));
    children.push(child);
    return child;
  };

  try {
    const xvfb = run('Xvfb', [display, '-screen', '0', '1366x960x24', '-nolisten', 'tcp']);
    await waitFor('Xvfb', xvfb, () => existsSync(`/tmp/.X11-unix/X${DISPLAY_NUM}`));
    run('fluxbox', []);

    // O protocolo VNC usa só os 8 primeiros caracteres da senha.
    const password = randomBytes(6).toString('base64url');
    const passFile = join(dir, 'passwd');
    writeFileSync(passFile, `${password}\n`, { mode: 0o600 });

    const vnc = run('x11vnc', [
      '-display', display,
      '-localhost',
      '-rfbport', String(VNC_PORT),
      '-passwdfile', passFile,
      '-forever',
      '-shared',
      '-noxdamage',
      '-quiet',
    ]);
    await waitFor('x11vnc', vnc, () => portOpen(VNC_PORT));

    const web = run('websockify', [
      '--web', NOVNC_WEB,
      `0.0.0.0:${NOVNC_PORT}`,
      `127.0.0.1:${VNC_PORT}`,
    ]);
    await waitFor('noVNC', web, () => portOpen(NOVNC_PORT));

    const url =
      `http://127.0.0.1:${hostPort}/vnc.html` +
      `#autoconnect=1&resize=scale&password=${password}`;
    const tmp = `${signalFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ url, startedAt: Date.now() }));
    renameSync(tmp, signalFile);
    logErr(`login via noVNC: ${url}`);

    active = { display, url, stop };
    return active;
  } catch (err) {
    await stop();
    throw err;
  } finally {
    starting = false;
  }
}

export async function stopVirtualDisplay(): Promise<void> {
  await active?.stop();
}
