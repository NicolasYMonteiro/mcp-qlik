/**
 * Sobe fatias do JS via Dev Hub Save (só arquivo 2) para achar o trecho que o WAF bloqueia.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium, type Page } from "playwright";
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

async function cookiesFor(hostName: string) {
  const jar = await warmCookieJar(
    hostName,
    "",
    normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || ""),
  );
  return jar
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf("=");
      return {
        name: p.slice(0, i).trim(),
        value: p.slice(i + 1).trim(),
        domain: hostName,
        path: "/",
        secure: true,
        sameSite: "Lax" as const,
      };
    });
}

async function tryUpload(page: Page, content: string) {
  const uploads: Array<{ status: number; body: string; attack?: string | null }> =
    [];
  const onResp = async (resp: import("playwright").Response) => {
    const u = resp.url();
    if (!/uploadfile.*\.js/i.test(u) && !/externalpath=.*\.js/i.test(u)) return;
    let body = "";
    try {
      body = (await resp.text()).slice(0, 500);
    } catch {
      /* */
    }
    const attack = (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null;
    uploads.push({ status: resp.status(), body, attack });
  };
  page.on("response", onResp);
  try {
    const r = await page.evaluate(async (js) => {
      const deadline = Date.now() + 45000;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let sc: any = null;
      while (Date.now() < deadline) {
        for (const el of Array.from(document.querySelectorAll(".ng-scope"))) {
          // @ts-expect-error angular
          const s = window.angular && window.angular.element(el).scope();
          if (s?.assets?.editors?.mashupEditor_2?.codeMirror) {
            sc = s;
            break;
          }
        }
        if (sc) break;
        await new Promise((x) => setTimeout(x, 300));
      }
      if (!sc) return { ok: false, reason: "no-scope" };
      sc.assets.isDirty = function () {
        const f = this.files || {};
        return Object.keys(f).some((k) => !!(f[k] && f[k].isDirty));
      };
      sc.editors.mashupEditor_2.codeMirror.setValue(js);
      if (sc.assets.files["2"]) {
        sc.assets.files["2"].content = js;
        sc.assets.files["2"].isDirty = true;
      }
      // só JS dirty; HTML limpo
      if (sc.assets.files["1"]) sc.assets.files["1"].isDirty = false;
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
      await new Promise((x) => setTimeout(x, 7000));
      return { ok: true, bytes: js.length };
    }, content);
    await page.waitForTimeout(1500);
    return { evaluate: r, uploads };
  } finally {
    page.off("response", onResp);
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(await cookiesFor(host));
    const page = await context.newPage();
    await page.goto(editorUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await page.waitForTimeout(8000);

    // 1) baseline: publicado atual (do editor, sem mudar)
    const baseline = await page.evaluate(() => {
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
      return sc ? sc.editors.mashupEditor_2.codeMirror.getValue() : "";
    });
    writeFileSync(
      join(mcpRoot, "../docs/_live/_editor-baseline.js"),
      baseline,
      "utf8",
    );

    const trials: Array<{
      label: string;
      bytes: number;
      status: number | null;
      attack: string | null;
    }> = [];

    async function trial(label: string, content: string) {
      const res = await tryUpload(page, content);
      const u = res.uploads[0];
      const row = {
        label,
        bytes: content.length,
        status: u?.status ?? null,
        attack: u?.attack ?? null,
      };
      trials.push(row);
      console.log(JSON.stringify(row));
      return row;
    }

    await trial("baseline-reupload", baseline);
    await trial("full-patched", patched);

    // se baseline ok e patched bloqueia: bisect por linhas
    const baseOk = trials[0]?.status === 201;
    const patchBlocked = trials[1]?.status === 500;
    if (baseOk && patchBlocked) {
      const lines = patched.split("\n");
      let lo = 0;
      let hi = lines.length;
      // growing prefix until block
      let left = 0;
      let right = lines.length;
      while (left + 1 < right) {
        const mid = Math.floor((left + right) / 2);
        const chunk = lines.slice(0, mid).join("\n") + "\n/*bisect*/";
        const r = await trial(`prefix-0..${mid}`, chunk);
        if (r.status === 500) right = mid;
        else left = mid;
      }
      // narrow to ~40 lines around boundary
      const start = Math.max(0, left - 5);
      const end = Math.min(lines.length, right + 5);
      const suspect = lines.slice(start, end).join("\n");
      writeFileSync(
        join(mcpRoot, "../docs/_live/_waf-suspect.js"),
        suspect,
        "utf8",
      );
      console.log(
        JSON.stringify({
          boundaryLine: right,
          suspectStart: start + 1,
          suspectEnd: end,
          suspectPreview: suspect.slice(0, 800),
        }),
      );

      // also try: baseline + only new unique regions (arbo)
      const arboOnly = baseline
        .replace(
          /{ key: 'notificados'[\s\S]*?{ key: 'obitosArbo'[^}]+}/,
          `{ key: 'notificados', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Casos notificados', decimais: 0 },
      { key: 'arboMedia', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Média', decimais: 0, tipo: 'arbo-aggr', aggr: 'avg' },
      { key: 'arboMaxima', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Máxima', decimais: 0, tipo: 'arbo-aggr', aggr: 'max' }`,
        );
      if (arboOnly !== baseline) {
        await trial("baseline-plus-defs-only", arboOnly);
      }
    } else if (!baseOk) {
      console.log(
        JSON.stringify({
          note: "baseline também bloqueado — WAF bloqueia JS em geral neste momento",
        }),
      );
    }

    writeFileSync(
      join(mcpRoot, "../docs/_live/_waf-bisect-log.json"),
      JSON.stringify(trials, null, 2),
      "utf8",
    );
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
