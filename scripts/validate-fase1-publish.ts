/**
 * Validação pontual Fase 1: create dryRun + republish qext via browser.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMashupExtension } from '../src/mashup/createExtension.js';
import { fetchExtensionFile } from '../src/mashup/fetchFiles.js';
import { saveMashupFiles } from '../src/mashup/saveFiles.js';
import { smokeMashupExtension } from '../src/mashup/smokeExtension.js';

async function main(): Promise<void> {
  const ext = 'Painel_Geral_do_Secretario';

  const created = await createMashupExtension({
    extensionName: ext,
    dryRun: true,
  });
  console.log('create_dryRun', created);
  if (!created.ok || !created.alreadyExists) {
    throw new Error('dryRun esperava alreadyExists para Painel_Geral_do_Secretario');
  }

  const fetched = await fetchExtensionFile({
    extensionName: ext,
    fileName: `${ext}.qext`,
    includeContent: true,
  });
  if (!fetched.ok || !fetched.content) {
    throw new Error(`fetch qext falhou: ${fetched.reason}`);
  }

  const tmpDir = join('tmp', 'fase1-fixture');
  mkdirSync(tmpDir, { recursive: true });
  const localQext = join(tmpDir, `${ext}.qext`);
  writeFileSync(localQext, fetched.content, 'utf8');

  const saved = await saveMashupFiles({
    extensionName: ext,
    files: [{ fileName: `${ext}.qext`, localPath: localQext }],
    transport: 'browser',
  });
  console.log('save_browser', {
    ok: saved.ok,
    summary: saved.summary,
    results: saved.results.map((r) => ({
      fileName: r.fileName,
      ok: r.ok,
      httpStatus: r.httpStatus,
      channel: r.channel,
      reason: r.reason,
    })),
  });
  if (!saved.ok) throw new Error(saved.summary);
  if (saved.results.some((r) => r.channel !== 'browser')) {
    throw new Error('esperava channel=browser');
  }

  const smoke = await smokeMashupExtension({
    extensionName: ext,
    checkSession: false,
  });
  console.log('smoke', smoke.summary);
  if (!smoke.ok) throw new Error(smoke.summary);

  console.log('VALIDATE FASE1 OK');
}

main().catch((err) => {
  console.error('VALIDATE FASE1 FAIL', err instanceof Error ? err.message : err);
  process.exit(1);
});
