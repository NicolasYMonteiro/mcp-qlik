/**
 * Smoke Fase 2A closed-loop (sem QMC):
 * app de teste → OSUser → hipercubo → create measure → doSave → reler → destroy → doSave.
 *
 * Uso: npm run smoke:closed-loop
 */
import { getTestAppId, testAppCandidates } from '../src/qix/testApp.js';
import { getQixClient } from '../src/qix/session.js';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function resolveApp(
  qix: ReturnType<typeof getQixClient>,
): Promise<string> {
  for (const appId of testAppCandidates()) {
    try {
      await qix.openApp(appId);
      console.log('testApp', appId);
      return appId;
    } catch (err) {
      console.log(
        'testApp skip',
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
    `Nenhum app de teste abrível (QLIK_TEST_APP_ID=${getTestAppId()})`,
  );
}

async function main(): Promise<void> {
  const qix = getQixClient();
  const status = qix.status();
  console.log('status', {
    host: status.host,
    cookiePresent: status.cookiePresent,
    csrfPresent: status.csrfPresent,
    testAppId: status.testAppId,
  });
  assert(status.cookiePresent, 'QLIK_SESSION_COOKIE ausente');
  assert(status.csrfPresent, 'QLIK_CSRF_TOKEN ausente');

  let appId = '';
  let measureId = '';

  try {
    appId = await resolveApp(qix);
    const info = await qix.appInfo(appId);
    console.log('app_info', {
      title: info.title,
      lastReload: info.lastReloadTime,
    });

    const user = await qix.sessionUser(appId);
    console.log('session_user', user);
    assert(user.osUser && user.osUser.length > 0, 'OSUser() vazio');

    const cube = await qix.hypercube(appId, {
      measures: [{ expr: 'Count(1)', label: 'n' }],
      topRows: 1,
    });
    console.log('hypercube', {
      grandTotal: cube.grandTotal,
      error: cube.hyperCubeError,
    });
    assert(
      !cube.hyperCubeError &&
        (cube.grandTotal.length > 0 || cube.rows.length > 0),
      'hipercubo Count(1) sem valor',
    );

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const title = `MCP-CL-${stamp}`;
    const created = await qix.createMeasure(appId, {
      title,
      expression: 'Count(1)',
      label: title,
    });
    measureId = created.qId;
    assert(measureId, 'medida sem id');
    console.log('create_measure', created);

    await qix.doSave(appId);
    console.log('do_save after create');

    // Reabre para validar persistência (fecha cache e open de novo)
    await qix.closeApp(appId);
    await qix.openApp(appId);

    const read = await qix.readMeasure(appId, measureId);
    console.log('read_after_save', { qText: read.qText, qNum: read.qNum });
    assert(read.qNum != null || read.qText, 'medida não persistiu / sem valor');

    const listed = await qix.listMeasures(appId, title);
    const found = listed.some((m) => m.qId === measureId);
    assert(found, 'medida não aparece no MeasureList após save');

    await qix.destroyMeasure(appId, measureId, true);
    measureId = '';
    await qix.doSave(appId);
    console.log('cleanup do_save ok');

    await qix.closeApp(appId);
    console.log('SMOKE CLOSED-LOOP OK');
  } catch (err) {
    console.error('SMOKE CLOSED-LOOP FAIL', err);
    try {
      if (appId && measureId) {
        try {
          await qix.destroyMeasure(appId, measureId, true);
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
