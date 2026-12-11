/**
 * Empurra docs/_live/*.patched.{js,html} no Dev Hub e chama assets.save()
 * (mesmo uploadfile do Save). Captura respostas HTTP do upload.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

const mcpRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(mcpRoot, "..");
loadEnv({ path: join(mcpRoot, ".env") });

const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const jsPath = join(repoRoot, "docs", "_live", "Painel_Geral_do_Secretario.patched.js");
const htmlPath = join(
  repoRoot,
  "docs",
  "_live",
  "Painel_Geral_do_Secretario.patched.html",
);

async function main() {
  const js = readFileSync(jsPath, "utf8");
  const html = readFileSync(htmlPath, "utf8");

  const jar = await warmCookieJar(
    host,
    "",
    normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || ""),
  );
  const cookies = jar
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf("=");
      return {
        name: p.slice(0, i).trim(),
        value: p.slice(i + 1).trim(),
        domain: host,
        path: "/",
        secure: true,
        sameSite: "Lax" as const,
      };
    });

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(cookies);
    const page = await context.newPage();

    const uploads: Array<{
      url: string;
      status: number;
      bodySnippet: string;
      ok: boolean;
    }> = [];

    page.on("response", async (resp) => {
      const u = resp.url();
      if (!/\/uploadfile/i.test(u) && !/\/qrs\/extension\//i.test(u)) return;
      let bodySnippet = "";
      try {
        bodySnippet = (await resp.text()).slice(0, 400);
      } catch {
        bodySnippet = "(sem body)";
      }
      uploads.push({
        url: u.replace(/^https?:\/\/[^/]+/, ""),
        status: resp.status(),
        bodySnippet,
        ok: resp.ok(),
      });
    });

    await page.goto(editorUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await page.waitForTimeout(10000);
    if (/login|internal_forms/i.test(page.url())) {
      throw new Error("Sessão expirada — rode npm run login:capture");
    }

    const result = await page.evaluate(
      new Function(
        "payload",
        `return (async () => {
        const deadline = Date.now() + 60000;
        let sc = null;
        while (Date.now() < deadline) {
          const all = document.querySelectorAll(".ng-scope");
          for (let i = 0; i < all.length; i++) {
            const s = window.angular && window.angular.element(all[i]).scope();
            if (s && s.assets && s.editors && s.editors.mashupEditor_2) {
              sc = s;
              break;
            }
          }
          if (sc && sc.editors.mashupEditor_2.codeMirror && sc.editors.mashupEditor_1.codeMirror) break;
          await new Promise((r) => setTimeout(r, 400));
          sc = null;
        }
        if (!sc) return { ok: false, reason: "no-scope" };

        // isDirty DEVE permanecer function (Save do Dev Hub chama assets.isDirty())
        sc.assets.isDirty = function () {
          const f = this.files || {};
          return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
        };

        const jsCM = sc.editors.mashupEditor_2.codeMirror;
        const htmlCM = sc.editors.mashupEditor_1.codeMirror;
        jsCM.setValue(payload.js);
        htmlCM.setValue(payload.html);

        if (sc.assets.files["2"]) {
          sc.assets.files["2"].content = payload.js;
          sc.assets.files["2"].isDirty = true;
        }
        if (sc.assets.files["1"]) {
          sc.assets.files["1"].content = payload.html;
          sc.assets.files["1"].isDirty = true;
        }

        try {
          if (typeof sc.$apply === "function") sc.$apply();
          else if (sc.$root && typeof sc.$root.$apply === "function") sc.$root.$apply();
        } catch (_) {}

        await new Promise((r) => setTimeout(r, 500));

        const checks = {
          hasArboMedia: payload.js.indexOf("arboMedia") >= 0,
          hasReloadCube: payload.js.indexOf("reload-time") >= 0,
          cacheBust: (payload.html.match(/Painel_Geral_do_Secretario\\.js\\?v=[^"']+/) || [])[0] || null,
          dirty: Object.keys(sc.assets.files || {}).map((k) => ({
            k,
            isDirty: !!(sc.assets.files[k] && sc.assets.files[k].isDirty),
          })),
          isDirtyFn: typeof sc.assets.isDirty === "function" ? sc.assets.isDirty() : null,
        };

        let saveErr = null;
        let saved = null;
        try {
          if (typeof sc.assets.save === "function") {
            await sc.assets.save();
            saved = "assets.save";
          } else {
            const btn = Array.from(document.querySelectorAll("button")).find(
              (el) => /^Save$/i.test((el.textContent || "").trim()),
            );
            if (!btn) return { ok: false, reason: "no-save-btn", checks };
            btn.disabled = false;
            btn.removeAttribute("disabled");
            btn.classList.remove("disabled");
            btn.click();
            saved = "Save-click";
            await new Promise((r) => setTimeout(r, 8000));
          }
        } catch (e) {
          saveErr = String(e && e.message ? e.message : e);
          return { ok: false, reason: "save-failed", saveErr, checks };
        }

        return { ok: true, saved, checks, title: document.title };
      })()`,
      ) as (payload: { js: string; html: string }) => Promise<{
        ok: boolean;
        reason?: string;
        saved?: string;
        saveErr?: string;
        checks?: unknown;
        title?: string;
      }>,
      { js, html },
    );

    // aguarda respostas de upload
    await page.waitForTimeout(8000);

    const out = {
      ok: !!(result && result.ok) && uploads.every((u) => u.ok || u.status === 0),
      editor: result,
      uploads,
      summary:
        uploads.length === 0
          ? result?.ok
            ? "Save chamado; nenhuma resposta uploadfile capturada (pode ter reusado cache)"
            : `Save falhou: ${result?.reason || "?"} ${result?.saveErr || ""}`
          : uploads
              .map((u) => `${u.url} → HTTP ${u.status}${u.ok ? " OK" : " FAIL"}`)
              .join("; "),
    };

    // ok editorial + pelo menos um upload 2xx, ou save ok sem rede se já igual
    const hasGoodUpload = uploads.some((u) => u.status >= 200 && u.status < 300);
    const hasBadUpload = uploads.some((u) => u.status >= 400 || /attack_ID|WAF|blocked/i.test(u.bodySnippet));
    out.ok = !!(result && result.ok) && !hasBadUpload && (hasGoodUpload || uploads.length === 0);

    console.log(JSON.stringify(out, null, 2));
    if (!out.ok) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
