/**
 * Baixa o HTML publicado do mashup e aplica cache-bust arbo1.
 */
import { mkdirSync, writeFileSync } from "node:fs";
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
const bust = process.env.QLIK_CACHE_BUST || "20261105arbo1";
const outDir = join(repoRoot, "docs", "_live");
const url = `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=20261105yoy1`;

async function main() {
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
    const resp = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    let html = await page.content();
    // Prefer raw response if available
    try {
      const raw = await page.evaluate(async () => {
        const r = await fetch(
          "Painel_Geral_do_Secretario.html?v=20261105yoy1",
          { credentials: "include" },
        );
        return r.text();
      });
      if (raw && raw.includes("Painel_Geral")) html = raw;
    } catch {
      /* keep page.content */
    }

    html = html.replace(
      /Painel_Geral_do_Secretario\.js\?v=[^"']+/g,
      `Painel_Geral_do_Secretario.js?v=${bust}`,
    );
    html = html.replace(
      /Painel_Geral_do_Secretario\.css\?v=[^"']+/g,
      `Painel_Geral_do_Secretario.css?v=${bust}`,
    );

    const out = join(outDir, "Painel_Geral_do_Secretario.patched.html");
    writeFileSync(out, html, "utf8");
    console.log(
      JSON.stringify({
        navStatus: resp?.status() ?? null,
        out,
        len: html.length,
        jsRef: (html.match(/Painel_Geral_do_Secretario\.js\?v=[^"']+/) || [])[0] || null,
      }),
    );
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
