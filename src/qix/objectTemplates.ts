/**
 * Templates Nebula pinados (cliente Sense 8.646.4 / skill reference.md).
 * Medida visual: sempre qLibraryId + qDef vazio.
 */

export type ObjectKind =
  | 'kpi'
  | 'linechart'
  | 'sn-table'
  | 'filterpane'
  | 'sn-text-note';

export type CreateObjectInput = {
  kind: ObjectKind;
  title?: string;
  subtitle?: string;
  measureLibraryId?: string;
  dimensionField?: string;
  noteText?: string;
};

function libMeasure(measureLibraryId: string) {
  const clean = measureLibraryId.startsWith('lib:')
    ? measureLibraryId.slice(4)
    : measureLibraryId;
  return {
    qLibraryId: clean,
    qDef: { qLabel: '', qDef: '' },
  };
}

function fieldDim(field: string) {
  return {
    qDef: {
      qFieldDefs: [field],
      qFieldLabels: [field],
      qSortCriterias: [{ qSortByAscii: 1, qSortByNumeric: 1 }],
    },
    qNullSuppression: true,
  };
}

const LINECHART_NEBULA = {
  version: '2.2.0',
  color: {
    auto: true,
    autoMinMax: true,
    dimensionScheme: '12',
    expressionIsColor: true,
    expressionLabel: '',
    formatting: { numFormatFromTemplate: true },
    measureScheme: 'sg',
    mode: 'primary',
    paletteColor: { index: 6 },
    persistent: false,
    reverseScheme: false,
    useBaseColors: 'off',
    useDimColVal: true,
    useMeasureGradient: true,
  },
  components: [],
  dataPoint: { show: false, showLabels: false },
  dimensionAxis: {
    axisDisplayMode: 'auto',
    continuousAuto: false,
    dock: 'near',
    label: 'auto',
    maxVisibleItems: 24,
    show: 'all',
  },
  gridLine: { auto: true, spacing: 2 },
  legend: { dock: 'auto', show: false, showTitle: false },
  lineType: 'line',
  measureAxis: {
    autoMinMax: true,
    dock: 'near',
    logarithmic: false,
    max: 10,
    min: 0,
    minMax: 'min',
    show: 'all',
    spacing: 1,
  },
  orientation: 'horizontal',
  preferContinuousAxis: false,
  refLine: { refLines: [], dimRefLines: [] },
  scrollbar: 'none',
  scrollStartPos: 0,
  separateStacking: true,
  showMiniChartForContinuousAxis: false,
  stackedArea: false,
  nullMode: 'gap',
};

export function listboxChildProps(field: string) {
  return {
    qInfo: { qType: 'listbox' },
    qListObjectDef: {
      qDef: {
        qFieldDefs: [field],
        qFieldLabels: [field],
        qSortCriterias: [{ qSortByAscii: 1 }],
      },
      qShowAlternatives: true,
      qInitialDataFetch: [{ qTop: 0, qLeft: 0, qHeight: 20, qWidth: 1 }],
    },
  };
}

/**
 * Monta qProp para createObject. Valida requisitos por kind.
 */
export function buildObjectProps(input: CreateObjectInput): Record<string, unknown> {
  const kind = input.kind;
  const title = input.title || '';

  if (kind === 'kpi') {
    if (!input.measureLibraryId) {
      throw new Error('kpi exige measureLibraryId');
    }
    return {
      qInfo: { qType: 'kpi' },
      qMetaDef: {},
      title,
      showTitles: Boolean(title),
      qHyperCubeDef: {
        qDimensions: [],
        qMeasures: [libMeasure(input.measureLibraryId)],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 1 }],
      },
    };
  }

  if (kind === 'linechart') {
    if (!input.measureLibraryId || !input.dimensionField) {
      throw new Error('linechart exige measureLibraryId e dimensionField');
    }
    return {
      qInfo: { qType: 'linechart' },
      qMetaDef: {},
      title,
      showTitles: Boolean(title),
      ...LINECHART_NEBULA,
      qHyperCubeDef: {
        qDimensions: [fieldDim(input.dimensionField)],
        qMeasures: [libMeasure(input.measureLibraryId)],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 50 }],
      },
    };
  }

  if (kind === 'sn-table') {
    if (!input.measureLibraryId || !input.dimensionField) {
      throw new Error('sn-table exige measureLibraryId e dimensionField');
    }
    return {
      qInfo: { qType: 'sn-table' },
      qMetaDef: {},
      title,
      showTitles: Boolean(title),
      totals: { show: true, position: 'top', label: 'Totais' },
      qHyperCubeDef: {
        qDimensions: [fieldDim(input.dimensionField)],
        qMeasures: [libMeasure(input.measureLibraryId)],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 2, qHeight: 50 }],
      },
    };
  }

  if (kind === 'filterpane') {
    if (!input.dimensionField) {
      throw new Error('filterpane exige dimensionField');
    }
    return {
      qInfo: { qType: 'filterpane' },
      qMetaDef: {},
      title: title || input.dimensionField,
      showTitles: true,
      qHyperCubeDef: {
        qDimensions: [fieldDim(input.dimensionField)],
        qMeasures: [],
        qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: 0 }],
      },
    };
  }

  if (kind === 'sn-text-note') {
    const note = input.noteText || input.subtitle || '';
    if (!note) throw new Error('sn-text-note exige noteText ou subtitle');
    return {
      qInfo: { qType: 'sn-text' },
      qMetaDef: {},
      version: '1.6.2',
      text: note,
      showTitles: true,
      title: title || 'Nota',
      subtitle: note,
    };
  }

  throw new Error(`kind inválido: ${String(kind)}`);
}

/**
 * Normaliza retorno instável de createObject (padrão skill make()).
 */
export async function normalizeCreatedObject(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ret: any,
): Promise<{ qId: string; model: any }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let model: any =
    ret && ret.qInfo && typeof ret.qInfo.getLayout === 'function'
      ? ret.qInfo
      : ret;
  let id =
    (model && (model.id || (model.qInfo && model.qInfo.qId))) ||
    (ret && ret.qInfo && ret.qInfo.qId) ||
    '';
  if (typeof model?.getLayout !== 'function' && id) {
    model = await doc.getObject(id);
  }
  if (!id && model && typeof model.getLayout === 'function') {
    const layout = await model.getLayout();
    id = String(layout?.qInfo?.qId || '');
  }
  if (!id) {
    throw new Error('createObject não devolveu qId');
  }
  if (typeof model?.getLayout !== 'function') {
    model = await doc.getObject(id);
  }
  return { qId: String(id), model };
}
