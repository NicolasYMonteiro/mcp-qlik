import { createRequire } from 'node:module';
import enigma from 'enigma.js';
import WebSocket from 'ws';
import { engineUrl, getConfig, logErr, type QlikConfig } from '../config.js';
import { cellFromQ, matrixFromPage, selectionsFromLayout } from './cells.js';
import { warmCookieJar } from './cookieJar.js';
import {
  buildObjectProps,
  listboxChildProps,
  normalizeCreatedObject,
  type CreateObjectInput,
} from './objectTemplates.js';
import type {
  AppInfoResult,
  CreatedIdResult,
  FieldInfo,
  FieldValueItem,
  HypercubeMeasureInput,
  HypercubeResult,
  MasterDimensionInfo,
  MasterMeasureInfo,
  MeasureAggrStatsResult,
  MeasureDefResult,
  MeasureReadResult,
  NumFormatInput,
  ObjectReadResult,
  RestrictedObjectPatch,
  ScriptResult,
  SelectionItem,
  SheetCellInput,
  SheetInfo,
  SheetObjectInfo,
  VariableResult,
} from './types.js';

const DEFAULT_NUM_FORMAT: Required<
  Pick<NumFormatInput, 'qType' | 'qnDec' | 'qUseThou' | 'qDec' | 'qThou'>
> = {
  qType: 'F',
  qnDec: 2,
  qUseThou: 1,
  qDec: ',',
  qThou: '.',
};

const require = createRequire(import.meta.url);
const schema = require('enigma.js/schemas/12.612.0.json');

type DocHandle = {
  appId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  session: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any;
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout ${ms}ms`));
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export class QixClient {
  private cfg: QlikConfig;
  private cache = new Map<string, DocHandle>();
  private openChain: Promise<unknown> = Promise.resolve();
  private jarPromise: Promise<string> | null = null;

  constructor(cfg?: QlikConfig) {
    this.cfg = cfg || getConfig();
  }

  private async cookieHeader(): Promise<string> {
    if (!this.jarPromise) {
      this.jarPromise = warmCookieJar(
        this.cfg.host,
        this.cfg.prefix,
        this.cfg.cookie,
      ).catch((err) => {
        this.jarPromise = null;
        throw err;
      });
    }
    return this.jarPromise;
  }

  getConfig(): QlikConfig {
    return this.cfg;
  }

  /** Descarta as sessões abertas e passa a usar as credenciais atuais. */
  async reloadConfig(): Promise<void> {
    const run = this.openChain.then(async () => {
      await this.closeAll();
      this.jarPromise = null;
      this.cfg = getConfig();
    });
    this.openChain = run.catch(() => undefined);
    await run;
  }

  status() {
    return {
      host: this.cfg.host,
      prefix: this.cfg.prefix || null,
      cookiePresent: Boolean(this.cfg.cookie),
      cookieLength: this.cfg.cookie.length,
      csrfPresent: Boolean(this.cfg.csrfToken),
      csrfLength: this.cfg.csrfToken.length,
      timeoutMs: this.cfg.timeoutMs,
      testAppId: this.cfg.testAppId,
      cachedApps: Array.from(this.cache.keys()),
      engineUrl: engineUrl(this.cfg.host, this.cfg.prefix, this.cfg.csrfToken),
    };
  }

  /**
   * Avalia expressão no Doc (ex.: OSUser(), Count(1)).
   * Usa EvaluateEx quando disponível.
   */
  async evaluate(
    appId: string,
    expression: string,
  ): Promise<{
    appId: string;
    expression: string;
    qText: string | null;
    qNum: number | null;
  }> {
    const expr = String(expression || '').trim();
    if (!expr) throw new Error('expression obrigatória');
    if (expr.length > 4000) {
      throw new Error('expression muito longa (máx. 4000 chars)');
    }
    const { doc } = await this.openApp(appId);
    if (typeof doc.evaluateEx === 'function') {
      const res = (await withTimeout(
        doc.evaluateEx(expr),
        this.cfg.timeoutMs,
        'evaluateEx',
      )) as {
        qText?: unknown;
        qNumber?: unknown;
        qNum?: unknown;
        qValue?: { qText?: unknown; qNumber?: unknown; qNum?: unknown };
      } | null;
      const qText =
        res?.qText != null
          ? String(res.qText)
          : res?.qValue?.qText != null
            ? String(res.qValue.qText)
            : null;
      const rawNum =
        res?.qNumber ?? res?.qNum ?? res?.qValue?.qNumber ?? res?.qValue?.qNum;
      const qNum =
        rawNum != null && Number.isFinite(Number(rawNum))
          ? Number(rawNum)
          : null;
      return { appId, expression: expr, qText, qNum };
    }
    if (typeof doc.evaluate === 'function') {
      const text = await withTimeout(
        doc.evaluate(expr),
        this.cfg.timeoutMs,
        'evaluate',
      );
      return {
        appId,
        expression: expr,
        qText: text != null ? String(text) : null,
        qNum: null,
      };
    }
    throw new Error('Doc sem evaluate/evaluateEx neste engine');
  }

  /** Identidade da sessão no app (OSUser). */
  async sessionUser(appId: string): Promise<{
    appId: string;
    osUser: string | null;
    qText: string | null;
  }> {
    const ev = await this.evaluate(appId, 'OSUser()');
    return {
      appId,
      osUser: ev.qText,
      qText: ev.qText,
    };
  }

  requireCookie(): void {
    if (!this.cfg.cookie) {
      throw new Error(
        'QLIK_SESSION_COOKIE ausente. Rode `npm run login:capture` em mcp-qlik/ ou cole o cookie no .env',
      );
    }
  }

  async openApp(appId: string): Promise<DocHandle> {
    this.requireCookie();
    if (!appId) throw new Error('appId obrigatório');
    const existing = this.cache.get(appId);
    if (existing) return existing;

    const run = this.openChain.then(() => this.openAppNow(appId));
    this.openChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async openAppNow(appId: string): Promise<DocHandle> {
    const cached = this.cache.get(appId);
    if (cached) return cached;

    // Sessão por app (`/app/{appId}`) — session.open() já devolve o Doc.
    const url = engineUrl(
      this.cfg.host,
      this.cfg.prefix,
      this.cfg.csrfToken,
      appId,
    );
    const cookie = await this.cookieHeader();
    if (!this.cfg.csrfToken) {
      logErr(
        'openApp sem QLIK_CSRF_TOKEN — WSS pode retornar 403. Rode npm run login:capture',
      );
    }
    logErr('openApp start', appId);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const session: any = enigma.create({
      schema,
      url,
      // enigma tipa createSocket como DOM WebSocket; no Node usamos `ws`
      createSocket: ((socketUrl: string) =>
        new WebSocket(socketUrl, {
          headers: {
            Cookie: cookie,
            Origin: `https://${this.cfg.host}`,
            Referer: `https://${this.cfg.host}/sense/`,
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
        })) as unknown as (url: string) => globalThis.WebSocket,
    });

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const opened: any = await withTimeout(
        session.open(),
        this.cfg.timeoutMs,
        'session.open',
      );
      // `/app/{id}` → Doc; fallback `/app/engineData` → Global.openDoc
      let doc = opened;
      if (opened && typeof opened.openDoc === 'function') {
        doc = await withTimeout(
          opened.openDoc(appId),
          this.cfg.timeoutMs,
          'openDoc',
        );
      }
      const handle: DocHandle = { appId, session, doc };
      this.cache.set(appId, handle);
      logErr('openApp ok', appId);
      return handle;
    } catch (err) {
      try {
        await session.close();
      } catch {
        /* ignore */
      }
      this.cache.delete(appId);
      const msg =
        err instanceof Error
          ? err.message
          : err && typeof err === 'object' && 'message' in err
            ? String((err as { message?: unknown }).message)
            : String(err);
      logErr('openApp fail', appId, msg);
      throw new Error(`openApp falhou (${appId}): ${msg}`);
    }
  }

  async getCurrentSelections(appId: string): Promise<SelectionItem[]> {
    const { doc } = await this.openApp(appId);
    const sel = await doc.createSessionObject({
      qInfo: { qType: 'CurrentSelection' },
      qSelectionObjectDef: {},
    });
    try {
      const layout = await sel.getLayout();
      return selectionsFromLayout(layout);
    } finally {
      try {
        await sel.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async listSheets(appId: string): Promise<SheetInfo[]> {
    const { doc } = await this.openApp(appId);
    const list = await doc.createSessionObject({
      qInfo: { qType: 'SheetList' },
      qAppObjectListDef: {
        qType: 'sheet',
        qData: {
          title: '/qMetaDef/title',
          cells: '/cells',
        },
      },
    });
    try {
      const layout = await list.getLayout();
      const items = layout?.qAppObjectList?.qItems || [];
      return (items as unknown[]).map((item) => {
        const it = item as {
          qInfo?: { qId?: string };
          qMeta?: { title?: string };
          qData?: { title?: string };
        };
        return {
          qId: String(it.qInfo?.qId || ''),
          title: String(it.qMeta?.title || it.qData?.title || ''),
        };
      });
    } finally {
      try {
        await list.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async listObjects(appId: string, sheetId: string): Promise<SheetObjectInfo[]> {
    const { doc } = await this.openApp(appId);
    const sheet = await doc.getObject(sheetId);
    const layout = await sheet.getLayout();
    const cells = (layout?.cells || []) as Array<{
      name?: string;
      type?: string;
      col?: number;
      row?: number;
    }>;

    const out: SheetObjectInfo[] = [];
    for (const cell of cells) {
      const qId = String(cell.name || '');
      if (!qId) continue;
      let title = '';
      try {
        const obj = await doc.getObject(qId);
        const ol = await obj.getLayout();
        title = String(
          ol?.title ||
            ol?.qMeta?.title ||
            ol?.qHyperCube?.qMeasureInfo?.[0]?.qFallbackTitle ||
            '',
        );
      } catch {
        title = '';
      }
      out.push({
        qId,
        type: String(cell.type || ''),
        title,
        col: cell.col,
        row: cell.row,
      });
    }
    return out;
  }

  async getObject(
    appId: string,
    objectId: string,
    opts?: { topRows?: number },
  ): Promise<ObjectReadResult> {
    const topRows = opts?.topRows ?? 10;
    const { doc } = await this.openApp(appId);
    const obj = await doc.getObject(objectId);
    const layout = await obj.getLayout();
    const hc = layout?.qHyperCube || {};
    const pages = hc.qDataPages || [];
    let rows = matrixFromPage(pages[0]);

    if ((!rows.length || rows.length < Math.min(topRows, 3)) && typeof obj.getHyperCubeData === 'function') {
      try {
        const width = Math.max(
          1,
          (hc.qSize?.qcx as number) ||
            ((hc.qDimensionInfo?.length || 0) + (hc.qMeasureInfo?.length || 0)) ||
            2,
        );
        const data = await obj.getHyperCubeData('/qHyperCubeDef', [
          { qTop: 0, qLeft: 0, qWidth: width, qHeight: topRows },
        ]);
        rows = matrixFromPage(data?.[0]);
      } catch (err) {
        logErr('getHyperCubeData fail', objectId, err);
      }
    }

    const grandTotal = Array.isArray(hc.qGrandTotalRow)
      ? hc.qGrandTotalRow.map(cellFromQ)
      : [];

    const selections = await this.getCurrentSelections(appId);

    return {
      appId,
      objectId,
      title: layout?.title || layout?.qMeta?.title || null,
      type: layout?.qInfo?.qType || null,
      qSize: hc.qSize
        ? { qcx: Number(hc.qSize.qcx || 0), qcy: Number(hc.qSize.qcy || 0) }
        : null,
      grandTotal,
      rows: rows.slice(0, topRows),
      measureTitles: (hc.qMeasureInfo || []).map(
        (m: { qFallbackTitle?: string }) => String(m.qFallbackTitle || ''),
      ),
      dimensionTitles: (hc.qDimensionInfo || []).map(
        (d: { qFallbackTitle?: string }) => String(d.qFallbackTitle || ''),
      ),
      hyperCubeError: hc.qError || null,
      selections,
    };
  }

  async readMeasure(appId: string, measureId: string): Promise<MeasureReadResult> {
    const clean = measureId.startsWith('lib:') ? measureId.slice(4) : measureId;
    const { doc } = await this.openApp(appId);
    const obj = await doc.createSessionObject({
      qInfo: { qType: 'kpi-lib' },
      qHyperCubeDef: {
        qDimensions: [],
        qMeasures: [{ qLibraryId: clean, qDef: { qDef: '' } }],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }],
      },
    });
    try {
      const layout = await obj.getLayout();
      const hc = layout?.qHyperCube || {};
      const cell =
        (hc.qGrandTotalRow && hc.qGrandTotalRow[0]) ||
        (hc.qDataPages?.[0]?.qMatrix?.[0]?.[0]) ||
        null;
      const parsed = cellFromQ(cell);
      const selections = await this.getCurrentSelections(appId);
      return {
        appId,
        measureId: clean,
        title: hc.qMeasureInfo?.[0]?.qFallbackTitle || null,
        qText: parsed.qText,
        qNum: parsed.qNum,
        hyperCubeError: hc.qError || hc.qMeasureInfo?.[0]?.qError || null,
        selections,
      };
    } finally {
      try {
        await obj.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Média e máxima da medida mestra agregada por dimensão
   * (`Avg(Aggr(def, dim))` / `Max(Aggr(def, dim))` no engine).
   */
  async readMeasureAggrStats(
    appId: string,
    measureId: string,
    dimension = 'Ano',
  ): Promise<MeasureAggrStatsResult> {
    const clean = measureId.startsWith('lib:') ? measureId.slice(4) : measureId;
    const dim = String(dimension || 'Ano').trim() || 'Ano';
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const measure: any = await doc.getMeasure(clean);
    const mLayout = await measure.getLayout();
    const measureDef = String(mLayout?.qMeasure?.qDef || '');
    if (!measureDef) {
      throw new Error(`Medida ${clean} sem qDef no engine`);
    }
    const title =
      mLayout?.qMeasure?.qLabel ||
      mLayout?.qMeta?.title ||
      null;
    const obj = await doc.createSessionObject({
      qInfo: { qType: 'kpi-aggr-stats' },
      qHyperCubeDef: {
        qDimensions: [],
        qMeasures: [
          {
            qDef: {
              qDef: `Avg(Aggr(${measureDef}, [${dim}]))`,
              qLabel: 'media',
            },
          },
          {
            qDef: {
              qDef: `Max(Aggr(${measureDef}, [${dim}]))`,
              qLabel: 'maxima',
            },
          },
        ],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 1 }],
      },
    });
    try {
      const layout = await obj.getLayout();
      const hc = layout?.qHyperCube || {};
      const row =
        hc.qGrandTotalRow ||
        hc.qDataPages?.[0]?.qMatrix?.[0] ||
        [];
      const selections = await this.getCurrentSelections(appId);
      return {
        appId,
        measureId: clean,
        dimension: dim,
        title: title ? String(title) : null,
        measureDefPrefix: measureDef.slice(0, 80),
        media: cellFromQ(row[0]),
        maxima: cellFromQ(row[1]),
        hyperCubeError: hc.qError || null,
        selections,
      };
    } finally {
      try {
        await obj.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async listFields(appId: string): Promise<FieldInfo[]> {
    const { doc } = await this.openApp(appId);
    const list = await doc.createSessionObject({
      qInfo: { qType: 'FieldList' },
      qFieldListDef: {
        qShowSystem: false,
        qShowHidden: false,
        qShowSemantic: true,
        qShowSrcTables: true,
      },
    });
    try {
      const layout = await list.getLayout();
      const items = layout?.qFieldList?.qItems || [];
      return (items as unknown[]).map((item) => {
        const it = item as {
          qName?: string;
          qCardinal?: number;
          qTags?: string[];
        };
        return {
          name: String(it.qName || ''),
          cardCount:
            typeof it.qCardinal === 'number' && Number.isFinite(it.qCardinal)
              ? it.qCardinal
              : null,
          tags: Array.isArray(it.qTags)
            ? it.qTags.map((t) => String(t))
            : undefined,
        };
      }).filter((f) => f.name);
    } finally {
      try {
        await list.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async fieldValues(
    appId: string,
    field: string,
    top = 50,
  ): Promise<FieldValueItem[]> {
    const fieldName = String(field || '').trim();
    if (!fieldName) throw new Error('field obrigatório');
    const limit = Math.min(100, Math.max(1, top || 50));
    const { doc } = await this.openApp(appId);
    const list = await doc.createSessionObject({
      qInfo: { qType: 'FieldValueList' },
      qListObjectDef: {
        qDef: {
          qFieldDefs: [fieldName],
          qFieldLabels: [fieldName],
          qSortCriterias: [{ qSortByState: 1, qSortByAscii: 1 }],
        },
        qShowAlternatives: true,
        qInitialDataFetch: [
          { qTop: 0, qLeft: 0, qHeight: limit, qWidth: 1 },
        ],
      },
    });
    try {
      const layout = await list.getLayout();
      const pages = layout?.qListObject?.qDataPages || [];
      const matrix = pages[0]?.qMatrix || [];
      return (matrix as unknown[][]).slice(0, limit).map((row) => {
        const cell = (Array.isArray(row) ? row[0] : null) as {
          qText?: string;
          qState?: string;
        } | null;
        return {
          value: String(cell?.qText ?? ''),
          qState: cell?.qState != null ? String(cell.qState) : null,
        };
      });
    } finally {
      try {
        await list.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async listMeasures(
    appId: string,
    titleContains?: string,
  ): Promise<MasterMeasureInfo[]> {
    const { doc } = await this.openApp(appId);
    const list = await doc.createSessionObject({
      qInfo: { qType: 'MeasureList' },
      qMeasureListDef: {
        qType: 'measure',
        qData: {
          title: '/qMetaDef/title',
          tags: '/qMetaDef/tags',
          description: '/qMetaDef/description',
        },
      },
    });
    try {
      const layout = await list.getLayout();
      const items = layout?.qMeasureList?.qItems || [];
      const needle = (titleContains || '').toLowerCase().trim();
      const mapped = (items as unknown[]).map((item) => {
        const it = item as {
          qInfo?: { qId?: string };
          qMeta?: { title?: string; description?: string; tags?: string[] };
          qData?: { title?: string; description?: string; tags?: string[] };
        };
        return {
          qId: String(it.qInfo?.qId || ''),
          title: String(it.qMeta?.title || it.qData?.title || ''),
          description: String(
            it.qMeta?.description || it.qData?.description || '',
          ),
          tags: (it.qMeta?.tags || it.qData?.tags || []).map((t) => String(t)),
        };
      }).filter((m) => m.qId);
      if (!needle) return mapped;
      return mapped.filter(
        (m) =>
          m.title.toLowerCase().includes(needle) ||
          m.qId.toLowerCase().includes(needle) ||
          m.description.toLowerCase().includes(needle),
      );
    } finally {
      try {
        await list.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async getMeasureDef(
    appId: string,
    measureId: string,
  ): Promise<MeasureDefResult> {
    const clean = measureId.startsWith('lib:') ? measureId.slice(4) : measureId;
    if (!clean) throw new Error('measureId obrigatório');
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const measure: any = await doc.getMeasure(clean);
    const mLayout = await measure.getLayout();
    const qMeasure = mLayout?.qMeasure || {};
    const fmt = qMeasure.qNumFormat || null;
    return {
      appId,
      measureId: clean,
      title: mLayout?.qMeta?.title ? String(mLayout.qMeta.title) : null,
      label: qMeasure.qLabel != null ? String(qMeasure.qLabel) : null,
      qDef: qMeasure.qDef != null ? String(qMeasure.qDef) : null,
      numFormat: fmt
        ? {
            qType: fmt.qType != null ? String(fmt.qType) : null,
            qnDec:
              typeof fmt.qnDec === 'number' && Number.isFinite(fmt.qnDec)
                ? fmt.qnDec
                : null,
            qUseThou:
              typeof fmt.qUseThou === 'number' && Number.isFinite(fmt.qUseThou)
                ? fmt.qUseThou
                : null,
            qFmt: fmt.qFmt != null ? String(fmt.qFmt) : null,
            qDec: fmt.qDec != null ? String(fmt.qDec) : null,
            qThou: fmt.qThou != null ? String(fmt.qThou) : null,
          }
        : null,
    };
  }

  async listDimensions(
    appId: string,
    titleContains?: string,
  ): Promise<MasterDimensionInfo[]> {
    const { doc } = await this.openApp(appId);
    const list = await doc.createSessionObject({
      qInfo: { qType: 'DimensionList' },
      qDimensionListDef: {
        qType: 'dimension',
        qData: {
          title: '/qMetaDef/title',
          tags: '/qMetaDef/tags',
          description: '/qMetaDef/description',
          grouping: '/qDim/qGrouping',
          info: '/qDimInfos',
        },
      },
    });
    try {
      const layout = await list.getLayout();
      const items = layout?.qDimensionList?.qItems || [];
      const needle = (titleContains || '').toLowerCase().trim();
      const mapped = (items as unknown[]).map((item) => {
        const it = item as {
          qInfo?: { qId?: string };
          qMeta?: { title?: string; description?: string; tags?: string[] };
          qData?: {
            title?: string;
            description?: string;
            tags?: string[];
            info?: Array<{ qName?: string }>;
          };
        };
        const fieldDefs = Array.isArray(it.qData?.info)
          ? it.qData!.info!
              .map((i) => String(i.qName || ''))
              .filter(Boolean)
          : undefined;
        return {
          qId: String(it.qInfo?.qId || ''),
          title: String(it.qMeta?.title || it.qData?.title || ''),
          description: String(
            it.qMeta?.description || it.qData?.description || '',
          ),
          tags: (it.qMeta?.tags || it.qData?.tags || []).map((t) => String(t)),
          fieldDefs,
        };
      }).filter((d) => d.qId);
      if (!needle) return mapped;
      return mapped.filter(
        (d) =>
          d.title.toLowerCase().includes(needle) ||
          d.qId.toLowerCase().includes(needle),
      );
    } finally {
      try {
        await list.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async selectFieldValues(
    appId: string,
    field: string,
    values: string[],
    toggle = false,
  ): Promise<{
    appId: string;
    field: string;
    values: string[];
    selected: boolean;
    selections: SelectionItem[];
  }> {
    const fieldName = String(field || '').trim();
    if (!fieldName) throw new Error('field obrigatório');
    if (!Array.isArray(values) || values.length === 0) {
      throw new Error('values deve ter ao menos um valor');
    }
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fld: any = await doc.getField(fieldName);
    const qFieldValues = values.map((v) => {
      const text = String(v);
      const asNum = Number(text);
      const numeric =
        text.trim() !== '' &&
        Number.isFinite(asNum) &&
        String(asNum) === text.trim();
      return {
        qText: text,
        qIsNumeric: numeric,
        qNumber: numeric ? asNum : 0,
      };
    });
    // Engima: selectValues(qFieldValues, qToggleMode, qSoftLock) → boolean
    let okSelect = await fld.selectValues(
      qFieldValues,
      Boolean(toggle),
      false,
    );
    if (!okSelect && typeof fld.select === 'function') {
      // Fallback: match textual (útil quando dual não bate)
      for (const v of values) {
        okSelect = await fld.select(String(v), false);
      }
    }
    const selections = await this.getCurrentSelections(appId);
    return {
      appId,
      field: fieldName,
      values: values.map(String),
      selected: Boolean(okSelect) || selections.some((s) => s.field === fieldName),
      selections,
    };
  }

  async clearField(
    appId: string,
    field: string,
  ): Promise<{ appId: string; field: string; selections: SelectionItem[] }> {
    const fieldName = String(field || '').trim();
    if (!fieldName) throw new Error('field obrigatório');
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fld: any = await doc.getField(fieldName);
    await fld.clear();
    const selections = await this.getCurrentSelections(appId);
    return { appId, field: fieldName, selections };
  }

  async clearAll(
    appId: string,
  ): Promise<{ appId: string; selections: SelectionItem[] }> {
    const { doc } = await this.openApp(appId);
    await doc.clearAll();
    const selections = await this.getCurrentSelections(appId);
    return { appId, selections };
  }

  async getVariable(
    appId: string,
    name: string,
  ): Promise<VariableResult> {
    const varName = String(name || '').trim();
    if (!varName) throw new Error('name obrigatório');
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const variable: any = await doc.getVariableByName(varName);
    const layout = await variable.getLayout();
    const content = layout?.qContent || {};
    const num =
      typeof content.qNumber === 'number' && Number.isFinite(content.qNumber)
        ? content.qNumber
        : null;
    return {
      appId,
      name: varName,
      qId: layout?.qInfo?.qId ? String(layout.qInfo.qId) : null,
      qText: content.qString != null ? String(content.qString) : null,
      qNum: num,
      qIsScriptCreated:
        typeof layout?.qIsScriptCreated === 'boolean'
          ? layout.qIsScriptCreated
          : null,
    };
  }

  async setVariable(
    appId: string,
    name: string,
    value: string,
  ): Promise<VariableResult> {
    const varName = String(name || '').trim();
    if (!varName) throw new Error('name obrigatório');
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const variable: any = await doc.getVariableByName(varName);
    await variable.setStringValue(String(value));
    return this.getVariable(appId, varName);
  }

  async hypercube(
    appId: string,
    opts: {
      dimensions?: string[];
      measures: HypercubeMeasureInput[];
      topRows?: number;
    },
  ): Promise<HypercubeResult> {
    const measures = opts.measures || [];
    if (!measures.length) throw new Error('measures obrigatório (mín. 1)');
    const topRows = Math.min(50, Math.max(1, opts.topRows ?? 20));
    const dims = (opts.dimensions || [])
      .map((d) => String(d || '').trim())
      .filter(Boolean);

    const qDimensions = dims.map((field) => ({
      qDef: {
        qFieldDefs: [field],
        qSortCriterias: [{ qSortByAscii: 1, qSortByNumeric: 1 }],
      },
      qNullSuppression: true,
    }));

    const qMeasures = measures.map((m, idx) => {
      if ('libraryId' in m && m.libraryId) {
        const clean = m.libraryId.startsWith('lib:')
          ? m.libraryId.slice(4)
          : m.libraryId;
        return { qLibraryId: clean, qDef: { qDef: '' } };
      }
      if ('expr' in m && m.expr) {
        return {
          qDef: {
            qDef: String(m.expr),
            qLabel: m.label ? String(m.label) : `m${idx + 1}`,
          },
        };
      }
      throw new Error(
        `measure[${idx}] deve ter libraryId ou expr (não ambos vazios)`,
      );
    });

    const width = Math.max(1, qDimensions.length + qMeasures.length);
    const { doc } = await this.openApp(appId);
    const obj = await doc.createSessionObject({
      qInfo: { qType: 'mcp-hypercube' },
      qHyperCubeDef: {
        qDimensions,
        qMeasures,
        qInitialDataFetch: [
          { qTop: 0, qLeft: 0, qWidth: width, qHeight: topRows },
        ],
      },
    });
    try {
      const layout = await obj.getLayout();
      const hc = layout?.qHyperCube || {};
      let rows = matrixFromPage(hc.qDataPages?.[0]);
      if (
        (!rows.length || rows.length < Math.min(topRows, 3)) &&
        typeof obj.getHyperCubeData === 'function'
      ) {
        try {
          const data = await obj.getHyperCubeData('/qHyperCubeDef', [
            { qTop: 0, qLeft: 0, qWidth: width, qHeight: topRows },
          ]);
          rows = matrixFromPage(data?.[0]);
        } catch (err) {
          logErr('hypercube getHyperCubeData fail', appId, err);
        }
      }
      const grandTotal = Array.isArray(hc.qGrandTotalRow)
        ? hc.qGrandTotalRow.map(cellFromQ)
        : [];
      const selections = await this.getCurrentSelections(appId);
      return {
        appId,
        qSize: hc.qSize
          ? { qcx: Number(hc.qSize.qcx || 0), qcy: Number(hc.qSize.qcy || 0) }
          : null,
        dimensionTitles: (hc.qDimensionInfo || []).map(
          (d: { qFallbackTitle?: string }) => String(d.qFallbackTitle || ''),
        ),
        measureTitles: (hc.qMeasureInfo || []).map(
          (m: { qFallbackTitle?: string }) => String(m.qFallbackTitle || ''),
        ),
        rows: rows.slice(0, topRows),
        grandTotal,
        hyperCubeError: hc.qError || null,
        selections,
      };
    } finally {
      try {
        await obj.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  async getScript(
    appId: string,
    maxChars = 8000,
  ): Promise<ScriptResult> {
    const limit = Math.max(100, maxChars || 8000);
    const { doc } = await this.openApp(appId);
    const full = String((await doc.getScript()) || '');
    const truncated = full.length > limit;
    const script = truncated ? full.slice(0, limit) : full;
    return {
      appId,
      script,
      truncated,
      totalChars: full.length,
      returnedChars: script.length,
    };
  }

  async appInfo(appId: string): Promise<AppInfoResult> {
    const { doc } = await this.openApp(appId);
    const layout = await doc.getAppLayout();
    return {
      appId,
      title: layout?.qTitle != null ? String(layout.qTitle) : null,
      description:
        layout?.qMeta?.description != null
          ? String(layout.qMeta.description)
          : layout?.qDescription != null
            ? String(layout.qDescription)
            : null,
      lastReloadTime:
        layout?.qLastReloadTime != null
          ? String(layout.qLastReloadTime)
          : null,
      modifiedDate:
        layout?.qMeta?.modifiedDate != null
          ? String(layout.qMeta.modifiedDate)
          : null,
      published:
        typeof layout?.qMeta?.published === 'boolean'
          ? layout.qMeta.published
          : null,
      hasSectionAccess:
        typeof layout?.qHasSectionAccess === 'boolean'
          ? layout.qHasSectionAccess
          : null,
    };
  }

  async doSave(appId: string): Promise<{ appId: string; saved: true }> {
    const { doc } = await this.openApp(appId);
    await withTimeout(doc.doSave(), this.cfg.timeoutMs, 'doSave');
    return { appId, saved: true };
  }

  async setScript(
    appId: string,
    script: string,
    confirm: boolean,
  ): Promise<{ appId: string; set: true; chars: number }> {
    if (!confirm) {
      throw new Error('setScript exige confirm: true');
    }
    if (typeof script !== 'string') {
      throw new Error('script deve ser string');
    }
    const { doc } = await this.openApp(appId);
    await withTimeout(doc.setScript(script), this.cfg.timeoutMs, 'setScript');
    return { appId, set: true, chars: script.length };
  }

  async doReload(
    appId: string,
    opts: { confirm: boolean; partial?: boolean },
  ): Promise<{
    appId: string;
    ok: boolean;
    partial: boolean;
    lastReloadTime: string | null;
    progressText: string | null;
    error: string | null;
  }> {
    if (!opts.confirm) {
      throw new Error('doReload exige confirm: true');
    }
    const partial = Boolean(opts.partial);
    const { doc } = await this.openApp(appId);
    let reloadOk = false;
    let error: string | null = null;
    let progressText: string | null = null;

    try {
      // qMode 0 = full, qPartial, qDebug
      const result = await withTimeout(
        doc.doReload(0, partial, false),
        Math.max(this.cfg.timeoutMs, 120_000),
        'doReload',
      );
      // Engine tipicamente devolve boolean; undefined tratado como sucesso se não lançou
      if (typeof result === 'boolean') {
        reloadOk = result;
      } else {
        reloadOk = true;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      reloadOk = false;
    }

    try {
      if (typeof doc.getProgress === 'function') {
        const prog = await doc.getProgress(0);
        const qErrorMsg =
          prog?.qErrorMsg ||
          prog?.qPersistentProgress ||
          prog?.qTransientProgress ||
          null;
        if (qErrorMsg) {
          progressText = String(
            typeof qErrorMsg === 'string'
              ? qErrorMsg
              : qErrorMsg.qMessage || JSON.stringify(qErrorMsg).slice(0, 500),
          );
        }
        if (prog?.qErrorData?.length) {
          progressText = [
            progressText,
            JSON.stringify(prog.qErrorData).slice(0, 400),
          ]
            .filter(Boolean)
            .join(' | ');
        }
      }
    } catch {
      /* progresso opcional */
    }

    let lastReloadTime: string | null = null;
    try {
      const info = await this.appInfo(appId);
      lastReloadTime = info.lastReloadTime;
    } catch {
      /* ignore */
    }

    if (!reloadOk && !error) {
      error = progressText || 'doReload retornou false';
    }

    return {
      appId,
      ok: reloadOk,
      partial,
      lastReloadTime,
      progressText,
      error: reloadOk ? null : error,
    };
  }

  async createMeasure(
    appId: string,
    opts: {
      title: string;
      expression: string;
      label?: string;
      format?: NumFormatInput;
    },
  ): Promise<CreatedIdResult & { title: string }> {
    const title = String(opts.title || '').trim();
    const expression = String(opts.expression || '').trim();
    if (!title) throw new Error('title obrigatório');
    if (!expression) throw new Error('expression obrigatória');
    const fmt = { ...DEFAULT_NUM_FORMAT, ...(opts.format || {}) };
    const { doc } = await this.openApp(appId);
    const prop = {
      qInfo: { qType: 'measure' },
      qMetaDef: { title, description: '' },
      qMeasure: {
        qLabel: opts.label != null ? String(opts.label) : title,
        qDef: expression,
        qGrouping: 0,
        qExpressions: [],
        qActiveExpression: 0,
        qNumFormat: {
          qType: fmt.qType,
          qnDec: fmt.qnDec,
          qUseThou: fmt.qUseThou,
          qFmt: fmt.qFmt || '',
          qDec: fmt.qDec,
          qThou: fmt.qThou,
        },
      },
    };
    const created = await doc.createMeasure(prop);
    const qId = String(
      created?.qInfo?.qId || created?.id || created?.qId || '',
    );
    if (!qId) throw new Error('createMeasure sem qId');
    return { appId, qId, type: 'measure', title };
  }

  async updateMeasure(
    appId: string,
    measureId: string,
    opts: {
      title?: string;
      expression?: string;
      label?: string;
      format?: NumFormatInput;
    },
  ): Promise<MeasureDefResult> {
    const clean = measureId.startsWith('lib:') ? measureId.slice(4) : measureId;
    if (!clean) throw new Error('measureId obrigatório');
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const measure: any = await doc.getMeasure(clean);
    const layout = await measure.getLayout();
    const qMeasure = { ...(layout?.qMeasure || {}) };
    const qMetaDef = {
      title: layout?.qMeta?.title || '',
      description: layout?.qMeta?.description || '',
      ...(layout?.qMetaDef || {}),
    };
    if (opts.title != null) qMetaDef.title = String(opts.title);
    if (opts.expression != null) qMeasure.qDef = String(opts.expression);
    if (opts.label != null) qMeasure.qLabel = String(opts.label);
    if (opts.format) {
      qMeasure.qNumFormat = {
        ...(qMeasure.qNumFormat || {}),
        ...DEFAULT_NUM_FORMAT,
        ...opts.format,
      };
    }
    await measure.setProperties({
      qInfo: layout?.qInfo || { qId: clean, qType: 'measure' },
      qMetaDef,
      qMeasure,
    });
    return this.getMeasureDef(appId, clean);
  }

  async destroyMeasure(
    appId: string,
    measureId: string,
    confirm: boolean,
  ): Promise<{ appId: string; measureId: string; destroyed: boolean }> {
    if (!confirm) {
      throw new Error('destroyMeasure exige confirm: true');
    }
    const clean = measureId.startsWith('lib:') ? measureId.slice(4) : measureId;
    const { doc } = await this.openApp(appId);
    const ok = await doc.destroyMeasure(clean);
    return { appId, measureId: clean, destroyed: Boolean(ok) };
  }

  async createTypedObject(
    appId: string,
    input: CreateObjectInput,
  ): Promise<CreatedIdResult> {
    const { doc } = await this.openApp(appId);
    const props = buildObjectProps(input);
    const ret = await doc.createObject(props);
    const { qId, model } = await normalizeCreatedObject(doc, ret);

    if (input.kind === 'filterpane' && input.dimensionField) {
      if (typeof model.createChild !== 'function') {
        throw new Error('filterpane criado sem createChild no modelo');
      }
      await model.createChild(listboxChildProps(input.dimensionField));
    }

    return {
      appId,
      qId,
      type: String((props.qInfo as { qType?: string })?.qType || input.kind),
    };
  }

  async createSheet(
    appId: string,
    opts: { title: string; rank?: number; rows?: number; description?: string },
  ): Promise<CreatedIdResult & { title: string; rows: number }> {
    const title = String(opts.title || '').trim();
    if (!title) throw new Error('title obrigatório');
    const rows = Math.max(8, Math.min(48, opts.rows ?? 16));
    const rank = opts.rank ?? 0;
    const { doc } = await this.openApp(appId);
    const prop = {
      qInfo: { qType: 'sheet' },
      qMetaDef: {
        title,
        description: opts.description != null ? String(opts.description) : '',
      },
      rank,
      columns: 24,
      rows,
      cells: [],
    };
    const ret = await doc.createObject(prop);
    const { qId } = await normalizeCreatedObject(doc, ret);
    return { appId, qId, type: 'sheet', title, rows };
  }

  async updateSheetCells(
    appId: string,
    sheetId: string,
    cells: SheetCellInput[],
  ): Promise<{ appId: string; sheetId: string; cellCount: number }> {
    if (!Array.isArray(cells)) throw new Error('cells obrigatório');
    for (const c of cells) {
      const col = Number(c.col);
      const colspan = Number(c.colspan);
      if (!c.name || !c.type) {
        throw new Error('cada célula precisa de name e type');
      }
      if (
        !Number.isFinite(col) ||
        !Number.isFinite(colspan) ||
        col < 0 ||
        colspan < 1 ||
        col + colspan > 24
      ) {
        throw new Error(
          `célula ${c.name}: grade 24 inválida (col=${c.col}, colspan=${c.colspan})`,
        );
      }
    }
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sheet: any = await doc.getObject(sheetId);
    const props =
      typeof sheet.getProperties === 'function'
        ? await sheet.getProperties()
        : await sheet.getLayout();
    props.cells = cells.map((c) => ({
      name: String(c.name),
      type: String(c.type),
      col: Number(c.col),
      row: Number(c.row),
      colspan: Number(c.colspan),
      rowspan: Number(c.rowspan),
    }));
    if (props.columns == null) props.columns = 24;
    await sheet.setProperties(props);
    return { appId, sheetId, cellCount: cells.length };
  }

  async setObjectPropertiesRestricted(
    appId: string,
    objectId: string,
    patch: RestrictedObjectPatch,
  ): Promise<CreatedIdResult> {
    const { doc } = await this.openApp(appId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const obj: any = await doc.getObject(objectId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const props: any =
      typeof obj.getProperties === 'function'
        ? await obj.getProperties()
        : await obj.getLayout();

    if (patch.title !== undefined) props.title = String(patch.title);
    if (patch.subtitle !== undefined) props.subtitle = String(patch.subtitle);
    if (patch.showTitles !== undefined) {
      props.showTitles = Boolean(patch.showTitles);
    }

    if (patch.measureLibraryId || patch.dimensionField) {
      const hc = props.qHyperCubeDef || {
        qDimensions: [],
        qMeasures: [],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 50 }],
      };
      if (patch.measureLibraryId) {
        const clean = patch.measureLibraryId.startsWith('lib:')
          ? patch.measureLibraryId.slice(4)
          : patch.measureLibraryId;
        const measures = Array.isArray(hc.qMeasures) ? [...hc.qMeasures] : [];
        if (measures.length === 0) {
          measures.push({
            qLibraryId: clean,
            qDef: { qLabel: '', qDef: '' },
          });
        } else {
          measures[0] = {
            ...measures[0],
            qLibraryId: clean,
            qDef: { qLabel: '', qDef: '' },
          };
        }
        hc.qMeasures = measures;
      }
      if (patch.dimensionField) {
        const field = String(patch.dimensionField);
        const dims = Array.isArray(hc.qDimensions) ? [...hc.qDimensions] : [];
        const dimDef = {
          qDef: {
            qFieldDefs: [field],
            qFieldLabels: [field],
            qSortCriterias: [{ qSortByAscii: 1, qSortByNumeric: 1 }],
          },
          qNullSuppression: true,
        };
        if (dims.length === 0) dims.push(dimDef);
        else dims[0] = { ...dims[0], ...dimDef };
        hc.qDimensions = dims;
      }
      props.qHyperCubeDef = hc;
    }

    await obj.setProperties(props);
    const layout = await obj.getLayout();
    return {
      appId,
      qId: objectId,
      type: layout?.qInfo?.qType ? String(layout.qInfo.qType) : null,
    };
  }

  async destroyObject(
    appId: string,
    objectId: string,
    confirm: boolean,
  ): Promise<{ appId: string; objectId: string; destroyed: boolean }> {
    if (!confirm) {
      throw new Error('destroyObject exige confirm: true');
    }
    const { doc } = await this.openApp(appId);
    const ok = await doc.destroyObject(objectId);
    return { appId, objectId, destroyed: Boolean(ok) };
  }

  async closeApp(appId?: string): Promise<{ closed: string[]; cachedApps: string[] }> {
    if (!appId) {
      const ids = Array.from(this.cache.keys());
      await this.closeAll();
      return { closed: ids, cachedApps: this.status().cachedApps };
    }
    const handle = this.cache.get(appId);
    if (!handle) {
      return { closed: [], cachedApps: this.status().cachedApps };
    }
    try {
      await handle.session.close();
    } catch {
      /* ignore */
    }
    this.cache.delete(appId);
    return { closed: [appId], cachedApps: this.status().cachedApps };
  }

  async closeAll(): Promise<void> {
    for (const [id, handle] of this.cache) {
      try {
        await handle.session.close();
      } catch {
        /* ignore */
      }
      this.cache.delete(id);
    }
  }
}

let singleton: QixClient | null = null;

export function getQixClient(): QixClient {
  if (!singleton) singleton = new QixClient();
  return singleton;
}
