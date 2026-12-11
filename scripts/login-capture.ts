/**
 * Abre o bihomologa no Chrome (PW_CHANNEL=chrome).
 * Você faz login; o script captura X-Qlik-Session + qlik-csrf-token
 * e grava em mcp-qlik/.env — sem senha e sem imprimir segredos.
 *
 * Uso: npm run login:capture
 */
import { config as loadEnv } from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLoginCapture } from '../src/auth/loginCapture.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadEnv({ path: join(root, '.env') });

async function main(): Promise<void> {
  const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
  const timeoutMs = Number(process.env.QLIK_LOGIN_TIMEOUT_MS || 10 * 60 * 1000);

  console.log('');
  console.log('=== mcp-qlik login-capture ===');
  console.log(`Host: ${host}`);
  console.log('1) Vai abrir uma janela do Chrome no bihomologa.');
  console.log('2) Faça login normalmente (usuário/senha só na janela).');
  console.log('3) Quando cair no Hub/Sense, o script grava o .env e fecha.');
  console.log(`Timeout: ${Math.round(timeoutMs / 60000)} min`);
  console.log('Canal: PW_CHANNEL=' + (process.env.PW_CHANNEL || 'chrome'));
  console.log('');

  const result = await runLoginCapture({ timeoutMs, host });
  console.log('');
  console.log('Gravado em mcp-qlik/.env:');
  console.log(`  usuário:             ${result.user || '(desconhecido)'}`);
  console.log(`  QLIK_SESSION_COOKIE: ${result.cookieMasked}`);
  console.log(`  QLIK_CSRF_TOKEN:     ${result.csrfMasked}`);
  console.log(`  /qps/user:           ${result.qpsUserOk ? 'ok' : 'falhou'}`);
  console.log('');
  console.log(result.reason);
  console.log('');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
