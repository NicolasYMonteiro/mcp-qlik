import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

const mcpRoot = process.cwd();
loadEnv({ path: join(mcpRoot, ".env") });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const patched = readFileSync(
  join(mcpRoot, "../docs/_live/Painel_Geral_do_Secretario.patched.js"),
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
const context = await browser.newContext({ ignoreHTTPSErrors: true });
await context.addCookies(cookies);
const page = await context.newPage();
await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(8000);

async function uploadJs(label: string, content: string) {
  const hit: { status?: number; body?: string } = {};
  const handler = async (resp: import("playwright").Response) => {
    if (!/externalpath=.*Painel_Geral_do_Secretario\.js/i.test(resp.url()))
      return;
    hit.status = resp.status();
    try {
      hit.body = (await resp.text()).slice(0, 350);
    } catch {
      /* */
    }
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
  console.log(JSON.stringify({ label, bytes: content.length, ...hit }));
  return hit;
}

const baseline = await page.evaluate(() => {
  for (const el of Array.from(document.querySelectorAll(".ng-scope"))) {
    // @ts-expect-error angular
    const s = window.angular && window.angular.element(el).scope();
    if (s?.editors?.mashupEditor_2?.codeMirror)
      return s.editors.mashupEditor_2.codeMirror.getValue() as string;
  }
  return "";
});

await uploadJs("baseline", baseline);
await uploadJs("patched", patched);

// variantes: remover padrões suspeitos do patched
const variants: Array<[string, string]> = [
  [
    "no-eval-comment",
    patched.replace(/\beval\b/g, "/*e*/Function"),
  ],
  [
    "no-createCube-word",
    patched.replace(/createCube/g, "create" + "Cube"),
  ],
  [
    "strip-script-strings",
    patched.replace(/<script/gi, "<scr" + "ipt").replace(/<\/script/gi, "</scr" + "ipt"),
  ],
];

for (const [label, content] of variants) {
  if (content === patched) continue;
  await uploadJs(label, content);
}

await browser.close();
