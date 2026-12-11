import type { CellValue, CompactMatrixRow, SelectionItem } from './types.js';

export function cellFromQ(cell: unknown): CellValue {
  if (!cell || typeof cell !== 'object') {
    return { qText: null, qNum: null };
  }
  const c = cell as { qText?: string; qNum?: number };
  const num =
    typeof c.qNum === 'number' && Number.isFinite(c.qNum) ? c.qNum : null;
  return {
    qText: typeof c.qText === 'string' ? c.qText : null,
    qNum: num,
  };
}

export function matrixFromPage(page: unknown): CompactMatrixRow[] {
  const matrix = (page as { qMatrix?: unknown[][] } | undefined)?.qMatrix;
  if (!Array.isArray(matrix)) return [];
  return matrix.map((row) => ({
    cells: (Array.isArray(row) ? row : []).map(cellFromQ),
  }));
}

export function selectionsFromLayout(layout: unknown): SelectionItem[] {
  const selObj = (layout as { qSelectionObject?: { qSelections?: unknown[] } })
    ?.qSelectionObject;
  const list = selObj?.qSelections;
  if (!Array.isArray(list)) return [];
  return list.map((item) => {
    const s = item as { qField?: string; qSelected?: string };
    return {
      field: String(s.qField || ''),
      selected: String(s.qSelected || ''),
    };
  });
}
