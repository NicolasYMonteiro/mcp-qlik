/**
 * Média/máxima Casos Notificados via Angular app handle no Chromium.
 * Também tenta Avg/Max(Aggr) no engine.
 */
import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const injectPath = join(root, "scripts", ".cookie-inject.json");
const APP = "2a77545d-4013-4be8-a89e-5c22bb94392b";
const SHEET = "63d45627-d52a-45f3-8f60-f0d257dc9d37";
const MEASURE = "PzyaHm";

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
    await page.waitForTimeout(10000);

    // limpa seleções
    const clearBtn = page.locator('button[title*="Clear"]').first();
    if (await clearBtn.count()) {
      try {
        await clearBtn.click({ timeout: 2000 });
        await page.waitForTimeout(2500);
      } catch {
        /* ignore */
      }
    }

    const result = await page.evaluate(
      new Function(
        "measureId",
        `return (async () => {
        let app = null;
        const nodes = document.querySelectorAll(".qv-object, .qvt-sheet, body");
        for (const n of nodes) {
          try {
            const scope = window.angular.element(n).scope();
            let s = scope;
            for (let i = 0; i < 12 && s; i++) {
              if (s.app) { app = s.app; break; }
              s = s.$parent;
            }
            if (app) break;
          } catch (e) {}
        }
        if (!app) throw new Error("app ausente");
        const model = typeof app.createGenericObject === "function" ? app : (app.model || app);
        const createFn = model.createGenericObject || model.createSessionObject;
        if (!createFn) throw new Error("sem createGenericObject");
        const create = function(def) { return createFn.call(model, def); };

        let measureDef = "";
        let measureTitle = null;
        try {
          const getter = app.getMeasure || (model.getMeasure && model.getMeasure.bind(model));
          if (getter) {
            const m = await getter.call(app.getMeasure ? app : model, measureId);
            const ml = await m.getLayout();
            measureDef = String((ml.qMeasure && ml.qMeasure.qDef) || "");
            measureTitle = (ml.qMeasure && (ml.qMeasure.qLabel || ml.qMeasure.qLabelExpression)) || null;
          }
        } catch (e) {}

        const serie = await create({
          qInfo: { qType: "arbo-serie" },
          qHyperCubeDef: {
            qDimensions: [{
              qDef: { qFieldDefs: ["Ano"], qSortCriterias: [{ qSortByNumeric: 1 }] },
              qNullSuppression: true,
            }],
            qMeasures: [{ qLibraryId: measureId, qDef: { qDef: "" } }],
            qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 50 }],
          },
        });
        const serieLay = await serie.getLayout();
        const matrix = (serieLay.qHyperCube && serieLay.qHyperCube.qDataPages && serieLay.qHyperCube.qDataPages[0] && serieLay.qHyperCube.qDataPages[0].qMatrix) || [];
        const porAno = matrix.map((row) => ({
          ano: row[0] && row[0].qText,
          qText: row[1] && row[1].qText,
          qNum: row[1] && typeof row[1].qNum === "number" ? row[1].qNum : null,
        }));

        let engineAgg = null;
        if (measureDef) {
          const agg = await create({
            qInfo: { qType: "arbo-agg" },
            qHyperCubeDef: {
              qDimensions: [],
              qMeasures: [
                { qDef: { qDef: "Avg(Aggr(" + measureDef + ", Ano))", qLabel: "media" } },
                { qDef: { qDef: "Max(Aggr(" + measureDef + ", Ano))", qLabel: "maxima" } },
              ],
              qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 1 }],
            },
          });
          const aggLay = await agg.getLayout();
          const row = (aggLay.qHyperCube && aggLay.qHyperCube.qGrandTotalRow) ||
            (aggLay.qHyperCube && aggLay.qHyperCube.qDataPages && aggLay.qHyperCube.qDataPages[0] && aggLay.qHyperCube.qDataPages[0].qMatrix[0]) || [];
          engineAgg = {
            media: { qText: row[0] && row[0].qText, qNum: row[0] && row[0].qNum },
            maxima: { qText: row[1] && row[1].qText, qNum: row[1] && row[1].qNum },
            err: aggLay.qHyperCube && (aggLay.qHyperCube.qError || (aggLay.qHyperCube.qMeasureInfo && aggLay.qHyperCube.qMeasureInfo.map(function(m){return m.qError;}))),
          };
        }

        const numsAll = porAno.map((r) => r.qNum).filter((n) => typeof n === "number" && Number.isFinite(n));
        const anos = porAno.filter((r) => /^\\d{4}$/.test(String(r.ano || "")));
        const numsAnos = anos.map((r) => r.qNum).filter((n) => typeof n === "number" && Number.isFinite(n));
        const maxAll = Math.max.apply(null, numsAll);
        const maxAnos = Math.max.apply(null, numsAnos);
        return {
          measureTitle,
          measureDefPresent: Boolean(measureDef),
          engineAgg,
          porAno,
          local: {
            todos: {
              n: numsAll.length,
              media: numsAll.reduce((a,b)=>a+b,0) / numsAll.length,
              maxima: maxAll,
              maxAno: (porAno.find((r) => r.qNum === maxAll) || {}).ano || null,
            },
            soAnos: {
              n: numsAnos.length,
              media: numsAnos.reduce((a,b)=>a+b,0) / numsAnos.length,
              maxima: maxAnos,
              maxAno: (anos.find((r) => r.qNum === maxAnos) || {}).ano || null,
            },
          },
        };
      })()`,
      ) as (measureId: string) => Promise<unknown>,
      MEASURE,
    );

    console.log(JSON.stringify(result, null, 2));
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
