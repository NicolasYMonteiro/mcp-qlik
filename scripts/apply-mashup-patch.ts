/**
 * Abre o mashup-editor com a sessão do .env, aplica um patch de docs/_apply-*.js e Save.
 * Uso: npx tsx scripts/apply-mashup-patch.ts ../docs/_apply-arbo-media-max-reload.js
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadEnv({ path: join(root, ".env") });

const patchArg = process.argv[2];
if (!patchArg) {
  console.error("Informe o caminho do patch, ex.: ../docs/_apply-arbo-media-max-reload.js");
  process.exit(1);
}
const patchPath = resolve(process.cwd(), patchArg);
const patchSource = readFileSync(patchPath, "utf8");

const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;

async function main() {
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
    await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
    await page.waitForTimeout(8000);

    if (/internal_forms_authentication|login/i.test(page.url())) {
      throw new Error("Sessão expirada no Dev Hub — rode npm run login:capture");
    }

    const result = await page.evaluate(async (src) => {
      // espera Angular + CodeMirror
      const deadline = Date.now() + 60000;
      let sc: {
        assets?: { files?: Record<string, { isDirty?: boolean; content?: string }>; save?: () => Promise<unknown> };
        editors?: Record<string, { codeMirror?: { getValue: () => string; setValue: (v: string) => void } }>;
      } | null = null;
      while (Date.now() < deadline) {
        const all = document.querySelectorAll(".ng-scope");
        for (let i = 0; i < all.length; i++) {
          // @ts-expect-error angular global
          const s = window.angular && window.angular.element(all[i]).scope();
          if (s && s.assets && s.editors) {
            sc = s;
            break;
          }
        }
        if (sc && sc.editors && sc.editors.mashupEditor_2 && sc.editors.mashupEditor_2.codeMirror) break;
        await new Promise((r) => setTimeout(r, 500));
        sc = null;
      }
      if (!sc) return { ok: false, reason: "scope-timeout", url: location.href, title: document.title };

      // eslint-disable-next-line no-eval
      const patchResult = eval(src);
      if (!patchResult || !patchResult.ok) {
        return { ok: false, reason: "patch-failed", patchResult, title: document.title };
      }

      try {
        if (sc.assets && typeof sc.assets.save === "function") {
          await sc.assets.save();
          return { ok: true, saved: "assets.save", patchResult, title: document.title };
        }
      } catch (e) {
        return {
          ok: false,
          reason: "save-failed",
          message: String(e && (e as Error).message ? (e as Error).message : e),
          patchResult,
        };
      }
      return { ok: true, saved: "dirty-only", patchResult, title: document.title };
    }, patchSource);

    console.log(JSON.stringify(result, null, 2));
    if (!result || !(result as { ok?: boolean }).ok) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
