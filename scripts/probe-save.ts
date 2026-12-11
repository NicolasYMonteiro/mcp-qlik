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
const js = readFileSync(
  join(mcpRoot, "../docs/_live/Painel_Geral_do_Secretario.patched.js"),
  "utf8",
);
const html = readFileSync(
  join(mcpRoot, "../docs/_live/Painel_Geral_do_Secretario.patched.html"),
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
const uploads: Array<{ url: string; status: number; body: string }> = [];
page.on("response", async (resp) => {
  const u = resp.url();
  if (!/uploadfile|\/qrs\/extension\//i.test(u)) return;
  let body = "";
  try {
    body = (await resp.text()).slice(0, 400);
  } catch {
    /* */
  }
  uploads.push({
    url: u.replace(/^https?:\/\/[^/]+/, ""),
    status: resp.status(),
    body,
  });
});
await page.goto(editorUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForTimeout(10000);

const result = await page.evaluate(async (payload) => {
  const deadline = Date.now() + 60000;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sc: any = null;
  while (Date.now() < deadline) {
    for (const el of Array.from(document.querySelectorAll(".ng-scope"))) {
      // @ts-expect-error angular
      const s = window.angular && window.angular.element(el).scope();
      if (s && s.assets && s.editors && s.editors.mashupEditor_2) {
        sc = s;
        break;
      }
    }
    if (sc && sc.editors.mashupEditor_2.codeMirror) break;
    await new Promise((r) => setTimeout(r, 400));
    sc = null;
  }
  if (!sc) return { ok: false, reason: "no-scope" };

  const assetKeys = Object.keys(sc.assets || {});
  const methods = assetKeys.filter((k) => typeof sc.assets[k] === "function");
  const scopeKeys = Object.keys(sc).filter((k) =>
    /save|asset|mashup|file|upload/i.test(k),
  );

  sc.assets.isDirty = function () {
    const f = this.files || {};
    return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
  };
  sc.editors.mashupEditor_2.codeMirror.setValue(payload.js);
  sc.editors.mashupEditor_1.codeMirror.setValue(payload.html);
  if (sc.assets.files["2"]) {
    sc.assets.files["2"].content = payload.js;
    sc.assets.files["2"].isDirty = true;
  }
  if (sc.assets.files["1"]) {
    sc.assets.files["1"].content = payload.html;
    sc.assets.files["1"].isDirty = true;
  }
  try {
    if (typeof sc.$apply === "function") sc.$apply();
  } catch {
    /* */
  }

  const buttons = Array.from(
    document.querySelectorAll("button, a, [role=button]"),
  )
    .map((el) => {
      const btn = el as HTMLButtonElement;
      return {
        text: (btn.textContent || "").trim().slice(0, 50),
        title: btn.getAttribute("title") || "",
        disabled: !!btn.disabled,
        ngClick: btn.getAttribute("ng-click") || btn.getAttribute("data-ng-click") || "",
        classes: String(btn.className || "").slice(0, 100),
      };
    })
    .filter((b) =>
      /save|salvar|publish|publicar|upload/i.test(
        `${b.text} ${b.title} ${b.ngClick} ${b.classes}`,
      ),
    );

  // @ts-expect-error angular
  let injectorInfo: Record<string, unknown> | string = {};
  try {
    // @ts-expect-error angular
    const inj = window.angular.element(document.body).injector();
    const names = [
      "qvSaveService",
      "mashupService",
      "extensionService",
      "assetsService",
      "FileService",
      "qToolbar",
      "qhcp",
    ];
    injectorInfo = {};
    for (const n of names) {
      try {
        const s = inj.get(n);
        injectorInfo[n] = s
          ? Object.keys(s)
              .concat(
                Object.getOwnPropertyNames(Object.getPrototypeOf(s) || {}).filter(
                  (k) => k !== "constructor",
                ),
              )
              .filter((k, i, a) => a.indexOf(k) === i)
              .slice(0, 30)
          : null;
      } catch {
        injectorInfo[n] = "missing";
      }
    }
  } catch (e) {
    injectorInfo = String(e);
  }

  // tenta achar save em parents
  const parentFns: string[] = [];
  let p = sc.$parent;
  let depth = 0;
  while (p && depth < 8) {
    for (const k of Object.keys(p)) {
      if (/save|upload|publish/i.test(k) && typeof p[k] === "function") {
        parentFns.push(`parent${depth}.${k}`);
      }
    }
    p = p.$parent;
    depth++;
  }

  const btn = Array.from(document.querySelectorAll("button, a")).find((el) => {
    const t = (el.textContent || "").trim();
    const title = el.getAttribute("title") || "";
    return /^Save$/i.test(t) || /^Salvar$/i.test(t) || /Save/i.test(title);
  }) as HTMLButtonElement | undefined;

  let clicked = false;
  let btnState = null;
  if (btn) {
    btnState = {
      text: (btn.textContent || "").trim(),
      disabled: !!btn.disabled,
      ngClick: btn.getAttribute("ng-click") || "",
      outer: btn.outerHTML.slice(0, 300),
    };
    btn.disabled = false;
    btn.removeAttribute("disabled");
    btn.classList.remove("disabled");
    btn.click();
    clicked = true;
    await new Promise((r) => setTimeout(r, 8000));
  }

  return {
    methods,
    scopeKeys,
    parentFns,
    buttons,
    injectorInfo,
    clicked,
    btnState,
    dirtyFn: sc.assets.isDirty(),
  };
}, { js, html });

await page.waitForTimeout(2000);
console.log(JSON.stringify({ result, uploads }, null, 2));
await browser.close();
