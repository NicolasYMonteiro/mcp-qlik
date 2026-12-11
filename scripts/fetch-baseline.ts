import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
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
const resp = await page.goto(
  `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.js?v=${Date.now()}`,
  { timeout: 60000 },
);
const text = await resp!.text();
writeFileSync(
  join("..", "docs", "_live", "_published-baseline.js"),
  text,
  "utf8",
);
console.log(JSON.stringify({ status: resp!.status(), len: text.length }));
await browser.close();
