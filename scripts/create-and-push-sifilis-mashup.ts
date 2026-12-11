/**
 * Cria Painel_Sifilis pelo diálogo do Dev Hub e publica os arquivos locais.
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

  const browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
  });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(cookies);
    const page = await context.newPage();

    const uploads: Array<{ url: string; status: number; ok: boolean; body: string }> =
      [];
    page.on('response', async (resp) => {
      const u = resp.url();
      if (!/\/uploadfile|\/qrs\/extension\/upload/i.test(u)) return;
      let body = '';
      try {
        body = (await resp.text()).slice(0, 400);
      } catch {
        body = '';
      }
      uploads.push({
        url: u.replace(/^https?:\/\/[^/]+/, ''),
        status: resp.status(),
        ok: resp.ok(),
        body,
      });
    });

    const exists = async () =>
      page.evaluate(
        new Function(
          'extName',
          `return (async () => {
            try {
              const r = await fetch('/extensions/' + extName + '/' + extName + '.html?_=' + Date.now(), {
                credentials: 'include', cache: 'no-store'
              });
              return r.status;
            } catch (e) { return 0; }
          })()`,
        ) as (extName: string) => Promise<number>,
        EXT,
      );

    await page.goto(`https://${host}/dev-hub/mashup-editor/`, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });
    await page.waitForTimeout(5000);
    if (/login|internal_forms/i.test(page.url())) {
      throw new Error('Sessão expirada — rode npm run login:capture');
    }

    let status = await exists();
    console.log('probeBefore', status);

    if (status !== 200) {
      // Abre diálogo Create new mashup
      const createBtn = page.getByText('Create new mashup', { exact: true });
      if (await createBtn.count()) {
        await createBtn.first().click();
      } else {
        // Menu superior "Create new project"
        const top = page.getByText(/Create new project/i);
        if (await top.count()) await top.first().click();
        await page.waitForTimeout(800);
        const item = page.getByText('Create new mashup', { exact: true });
        await item.first().click();
      }
      await page.waitForTimeout(1500);

      // Nome
      const nameInput = page
        .locator(
          'input[ng-model*="name"], input[placeholder*="Name" i], .lui-dialog input[type="text"], dialog input[type="text"]',
        )
        .first();
      await nameInput.waitFor({ state: 'visible', timeout: 15000 });
      await nameInput.fill('');
      await nameInput.fill(EXT);

      // Template (select)
      const templateSelect = page.locator(
        'select[ng-model*="template"], select:has(option[value="basic-mashup-template"])',
      ).first();
      if (await templateSelect.count()) {
        await templateSelect.selectOption({ value: 'basic-mashup-template' });
      }

      await page.waitForTimeout(500);
      const createEdit = page.locator(
        'button:has-text("Create & edit"), button:has-text("Create & Edit"), .lui-button:has-text("Create")',
      );
      await createEdit.last().click();

      // Aguarda upload de criação
      await page.waitForTimeout(12000);
      console.log(
        'createUploads',
        uploads.map((u) => ({ status: u.status, ok: u.ok, url: u.url })),
      );

      // Se o hash não mudou, força navegação
      if (!page.url().includes(EXT)) {
        await page.goto(`https://${host}/dev-hub/mashup-editor/#qext{${EXT}}`, {
          waitUntil: 'domcontentloaded',
          timeout: 120000,
        });
        await page.waitForTimeout(8000);
      } else {
        await page.waitForTimeout(3000);
      }
    } else {
      await page.goto(`https://${host}/dev-hub/mashup-editor/#qext{${EXT}}`, {
        waitUntil: 'domcontentloaded',
        timeout: 120000,
      });
      await page.waitForTimeout(8000);
    }

    console.log('editorUrl', page.url());

    const result = await page.evaluate(
      new Function(
        'payload',
        `return (async () => {
          const deadline = Date.now() + 60000;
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

          if (byExt.html || keys.indexOf('1') >= 0)
            setFile(byExt.html || '1', payload.html, htmlCM);
          if (byExt.js || keys.indexOf('2') >= 0)
            setFile(byExt.js || '2', payload.js, jsCM);
          if (byExt.css || keys.indexOf('3') >= 0)
            setFile(byExt.css || '3', payload.css, cssCM);
          if (byExt.qext || keys.indexOf('0') >= 0)
            setFile(byExt.qext || '0', payload.qext, null);

          try {
            if (typeof sc.$apply === 'function') sc.$apply();
          } catch (e) {}

          await new Promise(function (r) { setTimeout(r, 500); });

          let saved = null;
          let saveErr = null;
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
            saveErr = String(e && e.message ? e.message : e);
            return { ok: false, reason: 'save-failed', saveErr: saveErr, keys: keys, byExt: byExt };
          }

          return {
            ok: true,
            saved: saved,
            keys: keys,
            byExt: byExt,
            dirtyAfter: typeof sc.assets.isDirty === 'function' ? sc.assets.isDirty() : null
          };
        })()`,
      ) as (payload: typeof files) => Promise<Record<string, unknown>>,
      files,
    );

    console.log('saveResult', JSON.stringify(result, null, 2));
    await page.waitForTimeout(8000);
    console.log(
      'uploads',
      JSON.stringify(
        uploads.map((u) => ({
          url: u.url,
          status: u.status,
          ok: u.ok,
          body: u.body.slice(0, 160),
        })),
        null,
        2,
      ),
    );

    status = await exists();
    console.log('probeAfter', status);
    if (status !== 200) process.exit(2);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
