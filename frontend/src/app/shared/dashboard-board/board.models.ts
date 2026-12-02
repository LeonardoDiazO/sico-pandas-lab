import { Aggregation, BoardExportPiece, ExcelProfileColumn } from '../../models/api.models';
import type { BuilderChart } from '../manual-builder/manual-builder.component';
import { normalizeTableFormat, TableFormat } from '../table-format/table-format';

/** "Mi tablero" (Sin código, paso 4): a free canvas of pinned pieces. */
export type PieceKind = 'chart' | 'table' | 'kpi' | 'note';
export type PieceChart = Exclude<BuilderChart, 'auto'>;

export const MAX_BOARD_PIECES = 12;
export const BOARD_COLUMNS = 12;
export const BOARD_FULL_REASON = `El tablero ya tiene ${MAX_BOARD_PIECES} piezas: quita alguna para fijar otra.`;

/**
 * What produced a piece: the builder's selection (never a photo of its
 * numbers), so every piece is recalculated with the current filters.
 */
export interface PieceSelection {
  rows: string;
  columnsBy: string | null;
  valueColumn: string | null;
  agg: Aggregation;
  showPercent: boolean;
  topN: number | null;
  dateColumns: string[];
  chart: PieceChart;
  scatterX: string | null;
  // kpi: the group whose figure it shows; null = the total.
  group?: string | null;
  // Several values side by side (2 to 6, never with columnsBy); absent or
  // null = one value (valueColumn).
  values?: string[] | null;
  // Pieza tabla: «Resaltar» (13-3). Absent or null = sin resaltar.
  format?: TableFormat | null;
}

export interface BoardPiece {
  id: string;
  kind: PieceKind;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  selection?: PieceSelection;
  text?: string;
  // The automatic name (what an emptied title goes back to).
  defaultTitle?: string;
}

/** What "Fijar al tablero" sends from the builder. */
export interface BoardPin {
  kind: Exclude<PieceKind, 'note'>;
  title: string;
  selection: PieceSelection;
}

export interface BoardProfile {
  variable: string;
  columns: ExcelProfileColumn[];
  rows: number;
  // Identity of the upload (DatasetService): another upload with the same
  // columns and rows is still another file.
  uploadId?: string;
}

export const DEFAULT_SIZES: Record<PieceKind, { w: number; h: number }> = {
  chart: { w: 6, h: 5 },
  table: { w: 6, h: 5 },
  kpi: { w: 3, h: 2 },
  note: { w: 4, h: 2 },
};

export const MIN_SIZES: Record<PieceKind, { w: number; h: number }> = {
  chart: { w: 3, h: 3 },
  table: { w: 3, h: 3 },
  kpi: { w: 2, h: 2 },
  note: { w: 2, h: 1 },
};

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The first free spot (top to bottom, left to right) where a w x h piece fits. */
export function firstFreeSlot(pieces: BoardPiece[], w: number, h: number): { x: number; y: number } {
  for (let y = 0; ; y++) {
    for (let x = 0; x + w <= BOARD_COLUMNS; x++) {
      const box = { x, y, w, h };
      if (!pieces.some((p) => overlaps(box, p))) {
        return { x, y };
      }
    }
  }
}

/** Pieces in the canvas's reading order: top to bottom, then left to right. */
export function readingOrder(pieces: BoardPiece[]): BoardPiece[] {
  return [...pieces].sort((a, b) => a.y - b.y || a.x - b.x);
}

/** A fingerprint of the file the board belongs to (same file -> same board). */
export function fileKeyOf(profile: BoardProfile): string {
  const columns = profile.columns.map((c) => c.name).join('|');
  return `${profile.uploadId ?? ''}|${profile.variable}|${profile.rows}|${columns}`;
}

/** One piece as the Excel export receives it. */
export function exportPiece(piece: BoardPiece): BoardExportPiece {
  if (piece.kind === 'note' || !piece.selection) {
    return { kind: 'note', title: piece.title, text: piece.text ?? '' };
  }
  const s = piece.selection;
  return {
    kind: piece.kind,
    title: piece.title,
    groupColumns: [s.rows],
    columnsBy: s.columnsBy,
    valueColumn: s.valueColumn,
    agg: s.agg,
    showPercent: s.showPercent,
    topN: s.topN,
    chart: s.chart,
    group: piece.kind === 'kpi' ? (s.group ?? null) : null,
    // The dates this piece used on screen: the Excel takes the same route.
    dateColumns: s.dateColumns,
    values: piece.kind === 'kpi' ? null : (s.values ?? null),
    // Solo la tabla lleva su «Resaltar» (un semáforo incompleto no viaja).
    format: piece.kind === 'table' ? normalizeTableFormat(s.format) : null,
  };
}

const KINDS: PieceKind[] = ['chart', 'table', 'kpi', 'note'];
const AGGS = ['sum', 'mean', 'count'];
const CHARTS = ['pareto', 'ranking', 'dona', 'tendencia', 'agrupadas', 'apiladas', 'histograma', 'heatmap', 'dispersion'];

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStrOrNull = (v: unknown) => v === null || v === undefined || isStr(v);

/** A profile read back from storage has the shape the screen needs. */
export function isBoardProfile(v: unknown): v is BoardProfile {
  const p = v as BoardProfile;
  return (
    !!p &&
    isStr(p.variable) &&
    isNum(p.rows) &&
    Array.isArray(p.columns) &&
    p.columns.every((c) => !!c && isStr(c.name) && isStr(c.type))
  );
}

/** A piece read back from storage (an old or damaged one is dropped). */
export function isBoardPiece(v: unknown): v is BoardPiece {
  const p = v as BoardPiece;
  if (!p || !isStr(p.id) || !KINDS.includes(p.kind) || !isStr(p.title)) {
    return false;
  }
  if (![p.x, p.y, p.w, p.h].every(isNum)) {
    return false;
  }
  if (p.kind === 'note') {
    return isStrOrNull(p.text);
  }
  const s = p.selection;
  return (
    !!s &&
    isStr(s.rows) &&
    isStrOrNull(s.columnsBy) &&
    isStrOrNull(s.valueColumn) &&
    AGGS.includes(s.agg) &&
    typeof s.showPercent === 'boolean' &&
    (s.topN === null || isNum(s.topN)) &&
    Array.isArray(s.dateColumns) &&
    s.dateColumns.every(isStr) &&
    CHARTS.includes(s.chart) &&
    isStrOrNull(s.scatterX) &&
    isStrOrNull(s.group) &&
    (s.values === undefined || s.values === null || (Array.isArray(s.values) && s.values.every(isStr)))
  );
}
