/**
 * Resolução de caminhos locais das ferramentas de mashup.
 * No contêiner (QLIK_WORKSPACE_HOST definido), caminhos do host dentro da pasta
 * montada e caminhos relativos apontam para QLIK_WORKSPACE_ROOT.
 */
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const mcpRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = join(mcpRoot, '..');

export type LocalPathMode = 'read' | 'write';

type Workspace = {
  host: string;
  root: string;
  repo: string;
};

function workspace(): Workspace | null {
  const host = process.env.QLIK_WORKSPACE_HOST?.trim();
  if (!host) return null;
  const root = posix.resolve(process.env.QLIK_WORKSPACE_ROOT?.trim() || '/workspace');
  const repo = process.env.QLIK_WORKSPACE_REPO?.trim() || 'mcp-qlik';
  return { host: win32.resolve(host), root, repo };
}

function isInside(root: string, path: string): boolean {
  const rel = posix.relative(root, path);
  return rel === '' || (!rel.startsWith('../') && rel !== '..' && !posix.isAbsolute(rel));
}

/** Resolve links simbólicos até o ancestral existente mais próximo. */
function realPath(path: string): string {
  const rest: string[] = [];
  let current = path;
  while (!lstatSync(current, { throwIfNoEntry: false })) {
    const parent = posix.dirname(current);
    if (parent === current) return path;
    rest.unshift(posix.basename(current));
    current = parent;
  }
  return posix.join(realpathSync(current), ...rest);
}

function assertAllowed(ws: Workspace, path: string, raw: string): void {
  if (!isInside(ws.root, path)) {
    throw new Error(`caminho fora de ${ws.host}: ${raw}`);
  }
  for (const part of posix.relative(ws.root, path).split('/')) {
    const name = part.toLowerCase().replace(/[. ]+$/, '');
    if (name === '.git' || name.startsWith('.env')) {
      throw new Error(`caminho protegido: ${raw}`);
    }
  }
}

function check(ws: Workspace, path: string, raw: string): string {
  assertAllowed(ws, path, raw);
  const realRoot = existsSync(ws.root) ? realpathSync(ws.root) : ws.root;
  assertAllowed({ ...ws, root: realRoot }, realPath(path), raw);
  return path;
}

function resolveInWorkspace(ws: Workspace, raw: string, mode: LocalPathMode): string {
  if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('//')) {
    if (!win32.isAbsolute(raw)) throw new Error(`caminho inválido: ${raw}`);
    const rel = win32.relative(ws.host, win32.resolve(raw));
    if (rel === '..' || rel.startsWith('..\\') || win32.isAbsolute(rel)) {
      throw new Error(`caminho fora de ${ws.host}: ${raw}`);
    }
    return check(ws, posix.resolve(ws.root, rel.split('\\').join('/')), raw);
  }

  const normalized = raw.split('\\').join('/');
  if (posix.isAbsolute(normalized)) {
    return check(ws, posix.resolve(normalized), raw);
  }

  const primary = check(ws, posix.resolve(ws.root, normalized), raw);
  if (mode === 'write' || existsSync(primary)) return primary;
  const fallback = check(ws, posix.resolve(ws.root, ws.repo, normalized), raw);
  return existsSync(fallback) ? fallback : primary;
}

export function resolveLocalPath(localPath: string, mode: LocalPathMode): string {
  const raw = String(localPath || '').trim();
  if (!raw) throw new Error('localPath vazio');

  const ws = workspace();
  if (ws) return resolveInWorkspace(ws, raw, mode);

  if (isAbsolute(raw)) return raw;
  if (mode === 'write') return resolve(repoRoot, raw);
  const candidates = [
    resolve(process.cwd(), raw),
    resolve(repoRoot, raw),
    resolve(mcpRoot, raw),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0]!;
}

/** Caminho no formato do host, para respostas e mensagens de erro. */
export function displayLocalPath(path: string): string {
  const ws = workspace();
  if (!ws || !isInside(ws.root, path)) return path;
  const rel = posix.relative(ws.root, path);
  return rel ? win32.join(ws.host, ...rel.split('/')) : ws.host;
}
