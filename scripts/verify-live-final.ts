import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const url = `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=20261105arbo1&_=${Date.now()}`;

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
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForTimeout(35000);

  const ui = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll(".num-card")).map((el) =>
      (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 320),
    );
    const arbo = cards.find((c) => /arbovir|notificad/i.test(c)) || null;
    const hosp = cards.find((c) => /regula|fila|hospital/i.test(c)) || null;
    const text = document.body.innerText || "";
    const atualizados = text.match(/Atualizado em [^\n]+/g) || [];
    const pegPeriodos = Array.from(
      document.querySelectorAll("[data-peg-periodo]"),
    ).map((el) => (el.textContent || "").trim());
    return {
      arbo,
      hosp,
      hasMedia: /Média/i.test(arbo || ""),
      hasMaxima: /Máxima/i.test(arbo || ""),
      hasConfirmados: /Confirmados/i.test(arbo || ""),
      hasObitos: /Óbitos/i.test(arbo || ""),
      atualizadoCount: atualizados.length,
      atualizadoSample: atualizados.slice(0, 12),
      pegPeriodos: pegPeriodos.filter(Boolean).slice(0, 8),
      pegWithReload: pegPeriodos.filter((p) => /Atualizado em/i.test(p)).length,
    };
  });

  const ok =
    !!ui.arbo &&
    ui.hasMedia &&
    ui.hasMaxima &&
    !ui.hasConfirmados &&
    !ui.hasObitos;

  console.log(JSON.stringify({ ok, url, ui }, null, 2));
  if (!ok) process.exitCode = 2;
} finally {
  await browser.close();
}
