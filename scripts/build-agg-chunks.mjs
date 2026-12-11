import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const docs = join(root, 'docs', '_live');
let n = 0;

for (const name of ['html', 'css', 'js']) {
  const j = JSON.parse(
    readFileSync(join(docs, `_agg_b64_${name}.json`), 'utf8'),
  );
  j.chunks.forEach((c, i) => {
    const expr =
      'window.__AGG_B64=window.__AGG_B64||{};' +
      `window.__AGG_B64.${name}=window.__AGG_B64.${name}||[];` +
      `window.__AGG_B64.${name}[${i}]=` +
      JSON.stringify(c) +
      ';' +
      JSON.stringify(name + i);
    const f = join(docs, `_agg_chunk_${name}_${i}.js`);
    writeFileSync(f, expr);
    console.log(++n, name, i, expr.length);
  });
}
