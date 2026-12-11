import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const js = readFileSync(
  join("..", "docs", "_live", "Painel_Geral_do_Secretario.final.js"),
  "utf8",
);
let html = readFileSync(
  join("..", "docs", "_live", "Painel_Geral_do_Secretario.patched.html"),
  "utf8",
);
html = html
  .replace(
    /Painel_Geral_do_Secretario\.js\?v=[^"']+/g,
    "Painel_Geral_do_Secretario.js?v=20261105att2",
  )
  .replace(
    /Painel_Geral_do_Secretario\.css\?v=[^"']+/g,
    "Painel_Geral_do_Secretario.css?v=20261105att2",
  );

console.log(
  JSON.stringify({
    bytes: js.length,
    hasSessao: js.includes("sessaoEngine(app)"),
    hasGetter: js.includes("getMeasure.bind"),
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
const uploads: Array<Record<string, unknown>> = [];
page.on("request", (req) => {
  if (!/uploadfile/i.test(req.url())) return;
  const file = decodeURIComponent(
    (req.url().match(/externalpath=([^&]+)/) || [])[1] || "?",
  );
  const post = req.postData() || "";
  uploads.push({
    phase: "req",
    file,
    postBytes: Buffer.byteLength(post, "utf8"),
    hasBind: post.includes("getMeasure.bind"),
  });
});
page.on("response", async (resp) => {
  if (!/uploadfile/i.test(resp.url())) return;
  const file = decodeURIComponent(
    (resp.url().match(/externalpath=([^&]+)/) || [])[1] || "?",
  );
  let body = "";
  try {
    body = (await resp.text()).slice(0, 250);
  } catch {
    /* */
  }
  uploads.push({
    phase: "res",
    file,
    status: resp.status(),
    attack: (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null,
  });
});

await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(10000);
await page.evaluate(
  async (payload) => {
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
    sc.editors.mashupEditor_2.codeMirror.setValue(payload.js);
    sc.editors.mashupEditor_1.codeMirror.setValue(payload.html);
    sc.assets.files["2"].content = payload.js;
    sc.assets.files["2"].isDirty = true;
    sc.assets.files["1"].content = payload.html;
    sc.assets.files["1"].isDirty = true;
    try {
      if (typeof sc.$apply === "function") sc.$apply();
    } catch {
      /* */
    }
    await new Promise((r) => setTimeout(r, 1200));
    sc.editors.mashupEditor_2.codeMirror.setValue(payload.js);
    sc.editors.mashupEditor_1.codeMirror.setValue(payload.html);
    sc.assets.files["2"].content = payload.js;
    sc.assets.files["2"].isDirty = true;
    sc.assets.files["1"].content = payload.html;
    sc.assets.files["1"].isDirty = true;
    const btn = Array.from(document.querySelectorAll("button")).find((el) =>
      /^Save$/i.test((el.textContent || "").trim()),
    ) as HTMLButtonElement | undefined;
    if (!btn) throw new Error("no-btn");
    btn.disabled = false;
    btn.removeAttribute("disabled");
    btn.click();
    await new Promise((r) => setTimeout(r, 12000));
  },
  { js, html },
);

await page.goto(`https://${host}/hub/`, { waitUntil: "domcontentloaded" });
const published = await page.evaluate(async () => {
  const r = await fetch(
    `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.js?t=${Date.now()}`,
    { credentials: "include", cache: "no-store" },
  );
  const t = await r.text();
  return {
    len: t.length,
    hasBind: t.includes("getMeasure.bind"),
    hasArbo: t.includes("arboMedia"),
  };
});

const jsRes = uploads.find(
  (u) => u.phase === "res" && u.file === "Painel_Geral_do_Secretario.js",
);
const ok = jsRes?.status === 201 && published.hasBind;
console.log(JSON.stringify({ ok, uploads, published }, null, 2));
await browser.close();
if (!ok) process.exitCode = 2;
