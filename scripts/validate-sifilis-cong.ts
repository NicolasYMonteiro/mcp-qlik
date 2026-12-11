/**
 * Valida Congênita fiel: tipos, KPI click, dim, tempo, accordion filtros.
 */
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
    const logs: string[] = [];
    page.on('console', (msg) => {
      const t = msg.text();
      if (/Sifilis|cube ok|boot|error/i.test(t) || msg.type() === 'error') {
        logs.push(`[${msg.type()}] ${t}`);
      }
    });

    const url = `https://${host}/extensions/Painel_Sifilis/Painel_Sifilis.html?v=20261110cong1`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForTimeout(22000);

    const base = await page.evaluate(
      new Function(`return (function () {
        var openBlocks = document.querySelectorAll('.filter-block.is-open').length;
        var kpis = Array.from(document.querySelectorAll('[data-role="kpi-congenita"] .kpi-card'));
        var active = document.querySelector('.kpi-card--active');
        var charts = {
          bar: !!document.querySelector('[data-chart="cong-bar"]'),
          geo: !!document.querySelector('[data-chart="cong-geo"]'),
          line: !!document.querySelector('[data-chart="cong-line"]'),
          scatter: !!document.querySelector('[data-chart="cong-scatter"]')
        };
        var barTitle = (document.querySelector('[data-role="cong-bar-title"]') || {}).textContent || '';
        return {
          booted: !!window.__SIFILIS_BOOTED__,
          openFilterBlocks: openBlocks,
          kpiCount: kpis.length,
          activeMeasure: active && active.getAttribute('data-measure-id'),
          activeLabel: active && ((active.querySelector('.kpi-card__label') || {}).textContent || ''),
          activeValue: active && ((active.querySelector('.kpi-card__value') || {}).textContent || ''),
          barTitle: barTitle,
          charts: charts,
          dimChips: document.querySelectorAll('[data-role="cong-dim-toolbar"] .chip-btn').length,
          tempoChips: document.querySelectorAll('[data-role="cong-tempo-toolbar"] .chip-btn').length
        };
      })()`) as () => Record<string, unknown>,
    );

    await page.screenshot({
      path: join(outDir, 'validate-cong-base.png'),
      fullPage: true,
    });

    // Clique KPI Casos Congênita
    await page.click(
      '[data-role="kpi-congenita"] .kpi-card[data-measure-id="zJwgrNj"]',
    );
    await page.waitForTimeout(8000);
    const afterKpi = await page.evaluate(
      new Function(`return (function () {
        var active = document.querySelector('.kpi-card--active');
        return {
          activeMeasure: active && active.getAttribute('data-measure-id'),
          barTitle: (document.querySelector('[data-role="cong-bar-title"]') || {}).textContent || '',
          lineTitle: (document.querySelector('[data-role="cong-line-title"]') || {}).textContent || ''
        };
      })()`) as () => Record<string, unknown>,
    );

    // Dim Faixa Etária
    await page.click(
      '[data-role="cong-dim-toolbar"] .chip-btn[data-dim="Faixa Etária"]',
    );
    await page.waitForTimeout(6000);
    const afterDim = await page.evaluate(
      new Function(`return (function () {
        return {
          dimActive: (document.querySelector('[data-role="cong-dim-toolbar"] .chip-btn.is-active') || {}).getAttribute
            ? document.querySelector('[data-role="cong-dim-toolbar"] .chip-btn.is-active').getAttribute('data-dim')
            : null,
          barTitle: (document.querySelector('[data-role="cong-bar-title"]') || {}).textContent || ''
        };
      })()`) as () => Record<string, unknown>,
    );

    // Tempo Mês
    await page.click(
      '[data-role="cong-tempo-toolbar"] .chip-btn[data-tempo="Mês"]',
    );
    await page.waitForTimeout(7000);
    const afterTempo = await page.evaluate(
      new Function(`return (function () {
        return {
          tempoActive: (document.querySelector('[data-role="cong-tempo-toolbar"] .chip-btn.is-active') || {}).getAttribute
            ? document.querySelector('[data-role="cong-tempo-toolbar"] .chip-btn.is-active').getAttribute('data-tempo')
            : null,
          lineTitle: (document.querySelector('[data-role="cong-line-title"]') || {}).textContent || ''
        };
      })()`) as () => Record<string, unknown>,
    );

    // Abrir filtro distrito — deve ficar is-open e chips sem scroll interno
    const filterCheck = await page.evaluate(
      new Function(`return (async function () {
        var block = document.querySelector('[data-filter-key="distrito"]');
        if (!block) return { ok: false, reason: 'no-distrito-block' };
        var title = block.querySelector('.filter-block__title');
        title.click();
        await new Promise(function (r) { setTimeout(r, 300); });
        var values = block.querySelector('.filter-block__values');
        var style = window.getComputedStyle(values);
        var chips = block.querySelectorAll('.filter-chip').length;
        return {
          ok: true,
          isOpen: block.classList.contains('is-open'),
          display: style.display,
          maxHeight: style.maxHeight,
          overflowY: style.overflowY,
          chips: chips
        };
      })()`) as () => Promise<Record<string, unknown>>,
    );

    // Clicar distrito e ver KPI mudar
    const distritoChip = page.locator(
      '[data-filter-key="distrito"] .filter-chip',
    ).first();
    let afterFilter: Record<string, unknown> = { skipped: true };
    if (await distritoChip.count()) {
      const beforeVal = await page
        .locator('.kpi-card--active .kpi-card__value')
        .textContent();
      await distritoChip.click();
      await page.waitForTimeout(7000);
      const afterVal = await page
        .locator('.kpi-card--active .kpi-card__value')
        .textContent();
      afterFilter = {
        skipped: false,
        beforeVal: (beforeVal || '').trim(),
        afterVal: (afterVal || '').trim(),
        changed: (beforeVal || '').trim() !== (afterVal || '').trim(),
      };
    }

    await page.screenshot({
      path: join(outDir, 'validate-cong-interactions.png'),
      fullPage: true,
    });

    const report = {
      url,
      base,
      afterKpi,
      afterDim,
      afterTempo,
      filterCheck,
      afterFilter,
      logs: logs.slice(0, 60),
    };
    console.log(JSON.stringify(report, null, 2));

    const ok =
      base.booted === true &&
      Number(base.openFilterBlocks) === 0 &&
      Number(base.kpiCount) === 5 &&
      base.activeMeasure === 'uLeC' &&
      afterKpi.activeMeasure === 'zJwgrNj' &&
      /Casos de Sífilis Congênita/i.test(String(afterKpi.barTitle || '')) &&
      afterDim.dimActive === 'Faixa Etária' &&
      afterTempo.tempoActive === 'Mês' &&
      filterCheck.isOpen === true &&
      (filterCheck.maxHeight === 'none' || filterCheck.maxHeight === '');

    if (!ok) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
