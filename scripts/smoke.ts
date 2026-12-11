/**
 * Smoke de validação contra bihomologa (baseline + Fase A P0).
 * Uso: preencha mcp-qlik/.env e rode `npm run smoke` nesta pasta.
 */
import { loadCatalog } from '../src/catalog.js';
import { getQixClient } from '../src/qix/session.js';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function main(): Promise<void> {
  const qix = getQixClient();
  const status = qix.status();
  console.log('status', status);
  assert(status.cookiePresent, 'QLIK_SESSION_COOKIE ausente no .env');

  const catalog = loadCatalog();
  const tb = catalog.indicators.find((i) => i.key === 'tuberculose');
  const abertas = catalog.indicators.find((i) => i.key === 'regulação abertas');
  const hep = catalog.indicators.find((i) => i.key === 'vacinal hepatite B');
  const motivo = catalog.indicators.find((i) => i.key === 'regulação motivo');
  const arbo = catalog.indicators.find((i) => i.key === 'arbovirose notificados');
  assert(tb?.objectOrMeasure === 'lib:RAsCqu', 'catálogo tuberculose');
  assert(abertas?.objectOrMeasure === 'lib:THmj', 'catálogo abertas');
  console.log('catalog ok', {
    count: catalog.indicators.length,
    tuberculose: tb?.objectOrMeasure,
  });

  assert(hep, 'hep B no catálogo');
  assert(abertas, 'abertas no catálogo');
  assert(motivo, 'motivo no catálogo');
  assert(arbo, 'arbovirose notificados no catálogo');

  const hepRead = await qix.readMeasure(hep.appId, hep.objectOrMeasure);
  console.log('hep B', {
    qText: hepRead.qText,
    qNum: hepRead.qNum,
    title: hepRead.title,
    selections: hepRead.selections,
  });
  assert(hepRead.qNum != null || hepRead.qText, 'Hep B sem valor');

  const abertasRead = await qix.readMeasure(
    abertas.appId,
    abertas.objectOrMeasure,
  );
  console.log('solicitações abertas', {
    qText: abertasRead.qText,
    qNum: abertasRead.qNum,
    title: abertasRead.title,
  });
  assert(abertasRead.qNum != null || abertasRead.qText, 'Abertas sem valor');

  const pareto = await qix.getObject(motivo.appId, motivo.objectOrMeasure, {
    topRows: 3,
  });
  const top3 = pareto.rows.slice(0, 3).map((row) => {
    const nome = row.cells[0]?.qText || '—';
    const qtd = row.cells[1]?.qText || '—';
    return `${nome} — ${qtd}`;
  });
  console.log('pareto motivo top3', top3);
  assert(top3.length > 0, 'Pareto sem linhas');

  // --- Fase A P0 ---
  const vacApp = hep.appId;
  const fields = await qix.listFields(vacApp);
  console.log('fields count', fields.length);
  const anoField = fields.find((f) => f.name === 'Ano');
  assert(anoField, 'campo Ano ausente no app vacinal');

  const years = await qix.fieldValues(vacApp, 'Ano', 20);
  console.log(
    'Ano values sample',
    years.slice(0, 5).map((v) => v.value),
  );
  assert(years.length > 0, 'Ano sem valores');

  const pickYear =
    years.find((v) => v.value === '2026')?.value ||
    years.find((v) => /^\d{4}$/.test(v.value))?.value ||
    years[0].value;

  await qix.clearAll(vacApp);
  const selected = await qix.selectFieldValues(vacApp, 'Ano', [pickYear]);
  console.log('select Ano', pickYear, selected.selections);
  assert(
    selected.selected ||
      selected.selections.some((s) => s.field === 'Ano'),
    'seleção Ano não apareceu',
  );

  const hepFiltered = await qix.readMeasure(vacApp, hep.objectOrMeasure);
  console.log('hep B após select', {
    qText: hepFiltered.qText,
    qNum: hepFiltered.qNum,
  });
  assert(
    hepFiltered.qNum != null || hepFiltered.qText,
    'Hep B sem valor após select',
  );

  const cleared = await qix.clearAll(vacApp);
  console.log('clear_all selections', cleared.selections.length);

  const measures = await qix.listMeasures(vacApp, 'Hepatite');
  console.log(
    'measures Hepatite',
    measures.slice(0, 5).map((m) => ({ id: m.qId, title: m.title })),
  );
  assert(measures.length > 0, 'listMeasures Hepatite vazio');

  const measureId = hep.objectOrMeasure.replace(/^lib:/, '');
  const mDef = await qix.getMeasureDef(vacApp, measureId);
  console.log('get_measure', {
    id: mDef.measureId,
    title: mDef.title,
    defPrefix: (mDef.qDef || '').slice(0, 60),
  });
  assert(mDef.qDef, 'get_measure sem qDef');

  const dims = await qix.listDimensions(vacApp);
  console.log('dimensions count', dims.length);

  const cube = await qix.hypercube(arbo.appId, {
    dimensions: ['Ano'],
    measures: [{ libraryId: arbo.objectOrMeasure }],
    topRows: 10,
  });
  console.log('hypercube arbo', {
    qSize: cube.qSize,
    rows: cube.rows.length,
    sample: cube.rows.slice(0, 3),
  });
  assert(cube.rows.length > 0 || cube.grandTotal.length > 0, 'hypercube vazio');

  const info = await qix.appInfo(vacApp);
  console.log('app_info', {
    title: info.title,
    lastReloadTime: info.lastReloadTime,
  });
  assert(info.title || info.lastReloadTime, 'app_info sem título/reload');

  const script = await qix.getScript(vacApp, 2000);
  console.log('get_script', {
    truncated: script.truncated,
    totalChars: script.totalChars,
    returnedChars: script.returnedChars,
    head: script.script.slice(0, 80).replace(/\s+/g, ' '),
  });
  assert(script.returnedChars > 0, 'get_script vazio');
  assert(!/QLIK_SESSION|cookie=/i.test(script.script), 'script vazou cookie');

  // Variável: tenta vAnoBase no app tuberculose (pode não existir em todos)
  if (tb) {
    try {
      const v = await qix.getVariable(tb.appId, 'vAnoBase');
      console.log('get_variable vAnoBase', { qText: v.qText, qNum: v.qNum });
    } catch (err) {
      console.log(
        'get_variable vAnoBase skip',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  await qix.openApp(abertas.appId);
  console.log('cachedApps before close', qix.status().cachedApps);
  const closed = await qix.closeApp();
  console.log('close_app', closed);
  assert(closed.cachedApps.length === 0, 'cachedApps não esvaziou');

  console.log('SMOKE OK (baseline + P0)');
}

main().catch((err) => {
  console.error('SMOKE FAIL', err);
  process.exit(1);
});
