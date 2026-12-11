/**
 * CLI espelho de qlik_mashup_save.
 *
 * Uso:
 *   npx tsx scripts/mashup-upload.ts --ext Painel_Geral_do_Secretario \
 *     --file docs/_live/Painel_Geral_do_Secretario.patched.js:Painel_Geral_do_Secretario.js
 *   npx tsx scripts/mashup-upload.ts --ext New_Nitrello --dir ../path/dist-mashup --transport browser
 *
 * Formato --file: localPath:remoteFileName  (pode repetir)
 */
import { saveMashupFiles } from '../src/mashup/saveFiles.js';
import type { TransportMode } from '../src/mashup/upload.js';

function usage(): never {
  console.error(`Uso:
  npx tsx scripts/mashup-upload.ts [--ext NOME] [--transport auto|node|browser] \\
    [--dir pasta] [--file localPath:remoteName ...]

Exemplo:
  npx tsx scripts/mashup-upload.ts --ext Painel_Geral_do_Secretario \\
    --file ../docs/_live/Painel_Geral_do_Secretario.patched.js:Painel_Geral_do_Secretario.js
`);
  process.exit(1);
}

function parseArgs(argv: string[]) {
  let extensionName = 'Painel_Geral_do_Secretario';
  let localDir: string | undefined;
  let transport: TransportMode | undefined;
  const files: Array<{ fileName: string; localPath: string }> = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ext' || a === '-e') {
      extensionName = argv[++i] || extensionName;
      continue;
    }
    if (a === '--dir' || a === '-d') {
      localDir = argv[++i];
      continue;
    }
    if (a === '--transport' || a === '-t') {
      const t = (argv[++i] || '').trim() as TransportMode;
      if (t !== 'auto' && t !== 'node' && t !== 'browser') {
        console.error(`--transport inválido: ${t}`);
        usage();
      }
      transport = t;
      continue;
    }
    if (a === '--file' || a === '-f') {
      const spec = argv[++i] || '';
      const colon = spec.lastIndexOf(':');
      if (colon <= 0 || colon === spec.length - 1) {
        console.error(`--file inválido (use localPath:remoteName): ${spec}`);
        usage();
      }
      files.push({
        localPath: spec.slice(0, colon),
        fileName: spec.slice(colon + 1),
      });
      continue;
    }
    if (a === '--help' || a === '-h') usage();
    console.error(`arg desconhecido: ${a}`);
    usage();
  }
  if (!files.length && !localDir) usage();
  return { extensionName, files, localDir, transport };
}

async function main() {
  const { extensionName, files, localDir, transport } = parseArgs(
    process.argv.slice(2),
  );
  const result = await saveMashupFiles({
    extensionName,
    files: files.length ? files : undefined,
    localDir,
    transport,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 2;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
