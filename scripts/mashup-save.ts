import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadEnv({ path: join(root, ".env") });

const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const patchPath = join(root, "..", "docs", "_apply-arbo-media-max-reload.js");

async function main() {
  const { readFileSync } = await import("node:fs");
  const patchSource = readFileSync(patchPath, "utf8");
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
    await page.goto(editorUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await page.waitForTimeout(10000);

    const result = await page.evaluate(async (src) => {
      const deadline = Date.now() + 60000;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let sc: any = null;
      while (Date.now() < deadline) {
        const all = document.querySelectorAll(".ng-scope");
        for (let i = 0; i < all.length; i++) {
          // @ts-expect-error angular
          const s = window.angular && window.angular.element(all[i]).scope();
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

      // eslint-disable-next-line no-eval
      const patchResult = eval(src);

      // força dirty + digest Angular (Save só habilita com isDirty no scope)
      try {
        if (sc.assets.files["1"]) sc.assets.files["1"].isDirty = true;
        if (sc.assets.files["2"]) sc.assets.files["2"].isDirty = true;
        sc.assets.isDirty = true;
        if (typeof sc.$apply === "function") sc.$apply();
        else if (sc.$root && typeof sc.$root.$apply === "function") sc.$root.$apply();
      } catch {
        /* digest em curso */
      }
      await new Promise((r) => setTimeout(r, 800));

      const assetKeys = sc.assets ? Object.keys(sc.assets) : [];
      const fileKeys = sc.assets && sc.assets.files ? Object.keys(sc.assets.files) : [];
      const dirty = fileKeys.map((k: string) => ({
        k,
        isDirty: !!(sc.assets.files[k] && sc.assets.files[k].isDirty),
      }));

      // tenta clicar Save no DOM
      const findSave = () =>
        Array.from(document.querySelectorAll("button, a")).find((el) => {
          const t = ((el.textContent || "") + " " + (el.getAttribute("title") || "")).trim();
          return /^save$/i.test((el.textContent || "").trim()) || /save/i.test(el.getAttribute("title") || "");
        }) as HTMLButtonElement | undefined;

      let btn = findSave();
      let clicked = false;
      let saveErr = null;
      if (btn && btn.disabled) {
        try {
          btn.disabled = false;
          btn.removeAttribute("disabled");
          btn.classList.remove("disabled");
        } catch {
          /* ignore */
        }
      }
      if (btn) {
        btn.click();
        clicked = true;
        await new Promise((r) => setTimeout(r, 4000));
      }

      // fallback: método no prototype / mashup service
      let saveVia = null;
      try {
        // @ts-expect-error qvangular
        const inj = window.qvangular || window.angular;
        void inj;
        if (sc.mashup && typeof sc.mashup.save === "function") {
          await sc.mashup.save();
          saveVia = "sc.mashup.save";
        }
      } catch (e) {
        saveErr = String((e as Error)?.message || e);
      }

      btn = findSave();
      return {
        ok: true,
        patchResult,
        assetKeys,
        dirty,
        assetsIsDirty: !!sc.assets.isDirty,
        clicked,
        saveVia,
        saveErr,
        btnText: btn ? (btn.textContent || "").trim().slice(0, 40) : null,
        btnDisabled: btn ? !!btn.disabled : null,
      };
    }, patchSource);

    console.log(JSON.stringify(result, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
