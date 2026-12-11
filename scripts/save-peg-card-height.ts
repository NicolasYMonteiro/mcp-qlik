/**
 * Publica CSS (altura cards PEG) + HTML (cache bust) via Dev Hub assets.save().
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
const cssPath = join(repoRoot, "docs", "_live", "Painel_Geral_do_Secretario.css");
const htmlPath = join(
  repoRoot,
  "docs",
  "_live",
  "Painel_Geral_do_Secretario.patched.html",
);

const css = readFileSync(cssPath, "utf8");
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
const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
await ctx.addCookies(cookies);
const page = await ctx.newPage();

const uploads: Array<Record<string, unknown>> = [];
page.on("response", async (resp) => {
  if (!/uploadfile/i.test(resp.url())) return;
  const file = decodeURIComponent(
    (resp.url().match(/externalpath=([^&]+)/) || [])[1] || "?",
  );
  let body = "";
  try {
    body = (await resp.text()).slice(0, 300);
  } catch {
    /* */
  }
  uploads.push({
    file,
    status: resp.status(),
    ok: resp.ok(),
    attack: (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null,
    snippet: body.replace(/\s+/g, " ").slice(0, 180),
  });
});

await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(10000);
if (/login|internal_forms/i.test(page.url())) {
  await browser.close();
  throw new Error("Sessão expirada — rode npm run login:capture");
}

const result = await page.evaluate(async (payload) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sc: any = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && !sc) {
    for (const el of Array.from(document.querySelectorAll(".ng-scope"))) {
      // @ts-expect-error angular
      const s = window.angular && window.angular.element(el).scope();
      if (s?.editors?.mashupEditor_3?.codeMirror) {
        sc = s;
        break;
      }
    }
    if (!sc) await new Promise((r) => setTimeout(r, 500));
  }
  if (!sc) return { ok: false, reason: "no-scope" };

  sc.assets.isDirty = function () {
    const f = this.files || {};
    return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
  };

  sc.editors.mashupEditor_3.codeMirror.setValue(payload.css);
  sc.editors.mashupEditor_1.codeMirror.setValue(payload.html);
  if (sc.assets.files["3"]) {
    sc.assets.files["3"].content = payload.css;
    sc.assets.files["3"].isDirty = true;
  }
  if (sc.assets.files["1"]) {
    sc.assets.files["1"].content = payload.html;
    sc.assets.files["1"].isDirty = true;
  }
  try {
    sc.$applyAsync();
  } catch {
    /* */
  }

  await sc.assets.save();
  return {
    ok: true,
    cssLen: payload.css.length,
    htmlHasCache: payload.html.includes("20261106peg1"),
  };
}, { css, html });

await page.waitForTimeout(5000);
await browser.close();

console.log(JSON.stringify({ result, uploads }, null, 2));
if (!result?.ok || uploads.some((u) => u.ok === false)) {
  process.exitCode = 1;
}
