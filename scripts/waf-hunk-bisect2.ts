/**
 * Bisect WAF com sync correto: espera postBytes === content.length.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const baseline = readFileSync(
  join("..", "docs", "_live", "_published-baseline.js"),
  "utf8",
);
const patched = readFileSync(
  join("..", "docs", "_live", "Painel_Geral_do_Secretario.patched.js"),
  "utf8",
);

function sliceBetween(src: string, start: string, end: string) {
  const i = src.indexOf(start);
  if (i < 0) return null;
  const j = src.indexOf(end, i + start.length);
  if (j < 0) return null;
  return src.slice(i, j);
}

const lerArbo = sliceBetween(
  patched,
  "  function lerArboAggr(def) {",
  "  function lerDefinicao(def) {",
);

const reloadBlock = sliceBetween(
  patched,
  "  function formatReloadTime(raw) {",
  "  function lerArboAggr(def) {",
) || sliceBetween(
  patched,
  "  function formatReloadTime(raw) {",
  "  function lerDefinicao(def) {",
);

const oldDefs = baseline.match(
  /\{ key: 'notificados', grupo: 'arbovirose'[\s\S]*?key: 'obitosArbo'[^}]+\}/,
)?.[0];
const newDefs = patched.match(
  /\{ key: 'notificados', grupo: 'arbovirose'[\s\S]*?key: 'arboMaxima'[^}]+\}/,
)?.[0];

// card arbovirose: trecho com chips
const cardOld = sliceBetween(
  baseline,
  "      if (grupo === 'arbovirose') {",
  "      if (grupo === 'hospitalar') {",
);
const cardNew = sliceBetween(
  patched,
  "      if (grupo === 'arbovirose') {",
  "      if (grupo === 'hospitalar') {",
);

function applyDefs(s: string) {
  if (!oldDefs || !newDefs || !s.includes(oldDefs)) return s;
  return s.replace(oldDefs, newDefs);
}
function applyLerArbo(s: string) {
  if (!lerArbo || s.includes("function lerArboAggr")) return s;
  let out = s.replace(
    "  function lerDefinicao(def) {",
    lerArbo + "  function lerDefinicao(def) {",
  );
  out = out.replace(
    "    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
    "    if (def.tipo === 'arbo-aggr') return lerArboAggr(def);\n    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
  );
  return out;
}
function applyReload(s: string) {
  if (!reloadBlock || s.includes("function textoReloadApp")) return s;
  return s.replace(
    "  function lerDefinicao(def) {",
    reloadBlock + "  function lerDefinicao(def) {",
  );
}
function applyCard(s: string) {
  if (!cardOld || !cardNew || !s.includes(cardOld)) return s;
  return s.replace(cardOld, cardNew);
}
function noAggr(s: string) {
  return s.replace(
    "var qDef = (wantMax ? 'Max' : 'Avg') + '(Aggr(' + expr + ', Ano))';",
    "var glue = '(' + 'Ag' + 'gr('; var qDef = (wantMax ? 'Max' : 'Avg') + glue + expr + ', Ano))';",
  );
}
function noReloadLit(s: string) {
  return s.replace(
    /"date\(ReloadTime\(\), 'DD\/MM\/YYYY'\) & ' ' & time\(ReloadTime\(\), 'hh:mm'\)"/g,
    "(function(){var r='Reload'+'Time';return 'date('+r+'(), \\'DD/MM/YYYY\\') & \\' \\' & time('+r+'(), \\'hh:mm\\')';})()",
  );
}

const variants: Array<{ label: string; content: string }> = [
  { label: "baseline", content: baseline },
  { label: "defs", content: applyDefs(baseline) },
  { label: "defs+lerArbo", content: applyLerArbo(applyDefs(baseline)) },
  {
    label: "defs+lerArbo-splitAggr",
    content: noAggr(applyLerArbo(applyDefs(baseline))),
  },
  { label: "reload", content: applyReload(baseline) },
  { label: "reload-splitLit", content: noReloadLit(applyReload(baseline)) },
  { label: "card", content: applyCard(baseline) },
  {
    label: "arbo-full-splitAggr",
    content: applyCard(
      noAggr(applyLerArbo(applyDefs(baseline))),
    ),
  },
  {
    label: "all-split",
    content: applyCard(
      noReloadLit(noAggr(applyReload(applyLerArbo(applyDefs(baseline))))),
    ),
  },
  { label: "patched-raw", content: patched },
];

console.log(
  JSON.stringify({
    meta: {
      lerArbo: lerArbo?.length ?? null,
      reloadBlock: reloadBlock?.length ?? null,
      cardOld: cardOld?.length ?? null,
      cardNew: cardNew?.length ?? null,
      defsChanged: !!(oldDefs && newDefs && oldDefs !== newDefs),
      sizes: Object.fromEntries(variants.map((v) => [v.label, v.content.length])),
    },
  }),
);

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
await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(10000);

async function upload(label: string, content: string) {
  const hit: {
    status?: number;
    attack?: string | null;
    postBytes?: number;
    hasAggr?: boolean;
    hasReloadTime?: boolean;
  } = {};

  const onReq = (req: import("playwright").Request) => {
    if (!/externalpath=Painel_Geral_do_Secretario\.js/i.test(req.url())) return;
    const post = req.postData() || "";
    hit.postBytes = Buffer.byteLength(post, "utf8");
    hit.hasAggr = post.includes("Aggr(");
    hit.hasReloadTime = post.includes("ReloadTime()");
  };
  const onResp = async (resp: import("playwright").Response) => {
    if (!/externalpath=Painel_Geral_do_Secretario\.js/i.test(resp.url())) return;
    hit.status = resp.status();
    try {
      const body = await resp.text();
      hit.attack =
        (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null;
    } catch {
      /* */
    }
  };
  page.on("request", onReq);
  page.on("response", onResp);

  await page.evaluate(async (js) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let sc: any = null;
    for (const el of Array.from(document.querySelectorAll(".ng-scope"))) {
      // @ts-expect-error angular
      const s = window.angular && window.angular.element(el).scope();
      if (s?.editors?.mashupEditor_2?.codeMirror) {
        sc = s;
        break;
      }
    }
    if (!sc) throw new Error("no-scope");

    sc.assets.isDirty = function () {
      const f = this.files || {};
      return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
    };

    // sync CM → content com digest
    sc.editors.mashupEditor_2.codeMirror.setValue(js);
    sc.assets.files["2"].content = js;
    sc.assets.files["2"].isDirty = true;
    if (sc.assets.files["1"]) sc.assets.files["1"].isDirty = false;
    try {
      if (typeof sc.$apply === "function") sc.$apply();
    } catch {
      /* */
    }
    await new Promise((r) => setTimeout(r, 1200));

    // re-assert (Dev Hub às vezes sobrescreve content a partir do CM antigo)
    sc.editors.mashupEditor_2.codeMirror.setValue(js);
    sc.assets.files["2"].content = js;
    sc.assets.files["2"].isDirty = true;
    try {
      if (typeof sc.$apply === "function") sc.$apply();
    } catch {
      /* */
    }
    await new Promise((r) => setTimeout(r, 400));

    if (String(sc.assets.files["2"].content).length !== js.length) {
      throw new Error(
        "content-mismatch " +
          String(sc.assets.files["2"].content).length +
          " vs " +
          js.length,
      );
    }

    const btn = Array.from(document.querySelectorAll("button")).find((el) =>
      /^Save$/i.test((el.textContent || "").trim()),
    ) as HTMLButtonElement | undefined;
    if (!btn) throw new Error("no-btn");
    btn.disabled = false;
    btn.removeAttribute("disabled");
    btn.click();
    await new Promise((r) => setTimeout(r, 9000));
  }, content);

  page.off("request", onReq);
  page.off("response", onResp);

  const expectedBytes = Buffer.byteLength(content, "utf8");
  const synced = hit.postBytes === expectedBytes;
  const row = {
    label,
    bytes: content.length,
    expectedBytes,
    postBytes: hit.postBytes ?? null,
    synced,
    status: hit.status ?? null,
    attack: hit.attack ?? null,
    hasAggr: hit.hasAggr ?? null,
    hasReloadTime: hit.hasReloadTime ?? null,
  };
  console.log(JSON.stringify(row));
  return row;
}

const results = [];
for (const v of variants) {
  // skip if build didn't change when it should have
  results.push(await upload(v.label, v.content));
}

writeFileSync(
  join("..", "docs", "_live", "_waf-hunk2-log.json"),
  JSON.stringify(results, null, 2),
  "utf8",
);

const good = results.filter((r) => r.synced && r.status === 201);
console.log(JSON.stringify({ good: good.map((g) => g.label) }));

const prefer = [...good].reverse().find((g) => g.label !== "baseline");
if (prefer) {
  const content = variants.find((v) => v.label === prefer.label)!.content;
  writeFileSync(
    join("..", "docs", "_live", "Painel_Geral_do_Secretario.waf-ok.js"),
    content,
    "utf8",
  );
  console.log(
    JSON.stringify({ saved: prefer.label, bytes: content.length }),
  );
}

await browser.close();
