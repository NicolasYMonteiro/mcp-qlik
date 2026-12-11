import { readFileSync } from 'node:fs';
import { getConfig } from './config.js';

export type CatalogEntry = {
  key: string;
  appId: string;
  objectOrMeasure: string;
  purpose: string;
};

export type PainelCatalog = {
  generatedAt: string;
  source: string;
  host: string;
  indicators: CatalogEntry[];
};

export function loadCatalog(): PainelCatalog {
  const path = getConfig().catalogPath;
  const raw = readFileSync(path, 'utf8');
  return JSON.parse(raw) as PainelCatalog;
}
