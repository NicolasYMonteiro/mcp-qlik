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
await page.goto(
  `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=20261105att2&_=${Date.now()}`,
  { waitUntil: "domcontentloaded", timeout: 120000 },
);
await page.waitForTimeout(30000);
const ui = await page.evaluate(() => {
  const left = Array.from(
    document.querySelectorAll('[data-role="vigilancia-grid"] .num-card'),
  ).map((e) => e.getAttribute("data-num-key"));
  const mid = Array.from(
    document.querySelectorAll('[data-role="regulacao-grid"] .num-card'),
  ).map((e) => e.getAttribute("data-num-key"));
  const midCol = document
    .querySelector('[data-role="regulacao-grid"]')
    ?.closest(".col-modulo") as HTMLElement | null;
  const peg = Array.from(document.querySelectorAll("[data-peg-periodo]"))
    .map((e) => (e.textContent || "").trim())
    .filter(Boolean)
    .slice(0, 3);
  const text = document.body.innerText || "";
  return {
    left,
    mid,
    midHidden: !!(midCol && midCol.hidden),
    peg,
    hasAtt: /Att:\s*\d{2}\/\d{2}\/\d{4}/.test(text),
    hasAtualizado: /Atualizado em/i.test(text),
  };
});
const ok =
  ui.left.join(",") === "cobertura,arbovirose" &&
  ui.mid.join(",") === "regulacao" &&
  !ui.midHidden &&
  ui.hasAtt &&
  !ui.hasAtualizado;
console.log(JSON.stringify({ ok, ui }, null, 2));
await browser.close();
if (!ok) process.exitCode = 2;
