/**
 * Lê Casos Notificados (média/máxima) via Chromium + Capability API.
 * Contorna WAF/proxy que bloqueia WSS do Node (403) mantendo a sessão HTTP.
 * Não imprime cookies.
 */
import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const injectPath = join(root, "scripts", ".cookie-inject.json");

const APP = "2a77545d-4013-4be8-a89e-5c22bb94392b";
const MEASURE = "PzyaHm";
const SHEET = "63d45627-d52a-45f3-8f60-f0d257dc9d37";

type Inject = {
  host: string;
  cookies: Array<{ name: string; value: string }>;
};

async function waitForQlik(page: Page, timeoutMs = 90000): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        require?: (deps: string[], cb: (qlik: unknown) => void) => void;
        qlik?: unknown;
      };
      return typeof w.require === "function" || Boolean(w.qlik);
    },
    { timeout: timeoutMs },
  );
}

async function engineQuery(page: Page): Promise<unknown> {
  // String evita helper `__name` do esbuild/tsx dentro do page.evaluate
  const browserFn = `async ({ appId, measureId }) => {
    const loadQlik = () =>
      new Promise((resolve, reject) => {
        const w = window;
        if (w.qlik) {
          resolve(w.qlik);
          return;
        }
        if (!w.require) {
          reject(new Error("require/qlik ausente na página"));
          return;
        }
        try {
          w.require(
            ["js/qlik"],
            (qlik) => resolve(qlik),
            (err) => reject(err || new Error("require js/qlik falhou")),
          );
        } catch (err) {
          reject(err);
        }
      });

    const qlik = await loadQlik();
    if (typeof qlik.setOnError === "function") {
      qlik.setOnError(() => undefined);
    }

    let app;
    try {
      app = typeof qlik.currApp === "function" ? qlik.currApp() : qlik.openApp(appId);
    } catch (e) {
      app = qlik.openApp(appId);
    }

    const kpi = await app.createGenericObject({
      qInfo: { qType: "arbo-kpi" },
      qHyperCubeDef: {
        qDimensions: [],
        qMeasures: [{ qLibraryId: measureId, qDef: { qDef: "" } }],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }],
      },
    });
    const kpiLay = await kpi.getLayout();
    const kpiCell =
      (kpiLay.qHyperCube &&
        kpiLay.qHyperCube.qGrandTotalRow &&
        kpiLay.qHyperCube.qGrandTotalRow[0]) ||
      (kpiLay.qHyperCube &&
        kpiLay.qHyperCube.qDataPages &&
        kpiLay.qHyperCube.qDataPages[0] &&
        kpiLay.qHyperCube.qDataPages[0].qMatrix &&
        kpiLay.qHyperCube.qDataPages[0].qMatrix[0] &&
        kpiLay.qHyperCube.qDataPages[0].qMatrix[0][0]) ||
      null;

    const serie = await app.createGenericObject({
      qInfo: { qType: "arbo-serie" },
      qHyperCubeDef: {
        qDimensions: [
          {
            qDef: { qFieldDefs: ["Ano"], qSortCriterias: [{ qSortByNumeric: 1 }] },
            qNullSuppression: true,
          },
        ],
        qMeasures: [{ qLibraryId: measureId, qDef: { qDef: "" } }],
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
    const porAno = matrix.map((row) => ({
      ano: row[0] ? row[0].qText : null,
      qText: row[1] ? row[1].qText : null,
      qNum:
        row[1] && typeof row[1].qNum === "number" && Number.isFinite(row[1].qNum)
          ? row[1].qNum
          : null,
    }));

    let measureDef = "";
    let measureTitle =
      (kpiLay.qHyperCube &&
        kpiLay.qHyperCube.qMeasureInfo &&
        kpiLay.qHyperCube.qMeasureInfo[0] &&
        kpiLay.qHyperCube.qMeasureInfo[0].qFallbackTitle) ||
      null;
    try {
      if (typeof app.getMeasure === "function") {
        const m = await app.getMeasure(measureId);
        const ml = await m.getLayout();
        measureDef = String((ml.qMeasure && ml.qMeasure.qDef) || "");
        measureTitle = (ml.qMeasure && ml.qMeasure.qLabel) || measureTitle;
      }
    } catch (e) {}

    let media = null;
    let maxima = null;
    if (measureDef) {
      const agg = await app.createGenericObject({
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
      const row =
        (aggLay.qHyperCube && aggLay.qHyperCube.qGrandTotalRow) ||
        (aggLay.qHyperCube &&
          aggLay.qHyperCube.qDataPages &&
          aggLay.qHyperCube.qDataPages[0] &&
          aggLay.qHyperCube.qDataPages[0].qMatrix &&
          aggLay.qHyperCube.qDataPages[0].qMatrix[0]) ||
        [];
      const cell = (c) => ({
        qText: c && c.qText != null ? c.qText : null,
        qNum: c && typeof c.qNum === "number" && Number.isFinite(c.qNum) ? c.qNum : null,
      });
      media = cell(row[0]);
      maxima = cell(row[1]);
      try {
        if (agg.close) await agg.close();
      } catch (e) {}
    }

    if ((!media || (media.qNum == null && media.qNum !== 0)) || (!maxima || (maxima.qNum == null && maxima.qNum !== 0))) {
      const nums = porAno.map((r) => r.qNum).filter((n) => typeof n === "number" && Number.isFinite(n));
      if (nums.length) {
        const sum = nums.reduce((a, b) => a + b, 0);
        media = { qText: String(sum / nums.length), qNum: sum / nums.length };
        maxima = { qText: String(Math.max.apply(null, nums)), qNum: Math.max.apply(null, nums) };
      }
    }

    try {
      if (kpi.close) await kpi.close();
      if (serie.close) await serie.close();
    } catch (e) {}

    return {
      title: window.document.title,
      href: window.location.href,
      measureTitle,
      atual: {
        qText: kpiCell && kpiCell.qText != null ? kpiCell.qText : null,
        qNum:
          kpiCell && typeof kpiCell.qNum === "number" && Number.isFinite(kpiCell.qNum)
            ? kpiCell.qNum
            : null,
      },
      porAno,
      media,
      maxima,
      measureDefPresent: Boolean(measureDef),
    };
  }`;

  return page.evaluate(
    new Function(
      "args",
      `return (${browserFn})(args);`,
    ) as (args: { appId: string; measureId: string }) => Promise<unknown>,
    { appId: APP, measureId: MEASURE },
  );
}

async function main(): Promise<void> {
  const inject = JSON.parse(readFileSync(injectPath, "utf8")) as Inject;
  if (!inject.cookies?.length) throw new Error("cookie-inject vazio");

  const url = `https://${inject.host}/sense/app/${APP}/sheet/${SHEET}/state/analysis`;
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });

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
        httpOnly: c.name.toLowerCase().includes("session"),
        sameSite: "Lax" as const,
      })),
    );

    const page = await context.newPage();
    const resp = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    console.log(
      JSON.stringify({
        navStatus: resp?.status() ?? null,
        finalUrl: page.url(),
        title: await page.title(),
      }),
    );

    if (/internal_forms_authentication|login/i.test(page.url())) {
      throw new Error(
        "Sessão rejeitada pelo browser (redirecionou para login). Atualize QLIK_SESSION_COOKIE no .env.",
      );
    }

    await waitForQlik(page);
    // dá tempo do app abrir o doc via WSS do Chromium
    await page.waitForTimeout(8000);

    const result = await engineQuery(page);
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

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
  try {
    unlinkSync(injectPath);
  } catch {
    /* ignore */
  }
});
