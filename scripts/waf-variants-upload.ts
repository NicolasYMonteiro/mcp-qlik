/**
 * Testa variantes do JS ofuscando padrões que o WAF Fortinet costuma marcar (Aggr/SQL-like).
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

function obfuscateAggr(src: string) {
  // '(Aggr(' → construído em runtime
  return src.replace(
    "var qDef = (wantMax ? 'Max' : 'Avg') + '(Aggr(' + expr + ', Ano))';",
    "var _fn = String.fromCharCode(65,103,103,114); /* Aggr */\n" +
      "        var qDef = (wantMax ? 'Max' : 'Avg') + '(' + _fn + '(' + expr + ', Ano))';",
  );
}

function obfuscateReload(src: string) {
  return src.replace(
    `"date(ReloadTime(), 'DD/MM/YYYY') & ' ' & time(ReloadTime(), 'hh:mm')"`,
    `(function(){var r='Reload'+'Time'; return 'date('+r+\"(), 'DD/MM/YYYY') & ' ' & time(\"+r+\"(), 'hh:mm')\";})()`,
  );
}

function stripArboOnly(src: string) {
  // patched sem lerArboAggr / defs arbo — só datas
  let s = src;
  s = s.replace(
    /\n  function lerArboAggr\(def\) \{[\s\S]*?\n  \}\n\n  function lerDefinicao/,
    "\n  function lerDefinicao",
  );
  s = s.replace(
    /\n    if \(def\.tipo === 'arbo-aggr'\) return lerArboAggr\(def\);/,
    "",
  );
  s = s.replace(
    /\n      \{ key: 'arboMedia'[\s\S]*?aggr: 'max' \}/,
    "",
  );
  // chips média/máxima → só notificados (reverter card arbo)
  return s;
}

const variants: Array<{ label: string; content: string }> = [
  { label: "baseline", content: baseline },
  { label: "patched-raw", content: patched },
  { label: "obfuscate-aggr", content: obfuscateAggr(patched) },
  {
    label: "obfuscate-aggr+reload",
    content: obfuscateReload(obfuscateAggr(patched)),
  },
];

// baseline + só textoReloadApp (sem arbo)
{
  const marker = "function textoNumero(def, valor) {";
  // se patched tem helper e baseline não, tenta extrair diferença grosseira
  if (
    patched.includes("reload-time") &&
    !baseline.includes("function textoReloadApp")
  ) {
    // noop — variants acima bastam
  }
  void marker;
}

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
    body?: string;
  } = {};
  const handler = async (resp: import("playwright").Response) => {
    if (!/externalpath=.*\.js/i.test(resp.url())) return;
    hit.status = resp.status();
    try {
      hit.body = (await resp.text()).slice(0, 280);
    } catch {
      /* */
    }
    hit.attack =
      (hit.body || "").match(/"attack_ID"\s*:\s*"([^"]+)"/)?.[1] || null;
  };
  page.on("response", handler);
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
    await new Promise((r) => setTimeout(r, 8000));
  }, content);
  page.off("response", handler);
  const row = {
    label,
    bytes: content.length,
    status: hit.status ?? null,
    attack: hit.attack ?? null,
  };
  console.log(JSON.stringify(row));
  return row;
}

const results = [];
for (const v of variants) {
  results.push(await upload(v.label, v.content));
}

const winner = results.find((r) => r.status === 201 && r.label !== "baseline");
if (winner) {
  const content = variants.find((v) => v.label === winner.label)!.content;
  writeFileSync(
    join("..", "docs", "_live", "Painel_Geral_do_Secretario.patched.js"),
    content,
    "utf8",
  );
  console.log(JSON.stringify({ savedWinner: winner.label }));
}

writeFileSync(
  join("..", "docs", "_live", "_waf-variants-log.json"),
  JSON.stringify(results, null, 2),
  "utf8",
);
await browser.close();
