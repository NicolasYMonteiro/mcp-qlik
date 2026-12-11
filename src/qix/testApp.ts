/**
 * App de teste fixo para closed-loop (leitura + persistência).
 * Sem QMC / Section Access.
 */
export const DEFAULT_TEST_APP_ID = 'b9530b1b-8886-41b8-8603-d24b44524a40';

/** Título esperado em homologa (informativo). */
export const DEFAULT_TEST_APP_TITLE_HINT = '#Aplicação de Testes';

/**
 * Resolve o GUID do app gravável:
 * QLIK_TEST_APP_ID → QLIK_SMOKE_WRITE_APP_ID → default sandbox.
 */
export function getTestAppId(): string {
  const fromTest = (process.env.QLIK_TEST_APP_ID || '').trim();
  if (fromTest) return fromTest;
  const fromSmoke = (process.env.QLIK_SMOKE_WRITE_APP_ID || '').trim();
  if (fromSmoke) return fromSmoke;
  return DEFAULT_TEST_APP_ID;
}

export function testAppCandidates(): string[] {
  const primary = getTestAppId();
  const out = [primary];
  if (primary !== DEFAULT_TEST_APP_ID) out.push(DEFAULT_TEST_APP_ID);
  return out;
}
