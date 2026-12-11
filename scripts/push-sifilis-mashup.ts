/**
 * Abre Painel_Sifilis no Dev Hub (Open project) e publica html/js/css/qext.
 */
import { readFileSync } from 'node:fs';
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
const EXT = 'Painel_Sifilis';
const mashupDir = join(repoRoot, 'painéis', 'sífilis', 'mashup');

const files = {
  qext: readFileSync(join(mashupDir, `${EXT}.qext`), 'utf8'),
  html: readFileSync(join(mashupDir, `${EXT}.html`), 'utf8'),
  js: readFileSync(join(mashupDir, `${EXT}.js`), 'utf8'),
  css: readFileSync(join(mashupDir, `${EXT}.css`), 'utf8'),
};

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
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(cookies);
    const page = await context.newPage();

    const uploads: Array<{ url: string; status: number; ok: boolean }> = [];
    page.on('response', async (resp) => {
      const u = resp.url();
      if (!/\/uploadfile/i.test(u)) return;
      uploads.push({
        url: u.replace(/^https?:\/\/[^/]+/, ''),
        status: resp.status(),
        ok: resp.ok(),
      });
    });

    await page.goto(`https://${host}/dev-hub/mashup-editor/`, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });
    await page.waitForTimeout(4000);
    if (/login|internal_forms/i.test(page.url())) {
      throw new Error('Sessão expirada — rode npm run login:capture');
    }

    // Tenta hash direto
    await page.goto(`https://${host}/dev-hub/mashup-editor/#qext{${EXT}}`, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });
    await page.waitForTimeout(6000);

    let hasScope = await page.evaluate(
      new Function(`return (function () {
        var all = document.querySelectorAll('.ng-scope');
        for (var i = 0; i < all.length; i++) {
          var s = window.angular && window.angular.element(all[i]).scope();
          if (s && s.assets && s.editors && s.editors.mashupEditor_1) return true;
        }
        return false;
      })()`) as () => boolean,
    );

    if (!hasScope) {
      // Open project → selecionar Painel_Sifilis
      const openBtn = page.getByText(/Open project/i).first();
      if (await openBtn.count()) {
        await openBtn.click();
        await page.waitForTimeout(1500);
      }
      // lista de mashups
      const item = page.locator(`text=${EXT}`).first();
      if (await item.count()) {
        await item.click();
        await page.waitForTimeout(2000);
      }
      // Confirm open if needed
      const openConfirm = page.locator(
        'button:has-text("Open"), .lui-button:has-text("Open")',
      );
      if (await openConfirm.count()) {
        await openConfirm.last().click();
      }
      await page.waitForTimeout(8000);
      hasScope = await page.evaluate(
        new Function(`return (function () {
          var all = document.querySelectorAll('.ng-scope');
          for (var i = 0; i < all.length; i++) {
            var s = window.angular && window.angular.element(all[i]).scope();
            if (s && s.assets && s.editors && s.editors.mashupEditor_1) return true;
          }
          return false;
        })()`) as () => boolean,
      );
    }

    console.log('hasScope', hasScope, 'url', page.url());
    if (!hasScope) {
      // fallback: navegar de novo com hash
      await page.goto(`https://${host}/dev-hub/mashup-editor/#qext{${EXT}}`, {
        waitUntil: 'networkidle',
        timeout: 120000,
      });
      await page.waitForTimeout(12000);
    }

    const result = await page.evaluate(
      new Function(
        'payload',
        `return (async () => {
          const deadline = Date.now() + 90000;
          let sc = null;
          while (Date.now() < deadline) {
            const all = document.querySelectorAll('.ng-scope');
            for (let i = 0; i < all.length; i++) {
              const s = window.angular && window.angular.element(all[i]).scope();
              if (s && s.assets && s.editors) {
                sc = s;
                break;
              }
            }
            if (sc && sc.editors.mashupEditor_1 && sc.editors.mashupEditor_2) break;
            await new Promise(function (r) { setTimeout(r, 400); });
            sc = null;
          }
          if (!sc) {
            return {
              ok: false,
              reason: 'no-scope',
              href: location.href,
              bodyHint: (document.body.innerText || '').slice(0, 400)
            };
          }

          sc.assets.isDirty = function () {
            const f = this.files || {};
            return Object.keys(f).some(function (k) {
              return !!(f[k] && f[k].isDirty);
            });
          };

          function setFile(idx, content, cm) {
            if (cm && cm.setValue) cm.setValue(content);
            if (sc.assets.files[idx]) {
              sc.assets.files[idx].content = content;
              sc.assets.files[idx].isDirty = true;
            }
          }

          const fileMap = sc.assets.files || {};
          const keys = Object.keys(fileMap);
          const byExt = {};
          keys.forEach(function (k) {
            const name = (fileMap[k].name || fileMap[k].fileName || '').toLowerCase();
            if (name.endsWith('.qext')) byExt.qext = k;
            else if (name.endsWith('.html')) byExt.html = k;
            else if (name.endsWith('.js')) byExt.js = k;
            else if (name.endsWith('.css')) byExt.css = k;
          });

          const editors = sc.editors || {};
          const htmlCM = editors.mashupEditor_1 && editors.mashupEditor_1.codeMirror;
          const jsCM = editors.mashupEditor_2 && editors.mashupEditor_2.codeMirror;
          const cssCM = editors.mashupEditor_3 && editors.mashupEditor_3.codeMirror;

          setFile(byExt.html || '1', payload.html, htmlCM);
          setFile(byExt.js || '2', payload.js, jsCM);
          setFile(byExt.css || '3', payload.css, cssCM);
          setFile(byExt.qext || '0', payload.qext, null);

          try {
            if (typeof sc.$apply === 'function') sc.$apply();
          } catch (e) {}

          await new Promise(function (r) { setTimeout(r, 500); });

          let saved = null;
          try {
            if (typeof sc.assets.save === 'function') {
              await sc.assets.save();
              saved = 'assets.save';
            } else {
              const btn = Array.from(document.querySelectorAll('button')).find(function (el) {
                return /^Save$/i.test((el.textContent || '').trim());
              });
              if (!btn) return { ok: false, reason: 'no-save', keys: keys, byExt: byExt };
              btn.disabled = false;
              btn.removeAttribute('disabled');
              btn.click();
              saved = 'Save-click';
              await new Promise(function (r) { setTimeout(r, 8000); });
            }
          } catch (e) {
            return {
              ok: false,
              reason: 'save-failed',
              saveErr: String(e && e.message ? e.message : e)
            };
          }

          return {
            ok: true,
            saved: saved,
            keys: keys,
            byExt: byExt,
            htmlHasChartJs: payload.html.indexOf('chart.js') >= 0,
            jsHasDataService: payload.js.indexOf('DataService') >= 0,
            dirtyAfter: typeof sc.assets.isDirty === 'function' ? sc.assets.isDirty() : null
          };
        })()`,
      ) as (payload: typeof files) => Promise<Record<string, unknown>>,
      files,
    );

    await page.waitForTimeout(8000);
    console.log('saveResult', JSON.stringify(result, null, 2));
    console.log('uploads', JSON.stringify(uploads, null, 2));

    const probe = await page.evaluate(
      new Function(
        'extName',
        `return (async () => {
          const r = await fetch('/extensions/' + extName + '/' + extName + '.js?_=' + Date.now(), {
            credentials: 'include', cache: 'no-store'
          });
          const text = await r.text();
          return {
            status: r.status,
            hasDataService: text.indexOf('DataService') >= 0,
            hasChartViews: text.indexOf('ChartViews') >= 0,
            bytes: text.length
          };
        })()`,
      ) as (extName: string) => Promise<Record<string, unknown>>,
      EXT,
    );
    console.log('probeJs', probe);

    if (!result.ok || !probe.hasDataService) process.exit(2);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
