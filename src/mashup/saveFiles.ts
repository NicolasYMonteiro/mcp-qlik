import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sanitizeExtensionName,
  sanitizeExternalPath,
  uploadExtensionFilesWithStrategy,
  type TransportMode,
  type UploadResult,
} from './upload.js';

const mcpRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = join(mcpRoot, '..');

export type MashupSaveFileSpec = {
  fileName: string;
  localPath: string;
};

function resolveLocalPath(localPath: string): string {
  const raw = String(localPath || '').trim();
  if (!raw) throw new Error('localPath vazio');
  if (isAbsolute(raw)) return raw;
  const candidates = [
    resolve(process.cwd(), raw),
    resolve(repoRoot, raw),
    resolve(mcpRoot, raw),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0];
}

function listDirFiles(dir: string): Array<{ localPath: string; fileName: string }> {
  const out: Array<{ localPath: string; fileName: string }> = [];

  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      if (entry === '.' || entry === '..') continue;
      if (entry.startsWith('.')) continue;
      const full = join(current, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) continue;
      const rel = relative(dir, full).split(sep).join('/');
      out.push({ localPath: full, fileName: rel });
    }
  };

  walk(dir);
  return out;
}

export async function saveMashupFiles(opts: {
  extensionName?: string;
  files?: MashupSaveFileSpec[];
  /** Pasta local: publica todos os arquivos regulares (paths relativos como externalpath). */
  localDir?: string;
  transport?: TransportMode;
}): Promise<{
  ok: boolean;
  extensionName: string;
  transport: TransportMode;
  results: UploadResult[];
  summary: string;
  resolved: Array<{ fileName: string; localPath: string; bytes: number }>;
}> {
  const extensionName = sanitizeExtensionName(
    opts.extensionName || 'Painel_Geral_do_Secretario',
  );
  const transport: TransportMode = opts.transport || 'auto';

  const specs: MashupSaveFileSpec[] = [];

  if (opts.localDir) {
    const dir = resolveLocalPath(opts.localDir);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new Error(`localDir inválido: ${opts.localDir} (resolvido: ${dir})`);
    }
    for (const f of listDirFiles(dir)) {
      specs.push({ fileName: f.fileName, localPath: f.localPath });
    }
  }

  if (opts.files?.length) {
    specs.push(...opts.files);
  }

  if (!specs.length) {
    throw new Error(
      'informe files[] e/ou localDir com pelo menos um arquivo',
    );
  }

  const resolved: Array<{ fileName: string; localPath: string; bytes: number }> =
    [];
  const payloads: Array<{ fileName: string; content: Buffer }> = [];
  const seen = new Set<string>();

  for (const f of specs) {
    const localPath = resolveLocalPath(f.localPath);
    if (!existsSync(localPath)) {
      throw new Error(
        `arquivo local não encontrado: ${f.localPath} (resolvido: ${localPath})`,
      );
    }
    const content = readFileSync(localPath);
    const fileName = sanitizeExternalPath(String(f.fileName || '').trim());
    if (!fileName) throw new Error('fileName obrigatório');
    if (seen.has(fileName)) {
      throw new Error(`fileName duplicado no lote: ${fileName}`);
    }
    seen.add(fileName);
    resolved.push({ fileName, localPath, bytes: content.length });
    payloads.push({ fileName, content });
  }

  const uploaded = await uploadExtensionFilesWithStrategy({
    extensionName,
    files: payloads,
    transport,
  });

  return {
    ok: uploaded.ok,
    extensionName,
    transport: uploaded.transport,
    results: uploaded.results,
    summary: uploaded.summary,
    resolved,
  };
}
