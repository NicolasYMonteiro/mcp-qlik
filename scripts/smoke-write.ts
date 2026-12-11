/**
 * Smoke de escrita tipada (P1).
 * Preferência: QLIK_TEST_APP_ID / QLIK_SMOKE_WRITE_APP_ID → #Aplicação de Testes → app de curso.
 * Cria medida + folha + objetos, salva, confere, destrói e salva de novo.
 *
 * Uso: npm run smoke:write
 */
import { getTestAppId, testAppCandidates } from '../src/qix/testApp.js';
import { getQixClient } from '../src/qix/session.js';

/** App de curso (skill) — pode estar inacessível neste usuário. */
const COURSE_APP = '432f43b8-7578-4d88-8ebc-96c419c79a75';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function resolveWriteApp(
  qix: ReturnType<typeof getQixClient>,
): Promise<string> {
  const candidates = [...testAppCandidates(), COURSE_APP];
  for (const appId of candidates) {
    try {
      await qix.openApp(appId);
      console.log('writeApp', appId);
      return appId;
    } catch (err) {
      console.log(
        'writeApp skip',
        appId,
        err instanceof Error ? err.message : String(err),
      );
      try {
        await qix.closeApp(appId);
      } catch {
        /* ignore */
      }
    }
  }
  throw new Error(
    `Nenhum app gravável (QLIK_TEST_APP_ID=${getTestAppId()} / curso)`,
  );
}

async function main(): Promise<void> {
  const qix = getQixClient();
  const status = qix.status();
  console.log('status', {
    host: status.host,
    cookiePresent: status.cookiePresent,
    csrfPresent: status.csrfPresent,
  });
  assert(status.cookiePresent, 'QLIK_SESSION_COOKIE ausente');

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const sheetTitle = `MCP-P1-${stamp}`;
  const measureTitle = `MCP-P1-measure-${stamp}`;

  const createdIds: string[] = [];
  let measureId = '';
  let sheetId = '';
  let appId = '';

  try {
    appId = await resolveWriteApp(qix);
    const info = await qix.appInfo(appId);
    console.log('app', { title: info.title, lastReload: info.lastReloadTime });

    const fields = await qix.listFields(appId);
    const dimField =
      fields.find((f) => f.name === 'Competencia')?.name ||
      fields.find((f) => f.name === 'Ano')?.name ||
      fields.find((f) => !f.name.startsWith('_') && (f.cardCount || 0) > 1)
        ?.name ||
      fields.find((f) => !f.name.startsWith('$') && !f.name.startsWith('_'))
        ?.name;
    assert(dimField, 'nenhum campo de dimensão utilizável');
    console.log('dimensionField', dimField);

    const measure = await qix.createMeasure(appId, {
      title: measureTitle,
      expression: 'Count(1)',
      label: measureTitle,
    });
    measureId = measure.qId;
    console.log('create_measure', measure);
    assert(measureId, 'medida sem id');

    const read = await qix.readMeasure(appId, measureId);
    console.log('read_measure', { qText: read.qText, qNum: read.qNum });
    assert(read.qNum != null || read.qText, 'medida sem valor');

    const sheet = await qix.createSheet(appId, {
      title: sheetTitle,
      rank: 0,
      rows: 16,
      description: 'Smoke Fase B — remover se órfã',
    });
    sheetId = sheet.qId;
    createdIds.push(sheetId);
    console.log('create_sheet', sheet);

    const kpi = await qix.createTypedObject(appId, {
      kind: 'kpi',
      title: 'MCP-P1 KPI',
      measureLibraryId: measureId,
    });
    createdIds.push(kpi.qId);

    const line = await qix.createTypedObject(appId, {
      kind: 'linechart',
      title: 'MCP-P1 Linha',
      measureLibraryId: measureId,
      dimensionField: dimField,
    });
    createdIds.push(line.qId);

    const table = await qix.createTypedObject(appId, {
      kind: 'sn-table',
      title: 'MCP-P1 Tabela',
      measureLibraryId: measureId,
      dimensionField: dimField,
    });
    createdIds.push(table.qId);

    const filter = await qix.createTypedObject(appId, {
      kind: 'filterpane',
      title: 'MCP-P1 Filtro',
      dimensionField: dimField,
    });
    createdIds.push(filter.qId);

    const note = await qix.createTypedObject(appId, {
      kind: 'sn-text-note',
      title: 'Nota',
      noteText: 'Smoke MCP P1 — objeto de teste',
    });
    createdIds.push(note.qId);

    console.log('objects', { kpi, line, table, filter, note });

    await qix.updateSheetCells(appId, sheetId, [
      { name: kpi.qId, type: 'kpi', col: 0, row: 0, colspan: 6, rowspan: 4 },
      {
        name: line.qId,
        type: 'linechart',
        col: 6,
        row: 0,
        colspan: 10,
        rowspan: 8,
      },
      {
        name: filter.qId,
        type: 'filterpane',
        col: 16,
        row: 0,
        colspan: 8,
        rowspan: 5,
      },
      {
        name: table.qId,
        type: 'sn-table',
        col: 0,
        row: 4,
        colspan: 12,
        rowspan: 8,
      },
      {
        name: note.qId,
        type: 'sn-text',
        col: 16,
        row: 5,
        colspan: 8,
        rowspan: 3,
      },
    ]);

    await qix.setObjectPropertiesRestricted(appId, kpi.qId, {
      title: 'MCP-P1 KPI ok',
      showTitles: true,
    });

    await qix.doSave(appId);
    console.log('do_save ok');

    const cells = await qix.listObjects(appId, sheetId);
    console.log(
      'list_objects',
      cells.map((c) => ({ id: c.qId, type: c.type, title: c.title })),
    );
    assert(cells.length >= 5, 'folha sem 5 células');

    const kpiData = await qix.getObject(appId, kpi.qId, { topRows: 5 });
    console.log('kpi get_object', {
      title: kpiData.title,
      grandTotal: kpiData.grandTotal,
      hyperCubeError: kpiData.hyperCubeError,
    });
    assert(
      kpiData.grandTotal.length > 0 ||
        (kpiData.rows.length > 0 && kpiData.rows[0].cells.length > 0),
      'KPI sem dados no hipercubo',
    );

    for (const id of [...createdIds].reverse()) {
      if (id === sheetId) continue;
      const d = await qix.destroyObject(appId, id, true);
      console.log('destroy object', d);
    }
    if (sheetId) {
      const dSheet = await qix.destroyObject(appId, sheetId, true);
      console.log('destroy sheet', dSheet);
    }
    if (measureId) {
      const dMeas = await qix.destroyMeasure(appId, measureId, true);
      console.log('destroy measure', dMeas);
    }

    await qix.doSave(appId);
    console.log('cleanup do_save ok');

    await qix.closeApp(appId);
    console.log('SMOKE WRITE OK');
  } catch (err) {
    console.error('SMOKE WRITE FAIL — tentando cleanup parcial', err);
    try {
      if (appId) {
        for (const id of createdIds.reverse()) {
          try {
            await qix.destroyObject(appId, id, true);
          } catch {
            /* ignore */
          }
        }
        if (measureId) {
          try {
            await qix.destroyMeasure(appId, measureId, true);
          } catch {
            /* ignore */
          }
        }
        try {
          await qix.doSave(appId);
        } catch {
          /* ignore */
        }
      }
      await qix.closeApp();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
