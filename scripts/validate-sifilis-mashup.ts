import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { chromium } from 'playwright';
import { normalizeSessionCookie } from '../src/config.ts';
import { warmCookieJar } from '../src/qix/cookieJar.ts';

const mcpRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(mcpRoot, '..');
loadEnv({ path: join(mcpRoot, '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const outDir = join(repoRoot, 'painéis', 'sífilis', 'mashup');

async function main() {
  const jar = await warmCookieJar(
    host,
    '',
    normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || ''),
  );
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
    });

  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1600, height: 900 },
    });
    await context.addCookies(cookies);
    const page = await context.newPage();
    const consoleLogs: string[] = [];
    page.on('console', (msg) => {
      const t = msg.type();
      const text = msg.text();
      if (t === 'error' || /Sifilis|cube ok|boot|Chart/i.test(text)) {
        consoleLogs.push(`[${t}] ${text}`);
      }
    });

    const url = `https://${host}/extensions/Painel_Sifilis/Painel_Sifilis.html?v=20261109html2`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForTimeout(22000);

    const info = await page.evaluate(
      new Function(`return (function () {
        var loading = document.querySelector('[data-role="loading"]');
        var kpis = Array.from(document.querySelectorAll('[data-panel="congenita"] .kpi-card'));
        var canvases = Array.from(document.querySelectorAll('[data-panel="congenita"] canvas'));
        var chips = document.querySelectorAll('.filter-chip').length;
        var qv = document.querySelectorAll('.qv-object, [data-object-id]').length;
        return {
          title: document.title,
          booted: !!window.__SIFILIS_BOOTED__,
          chartJs: typeof window.Chart === 'function',
          loadingHidden: !!(loading && loading.hasAttribute('hidden')),
          activeTab: (document.querySelector('.tab-panel.is-active') || {}).getAttribute
            ? document.querySelector('.tab-panel.is-active').getAttribute('data-panel')
            : null,
          kpiCount: kpis.length,
          kpiSample: kpis.slice(0, 3).map(function (k) {
            return (k.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
          }),
          canvasCount: canvases.length,
          filterChips: chips,
          leftoverQlikHosts: qv,
          sidebar: !!document.querySelector('[data-role="sidebar"]')
        };
      })()`) as () => Record<string, unknown>,
    );

    await page.screenshot({
      path: join(outDir, 'validate-html-congenita.png'),
      fullPage: true,
    });

    // Filtrar um distrito se houver chip
    const filtered = await page.evaluate(
      new Function(`return (async function () {
        var chips = Array.from(document.querySelectorAll('[data-filter-key="distrito"] .filter-chip'));
        if (!chips.length) return { clicked: false };
        var target = chips.find(function (c) {
          return /ITAPUÃ|CABULA|SUBÚRBIO/i.test(c.textContent || '');
        }) || chips[1] || chips[0];
        target.click();
        await new Promise(function (r) { setTimeout(r, 6000); });
        var kpis = Array.from(document.querySelectorAll('[data-panel="congenita"] .kpi-card__value'));
        return {
          clicked: true,
          value: (target.textContent || '').trim(),
          kpiAfter: kpis.map(function (k) { return (k.textContent || '').trim(); })
        };
      })()`) as () => Promise<Record<string, unknown>>,
    );

    await page.click('button[data-tab="gestacional"]');
    await page.waitForTimeout(10000);
    const gest = await page.evaluate(
      new Function(`return (function () {
        return {
          activeTab: document.querySelector('.tab-panel.is-active').getAttribute('data-panel'),
          kpiCount: document.querySelectorAll('[data-panel="gestacional"] .kpi-card').length,
          canvasCount: document.querySelectorAll('[data-panel="gestacional"] canvas').length
        };
      })()`) as () => Record<string, unknown>,
    );
    await page.screenshot({
      path: join(outDir, 'validate-html-gestacional.png'),
      fullPage: true,
    });

    console.log(
      JSON.stringify({ url, info, filtered, gest, consoleLogs: consoleLogs.slice(0, 50) }, null, 2),
    );

    const ok =
      info.booted === true &&
      info.chartJs === true &&
      Number(info.kpiCount) >= 4 &&
      Number(info.canvasCount) >= 4 &&
      Number(info.leftoverQlikHosts) === 0 &&
      info.sidebar === true;
    if (!ok) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
