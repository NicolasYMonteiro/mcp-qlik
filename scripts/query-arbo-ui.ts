/**
 * Lê Casos Notificados via UI do Sense (Chromium).
 * Limpa filtro Ano, captura série do gráfico e calcula média/máxima.
 * Não imprime cookies.
 */
import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const injectPath = join(root, "scripts", ".cookie-inject.json");
const APP = "2a77545d-4013-4be8-a89e-5c22bb94392b";
const SHEET = "63d45627-d52a-45f3-8f60-f0d257dc9d37";

type Inject = { host: string; cookies: Array<{ name: string; value: string }> };

function parseBrNumber(text: string): number | null {
  const t = text.replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

async function main() {
  const inject = JSON.parse(readFileSync(injectPath, "utf8")) as Inject;
  const url = `https://${inject.host}/sense/app/${APP}/sheet/${SHEET}/state/analysis`;
  const browser = await chromium.launch({ headless: true });
  const wsUrls: string[] = [];

  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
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
    page.on("websocket", (ws) => {
      wsUrls.push(ws.url().replace(/([?&](X-Qlik-Session|QLIKTICKET|ticket)=)[^&]+/gi, "$1***"));
    });

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForTimeout(10000);

    const before = await page.evaluate(
      new Function(`return (() => {
        const text = document.body ? document.body.innerText : "";
        const m = text.match(/Casos Notificados\\s*([\\d.]+)/);
        const ano = text.match(/\\bAno\\b[\\s\\S]{0,40}?(\\d{4})/);
        return {
          title: document.title,
          notificadosText: m ? m[1] : null,
          anoHint: ano ? ano[1] : null,
          hasClear: /clear|limpar|selections/i.test(text),
        };
      })()`) as () => unknown,
    );
    console.log("before", JSON.stringify(before));
    console.log(
      "wsUrls",
      JSON.stringify([...new Set(wsUrls)].slice(0, 10)),
    );

    // Tenta limpar seleções via botão padrão do Sense / current selections
    const clearSelectors = [
      'button[tid="current-selections-clear"]',
      '[tid="clear-all-selections"]',
      'button[title*="Clear"]',
      'button[aria-label*="Clear"]',
      'button[title*="Limpar"]',
      'button[aria-label*="Limpar"]',
      '.qv-selections-bar button',
    ];
    for (const sel of clearSelectors) {
      const el = page.locator(sel).first();
      if (await el.count()) {
        try {
          await el.click({ timeout: 2000 });
          await page.waitForTimeout(2500);
          console.log("clicked", sel);
          break;
        } catch {
          /* try next */
        }
      }
    }

    // Alternativa: clicar no Ano selecionado (2026) para desmarcar
    try {
      const anoChip = page.getByText("2026", { exact: true }).first();
      if (await anoChip.count()) {
        await anoChip.click({ timeout: 2000 });
        await page.waitForTimeout(3000);
        console.log("toggled 2026 chip");
      }
    } catch {
      /* ignore */
    }

    // Extração via Angular/qvangular se disponível
    const engineish = await page.evaluate(
      new Function(`return (async () => {
        const out = { path: null, measure: null, serie: null, err: null };
        try {
          const root = document.querySelector(".qvt-sheet") || document.body;
          // procura global do app atual em QlikMain / angular
          const inj = window.angular && document.querySelector("[ng-app], .qv-panel-stage, qv-app");
          let app = null;
          if (window.QlikMain && window.QlikMain.getCurrentApp) {
            app = window.QlikMain.getCurrentApp();
            out.path = "QlikMain.getCurrentApp";
          }
          if (!app && window.require) {
            const q = await new Promise((resolve) => {
              window.require(["js/qlik"], (mod) => resolve(mod), () => resolve(null));
              setTimeout(() => resolve(null), 3000);
            });
            if (q && q.currApp) {
              try { app = q.currApp(document); out.path = "require.currApp(doc)"; } catch (e) {}
              try { if (!app) { app = q.currApp(); out.path = "require.currApp()"; } } catch (e) {}
            }
          }
          // percorre scopes angular
          if (!app && window.angular) {
            const nodes = document.querySelectorAll(".qv-object, .qvt-sheet, body");
            for (const n of nodes) {
              try {
                const scope = window.angular.element(n).scope();
                let s = scope;
                for (let i = 0; i < 12 && s; i++) {
                  if (s.backendApi || (s.layout && s.layout.qHyperCube) || s.app) {
                    if (s.app) { app = s.app; out.path = "angular.scope.app"; break; }
                  }
                  s = s.$parent;
                }
                if (app) break;
              } catch (e) {}
            }
          }

          if (!app) {
            out.err = "app handle não encontrado";
            return out;
          }

          const model =
            typeof app.createGenericObject === "function"
              ? app
              : app.model || app;

          const create =
            model.createGenericObject ||
            model.createSessionObject ||
            (app.createCube && ((def) => new Promise((res, rej) => {
              app.createCube(def, (reply) => res({ getLayout: async () => reply, close: async () => {} }));
            })));

          if (!create) {
            out.err = "sem createGenericObject";
            return out;
          }

          const kpi = await create.call(model, {
            qInfo: { qType: "arbo-kpi" },
            qHyperCubeDef: {
              qDimensions: [],
              qMeasures: [{ qLibraryId: "PzyaHm", qDef: { qDef: "" } }],
              qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }],
            },
          });
          const kpiLay = await kpi.getLayout();
          const cell =
            (kpiLay.qHyperCube && kpiLay.qHyperCube.qGrandTotalRow && kpiLay.qHyperCube.qGrandTotalRow[0]) ||
            (kpiLay.qHyperCube && kpiLay.qHyperCube.qDataPages && kpiLay.qHyperCube.qDataPages[0] && kpiLay.qHyperCube.qDataPages[0].qMatrix[0][0]);
          out.measure = {
            title:
              kpiLay.qHyperCube &&
              kpiLay.qHyperCube.qMeasureInfo &&
              kpiLay.qHyperCube.qMeasureInfo[0] &&
              kpiLay.qHyperCube.qMeasureInfo[0].qFallbackTitle,
            qText: cell && cell.qText,
            qNum: cell && cell.qNum,
          };

          const serie = await create.call(model, {
            qInfo: { qType: "arbo-serie" },
            qHyperCubeDef: {
              qDimensions: [
                {
                  qDef: { qFieldDefs: ["Ano"], qSortCriterias: [{ qSortByNumeric: 1 }] },
                  qNullSuppression: true,
                },
              ],
              qMeasures: [{ qLibraryId: "PzyaHm", qDef: { qDef: "" } }],
              qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 50 }],
            },
          });
          const serieLay = await serie.getLayout();
          const matrix =
            (serieLay.qHyperCube &&
              serieLay.qHyperCube.qDataPages &&
              serieLay.qHyperCube.qDataPages[0] &&
              serieLay.qHyperCube.qDataPages[0].qMatrix) ||
            [];
          out.serie = matrix.map((row) => ({
            ano: row[0] && row[0].qText,
            qText: row[1] && row[1].qText,
            qNum: row[1] && row[1].qNum,
          }));
          return out;
        } catch (e) {
          out.err = String(e && e.message ? e.message : e);
          return out;
        }
      })()`) as () => Promise<unknown>,
    );
    console.log("engineish", JSON.stringify(engineish, null, 2));

    const afterText = await page.evaluate(
      new Function(
        `return document.body ? document.body.innerText.slice(0, 1200) : ""`,
      ) as () => string,
    );

    const notifMatch = afterText.match(/Casos Notificados\s*([\d.]+)/);
    const notificadosUi = notifMatch ? parseBrNumber(notifMatch[1]) : null;

    // tenta ler números próximos a anos no texto
    const yearPairs: Array<{ ano: string; val: number }> = [];
    const yearRe = /\b(20\d{2})\b/g;
    // fallback: só reporta UI atual
    console.log(
      JSON.stringify(
        {
          notificadosUi,
          notificadosUiText: notifMatch ? notifMatch[1] : null,
          yearPairs,
          snippet: afterText.slice(0, 400).replace(/\s+/g, " "),
        },
        null,
        2,
      ),
    );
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
