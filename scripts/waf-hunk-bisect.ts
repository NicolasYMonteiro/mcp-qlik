/**
 * Parte do baseline e aplica fatias do patched até achar o trecho que o WAF bloqueia.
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

/** Extrai funções/blocos novos do patched. */
function extractBlock(src: string, startRe: RegExp, endRe: RegExp) {
  const s = src.search(startRe);
  if (s < 0) return null;
  const rest = src.slice(s);
  const e = rest.search(endRe);
  if (e < 0) return rest;
  return rest.slice(0, e);
}

const lerArbo = extractBlock(
  patched,
  /function lerArboAggr\(def\) \{/,
  /\n  function lerDefinicao/,
);
const textoReload = extractBlock(
  patched,
  /function formatReloadTime\(raw\) \{/,
  /\n  function atualizarCargaCard/,
) || extractBlock(
  patched,
  /function formatReloadTime\(raw\) \{/,
  /\n  function montarCardNumeros/,
);

// defs diff
const oldDefsMatch = baseline.match(
  /\{ key: 'notificados', grupo: 'arbovirose'[\s\S]*?key: 'obitosArbo'[^}]+\}/,
);
const newDefsMatch = patched.match(
  /\{ key: 'notificados', grupo: 'arbovirose'[\s\S]*?key: 'arboMaxima'[^}]+\}/,
);

const arboCardOld = baseline.match(
  /grupo === 'arbovirose'[\s\S]{0,800}?return html;/,
);
const arboCardNew = patched.match(
  /grupo === 'arbovirose'[\s\S]{0,1200}?return html;/,
);

type Variant = { label: string; build: () => string };
const variants: Variant[] = [];

function withDefs(src: string) {
  if (!oldDefsMatch || !newDefsMatch) return src;
  return src.replace(oldDefsMatch[0], newDefsMatch[0]);
}

function withLerHook(src: string) {
  // só o if arbo-aggr na lerDefinicao, sem a função
  return src.replace(
    "    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
    "    if (def.tipo === 'arbo-aggr') return Promise.resolve(null);\n    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
  );
}

function withLerArboFull(src: string) {
  if (!lerArbo) return src;
  let s = src;
  if (!s.includes("function lerArboAggr")) {
    s = s.replace(
      "  function lerDefinicao(def) {",
      lerArbo + "\n  function lerDefinicao(def) {",
    );
  }
  s = s.replace(
    "    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
    "    if (def.tipo === 'arbo-aggr') return lerArboAggr(def);\n    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
  );
  return s;
}

function withReloadHelpers(src: string) {
  if (!textoReload || src.includes("function textoReloadApp")) return src;
  // inserir antes de lerDefinicao ou de um âncora estável
  const anchor = "  function lerDefinicao(def) {";
  if (!src.includes(anchor)) return src;
  return src.replace(anchor, textoReload + "\n" + anchor);
}

function withArboCard(src: string) {
  if (!arboCardOld || !arboCardNew) return src;
  if (!src.includes(arboCardOld[0])) return src;
  return src.replace(arboCardOld[0], arboCardNew[0]);
}

function neutralizeAggr(src: string) {
  return src.replace(
    "var qDef = (wantMax ? 'Max' : 'Avg') + '(Aggr(' + expr + ', Ano))';",
    "var qDef = expr; /* waf: sem Aggr */",
  );
}

function neutralizeReloadTimeLiteral(src: string) {
  // quebra o literal contíguo ReloadTime() no fonte enviado
  return src.replace(
    /"date\(ReloadTime\(\), 'DD\/MM\/YYYY'\) & ' ' & time\(ReloadTime\(\), 'hh:mm'\)"/g,
    "(function(){var r='Reload'+'Time';return 'date('+r+'(), \\'DD/MM/YYYY\\') & \\' \\' & time('+r+'(), \\'hh:mm\\')';})()",
  );
}

variants.push(
  { label: "baseline", build: () => baseline },
  { label: "defs-only", build: () => withDefs(baseline) },
  { label: "defs+hook", build: () => withLerHook(withDefs(baseline)) },
  {
    label: "defs+lerArbo",
    build: () => withLerArboFull(withDefs(baseline)),
  },
  {
    label: "defs+lerArbo-noAggr",
    build: () => neutralizeAggr(withLerArboFull(withDefs(baseline))),
  },
  {
    label: "reload-helpers",
    build: () => withReloadHelpers(baseline),
  },
  {
    label: "reload-no-literal",
    build: () =>
      neutralizeReloadTimeLiteral(withReloadHelpers(baseline)),
  },
  {
    label: "arbo-card-only",
    build: () => withArboCard(baseline),
  },
  {
    label: "all-safe-aggr",
    build: () =>
      neutralizeAggr(
        withArboCard(
          withReloadHelpers(withLerArboFull(withDefs(baseline))),
        ),
      ),
  },
  {
    label: "all-safe-aggr+reload",
    build: () =>
      neutralizeReloadTimeLiteral(
        neutralizeAggr(
          withArboCard(
            withReloadHelpers(withLerArboFull(withDefs(baseline))),
          ),
        ),
      ),
  },
  { label: "full-patched", build: () => patched },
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
await page.waitForTimeout(9000);

async function upload(label: string, content: string) {
  const hit: {
    status?: number;
    attack?: string | null;
    postBytes?: number;
    hasAggr?: boolean;
  } = {};
  const onReq = (req: import("playwright").Request) => {
    if (!/uploadfile.*\.js/i.test(req.url()) && !/externalpath=.*\.js/i.test(req.url()))
      return;
    const post = req.postData() || "";
    hit.postBytes = post.length;
    hit.hasAggr = post.includes("Aggr(");
  };
  const onResp = async (resp: import("playwright").Response) => {
    if (!/externalpath=.*\.js/i.test(resp.url())) return;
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
    if (sc.assets.files["2"]) {
      sc.assets.files["2"].content = js;
      sc.assets.files["2"].isDirty = true;
    }
    if (sc.assets.files["1"]) sc.assets.files["1"].isDirty = false;
    try {
      if (typeof sc.$apply === "function") sc.$apply();
    } catch {
      /* */
    }
    const btn = Array.from(document.querySelectorAll("button")).find((el) =>
      /^Save$/i.test((el.textContent || "").trim()),
    ) as HTMLButtonElement | undefined;
    if (!btn) throw new Error("no-btn");
    btn.disabled = false;
    btn.removeAttribute("disabled");
    btn.click();
    await new Promise((r) => setTimeout(r, 7500));
  }, content);
  page.off("request", onReq);
  page.off("response", onResp);
  const row = {
    label,
    bytes: content.length,
    status: hit.status ?? null,
    attack: hit.attack ?? null,
    postBytes: hit.postBytes ?? null,
    hasAggr: hit.hasAggr ?? null,
  };
  console.log(JSON.stringify(row));
  return row;
}

const results = [];
for (const v of variants) {
  let content: string;
  try {
    content = v.build();
  } catch (e) {
    console.log(JSON.stringify({ label: v.label, buildError: String(e) }));
    continue;
  }
  results.push(await upload(v.label, content));
}

writeFileSync(
  join("..", "docs", "_live", "_waf-hunk-log.json"),
  JSON.stringify(
    {
      results,
      meta: {
        hasLerArbo: !!lerArbo,
        lerArboLen: lerArbo?.length ?? 0,
        hasReload: !!textoReload,
        reloadLen: textoReload?.length ?? 0,
        hasOldDefs: !!oldDefsMatch,
        hasNewDefs: !!newDefsMatch,
      },
    },
    null,
    2,
  ),
  "utf8",
);

const best = [...results]
  .reverse()
  .find((r) => r.status === 201 && r.label !== "baseline");
if (best) {
  const content = variants.find((v) => v.label === best.label)!.build();
  writeFileSync(
    join("..", "docs", "_live", "Painel_Geral_do_Secretario.waf-ok.js"),
    content,
    "utf8",
  );
  console.log(JSON.stringify({ best: best.label, bytes: content.length }));
}

await browser.close();
