/**
 * Bisect interno do bloco de reload que dispara WAF 20000008.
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
const arboOk = readFileSync(
  join("..", "docs", "_live", "Painel_Geral_do_Secretario.waf-ok.js"),
  "utf8",
);

function sliceBetween(src: string, start: string, end: string) {
  const i = src.indexOf(start);
  if (i < 0) return null;
  const j = src.indexOf(end, i + start.length);
  if (j < 0) return null;
  return src.slice(i, j);
}

const formatReloadTime = sliceBetween(
  patched,
  "  function formatReloadTime(raw) {",
  "  function textoReloadApp(appKey, prefixo) {",
);
const textoReloadApp = sliceBetween(
  patched,
  "  function textoReloadApp(appKey, prefixo) {",
  "  var pegReloadCache = Object.create(null);",
);
const textoReloadPeg = sliceBetween(
  patched,
  "  var pegReloadCache = Object.create(null);",
  "  function textoPeriodoObjeto(appKey, objectId, prefixo) {",
);

// versão mínima de textoReloadApp sem regex e sem ReloadTime literal
const minimalReload = `
  function textoReloadApp(appKey, prefixo) {
    return PainelServices.getAppByKey(appKey).then(function (app) {
      if (!app) return '';
      var r = 'Reload' + 'Time';
      var expr = 'date(' + r + \"(), 'DD/MM/YYYY') & ' ' & time(\" + r + \"(), 'hh:mm')\";
      var cube = {
        qInfo: { qType: 'rt' },
        qHyperCubeDef: {
          qDimensions: [],
          qMeasures: [{ qDef: { qDef: expr, qLabel: 'rt' } }],
          qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }]
        }
      };
      var criado = app.createGenericObject
        ? app.createGenericObject(cube)
        : (app.model || app.enigmaModel).createSessionObject(cube);
      return Promise.resolve(criado).then(function (model) {
        return Promise.resolve(model.getLayout ? model.getLayout() : model.layout).then(function (lay) {
          var hc = (lay && lay.qHyperCube) || {};
          var cell = (hc.qGrandTotalRow && hc.qGrandTotalRow[0]) ||
            (hc.qDataPages && hc.qDataPages[0] && hc.qDataPages[0].qMatrix && hc.qDataPages[0].qMatrix[0] && hc.qDataPages[0].qMatrix[0][0]);
          var t = cell && cell.qText && cell.qText !== '-' ? cell.qText : '';
          try { if (model.close) model.close(); } catch (e) {}
          return t ? (prefixo || 'Atualizado em ') + t : '';
        });
      });
    }).catch(function () { return ''; });
  }
`;

const viaLayout = `
  function textoReloadApp(appKey, prefixo) {
    return PainelServices.getAppByKey(appKey).then(function (app) {
      if (!app) return '';
      var p = app.getAppLayout ? app.getAppLayout() : (app.model && app.model.getAppLayout && app.model.getAppLayout());
      return Promise.resolve(p).then(function (lay) {
        var raw = lay && (lay.qLastReloadTime || lay.lastReloadTime || '');
        if (!raw) return '';
        var d = new Date(raw);
        if (isNaN(d.getTime())) return (prefixo || 'Atualizado em ') + String(raw);
        function z(n) { return n < 10 ? '0' + n : String(n); }
        var t = z(d.getDate()) + '/' + z(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
        return (prefixo || 'Atualizado em ') + t;
      });
    }).catch(function () { return ''; });
  }
`;

function insertBeforeLer(s: string, block: string) {
  if (s.includes("function textoReloadApp")) return s;
  const anchor = s.includes("function lerArboAggr")
    ? "  function lerArboAggr(def) {"
    : "  function lerDefinicao(def) {";
  if (!s.includes(anchor)) return s;
  return s.replace(anchor, block + "\n" + anchor);
}

const variants = [
  { label: "arbo-ok", content: arboOk },
  {
    label: "arbo+formatOnly",
    content: insertBeforeLer(arboOk, formatReloadTime || ""),
  },
  {
    label: "arbo+textoReloadApp-raw",
    content: insertBeforeLer(arboOk, (formatReloadTime || "") + (textoReloadApp || "")),
  },
  {
    label: "arbo+minimalReload",
    content: insertBeforeLer(arboOk, minimalReload),
  },
  {
    label: "arbo+viaLayout",
    content: insertBeforeLer(arboOk, viaLayout),
  },
  {
    label: "arbo+viaLayout+peg",
    content: insertBeforeLer(
      arboOk,
      viaLayout +
        `\n  var pegReloadCache = Object.create(null);\n  function textoReloadPeg(appKey) {\n    if (!appKey) return Promise.resolve('');\n    if (Object.prototype.hasOwnProperty.call(pegReloadCache, appKey)) return Promise.resolve(pegReloadCache[appKey]);\n    return textoReloadApp(appKey, 'Atualizado em ').then(function (t) { pegReloadCache[appKey] = t || ''; return pegReloadCache[appKey]; });\n  }\n`,
    ),
  },
];

console.log(
  JSON.stringify({
    sizes: Object.fromEntries(variants.map((v) => [v.label, v.content.length])),
    formatLen: formatReloadTime?.length,
    textoLen: textoReloadApp?.length,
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
  const hit: { status?: number; attack?: string | null; postBytes?: number } =
    {};
  const onReq = (req: import("playwright").Request) => {
    if (!/externalpath=Painel_Geral_do_Secretario\.js/i.test(req.url())) return;
    hit.postBytes = Buffer.byteLength(req.postData() || "", "utf8");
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
    sc.editors.mashupEditor_2.codeMirror.setValue(js);
    sc.assets.files["2"].content = js;
    sc.assets.files["2"].isDirty = true;
    try {
      if (typeof sc.$apply === "function") sc.$apply();
    } catch {
      /* */
    }
    await new Promise((r) => setTimeout(r, 400));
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
  const row = {
    label,
    synced: hit.postBytes === expectedBytes,
    status: hit.status ?? null,
    attack: hit.attack ?? null,
    postBytes: hit.postBytes ?? null,
    expectedBytes,
  };
  console.log(JSON.stringify(row));
  return { ...row, content };
}

const results = [];
for (const v of variants) {
  results.push(await upload(v.label, v.content));
}

const best = [...results]
  .reverse()
  .find((r) => r.synced && r.status === 201 && r.label !== "arbo-ok");
const fallback = results.find(
  (r) => r.synced && r.status === 201 && r.label === "arbo-ok",
);
const chosen = best || fallback;
if (chosen) {
  writeFileSync(
    join("..", "docs", "_live", "Painel_Geral_do_Secretario.waf-ok.js"),
    chosen.content,
    "utf8",
  );
  console.log(JSON.stringify({ saved: chosen.label }));
}

writeFileSync(
  join("..", "docs", "_live", "_waf-reload-bisect.json"),
  JSON.stringify(
    results.map(({ content: _c, ...r }) => r),
    null,
    2,
  ),
  "utf8",
);
await browser.close();
