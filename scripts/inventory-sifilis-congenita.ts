import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env" });
import { writeFileSync } from "node:fs";
import { QixClient } from "../src/qix/session.ts";

const APP = "e5d3f7aa-5a68-4309-ba60-1a2a8cae3b3a";
const SHEET = "a626089c-1752-4852-bebc-075e3c10a42b";
const SKIP_TYPES = new Set(["action-button", "qlik-button"]);
const KEY_OBJECTS = [
  "NAGdpM",
  "dgLDhP",
  "YuWH",
  "EXKtS",
  "arPaYv",
  "JEVPsK",
  "CjcRus",
  "PVNwLu",
  "DXdEsa",
  "ahzTkA",
  "TzhqfR",
  "FAbQxUK",
  "ddKrM",
  "pWUzyE",
  "ayfpCs",
  "rfcRT",
  "Ajgaf",
];

function pick(obj: any, paths: string[]): unknown {
  for (const p of paths) {
    const parts = p.split(".");
    let cur: any = obj;
    for (const part of parts) {
      if (cur == null) {
        cur = undefined;
        break;
      }
      cur = cur[part];
    }
    if (cur !== undefined) return cur;
  }
  return undefined;
}

function compactDim(d: any) {
  const qDef = d?.qDef || {};
  return {
    libraryId: d?.qLibraryId || null,
    field: qDef.qFieldDefs?.[0] || qDef.qFieldLabels?.[0] || qDef.qLabel || null,
    label: qDef.qLabel || qDef.qLabelExpression || null,
    cId: qDef.cId || null,
    grouping: qDef.qGrouping || null,
  };
}

function compactMeas(m: any) {
  const qDef = m?.qDef || {};
  return {
    libraryId: m?.qLibraryId || null,
    expr: qDef.qDef || null,
    label: qDef.qLabel || qDef.qLabelExpression || null,
    cId: qDef.cId || null,
  };
}

function extractHypercube(layout: any) {
  const hc =
    layout?.qHyperCube ||
    layout?.qListObject ||
    layout?.qChildList ||
    null;
  const dims = (layout?.qHyperCube?.qDimensionInfo || []).map((d: any, i: number) => ({
    index: i,
    title: d?.qFallbackTitle || null,
    card: d?.qCardinal ?? null,
    appr: d?.qApprMaxGlyphCount ?? null,
  }));
  const meas = (layout?.qHyperCube?.qMeasureInfo || []).map((m: any, i: number) => ({
    index: i,
    title: m?.qFallbackTitle || null,
    numFormat: m?.qNumFormat || null,
  }));
  return { dims, meas, hasHc: Boolean(layout?.qHyperCube) };
}

async function getFullProps(doc: any, objectId: string) {
  const obj = await doc.getObject(objectId);
  const layout = await obj.getLayout();
  let props: any = null;
  try {
    props = await obj.getProperties();
  } catch (e: any) {
    props = { error: String(e?.message || e) };
  }
  let children: any[] = [];
  try {
    const childInfos = layout?.qChildList?.qItems || [];
    for (const ch of childInfos) {
      const cid = ch?.qInfo?.qId;
      if (!cid) continue;
      try {
        const cobj = await doc.getObject(cid);
        const clayout = await cobj.getLayout();
        let cprops: any = null;
        try {
          cprops = await cobj.getProperties();
        } catch {
          cprops = null;
        }
        children.push({
          qId: cid,
          type: ch?.qInfo?.qType || clayout?.qInfo?.qType,
          title: clayout?.title || clayout?.qMeta?.title || null,
          layoutSummary: {
            title: clayout?.title,
            subtitle: clayout?.subtitle,
            visualization: clayout?.visualization,
            qType: clayout?.qInfo?.qType,
            listObjectDef: cprops?.qListObjectDef
              ? {
                  field:
                    cprops.qListObjectDef.qDef?.qFieldDefs?.[0] ||
                    cprops.qListObjectDef.qLibraryId ||
                    null,
                  libraryId: cprops.qListObjectDef.qLibraryId || null,
                  label: cprops.qListObjectDef.qDef?.qLabel || null,
                }
              : null,
            variableName: cprops?.variableName || clayout?.variableName || null,
          },
          propsKeys: cprops ? Object.keys(cprops) : [],
        });
      } catch (err: any) {
        children.push({ qId: cid, error: String(err?.message || err) });
      }
    }
  } catch {
    /* ignore */
  }

  const ext =
    props?.ext ||
    props?.props ||
    props?.qProperty ||
    null;

  return {
    qId: objectId,
    layout: {
      qType: layout?.qInfo?.qType,
      visualization: layout?.visualization,
      title: layout?.title,
      subtitle: layout?.subtitle,
      showTitles: layout?.showTitles,
      orientation: layout?.orientation || layout?.barGrouping || null,
      qHyperCubeDef_summary: extractHypercube(layout),
      variableName: layout?.variableName,
      render: layout?.render,
      style: layout?.style ? Object.keys(layout.style) : null,
      qExtendsId: layout?.qExtendsId,
      // cl-kpi / variable-input often stash custom props on layout
      custom: {
        props: layout?.props || null,
        options: layout?.options || null,
        actions: layout?.actions || null,
        navigation: layout?.navigation || null,
        measure: layout?.measure || null,
        qMeasureInfo: layout?.qHyperCube?.qMeasureInfo || null,
      },
    },
    props: {
      qType: props?.qInfo?.qType,
      visualization: props?.visualization,
      title: props?.title,
      subtitle: props?.subtitle,
      qHyperCubeDef: props?.qHyperCubeDef
        ? {
            dims: (props.qHyperCubeDef.qDimensions || []).map(compactDim),
            measures: (props.qHyperCubeDef.qMeasures || []).map(compactMeas),
            mode: props.qHyperCubeDef.qMode,
            interColumnSortOrder: props.qHyperCubeDef.qInterColumnSortOrder,
            suppressZero: props.qHyperCubeDef.qSuppressZero,
          }
        : null,
      qListObjectDef: props?.qListObjectDef
        ? {
            field: props.qListObjectDef.qDef?.qFieldDefs?.[0] || null,
            libraryId: props.qListObjectDef.qLibraryId || null,
            label: props.qListObjectDef.qDef?.qLabel || null,
          }
        : null,
      variableName: props?.variableName || null,
      render: props?.render || null,
      softMax: props?.softMax,
      items: props?.items || props?.listItems || null,
      alternatives: props?.alternatives || null,
      // extension-specific dumps (trimmed)
      propsBlob: pick(props, [
        "props",
        "qProperty.props",
        "ext",
        "options",
        "actions",
        "navigation",
        "style",
        "orientation",
        "barGrouping",
        "lineType",
        "dataPoint",
        "color",
        "legend",
        "dimensionOptions",
        "measureOptions",
        "qChildListDef",
      ]),
      rawKeys: props ? Object.keys(props) : [],
      // deeper for known extensions
      fullPropsLite: sanitizeProps(props),
    },
    children,
  };
}

function sanitizeProps(props: any): any {
  if (!props || typeof props !== "object") return props;
  const out: any = {};
  for (const [k, v] of Object.entries(props)) {
    if (k === "qHyperCubeDef") {
      out[k] = {
        dims: ((v as any).qDimensions || []).map(compactDim),
        measures: ((v as any).qMeasures || []).map(compactMeas),
      };
      continue;
    }
    if (typeof v === "string" && v.length > 1200) {
      out[k] = v.slice(0, 1200) + `…[+${v.length - 1200}]`;
      continue;
    }
    try {
      const s = JSON.stringify(v);
      if (s && s.length > 8000) {
        out[k] = { _truncatedChars: s.length, preview: s.slice(0, 6000) };
      } else {
        out[k] = v;
      }
    } catch {
      out[k] = { _string: String(v).slice(0, 800) };
    }
  }
  return out;
}

async function main() {
  const client = new QixClient();
  console.log("status", JSON.stringify(client.status()));
  await client.openApp(APP);
  const cells = await client.listObjects(APP, SHEET);
  console.log("cells", cells.length);

  // access private cache doc via openApp again
  const handle = await (client as any).openApp(APP);
  const doc = handle.doc;

  const sheetObj = await doc.getObject(SHEET);
  const sheetLayout = await sheetObj.getLayout();
  const sheetCells = sheetLayout?.cells || [];

  const inventory: any = {
    appId: APP,
    sheetId: SHEET,
    sheetTitle: sheetLayout?.qMeta?.title || null,
    cells: cells,
    sheetCells,
    objects: {} as Record<string, any>,
    variables: {} as Record<string, any>,
    measuresProbe: {} as Record<string, any>,
  };

  const ids = new Set<string>();
  for (const c of cells) {
    if (c?.qId) ids.add(c.qId);
  }
  for (const id of KEY_OBJECTS) ids.add(id);

  for (const id of ids) {
    const cell = cells.find((c: any) => c.qId === id);
    if (cell && SKIP_TYPES.has(String(cell.type || "").toLowerCase())) {
      inventory.objects[id] = { skipped: true, cell };
      continue;
    }
    // also skip action-button by inspecting later
    try {
      console.log("reading", id);
      inventory.objects[id] = await getFullProps(doc, id);
      const t = inventory.objects[id]?.layout?.qType;
      if (t === "action-button") {
        inventory.objects[id].note = "action-button";
      }
    } catch (e: any) {
      inventory.objects[id] = { error: String(e?.message || e) };
    }
  }

  // Probe common variables
  const varNames = [
    "rfcRT",
    "Ajgaf",
    "vDimGeo",
    "vDimensao",
    "vDim",
    "vMedida",
    "vPeriodo",
    "vEstratificacao",
    "vTempo",
    "vAno",
    "vDimensaoGeo",
    "vDimensaoGeografica",
    "vDimGeografica",
    "vSelecaoKPI",
    "vKPI",
    "vIndicador",
    "vMedidaDinamica",
    "vDimTempo",
    "vGranularidade",
    "vPeriodoTemporal",
  ];

  // Also pull variable names referenced in props
  const blob = JSON.stringify(inventory.objects);
  const foundVars = new Set<string>();
  for (const m of blob.matchAll(/\$\(([A-Za-z0-9_]+)\)/g)) foundVars.add(m[1]);
  for (const m of blob.matchAll(/"variableName"\s*:\s*"([^"]+)"/g)) foundVars.add(m[1]);
  for (const m of blob.matchAll(/v[A-Z][A-Za-z0-9_]*/g)) foundVars.add(m[0]);
  for (const n of [...varNames, ...foundVars]) {
    try {
      inventory.variables[n] = await client.getVariable(APP, n);
    } catch (e: any) {
      inventory.variables[n] = { error: String(e?.message || e) };
    }
  }

  // Probe measures rfcRT / Ajgaf if they are master measures
  for (const mid of ["rfcRT", "Ajgaf", "uLeC"]) {
    try {
      inventory.measuresProbe[mid] = await client.getMeasureDef(APP, mid);
    } catch (e: any) {
      inventory.measuresProbe[mid] = { error: String(e?.message || e) };
    }
  }

  // List measures containing sifilis / incidencia / taxa
  try {
    inventory.measureListSample = await client.listMeasures(APP, "Sífilis");
  } catch (e: any) {
    inventory.measureListSample = { error: String(e?.message || e) };
  }

  const outPath = "scripts/_inventory-sifilis-congenita.json";
  writeFileSync(outPath, JSON.stringify(inventory, null, 2), "utf8");
  console.log("wrote", outPath);
  await client.closeApp(APP);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
