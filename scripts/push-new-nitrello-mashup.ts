/**
 * Publica New_Nitrello (dist-mashup) via Dev Hub Save + fetch no browser para chunks extras.
 * Node https.uploadfile costuma dar socket hang up neste ambiente; o browser autentica melhor.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { chromium } from 'playwright';
import { normalizeSessionCookie } from '../src/config.ts';
import { warmCookieJar } from '../src/qix/cookieJar.ts';

const mcpRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const nitrelloRoot = 'C:\\Users\\nicolasmonteiro\\Projetos\\New-Nitrello';
loadEnv({ path: join(mcpRoot, '.env') });

const host = (process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br').trim();
const EXT = 'New_Nitrello';
const dist = join(nitrelloRoot, 'dist-mashup');

const core = {
  qext: readFileSync(join(dist, `${EXT}.qext`), 'utf8'),
  html: readFileSync(join(dist, `${EXT}.html`), 'utf8'),
  js: readFileSync(join(dist, `${EXT}.js`), 'utf8'),
  css: existsSync(join(dist, `${EXT}.css`))
    ? readFileSync(join(dist, `${EXT}.css`), 'utf8')
    : '',
};

/** Todos os .js via fetch no browser — Save do editor devolve 500 no entry ~200KB. */
const allJs = readdirSync(dist)
  .filter((f) => f.endsWith('.js'))
  .map((fileName) => ({
    fileName,
    contentBase64: readFileSync(join(dist, fileName)).toString('base64'),
  }));

async function main() {
  const jar = await warmCookieJar(
    host,
    '',
    normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || '')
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
    await page.waitForTimeout(6000);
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
              if (s && s.assets && s.editors) { sc = s; break; }
            }
            if (sc && sc.editors.mashupEditor_1) break;
            await new Promise(function (r) { setTimeout(r, 400); });
            sc = null;
          }
          if (!sc) {
            return { ok: false, reason: 'no-scope', href: location.href,
              bodyHint: (document.body.innerText || '').slice(0, 500) };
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

          // HTML/CSS/qext no editor; JS só via fetch (abaixo) — evita HTTP 500 no Save.
          setFile(byExt.html || '1', payload.html, htmlCM);
          if (payload.css) setFile(byExt.css || '3', payload.css, cssCM);
          setFile(byExt.qext || '0', payload.qext, null);
          void jsCM;

          try { if (typeof sc.$apply === 'function') sc.$apply(); } catch (e) {}
          await new Promise(function (r) { setTimeout(r, 500); });

          const btn = Array.from(document.querySelectorAll('button')).find(function (el) {
            return /^Save$/i.test((el.textContent || '').trim());
          });
          if (!btn) return { ok: false, reason: 'no-save', keys: keys, byExt: byExt };
          btn.disabled = false;
          btn.removeAttribute('disabled');
          btn.click();
          await new Promise(function (r) { setTimeout(r, 12000); });
          return { ok: true, reason: 'Save-click', keys: keys, byExt: byExt };
        })()`
      ) as (payload: typeof core) => Promise<Record<string, unknown>>,
      core
    );

    // Chunks extras via fetch no browser (mesmo caminho do Dev Hub Save)
    const chunkResults = await page.evaluate(
      new Function(
        'payload',
        `return (async () => {
          const ext = payload.ext;
          const files = payload.files;
          function xrf() {
            const a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
            let s = '';
            for (let i = 0; i < 16; i++) s += a[Math.floor(Math.random() * a.length)];
            return s;
          }
          const out = [];
          for (const f of files) {
            const key = xrf();
            const bin = Uint8Array.from(atob(f.contentBase64), function (c) { return c.charCodeAt(0); });
            const url = '/qrs/extension/' + encodeURIComponent(ext) +
              '/uploadfile?externalpath=' + encodeURIComponent(f.fileName) +
              '&overwrite=true&xrfkey=' + key;
            try {
              const res = await fetch(url, {
                method: 'POST',
                credentials: 'include',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-Qlik-Xrfkey': key,
                  Accept: '*/*',
                },
                body: bin,
              });
              out.push({ fileName: f.fileName, status: res.status, ok: res.ok });
            } catch (e) {
              out.push({ fileName: f.fileName, status: 0, ok: false, err: String(e && e.message ? e.message : e) });
            }
          }
          return out;
        })()`
      ) as (payload: {
        ext: string;
        files: typeof extraJs;
      }) => Promise<Array<{ fileName: string; status: number; ok: boolean; err?: string }>>,
      { ext: EXT, files: allJs }
    );

    console.log(JSON.stringify({ result, chunkResults, uploads }, null, 2));
    const coreOk = !!(result && (result as { ok?: boolean }).ok);
    const chunksOk = chunkResults.every((c) => c.ok);
    if (!coreOk || !chunksOk) process.exit(1);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
