/**
 * Verifica no painel publicado: chips Média/Máxima e datas Atualizado em.
 */
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

const mcpRoot = process.cwd();
loadEnv({ path: join(mcpRoot, ".env") });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const bust = "20261105arbo1";
const url = `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=${bust}`;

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

  const jsHits: string[] = [];
  page.on("response", (resp) => {
    const u = resp.url();
    if (/Painel_Geral_do_Secretario\.js/i.test(u)) {
      jsHits.push(`${resp.status()} ${u.replace(/^https?:\/\/[^/]+/, "")}`);
    }
  });

  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForTimeout(25000);

  const check = await page.evaluate(async () => {
    // espera cards
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (document.querySelector(".num-card, [data-grupo], .portal")) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    const bodyText = document.body.innerText || "";
    const html = document.documentElement.outerHTML;

    const scriptSrc =
      (
        Array.from(document.querySelectorAll("script[src]"))
          .map((s) => (s as HTMLScriptElement).src)
          .find((s) => /Painel_Geral_do_Secretario\.js/i.test(s)) || ""
      ).replace(/^https?:\/\/[^/]+/, "") || null;

    const hasMediaChip = /Média/i.test(bodyText);
    const hasMaxChip = /Máxima/i.test(bodyText);
    const hasConfirmados = /Confirmados/i.test(bodyText) && /arbovir/i.test(bodyText);
    const atualizadoMatches = bodyText.match(/Atualizado em \d{2}\/\d{2}\/\d{4}/g) || [];

    // procura card arbovirose
    const cards = Array.from(
      document.querySelectorAll(".num-card, [class*='card']"),
    ).map((el) => (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200));
    const arboCard = cards.find((t) => /arbovir|notificad/i.test(t)) || null;

    // checa se JS publicado contém defs
    let jsProbe: { hasArboMedia?: boolean; hasReload?: boolean; len?: number } | string =
      {};
    try {
      const r = await fetch(
        `Painel_Geral_do_Secretario.js?v=20261105arbo1`,
        { credentials: "include", cache: "no-store" },
      );
      const txt = await r.text();
      jsProbe = {
        hasArboMedia: txt.includes("arboMedia"),
        hasReload: txt.includes("reload-time"),
        len: txt.length,
      };
    } catch (e) {
      jsProbe = String(e);
    }

    return {
      title: document.title,
      scriptSrc,
      hasMediaChip,
      hasMaxChip,
      hasConfirmadosInArboSense: hasConfirmados,
      atualizadoCount: atualizadoMatches.length,
      atualizadoSample: atualizadoMatches.slice(0, 8),
      arboCard,
      jsProbe,
      bodySnippet: bodyText.slice(0, 500),
    };
  });

  console.log(JSON.stringify({ url, jsHits, check }, null, 2));
} finally {
  await browser.close();
}
