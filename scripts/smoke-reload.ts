/**
 * Smoke script/reload P2 — somente app gravável de teste.
 * getScript → anotar → setScript → doReload → restaurar → doSave.
 *
 * Uso: npm run smoke:reload
 */
import { getTestAppId, testAppCandidates } from '../src/qix/testApp.js';
import { getQixClient } from '../src/qix/session.js';

const COURSE_APP = '432f43b8-7578-4d88-8ebc-96c419c79a75';
const MARKER = '\n/// MCP-P2-smoke\n';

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
    `Nenhum app gravável para smoke:reload (QLIK_TEST_APP_ID=${getTestAppId()})`,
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

  const appId = await resolveWriteApp(qix);
  const before = await qix.appInfo(appId);
  console.log('app before', {
    title: before.title,
    lastReloadTime: before.lastReloadTime,
  });

  const original = await qix.getScript(appId, 200_000);
  assert(original.returnedChars > 0, 'script vazio');
  console.log('script chars', original.totalChars, 'truncated', original.truncated);

  // Se getScript truncou, não podemos restaurar com segurança.
  assert(!original.truncated, 'script truncado — aumente maxChars');

  const originalScript = original.script;
  const annotated = originalScript.includes(MARKER.trim())
    ? originalScript
    : `${originalScript.replace(/\s+$/, '')}${MARKER}`;

  await qix.setScript(appId, annotated, true);
  console.log('set_script ok', annotated.length);

  const reload = await qix.doReload(appId, { confirm: true, partial: false });
  console.log('do_reload', reload);
  assert(reload.ok, `reload falhou: ${reload.error || 'unknown'}`);

  const after = await qix.appInfo(appId);
  console.log('app after', { lastReloadTime: after.lastReloadTime });

  await qix.setScript(appId, originalScript, true);
  await qix.doSave(appId);
  console.log('restored + do_save ok');

  await qix.closeApp(appId);
  console.log('SMOKE RELOAD OK');
}

main().catch(async (err) => {
  console.error('SMOKE RELOAD FAIL', err instanceof Error ? err.message : err);
  try {
    await getQixClient().closeApp();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
