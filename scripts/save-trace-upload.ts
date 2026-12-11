import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const patched = readFileSync(
  join("..", "docs", "_live", "Painel_Geral_do_Secretario.patched.js"),
  "utf8",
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

const traces: Array<Record<string, unknown>> = [];

page.on("request", (req) => {
  if (!/uploadfile/i.test(req.url())) return;
  const file = (req.url().match(/externalpath=([^&]+)/) || [])[1] || "?";
  const post = req.postData() || "";
  const hasArbo = post.includes("arboMedia");
  const hasReload = post.includes("reload-time");
  traces.push({
    phase: "request",
    file: decodeURIComponent(file),
    method: req.method(),
    postBytes: post.length,
    hasArbo,
    hasReload,
    contentType: req.headers()["content-type"] || null,
  });
});

page.on("response", async (resp) => {
  if (!/uploadfile/i.test(resp.url())) return;
  const file = (resp.url().match(/externalpath=([^&]+)/) || [])[1] || "?";
  let body = "";
  try {
    body = (await resp.text()).slice(0, 300);
  } catch {
    /* */
  }
  traces.push({
    phase: "response",
    file: decodeURIComponent(file),
    status: resp.status(),
    body,
    attack: (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null,
  });
});

await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(10000);

const ed = await page.evaluate(async (js) => {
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
  if (!sc) return { ok: false, reason: "no-scope" };

  // inspeciona estrutura do file asset
  const f2 = sc.assets.files["2"] || {};
  const fileKeys = Object.keys(f2);
  const fileTypes: Record<string, string> = {};
  for (const k of fileKeys) fileTypes[k] = typeof f2[k];

  sc.assets.isDirty = function () {
    const f = this.files || {};
    return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
  };

  sc.editors.mashupEditor_2.codeMirror.setValue(js);

  // tenta todos os campos de conteúdo possíveis
  if (sc.assets.files["2"]) {
    sc.assets.files["2"].content = js;
    sc.assets.files["2"].isDirty = true;
    if ("data" in sc.assets.files["2"]) sc.assets.files["2"].data = js;
    if ("file" in sc.assets.files["2"]) {
      try {
        sc.assets.files["2"].file = new File([js], "Painel_Geral_do_Secretario.js", {
          type: "application/javascript",
        });
      } catch {
        /* */
      }
    }
  }

  // dispara eventos do CodeMirror
  try {
    sc.editors.mashupEditor_2.codeMirror.setValue(js);
    if (typeof sc.editors.mashupEditor_2.onChange === "function") {
      sc.editors.mashupEditor_2.onChange();
    }
  } catch {
    /* */
  }

  try {
    if (typeof sc.$apply === "function") sc.$apply();
  } catch {
    /* */
  }

  const contentLen = (sc.assets.files["2"] && sc.assets.files["2"].content
    ? String(sc.assets.files["2"].content).length
    : 0);
  const cmLen = sc.editors.mashupEditor_2.codeMirror.getValue().length;
  const contentHasArbo = String(sc.assets.files["2"].content || "").includes(
    "arboMedia",
  );

  const btn = Array.from(document.querySelectorAll("button")).find((el) =>
    /^Save$/i.test((el.textContent || "").trim()),
  ) as HTMLButtonElement | undefined;
  if (!btn) return { ok: false, reason: "no-btn", fileKeys, fileTypes };
  btn.disabled = false;
  btn.removeAttribute("disabled");
  btn.click();
  await new Promise((r) => setTimeout(r, 10000));

  return {
    ok: true,
    fileKeys,
    fileTypes,
    contentLen,
    cmLen,
    contentHasArbo,
  };
}, patched);

await page.waitForTimeout(2000);

// published check
await page.goto(`https://${host}/hub/`, { waitUntil: "domcontentloaded" });
const published = await page.evaluate(async () => {
  const r = await fetch(
    `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.js?t=${Date.now()}`,
    { credentials: "include", cache: "no-store" },
  );
  const t = await r.text();
  return { len: t.length, hasArbo: t.includes("arboMedia") };
});

console.log(JSON.stringify({ ed, traces, published, localLen: patched.length }, null, 2));
await browser.close();
