/**
 * Login assistido: abre Chrome (PW_CHANNEL), captura cookie+CSRF, grava .env.
 * Confirma GET /qps/user. Nunca devolve cookie em claro (só máscara).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { envPath } from '../config.js';
import { playwrightChannel } from '../mashup/browserSession.js';
import { displayLocalPath } from '../mashup/localPaths.js';
import {
  startVirtualDisplay,
  usesVirtualDisplay,
  type VirtualDisplay,
} from './virtualDisplay.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const SESSION_COOKIE_NAMES = ['X-Qlik-Session', 'X-Qlik-Session-HTTP'];

export type LoginCaptureResult = {
  ok: boolean;
  host: string;
  user: string | null;
  cookiePresent: boolean;
  csrfPresent: boolean;
  cookieMasked: string;
  csrfMasked: string;
  qpsUserOk: boolean;
  envPath: string;
  reason: string;
};

function upsertEnv(file: string, updates: Record<string, string>): void {
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (!text.trim()) {
    text = readFileSync(join(root, '.env.example'), 'utf8');
  }
  for (const [key, value] of Object.entries(updates)) {
    const line = `${key}=${value}`;
    const re = new RegExp(`^${key}=.*$`, 'm');
    if (re.test(text)) {
      text = text.replace(re, line);
    } else {
      if (!text.endsWith('\n')) text += '\n';
      text += `${line}\n`;
    }
  }
  writeFileSync(file, text, 'utf8');
}

function mask(value: string, keep = 4): string {
  if (!value) return '(vazio)';
  if (value.length <= keep * 2) return `${value.slice(0, 2)}…`;
  return `${value.slice(0, keep)}…${value.slice(-keep)} (len=${value.length})`;
}

function isLoggedInUrl(url: string): boolean {
  if (/internal_forms_authentication|login/i.test(url)) return false;
  return /\/(hub|sense|extensions)\b/i.test(url);
}

async function waitForLogin(page: Page, timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const url = page.url();
    if (isLoggedInUrl(url)) {
      const cookies = await page.context().cookies();
      const hasSession = cookies.some(
        (c) =>
          SESSION_COOKIE_NAMES.includes(c.name) ||
          /^X-Qlik-Session/i.test(c.name),
      );
      if (hasSession) return;
    }
    await page.waitForTimeout(1000);
  }
  throw new Error(
    `Timeout de ${Math.round(timeoutMs / 1000)}s sem login. Feche e rode de novo.`,
  );
}

async function captureCsrf(page: Page, prefix: string): Promise<string> {
  const path = `${prefix ? `/${prefix}` : ''}/qps/csrftoken`;
  const token = await page.evaluate(async (csrfPath) => {
    const res = await fetch(csrfPath, {
      credentials: 'include',
      headers: { Accept: '*/*' },
    });
    return (
      res.headers.get('qlik-csrf-token') ||
      res.headers.get('Qlik-Csrf-Token') ||
      ''
    );
  }, path);

  if (token) return token;

  const fromPerf = await page.evaluate(() => {
    const entries = performance.getEntriesByType('resource') as Array<{
      name: string;
    }>;
    for (const e of entries) {
      const m = e.name.match(/[?&]qlik-csrf-token=([^&]+)/i);
      if (m?.[1]) return decodeURIComponent(m[1]);
    }
    return '';
  });
  return fromPerf || '';
}

async function captureCsrfViaWs(
  context: BrowserContext,
  page: Page,
  host: string,
  prefix: string,
): Promise<string> {
  let found = '';
  const onWs = (ws: { url: () => string }) => {
    const m = ws.url().match(/[?&]qlik-csrf-token=([^&]+)/i);
    if (m?.[1] && !found) found = decodeURIComponent(m[1]);
  };
  page.on('websocket', onWs);
  try {
    await page.goto(`https://${host}${prefix ? `/${prefix}` : ''}/sense/`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    const deadline = Date.now() + 20000;
    while (!found && Date.now() < deadline) {
      await page.waitForTimeout(500);
    }
  } finally {
    page.off('websocket', onWs);
  }
  void context;
  return found;
}

async function readUser(page: Page): Promise<string | null> {
  try {
    return await page.evaluate(async () => {
      const res = await fetch('/qps/user', { credentials: 'include' });
      if (!res.ok) return null;
      const j = (await res.json()) as { userId?: string; userName?: string };
      return j.userId || j.userName || null;
    });
  } catch {
    return null;
  }
}

export async function runLoginCapture(opts?: {
  timeoutMs?: number;
  host?: string;
  prefix?: string;
}): Promise<LoginCaptureResult> {
  const host = (
    opts?.host ||
    process.env.QLIK_HOST ||
    'bihomologa.salvador.ba.gov.br'
  ).trim();
  const prefix = (opts?.prefix ?? process.env.QLIK_PREFIX ?? '')
    .replace(/^\/+|\/+$/g, '');
  const timeoutMs =
    opts?.timeoutMs ??
    Number(process.env.QLIK_LOGIN_TIMEOUT_MS || 10 * 60 * 1000);
  const startUrl = `https://${host}${prefix ? `/${prefix}` : ''}/hub`;
  const channel = playwrightChannel();

  const screen: VirtualDisplay | null = usesVirtualDisplay()
    ? await startVirtualDisplay()
    : null;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

  try {
    browser = await chromium.launch({
      headless: false,
      channel,
      args: screen
        ? ['--disable-dev-shm-usage', '--window-position=0,0']
        : ['--disable-dev-shm-usage'],
      ...(screen ? { env: { ...process.env, DISPLAY: screen.display } } : {}),
    });

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 840 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });

    const page = await context.newPage();

    await page.goto(startUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 90000,
    });
    await waitForLogin(page, timeoutMs);

    const cookies = await context.cookies(`https://${host}`);
    const session =
      cookies.find((c) => SESSION_COOKIE_NAMES.includes(c.name)) ||
      cookies.find((c) => /^X-Qlik-Session/i.test(c.name));
    if (!session?.value) {
      throw new Error('Cookie X-Qlik-Session não encontrado após o login.');
    }

    const sessionCookieValue = session.value;

    let csrf = await captureCsrf(page, prefix);
    if (!csrf) {
      csrf = await captureCsrfViaWs(context, page, host, prefix);
    }
    if (!csrf) {
      throw new Error(
        'Não foi possível obter qlik-csrf-token. Abra um app no Sense na janela e rode de novo.',
      );
    }

    const user = await readUser(page);
    const qpsUserOk = !!user;

    upsertEnv(envPath, {
      QLIK_HOST: host,
      QLIK_PREFIX: prefix,
      QLIK_SESSION_COOKIE: sessionCookieValue,
      QLIK_CSRF_TOKEN: csrf,
    });

    // Atualiza process.env para a sessão atual do MCP
    process.env.QLIK_HOST = host;
    process.env.QLIK_PREFIX = prefix;
    process.env.QLIK_SESSION_COOKIE = sessionCookieValue;
    process.env.QLIK_CSRF_TOKEN = csrf;

    return {
      ok: true,
      host,
      user,
      cookiePresent: true,
      csrfPresent: true,
      cookieMasked: mask(sessionCookieValue),
      csrfMasked: mask(csrf),
      qpsUserOk,
      envPath: displayLocalPath(envPath),
      reason: qpsUserOk
        ? 'login capturado; /qps/user ok'
        : 'login capturado mas /qps/user sem userId',
    };
  } finally {
    try {
      await browser?.close();
    } finally {
      await screen?.stop();
    }
  }
}
