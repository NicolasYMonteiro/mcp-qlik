export type CellValue = {
  qText: string | null;
  qNum: number | null;
};

export type SelectionItem = {
  field: string;
  selected: string;
};

export type CompactMatrixRow = {
  cells: CellValue[];
};

export type ObjectReadResult = {
  appId: string;
  objectId: string;
  title: string | null;
  type: string | null;
  qSize: { qcx: number; qcy: number } | null;
  grandTotal: CellValue[];
  rows: CompactMatrixRow[];
  measureTitles: string[];
  dimensionTitles: string[];
  hyperCubeError: unknown;
  selections: SelectionItem[];
};

export type MeasureReadResult = {
  appId: string;
  measureId: string;
  title: string | null;
  qText: string | null;
  qNum: number | null;
  hyperCubeError: unknown;
  selections: SelectionItem[];
};

export type MeasureAggrStatsResult = {
  appId: string;
  measureId: string;
  dimension: string;
  title: string | null;
  measureDefPrefix: string | null;
  media: CellValue;
  maxima: CellValue;
  hyperCubeError: unknown;
  selections: SelectionItem[];
};

export type SheetInfo = {
  qId: string;
  title: string;
};

export type SheetObjectInfo = {
  qId: string;
  type: string;
  title: string;
  col?: number;
  row?: number;
};

export type FieldInfo = {
  name: string;
  cardCount?: number | null;
  tags?: string[];
};

export type FieldValueItem = {
  value: string;
  qState?: string | null;
};

export type MasterMeasureInfo = {
  qId: string;
  title: string;
  description?: string;
  tags?: string[];
};

export type MeasureDefResult = {
  appId: string;
  measureId: string;
  title: string | null;
  label: string | null;
  qDef: string | null;
  numFormat: {
    qType?: string | null;
    qnDec?: number | null;
    qUseThou?: number | null;
    qFmt?: string | null;
    qDec?: string | null;
    qThou?: string | null;
  } | null;
};

export type MasterDimensionInfo = {
  qId: string;
  title: string;
  description?: string;
  tags?: string[];
  fieldDefs?: string[];
};

export type VariableResult = {
  appId: string;
  name: string;
  qId?: string | null;
  qText: string | null;
  qNum: number | null;
  qIsScriptCreated?: boolean | null;
};

export type HypercubeMeasureInput =
  | { libraryId: string; expr?: never; label?: never }
  | { expr: string; label?: string; libraryId?: never };

export type HypercubeResult = {
  appId: string;
  qSize: { qcx: number; qcy: number } | null;
  dimensionTitles: string[];
  measureTitles: string[];
  rows: CompactMatrixRow[];
  grandTotal: CellValue[];
  hyperCubeError: unknown;
  selections: SelectionItem[];
};

export type ScriptResult = {
  appId: string;
  script: string;
  truncated: boolean;
  totalChars: number;
  returnedChars: number;
};

export type AppInfoResult = {
  appId: string;
  title: string | null;
  description: string | null;
  lastReloadTime: string | null;
  modifiedDate: string | null;
  published: boolean | null;
  hasSectionAccess: boolean | null;
};

export type NumFormatInput = {
  qType?: string;
  qnDec?: number;
  qUseThou?: number;
  qDec?: string;
  qThou?: string;
  qFmt?: string;
};

export type CreatedIdResult = {
  appId: string;
  qId: string;
  type?: string | null;
};

export type SheetCellInput = {
  name: string;
  type: string;
  col: number;
  row: number;
  colspan: number;
  rowspan: number;
};

export type RestrictedObjectPatch = {
  title?: string;
  subtitle?: string;
  showTitles?: boolean;
  measureLibraryId?: string;
  dimensionField?: string;
};
