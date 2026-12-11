/**
 * Sessão Playwright com cookies Qlik (Chrome instalado via PW_CHANNEL).
 * Nunca loga cookie.
 */
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { getConfig, normalizeSessionCookie } from '../config.js';
import { warmCookieJar } from '../qix/cookieJar.js';

export type BrowserSession = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  host: string;
  prefix: string;
};

export function playwrightChannel(): 'chrome' | 'msedge' | undefined {
  const raw = (process.env.PW_CHANNEL || 'chrome').trim().toLowerCase();
  if (raw === 'chrome' || raw === 'msedge') return raw;
  if (raw === 'chromium' || raw === 'none' || raw === '') return undefined;
  return 'chrome';
}

export async function openQlikBrowserSession(opts?: {
  headless?: boolean;
  startPath?: string;
}): Promise<BrowserSession> {
  const cfg = getConfig();
  const host = cfg.host.trim();
  const prefix = cfg.prefix.replace(/^\/+|\/+$/g, '');
  const baseCookie = normalizeSessionCookie(cfg.cookie);
  if (!baseCookie) {
    throw new Error(
      'QLIK_SESSION_COOKIE ausente. Rode qlik_login_capture ou npm run login:capture',
    );
  }
  const jar = await warmCookieJar(host, prefix, baseCookie);
  const cookies = jar
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      return {
        name: p.slice(0, i).trim(),
        value: p.slice(i + 1).trim(),
        domain: host,
        path: '/',
        secure: true,
        sameSite: 'Lax' as const,
      };
    })
    .filter((c) => c.name && c.value);

  const channel = playwrightChannel();
  const browser = await chromium.launch({
    headless: opts?.headless !== false,
    channel,
    args: ['--disable-dev-shm-usage'],
  });

  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });
    await context.addCookies(cookies);
    const page = await context.newPage();
    const pathPrefix = prefix ? `/${prefix}` : '';
    const start =
      opts?.startPath ||
      `${pathPrefix}/dev-hub/mashup-editor/`;
    await page.goto(`https://${host}${start}`, {
      waitUntil: 'domcontentloaded',
      timeout: Math.max(cfg.timeoutMs, 120_000),
    });
    await page.waitForTimeout(2000);
    if (/login|internal_forms/i.test(page.url())) {
      await browser.close();
      throw new Error(
        'Sessão expirada no browser — rode qlik_login_capture / npm run login:capture',
      );
    }
    return { browser, context, page, host, prefix };
  } catch (err) {
    await browser.close().catch(() => undefined);
    throw err;
  }
}

export async function closeQlikBrowserSession(
  session: BrowserSession | null | undefined,
): Promise<void> {
  if (!session) return;
  try {
    await session.browser.close();
  } catch {
    /* ignore */
  }
}
