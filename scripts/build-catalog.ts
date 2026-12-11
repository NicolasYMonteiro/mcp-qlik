/**
 * Regenera data/painel-catalog.json a partir de docs/qlik-e-mashup.md
 * (tabela markdown "Apps ligados ao painel").
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const docPath = join(root, '..', 'docs', 'qlik-e-mashup.md');
const outPath = join(root, 'data', 'painel-catalog.json');

const md = readFileSync(docPath, 'utf8');
const lines = md.split(/\r?\n/);
const indicators: Array<{
  key: string;
  appId: string;
  objectOrMeasure: string;
  purpose: string;
}> = [];

for (const line of lines) {
  if (!line.startsWith('|')) continue;
  if (line.includes('-----')) continue;
  if (line.includes('Chave') && line.includes('App')) continue;
  const parts = line.split('|').map((p) => p.trim());
  // | key | app | object | purpose |
  if (parts.length < 5) continue;
  const key = parts[1];
  const appCell = parts[2];
  const objCell = parts[3];
  const purpose = parts[4];
  if (!key || key === 'Chave') continue;
  const appMatch = appCell.match(/`([0-9a-f-]{36})`/i) || appCell.match(/([0-9a-f-]{36})/i);
  if (!appMatch) continue;
  const objMatch = objCell.match(/`([^`]+)`/);
  const objectOrMeasure = objMatch ? objMatch[1] : objCell.replace(/`/g, '').trim();
  if (!objectOrMeasure) continue;
  indicators.push({
    key,
    appId: appMatch[1],
    objectOrMeasure,
    purpose: purpose.replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
  });
}

const payload = {
  generatedAt: new Date().toISOString().slice(0, 10),
  source: 'docs/qlik-e-mashup.md',
  host: 'bihomologa.salvador.ba.gov.br',
  indicators,
  referenceSheets: {
    vacinal:
      '89079df9-5269-4037-8332-7b7acbc8a5f6/sheet/02e68522-f6d3-4488-8653-4f9a12d9305c',
    regulacao:
      '01347348-e5af-4911-ad45-c0c39a9ae3c1/sheet/6a92ee9b-bbf8-484b-966a-0126a4d6af64',
    tuberculose:
      '31687151-bb8c-44ed-8d7c-e342dd896cfe/sheet/66bf55a1-b03d-4113-aa89-9ac9d5dce04a',
    arbovirose:
      '2a77545d-4013-4be8-a89e-5c22bb94392b/sheet/63d45627-d52a-45f3-8f60-f0d257dc9d37',
  },
};

writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
console.log(`Wrote ${indicators.length} indicators -> ${outPath}`);
