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
const html = readFileSync(
  join(mcpRoot, "../docs/_live/Painel_Geral_do_Secretario.patched.html"),
  "utf8",
);

console.log(
  JSON.stringify({
    localJsBytes: patched.length,
    localHasArbo: patched.includes("arboMedia"),
    localHasReload: patched.includes("reload-time"),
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
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.addCookies(cookies);
  const page = await context.newPage();

  const uploads: Array<{
    file: string;
    status: number;
    body: string;
    attack: string | null;
  }> = [];
  page.on("response", async (resp) => {
    const u = resp.url();
    if (!/uploadfile/i.test(u)) return;
    const file = (u.match(/externalpath=([^&]+)/) || [])[1] || "?";
    let body = "";
    try {
      body = (await resp.text()).slice(0, 400);
    } catch {
      /* */
    }
    uploads.push({
      file: decodeURIComponent(file),
      status: resp.status(),
      body,
      attack: (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null,
    });
  });

  await page.goto(editorUrl, {
    waitUntil: "domcontentloaded",
    timeout: 120000,
  });
  await page.waitForTimeout(10000);

  const saveResult = await page.evaluate(
    async (payload) => {
      const deadline = Date.now() + 60000;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let sc: any = null;
      while (Date.now() < deadline) {
        for (const el of Array.from(document.querySelectorAll(".ng-scope"))) {
          // @ts-expect-error angular
          const s = window.angular && window.angular.element(el).scope();
          if (s?.editors?.mashupEditor_2?.codeMirror) {
            sc = s;
            break;
          }
        }
        if (sc) break;
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!sc) return { ok: false, reason: "no-scope" };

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

      const btn = Array.from(document.querySelectorAll("button")).find((el) =>
        /^Save$/i.test((el.textContent || "").trim()),
      ) as HTMLButtonElement | undefined;
      if (!btn) return { ok: false, reason: "no-btn" };
      btn.disabled = false;
      btn.removeAttribute("disabled");
      btn.click();
      await new Promise((r) => setTimeout(r, 10000));

      // lê de volta do editor
      const jsNow = sc.editors.mashupEditor_2.codeMirror.getValue();
      return {
        ok: true,
        editorHasArbo: jsNow.includes("arboMedia"),
        editorLen: jsNow.length,
      };
    },
    { js: patched, html },
  );

  await page.waitForTimeout(2000);

  // confirma arquivo publicado
  const published = await page.evaluate(async () => {
    const bust = Date.now();
    const r = await fetch(
      `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.js?v=${bust}`,
      { credentials: "include", cache: "no-store" },
    );
    const txt = await r.text();
    return {
      http: r.status,
      len: txt.length,
      hasArboMedia: txt.includes("arboMedia"),
      hasReload: txt.includes("reload-time"),
      hasMaxima: txt.includes("arboMaxima"),
      head: txt.slice(0, 80),
    };
  });

  const htmlPub = await page.evaluate(async () => {
    const r = await fetch(
      `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.html?v=${Date.now()}`,
      { credentials: "include", cache: "no-store" },
    );
    const txt = await r.text();
    return {
      http: r.status,
      jsRef: (txt.match(/Painel_Geral_do_Secretario\.js\?v=[^"']+/) || [])[0] || null,
    };
  });

  const ok =
    uploads.every((u) => u.status >= 200 && u.status < 300 && !u.attack) &&
    published.hasArboMedia &&
    published.hasReload;

  console.log(
    JSON.stringify(
      {
        ok,
        saveResult,
        uploads,
        published,
        htmlPub,
        summary: ok
          ? "JS+HTML publicados com arboMedia e reload-time"
          : `Falha: uploads=${JSON.stringify(uploads.map((u) => [u.file, u.status, u.attack]))} published.hasArbo=${published.hasArboMedia}`,
      },
      null,
      2,
    ),
  );
  if (!ok) process.exitCode = 2;
} finally {
  await browser.close();
}
