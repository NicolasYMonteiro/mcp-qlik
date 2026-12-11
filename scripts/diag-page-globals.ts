import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const injectPath = join(root, "scripts", ".cookie-inject.json");
const APP = "2a77545d-4013-4be8-a89e-5c22bb94392b";
const SHEET = "63d45627-d52a-45f3-8f60-f0d257dc9d37";

type Inject = { host: string; cookies: Array<{ name: string; value: string }> };

async function main() {
  const inject = JSON.parse(readFileSync(injectPath, "utf8")) as Inject;
  const url = `https://${inject.host}/sense/app/${APP}/sheet/${SHEET}/state/analysis`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(
      inject.cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: inject.host,
        path: "/",
        secure: true,
        sameSite: "Lax" as const,
      })),
    );
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForTimeout(12000);

    const info = await page.evaluate(
      new Function(`return (async () => {
        const keys = Object.keys(window).filter((k) =>
          /qlik|require|enigma|angular|sense/i.test(k)
        );
        let requireOk = false;
        let qlikType = null;
        let requireErr = null;
        try {
          if (typeof window.require === "function") {
            requireOk = true;
            qlikType = await new Promise((resolve) => {
              try {
                window.require(
                  ["js/qlik"],
                  (q) => resolve(q ? typeof q + ":" + Object.keys(q).slice(0, 12).join(",") : "null"),
                  (e) => resolve("errCb:" + String(e)),
                );
                setTimeout(() => resolve("timeout"), 8000);
              } catch (e) {
                resolve("throw:" + String(e));
              }
            });
          }
        } catch (e) {
          requireErr = String(e);
        }

        // tenta abrir WSS a partir do browser
        let wsProbe = null;
        try {
          wsProbe = await new Promise((resolve) => {
            const ws = new WebSocket("wss://" + location.host + "/app/" + ${JSON.stringify(APP)});
            const t = setTimeout(() => {
              try { ws.close(); } catch (e) {}
              resolve({ state: "timeout", ready: ws.readyState });
            }, 8000);
            ws.onopen = () => {
              clearTimeout(t);
              ws.close();
              resolve({ state: "open", ready: 1 });
            };
            ws.onerror = () => {
              clearTimeout(t);
              resolve({ state: "error", ready: ws.readyState });
            };
            ws.onclose = (ev) => {
              clearTimeout(t);
              resolve({ state: "close", code: ev.code, reason: String(ev.reason || "").slice(0, 80) });
            };
          });
        } catch (e) {
          wsProbe = { state: "throw", msg: String(e) };
        }

        const bodyText = (document.body && document.body.innerText || "").slice(0, 500);
        return {
          title: document.title,
          href: location.href,
          keys,
          requireOk,
          qlikType,
          requireErr,
          wsProbe,
          bodyText,
        };
      })()`) as () => Promise<unknown>,
    );
    console.log(JSON.stringify(info, null, 2));
  } finally {
    await browser.close();
    try {
      unlinkSync(injectPath);
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
