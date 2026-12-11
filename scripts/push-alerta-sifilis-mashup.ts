/**
 * Abre MashUp_Alerta_Sifilis no Dev Hub e publica html/js/css/qext locais.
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
const EXT = 'MashUp_Alerta_Sifilis';
const mashupDir = join(repoRoot, 'painéis', 'sífilis', 'mashup-alerta');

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
    page.on('response', (resp) => {
      const u = resp.url();
      if (!/\/uploadfile/i.test(u)) return;
      uploads.push({
        url: u.replace(/^https?:\/\/[^/]+/, ''),
        status: resp.status(),
        ok: resp.ok(),
      });
    });

    await page.goto(`https://${host}/dev-hub/mashup-editor/#qext{${EXT}}`, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });
    await page.waitForTimeout(8000);
    if (/login|internal_forms/i.test(page.url())) {
      throw new Error('Sessão expirada — rode npm run login:capture');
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
            return { ok: false, reason: 'no-scope', href: location.href };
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

          try { if (typeof sc.$apply === 'function') sc.$apply(); } catch (e) {}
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
            return { ok: false, reason: 'save-failed', saveErr: String(e && e.message ? e.message : e) };
          }

          return {
            ok: true,
            saved: saved,
            keys: keys,
            byExt: byExt,
            jsHasApp: payload.js.indexOf('e5d3f7aa') >= 0,
            dirtyAfter: typeof sc.assets.isDirty === 'function' ? sc.assets.isDirty() : null
          };
        })()`,
      ) as (payload: typeof files) => Promise<Record<string, unknown>>,
      files,
    );

    await page.waitForTimeout(5000);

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
            hasApp: text.indexOf('e5d3f7aa') >= 0,
            hasTable: text.indexOf('ba8a6aad') >= 0,
            bytes: text.length
          };
        })()`,
      ) as (extName: string) => Promise<Record<string, unknown>>,
      EXT,
    );

    console.log(JSON.stringify({ result, uploads, probe }, null, 2));
    if (!result.ok || !probe.hasApp) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
