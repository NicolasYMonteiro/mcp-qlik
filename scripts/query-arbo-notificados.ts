/**
 * Valida cookie + lê Casos Notificados (média e máxima) via engine.
 * Não imprime o cookie.
 */
import { getQixClient } from '../src/qix/session.js';
import { loadCatalog } from '../src/catalog.js';

const APP = '2a77545d-4013-4be8-a89e-5c22bb94392b';
const MEASURE = 'PzyaHm';
const SHEET = '63d45627-d52a-45f3-8f60-f0d257dc9d37';

async function main(): Promise<void> {
  const qix = getQixClient();
  const status = qix.status();
  console.log(
    JSON.stringify({
      status: {
        host: status.host,
        cookiePresent: status.cookiePresent,
        cookieLength: status.cookieLength,
        engineUrl: status.engineUrl,
      },
      catalogHit: loadCatalog().indicators.find((i) => i.key === 'arbovirose notificados'),
    }),
  );

  if (!status.cookiePresent) {
    throw new Error('QLIK_SESSION_COOKIE ausente ou vazio no .env');
  }

  await qix.openApp(APP);
  const sheets = await qix.listSheets(APP);
  console.log('sheets', sheets.length);

  const objects = await qix.listObjects(APP, SHEET);
  const related = objects.filter((o) =>
    /notif|caso|ujed|Pzya|linha|bar|combo/i.test(`${o.title} ${o.type} ${o.qId}`),
  );
  console.log(
    'objetos relacionados',
    related.slice(0, 15).map((o) => ({ id: o.qId, type: o.type, title: o.title })),
  );

  const atual = await qix.readMeasure(APP, MEASURE);
  console.log('medida atual PzyaHm', {
    title: atual.title,
    qText: atual.qText,
    qNum: atual.qNum,
    selections: atual.selections,
    err: atual.hyperCubeError,
  });

  // Cubo por Ano (campo do app) + medida mestra — engine devolve a série
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handle: any = await qix.openApp(APP);
  const doc = handle.doc;
  const serie = await doc.createSessionObject({
    qInfo: { qType: 'arbo-serie-ano' },
    qHyperCubeDef: {
      qDimensions: [
        {
          qDef: { qFieldDefs: ['Ano'], qSortCriterias: [{ qSortByNumeric: 1 }] },
          qNullSuppression: true,
        },
      ],
      qMeasures: [{ qLibraryId: MEASURE, qDef: { qDef: '' } }],
      qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 50 }],
    },
  });
  const serieLay = await serie.getLayout();
  const matrix = serieLay?.qHyperCube?.qDataPages?.[0]?.qMatrix || [];
  const porAno = matrix.map((row: any[]) => ({
    ano: row[0]?.qText,
    qText: row[1]?.qText,
    qNum: typeof row[1]?.qNum === 'number' && Number.isFinite(row[1].qNum) ? row[1].qNum : null,
  }));
  console.log('serie por Ano', porAno);

  // Média e máxima calculadas no engine a partir da expressão da medida mestra
  let measureDef = '';
  try {
    const m = await doc.getMeasure(MEASURE);
    const ml = await m.getLayout();
    measureDef = String(ml?.qMeasure?.qDef || '');
  } catch (err) {
    console.log('getMeasure falhou', String(err));
  }

  let mediaMax: { media?: unknown; maxima?: unknown; defPrefix?: string } = {};
  if (measureDef) {
    const agg = await doc.createSessionObject({
      qInfo: { qType: 'arbo-avg-max' },
      qHyperCubeDef: {
        qDimensions: [],
        qMeasures: [
          { qDef: { qDef: `Avg(Aggr(${measureDef}, Ano))`, qLabel: 'Média' } },
          { qDef: { qDef: `Max(Aggr(${measureDef}, Ano))`, qLabel: 'Máxima' } },
        ],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 1 }],
      },
    });
    try {
      const al = await agg.getLayout();
      const row =
        al?.qHyperCube?.qGrandTotalRow ||
        al?.qHyperCube?.qDataPages?.[0]?.qMatrix?.[0] ||
        [];
      mediaMax = {
        defPrefix: measureDef.slice(0, 120),
        media: { qText: row[0]?.qText, qNum: row[0]?.qNum },
        maxima: { qText: row[1]?.qText, qNum: row[1]?.qNum },
      };
      try {
        await agg.destroy();
      } catch {
        /* ignore */
      }
    } catch (err) {
      mediaMax = { defPrefix: measureDef.slice(0, 120), media: String(err) };
    }
  }
  console.log('media_maxima_engine', mediaMax);

  // Segunda abertura em sequência (smoke do plano)
  await qix.openApp('01347348-e5af-4911-ad45-c0c39a9ae3c1');
  console.log('cachedApps', qix.status().cachedApps);

  try {
    await serie.destroy();
  } catch {
    /* ignore */
  }
  await qix.closeAll();
  console.log('QUERY OK');
}

main().catch((err) => {
  console.error('QUERY FAIL', err instanceof Error ? err.message : err);
  process.exit(1);
});
