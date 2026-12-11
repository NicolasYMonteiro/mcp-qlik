import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const url = `https://${host}/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=20261105att1&_=${Date.now()}`;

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
    const stack = document.querySelector('[data-role="vigilancia-grid"]');
    const order = stack
      ? Array.from(stack.querySelectorAll(".num-card")).map(
          (el) => el.getAttribute("data-num-key") || (el.textContent || "").slice(0, 40),
        )
      : [];
    const mid = document.querySelector('[data-role="regulacao-grid"]');
    const midCol = mid && mid.closest(".col-modulo");
    const peg = Array.from(document.querySelectorAll("[data-peg-periodo]"))
      .map((el) => (el.textContent || "").trim())
      .filter(Boolean)
      .slice(0, 6);
    const hosp = (
      document.querySelector('.num-card[data-num-key="regulacao"] [data-num-periodo]') ||
      { textContent: "" }
    ).textContent;
    const text = document.body.innerText || "";
    return {
      order,
      midHidden: !!(midCol && (midCol as HTMLElement).hidden),
      peg,
      hospPeriodo: (hosp || "").trim(),
      hasAtualizadoEm: /Atualizado em/i.test(text),
      attSamples: (text.match(/Att:\s*[^\n]+/g) || []).slice(0, 10),
      hasTimeInAtt: (text.match(/Att:\s*\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}/g) || []).length,
    };
  });

  const ok =
    ui.order[0] === "cobertura" &&
    ui.order[1] === "arbovirose" &&
    ui.order[2] === "regulacao" &&
    ui.midHidden &&
    !ui.hasAtualizadoEm &&
    ui.hasTimeInAtt === 0 &&
    ui.attSamples.length > 0;

  console.log(JSON.stringify({ ok, url, ui }, null, 2));
  if (!ok) process.exitCode = 2;
} finally {
  await browser.close();
}
