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
await page.goto(`https://${host}/hub/`, {
  waitUntil: "domcontentloaded",
  timeout: 60000,
});

const js = await page.evaluate(async () => {
  const r = await fetch(
    `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.js?nocache=${Date.now()}`,
    { credentials: "include", cache: "no-store" },
  );
  const t = await r.text();
  return {
    status: r.status,
    len: t.length,
    hasArboMedia: t.includes("arboMedia"),
    hasArboMaxima: t.includes("arboMaxima"),
    hasReload: t.includes("reload-time"),
    hasLerArbo: t.includes("lerArboAggr"),
    hasConfirmadosDef: /key: 'confirmados'/.test(t),
  };
});

const html = await page.evaluate(async () => {
  const r = await fetch(
    `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?nocache=${Date.now()}`,
    { credentials: "include", cache: "no-store" },
  );
  const t = await r.text();
  return {
    status: r.status,
    jsRef: (t.match(/Painel_Geral_do_Secretario\.js\?v=[^"']+/) || [])[0] || null,
  };
});

// UI
await page.goto(
  `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=20261105arbo1&_=${Date.now()}`,
  { waitUntil: "domcontentloaded", timeout: 120000 },
);
await page.waitForTimeout(28000);

const ui = await page.evaluate(() => {
  const text = document.body.innerText || "";
  const cards = Array.from(document.querySelectorAll(".num-card")).map((el) =>
    (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 280),
  );
  const arbo = cards.find((c) => /arbovir|notificad/i.test(c)) || null;
  const atualizados = text.match(/Atualizado em [^\n]+/g) || [];
  return {
    arboCard: arbo,
    hasMedia: /Média/i.test(arbo || ""),
    hasMaxima: /Máxima/i.test(arbo || ""),
    hasConfirmados: /Confirmados/i.test(arbo || ""),
    hasProvaveis: /Prováveis|Provaveis/i.test(arbo || ""),
    atualizadoCount: atualizados.length,
    atualizadoSample: atualizados.slice(0, 10),
  };
});

const ok =
  js.hasArboMedia &&
  js.hasReload &&
  !js.hasConfirmadosDef &&
  ui.hasMedia &&
  ui.hasMaxima &&
  !ui.hasConfirmados;

console.log(JSON.stringify({ ok, js, html, ui }, null, 2));
await browser.close();
if (!ok) process.exitCode = 2;
