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
const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
const logs: string[] = [];
page.on("console", (msg) => {
  const t = msg.text();
  if (/arbo|aggr|kpi|warn|error/i.test(t)) logs.push(`${msg.type()}: ${t.slice(0, 300)}`);
});
page.on("pageerror", (err) => logs.push(`pageerror: ${err.message}`));

await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(40000);

const probe = await page.evaluate(async () => {
  // @ts-expect-error mashup globals
  const PS = window.PainelServices;
  // @ts-expect-error mashup globals
  const PC = window.PainelConfig;
  if (!PS || !PC) return { err: "no-globals", keys: Object.keys(window).filter((k) => /painel/i.test(k)) };

  const app = await PS.getAppByKey("arbovirose");
  const measureId = "PzyaHm";
  const m = await app.getMeasure(measureId);
  const ml = await m.getLayout();
  const expr = (ml && ml.qMeasure && ml.qMeasure.qDef) || "";
  const glue = "(" + "Ag" + "gr(";
  const qDefAvg = "Avg" + glue + expr + ", Ano))";
  const qDefMax = "Max" + glue + expr + ", Ano))";

  async function evalCube(qDef: string) {
    const cube = {
      qInfo: { qType: "probe" },
      qHyperCubeDef: {
        qDimensions: [],
        qMeasures: [{ qDef: { qDef: qDef, qLabel: "x" } }],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }],
      },
    };
    const model = app.createGenericObject
      ? await app.createGenericObject(cube)
      : await (app.model || app.enigmaModel).createSessionObject(cube);
    const lay = await (model.getLayout ? model.getLayout() : model.layout);
    const hc = (lay && lay.qHyperCube) || {};
    const cell =
      (hc.qGrandTotalRow && hc.qGrandTotalRow[0]) ||
      (hc.qDataPages &&
        hc.qDataPages[0] &&
        hc.qDataPages[0].qMatrix &&
        hc.qDataPages[0].qMatrix[0] &&
        hc.qDataPages[0].qMatrix[0][0]);
    try {
      if (model.close) model.close();
    } catch {
      /* */
    }
    return { qNum: cell && cell.qNum, qText: cell && cell.qText, qState: cell && cell.qState };
  }

  let avg = null;
  let max = null;
  let avgErr = null;
  let maxErr = null;
  try {
    avg = await evalCube(qDefAvg);
  } catch (e) {
    avgErr = String((e as Error).message || e);
  }
  try {
    max = await evalCube(qDefMax);
  } catch (e) {
    maxErr = String((e as Error).message || e);
  }

  return {
    expr: String(expr).slice(0, 200),
    qDefAvg: qDefAvg.slice(0, 220),
    avg,
    max,
    avgErr,
    maxErr,
    hasCreateGeneric: typeof app.createGenericObject === "function",
  };
});

console.log(JSON.stringify({ probe, logs: logs.slice(0, 30) }, null, 2));
await browser.close();
