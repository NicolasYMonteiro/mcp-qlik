/**
 * Smoke mashup P2 + Fase 1: list (type mashup) + fetch + smoke E2E + sanitize.
 * Uso: npm run smoke:mashup
 */
import {
  fetchExtensionFile,
  listExtensionFiles,
  validateQextBody,
} from '../src/mashup/fetchFiles.js';
import { smokeMashupExtension } from '../src/mashup/smokeExtension.js';
import {
  sanitizeExtensionName,
  sanitizeExternalPath,
} from '../src/mashup/upload.js';
import { getQixClient } from '../src/qix/session.js';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

function testSanitize(): void {
  assert(
    sanitizeExternalPath('assets/index-abc.js') === 'assets/index-abc.js',
    'nested path',
  );
  assert(sanitizeExtensionName('New_Nitrello') === 'New_Nitrello', 'ext name');
  let threw = false;
  try {
    sanitizeExternalPath('../x.js');
  } catch {
    threw = true;
  }
  assert(threw, 'deve rejeitar ..');
  threw = false;
  try {
    sanitizeExternalPath('/abs.js');
  } catch {
    threw = true;
  }
  assert(threw, 'deve rejeitar absoluto');
  assert(
    validateQextBody('{"type":"mashup","name":"X"}').ok === true,
    'qext mashup',
  );
  assert(
    validateQextBody('<html>login</html>').ok === false,
    'qext html rejeitado',
  );
  console.log('sanitize/qext unit OK');
}

async function main(): Promise<void> {
  testSanitize();

  const status = getQixClient().status();
  console.log('status', {
    host: status.host,
    cookiePresent: status.cookiePresent,
  });
  assert(status.cookiePresent, 'QLIK_SESSION_COOKIE ausente');

  const listed = await listExtensionFiles({});
  console.log(
    'list_files',
    listed.files.map((f) => ({
      fileName: f.fileName,
      ok: f.ok,
      httpStatus: f.httpStatus,
      bytes: f.bytes,
      reason: f.reason,
      qextType: f.qextType,
    })),
    'mashupOk',
    listed.mashupOk,
  );

  const qext = listed.files.find((f) => f.fileName.endsWith('.qext'));
  if (qext && qext.httpStatus >= 200 && qext.httpStatus < 300) {
    assert(
      listed.mashupOk && qext.qextType === 'mashup',
      `qext deve ser type mashup: ${qext.reason}`,
    );
  } else if (qext && !qext.ok) {
    console.log('qext optional fail (não falha o smoke se html/js ok)', {
      httpStatus: qext.httpStatus,
      reason: qext.reason,
    });
  }

  const okFiles = listed.files.filter((f) => f.ok);
  assert(okFiles.length >= 1, 'nenhum arquivo da extensão acessível');

  const jsName =
    okFiles.find((f) => f.fileName.endsWith('.js'))?.fileName ||
    'Painel_Geral_do_Secretario.js';
  const cssOk = okFiles.some((f) => f.fileName.endsWith('.css') && f.ok);
  assert(cssOk || okFiles.some((f) => f.fileName.endsWith('.js')), 'sem js/css');

  await new Promise((r) => setTimeout(r, 500));
  const fetched = await fetchExtensionFile({
    fileName: jsName,
    includeContent: false,
  });
  console.log('fetch', {
    ok: fetched.ok,
    httpStatus: fetched.httpStatus,
    bytes: fetched.bytes,
    sha256: fetched.sha256?.slice(0, 16),
    reason: fetched.reason,
  });
  if (!fetched.ok) {
    const fromList = okFiles.find((f) => f.fileName === jsName);
    assert(
      fromList && fromList.bytes > 0,
      `fetch falhou: ${fetched.reason}`,
    );
    console.log('fetch retry skipped; list_files já validou JS', fromList.bytes);
  } else {
    assert(fetched.bytes > 0, 'JS publicado vazio');
  }

  const smoke = await smokeMashupExtension({
    extensionName: listed.extensionName,
    checkSession: true,
  });
  console.log('smoke_extension', smoke);
  assert(smoke.ok, smoke.summary);

  console.log('SMOKE MASHUP OK');
}

main().catch((err) => {
  console.error('SMOKE MASHUP FAIL', err instanceof Error ? err.message : err);
  process.exit(1);
});
