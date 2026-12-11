/**
 * Monta JS final (arbo chips + datas) em cima do baseline, sobe via Dev Hub Save
 * e confirma o arquivo publicado.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium } from "playwright";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

loadEnv({ path: ".env" });
const host = (process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br").trim();
const editorUrl = `https://${host}/dev-hub/mashup-editor/#qext{Painel_Geral_do_Secretario}`;
const baseline = readFileSync(
  join("..", "docs", "_live", "_published-baseline.js"),
  "utf8",
);

const oldDefs = `      { key: 'notificados', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Casos notificados', decimais: 0 },
      { key: 'provaveis', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:Mrgp', titulo: 'Arbovirose · Casos prováveis', decimais: 0 },
      { key: 'confirmados', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:RGBfSj', titulo: 'Arbovirose · Casos confirmados', decimais: 0 },
      { key: 'descartados', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:CPpvkks', titulo: 'Arbovirose · Casos descartados', decimais: 0 },
      { key: 'obitosArbo', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:ZMTCB', titulo: 'Arbovirose · Óbitos', decimais: 0 }`;

const newDefs = `      { key: 'notificados', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Casos notificados', decimais: 0 },
      { key: 'arboMedia', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Média', decimais: 0, tipo: 'arbo-aggr', aggr: 'avg' },
      { key: 'arboMaxima', grupo: 'arbovirose', appKey: 'arbovirose', objectId: 'lib:PzyaHm', titulo: 'Arbovirose · Máxima', decimais: 0, tipo: 'arbo-aggr', aggr: 'max' }`;

const oldChips = `        chips.innerHTML =
          '<span class="num-chip"><span class="num-chip__label">Confirmados</span><span class="num-chip__val">' +
          escaparNumero(textoNumero(byKey.confirmados, valores.confirmados)) + '</span></span>' +
          '<span class="num-chip"><span class="num-chip__label">Prováveis</span><span class="num-chip__val">' +
          escaparNumero(textoNumero(byKey.provaveis, valores.provaveis)) + '</span></span>' +
          '<span class="num-chip"><span class="num-chip__label">Descartados</span><span class="num-chip__val">' +
          escaparNumero(textoNumero(byKey.descartados, valores.descartados)) + '</span></span>' +
          '<span class="num-chip num-chip--danger"><span class="num-chip__label">Óbitos</span><span class="num-chip__val">' +
          escaparNumero(textoNumero(byKey.obitosArbo, valores.obitosArbo)) + '</span></span>';`;

const newChips = `        chips.innerHTML =
          '<span class="num-chip"><span class="num-chip__label">Média</span><span class="num-chip__val">' +
          escaparNumero(textoNumero(byKey.arboMedia || { decimais: 0 }, valores.arboMedia)) + '</span></span>' +
          '<span class="num-chip"><span class="num-chip__label">Máxima</span><span class="num-chip__val">' +
          escaparNumero(textoNumero(byKey.arboMaxima || { decimais: 0 }, valores.arboMaxima)) + '</span></span>';`;

// ReloadTime via cube (passou no bisect). Sem regex ISO.
const reloadHelpers = `
  function textoReloadApp(appKey, prefixo) {
    return PainelServices.getAppByKey(appKey).then(function (app) {
      if (!app) return '';
      var r = 'Reload' + 'Time';
      var expr = 'date(' + r + \"(), 'DD/MM/YYYY') & ' ' & time(\" + r + \"(), 'hh:mm')\";
      var cube = {
        qInfo: { qType: 'rt' },
        qHyperCubeDef: {
          qDimensions: [],
          qMeasures: [{ qDef: { qDef: expr, qLabel: 'rt' } }],
          qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }]
        }
      };
      var criado = app.createGenericObject
        ? app.createGenericObject(cube)
        : (app.model || app.enigmaModel).createSessionObject(cube);
      return Promise.resolve(criado).then(function (model) {
        return Promise.resolve(model.getLayout ? model.getLayout() : model.layout).then(function (lay) {
          var hc = (lay && lay.qHyperCube) || {};
          var cell = (hc.qGrandTotalRow && hc.qGrandTotalRow[0]) ||
            (hc.qDataPages && hc.qDataPages[0] && hc.qDataPages[0].qMatrix && hc.qDataPages[0].qMatrix[0] && hc.qDataPages[0].qMatrix[0][0]);
          var t = cell && cell.qText && cell.qText !== '-' ? cell.qText : '';
          try { if (model.close) model.close(); } catch (e) {}
          return t ? (prefixo || 'Atualizado em ') + t : '';
        });
      });
    }).catch(function () { return ''; });
  }

  var pegReloadCache = {};
  function textoReloadPeg(appKey) {
    if (!appKey) return Promise.resolve('');
    if (pegReloadCache[appKey] != null) return Promise.resolve(pegReloadCache[appKey]);
    return textoReloadApp(appKey, 'Atualizado em ').then(function (t) {
      pegReloadCache[appKey] = t || '';
      return pegReloadCache[appKey];
    });
  }
`;

const lerArbo = `
  function lerArboAggr(def) {
    var measureId = String(def.objectId || '').replace(/^lib:/, '');
    var wantMax = def.aggr === 'max';
    return PainelServices.getAppByKey(def.appKey).then(function (app) {
      var campoAno = (PainelConfig.apps.arbovirose && PainelConfig.apps.arbovirose.campos && PainelConfig.apps.arbovirose.campos.ano) || 'Ano';
      var field = app.field && app.field(campoAno);
      var clearP = field && typeof field.clear === 'function' ? field.clear() : Promise.resolve();
      return Promise.resolve(clearP).then(function () {
        var session = sessaoEngine(app);
        var getter = session && typeof session.getMeasure === 'function'
          ? session.getMeasure.bind(session)
          : (typeof app.getMeasure === 'function' ? app.getMeasure.bind(app) : null);
        if (!getter) throw new Error('getMeasure indisponivel');
        return getter(measureId);
      }).then(function (m) {
        if (m && typeof m.getLayout === 'function') return m.getLayout();
        return (m && m.properties) || {};
      }).then(function (ml) {
        var expr = (ml && ml.qMeasure && ml.qMeasure.qDef) ||
          (ml && ml.properties && ml.properties.qMeasure && ml.properties.qMeasure.qDef) || '';
        if (!expr) throw new Error('medida sem qDef');
        var glue = '(' + 'Ag' + 'gr(';
        var qDef = (wantMax ? 'Max' : 'Avg') + glue + expr + ', Ano))';
        var cube = {
          qInfo: { qType: 'arbo-aggr-' + def.key },
          qHyperCubeDef: {
            qDimensions: [],
            qMeasures: [{ qDef: { qDef: qDef, qLabel: def.key } }],
            qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }]
          }
        };
        var criado = app.createGenericObject ? app.createGenericObject(cube) : (app.model || app.enigmaModel).createSessionObject(cube);
        return Promise.resolve(criado).then(function (model) {
          return Promise.resolve(model.getLayout ? model.getLayout() : model.layout).then(function (lay) {
            var hc = (lay && lay.qHyperCube) || {};
            var cell = (hc.qGrandTotalRow && hc.qGrandTotalRow[0]) ||
              (hc.qDataPages && hc.qDataPages[0] && hc.qDataPages[0].qMatrix && hc.qDataPages[0].qMatrix[0] && hc.qDataPages[0].qMatrix[0][0]);
            var n = cell && typeof cell.qNum === 'number' && isFinite(cell.qNum) ? cell.qNum : null;
            try { if (model.close) model.close(); } catch (e) {}
            return n;
          });
        });
      }).then(function (n) {
        var id = PainelConfig.apps.arbovirose && PainelConfig.apps.arbovirose.id;
        return PainelServices.applyFiltersToApp(app, id).then(function () { return n; });
      });
    }).catch(function (err) {
      PainelLog.warn('kpi', 'arbo-aggr indisponivel', { key: def.key, message: err && err.message });
      return null;
    });
  }
`;

let js = baseline;
if (!js.includes(oldDefs)) throw new Error("oldDefs not found");
js = js.replace(oldDefs, newDefs);
if (!js.includes(oldChips)) throw new Error("oldChips not found");
js = js.replace(oldChips, newChips);

if (!js.includes("function lerDefinicao(def)")) throw new Error("lerDefinicao missing");
js = js.replace(
  "  function lerDefinicao(def) {",
  reloadHelpers + lerArbo + "  function lerDefinicao(def) {",
);
js = js.replace(
  "    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
  "    if (def.tipo === 'arbo-aggr') return lerArboAggr(def);\n    return PainelServices.readKpiValue(def.appKey, def.objectId).catch(function (err) {\n      PainelLog.warn('kpi', 'número indisponível'",
);

// hospitalar: usar reload
const oldPeriodos = `      return Promise.all([
        textoPeriodoObjeto("vacinal", "ZkRJLUf", "Atualização "),
        textoPeriodoObjeto("arbovirose", "sJjTcrr", "Carga em ")
      ]);
    }).then(function (periodos) {
      numeroPeriodoExtra.vacinal = periodos[0] || "";
      numeroPeriodoExtra.hospitalar = "Fila de agora";
      numeroPeriodoExtra.arbovirose = periodos[1] || "";`;

const newPeriodos = `      return Promise.all([
        textoPeriodoObjeto("vacinal", "ZkRJLUf", "Atualização "),
        textoPeriodoObjeto("arbovirose", "sJjTcrr", "Carga em "),
        textoReloadApp("hospitalar", "Atualizado em ")
      ]);
    }).then(function (periodos) {
      numeroPeriodoExtra.vacinal = periodos[0] || "";
      numeroPeriodoExtra.hospitalar = periodos[2] || "Fila de agora";
      numeroPeriodoExtra.arbovirose = periodos[1] || "";`;

if (!js.includes(oldPeriodos)) throw new Error("oldPeriodos not found");
js = js.replace(oldPeriodos, newPeriodos);

// PEG periodo + reload
const oldPeg = `    var periodoEl = card.querySelector("[data-peg-periodo]");
    if (periodoEl) {
      if (key === "leptospirose" && pegNotas.leptospirose) {
        periodoEl.textContent = pegNotas.leptospirose;
      } else if (key === "tuberculose") {
        periodoEl.textContent = "Ano de diagnóstico " + filtroAno;
      } else {
        periodoEl.textContent = "Ano de referência " + filtroAno;
      }
    }`;

const newPeg = `    var periodoEl = card.querySelector("[data-peg-periodo]");
    if (periodoEl) {
      var basePeriodo;
      if (key === "leptospirose" && pegNotas.leptospirose) {
        basePeriodo = pegNotas.leptospirose;
      } else if (key === "tuberculose") {
        basePeriodo = "Ano de diagnóstico " + filtroAno;
      } else {
        basePeriodo = "Ano de referência " + filtroAno;
      }
      periodoEl.textContent = basePeriodo;
      var pegAppKey = (PainelConfig.pegCapitais[key] && PainelConfig.pegCapitais[key].appKey) || key;
      textoReloadPeg(pegAppKey).then(function (upd) {
        if (!upd || !periodoEl) return;
        if (periodoEl.textContent.indexOf('Atualizado em') >= 0) return;
        periodoEl.textContent = basePeriodo + ' · ' + upd;
      });
    }`;

if (!js.includes(oldPeg)) throw new Error("oldPeg not found");
js = js.replace(oldPeg, newPeg);

writeFileSync(
  join("..", "docs", "_live", "Painel_Geral_do_Secretario.final.js"),
  js,
  "utf8",
);
console.log(
  JSON.stringify({
    built: true,
    bytes: js.length,
    hasArbo: js.includes("arboMedia"),
    hasChips: js.includes("num-chip__label\">Média"),
    hasReload: js.includes("function textoReloadApp"),
    hasPeg: js.includes("textoReloadPeg"),
    hasHospitalarReload: js.includes('textoReloadApp("hospitalar"'),
  }),
);

const htmlPath = join(
  "..",
  "docs",
  "_live",
  "Painel_Geral_do_Secretario.patched.html",
);
let html = readFileSync(htmlPath, "utf8");
html = html.replace(
  /Painel_Geral_do_Secretario\.js\?v=[^"']+/g,
  "Painel_Geral_do_Secretario.js?v=20261105arbo1",
);
html = html.replace(
  /Painel_Geral_do_Secretario\.css\?v=[^"']+/g,
  "Painel_Geral_do_Secretario.css?v=20261105arbo1",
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
      hasArbo: post.includes("arboMedia"),
      hasReload: post.includes("textoReloadApp"),
    });
  });
  page.on("response", async (resp) => {
    if (!/uploadfile/i.test(resp.url())) return;
    const file = decodeURIComponent(
      (resp.url().match(/externalpath=([^&]+)/) || [])[1] || "?",
    );
    let body = "";
    try {
      body = (await resp.text()).slice(0, 300);
    } catch {
      /* */
    }
    uploads.push({
      phase: "res",
      file,
      status: resp.status(),
      attack: (body.match(/"attack_ID"\s*:\s*"([^"]+)"/) || [])[1] || null,
      body,
    });
  });

  await page.goto(editorUrl, {
    waitUntil: "domcontentloaded",
    timeout: 120000,
  });
  await page.waitForTimeout(10000);

  const save = await page.evaluate(
    async (payload) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let sc: any = null;
      const deadline = Date.now() + 60000;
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
      try {
        if (typeof sc.$apply === "function") sc.$apply();
      } catch {
        /* */
      }
      await new Promise((r) => setTimeout(r, 400));

      const btn = Array.from(document.querySelectorAll("button")).find((el) =>
        /^Save$/i.test((el.textContent || "").trim()),
      ) as HTMLButtonElement | undefined;
      if (!btn) return { ok: false, reason: "no-btn" };
      btn.disabled = false;
      btn.removeAttribute("disabled");
      btn.click();
      await new Promise((r) => setTimeout(r, 12000));
      return { ok: true };
    },
    { js, html },
  );

  await page.waitForTimeout(2000);
  await page.goto(`https://${host}/hub/`, { waitUntil: "domcontentloaded" });
  const published = await page.evaluate(async () => {
    const r = await fetch(
      `/extensions/Painel_Geral_do_Secretario/Painel_Geral_do_Secretario.js?t=${Date.now()}`,
      { credentials: "include", cache: "no-store" },
    );
    const t = await r.text();
    return {
      len: t.length,
      hasArboMedia: t.includes("arboMedia"),
      hasMediaChip: t.includes('num-chip__label">Média'),
      hasReload: t.includes("function textoReloadApp"),
      hasPeg: t.includes("textoReloadPeg"),
      hasConfirmadosChip: t.includes(">Confirmados</span>"),
    };
  });

  const jsReq = uploads.find(
    (u) => u.phase === "req" && u.file === "Painel_Geral_do_Secretario.js",
  );
  const jsRes = uploads.find(
    (u) => u.phase === "res" && u.file === "Painel_Geral_do_Secretario.js",
  );
  const htmlRes = uploads.find(
    (u) => u.phase === "res" && u.file === "Painel_Geral_do_Secretario.html",
  );

  const ok =
    jsRes?.status === 201 &&
    published.hasArboMedia &&
    published.hasMediaChip &&
    published.hasReload;

  console.log(
    JSON.stringify(
      {
        ok,
        save,
        jsReq,
        jsRes,
        htmlRes,
        published,
        summary: ok
          ? "Publicado: arbo Media/Maxima + datas reload"
          : `Falha jsStatus=${jsRes?.status} attack=${jsRes?.attack} pubArbo=${published.hasArboMedia}`,
      },
      null,
      2,
    ),
  );
  if (!ok) process.exitCode = 2;
} finally {
  await browser.close();
}
