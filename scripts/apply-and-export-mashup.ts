/**
 * Aplica docs/_apply-arbo-media-max-reload.js no Dev Hub e exporta JS+HTML para docs/_live.
 * Não faz Save (upload fica a cargo de mashup:upload / qlik_mashup_save).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const patchPath = join(repoRoot, "docs", "_apply-arbo-media-max-reload.js");
const outDir = join(repoRoot, "docs", "_live");

async function main() {
  const patchSource = readFileSync(patchPath, "utf8");
  mkdirSync(outDir, { recursive: true });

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
    await page.goto(editorUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await page.waitForTimeout(10000);
    if (/login|internal_forms/i.test(page.url())) {
      throw new Error("Sessão expirada — rode npm run login:capture");
    }

    const result = await page.evaluate(
      // string evita __name do tsx
      new Function(
        "src",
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
          if (sc && sc.editors.mashupEditor_2.codeMirror) break;
          await new Promise((r) => setTimeout(r, 400));
          sc = null;
        }
        if (!sc) return { ok: false, reason: "no-scope" };
        if (typeof sc.assets.isDirty !== "function") {
          sc.assets.isDirty = function () {
            const f = this.files || {};
            return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
          };
        }
        const patchResult = eval(src);
        const js = sc.editors.mashupEditor_2.codeMirror.getValue();
        const html = sc.editors.mashupEditor_1.codeMirror.getValue();
        return {
          ok: !!(patchResult && patchResult.ok),
          patchResult,
          js,
          html,
          title: document.title,
        };
      })()`,
      ) as (src: string) => Promise<{
        ok: boolean;
        reason?: string;
        patchResult?: unknown;
        js?: string;
        html?: string;
        title?: string;
      }>,
      patchSource,
    );

    if (!result.js || !result.html) {
      console.log(JSON.stringify({ ok: false, result }, null, 2));
      process.exitCode = 1;
      return;
    }

    writeFileSync(join(outDir, "Painel_Geral_do_Secretario.patched.js"), result.js, "utf8");
    writeFileSync(join(outDir, "Painel_Geral_do_Secretario.patched.html"), result.html, "utf8");
    console.log(
      JSON.stringify(
        {
          ok: result.ok,
          patchResult: result.patchResult,
          jsLen: result.js.length,
          htmlLen: result.html.length,
          hasArboAggr: result.js.includes("arbo-aggr"),
          hasReloadCube: result.js.includes("reload-time"),
          cachebust: (result.html.match(/js\?v=[^"]+/) || [])[0] || null,
          outDir,
        },
        null,
        2,
      ),
    );
    if (!result.ok) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
