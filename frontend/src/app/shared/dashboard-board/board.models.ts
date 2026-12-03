import { Aggregation, BoardExportPiece, CompareSelection, ExcelProfileColumn, PieceComment } from '../../models/api.models';
import type { BuilderChart } from '../manual-builder/manual-builder.component';
import { normalizeTableFormat, TableFormat } from '../table-format/table-format';

/** "Mi tablero" (Sin código, paso 4): a free canvas of pinned pieces. */
export type PieceKind = 'chart' | 'table' | 'kpi' | 'note' | 'compare';
export type PieceChart = Exclude<BuilderChart, 'auto'>;

export const MAX_BOARD_PIECES = 12;
export const BOARD_COLUMNS = 12;
export const BOARD_FULL_REASON = `El tablero ya tiene ${MAX_BOARD_PIECES} piezas: quita alguna para agregar otra.`;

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
  // false: «Juntar el resto en Otros» unchecked (absent = true).
  restRow?: boolean;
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
  // Pieza «Comparar cortes» (13-4): the comparison (rows = its dimension).
  compare?: CompareSelection | null;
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
  // «Comentar» (13-7): qué pasó, por qué y qué se hará. Las notas no llevan.
  comment?: PieceComment;
}

export const MAX_COMMENT_TEXT = 500;
export const COMMENT_FIELDS: { key: keyof PieceComment; label: string }[] = [
  { key: 'what', label: 'Qué pasó' },
  { key: 'why', label: 'Por qué' },
  { key: 'next', label: 'Qué se hará' },
];

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Up to 500 characters, never cutting an emoji in half (a half emoji breaks
 * the Excel file): counted by characters, and loose halves dropped.
 */
export function cutCommentText(text: string): string {
  return Array.from(text.replace(LONE_SURROGATE, '')).slice(0, MAX_COMMENT_TEXT).join('');
}

/**
 * The comment with only its fields that have text (each cut to 500), or
 * undefined when nothing is left or it isn't a comment (damaged). `trim`
 * (what is shown and exported) also takes the spaces off the edges; while
 * typing they stay, or a space between words would vanish.
 */
export function cleanComment(value: unknown, trim = false): PieceComment | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const clean: PieceComment = {};
  for (const { key } of COMMENT_FIELDS) {
    const text = source[key];
    if (typeof text === 'string' && text.trim()) {
      clean[key] = trim ? cutCommentText(text.trim()).trim() : cutCommentText(text);
    }
  }
  return Object.keys(clean).length ? clean : undefined;
}

export function hasComment(piece: BoardPiece): boolean {
  return piece.kind !== 'note' && !!cleanComment(piece.comment);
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
  compare: { w: 8, h: 6 },
};

export const MIN_SIZES: Record<PieceKind, { w: number; h: number }> = {
  chart: { w: 3, h: 3 },
  table: { w: 3, h: 3 },
  kpi: { w: 2, h: 2 },
  note: { w: 2, h: 1 },
  compare: { w: 4, h: 3 },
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
  // The computed columns of step 4 (13-6) don't make it another file.
  const columns = profile.columns
    .filter((c) => !c.computed)
    .map((c) => c.name)
    .join('|');
  return `${profile.uploadId ?? ''}|${profile.variable}|${profile.rows}|${columns}`;
}

/** One piece as the Excel export receives it. */
export function exportPiece(piece: BoardPiece): BoardExportPiece {
  if (piece.kind === 'note' || !piece.selection) {
    return { kind: 'note', title: piece.title, text: piece.text ?? '' };
  }
  const s = piece.selection;
  const comment = cleanComment(piece.comment, true);
  const withComment = comment ? { comment } : {};
  if (piece.kind === 'compare') {
    return { kind: 'compare', title: piece.title, compare: s.compare ?? undefined, dateColumns: s.dateColumns, ...withComment };
  }
  return {
    ...withComment,
    kind: piece.kind,
    title: piece.title,
    groupColumns: [s.rows],
    columnsBy: s.columnsBy,
    valueColumn: s.valueColumn,
    agg: s.agg,
    showPercent: s.showPercent,
    topN: s.topN,
    ...(s.restRow === false ? { restRow: false } : {}),
    chart: s.chart,
    group: piece.kind === 'kpi' ? (s.group ?? null) : null,
    // The dates this piece used on screen: the Excel takes the same route.
    dateColumns: s.dateColumns,
    values: piece.kind === 'kpi' ? null : (s.values ?? null),
    // Solo la tabla lleva su «Resaltar» (un semáforo incompleto no viaja).
    format: piece.kind === 'table' ? normalizeTableFormat(s.format) : null,
  };
}

const KINDS: PieceKind[] = ['chart', 'table', 'kpi', 'note', 'compare'];
const AGGS = ['sum', 'mean', 'count'];
const CHARTS = ['pareto', 'ranking', 'dona', 'tendencia', 'agrupadas', 'apiladas', 'histograma', 'heatmap', 'dispersion'];

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStrOrNull = (v: unknown) => v === null || v === undefined || isStr(v);

/** A «Comparar cortes» selection read back from storage. */
export function isCompareSelection(v: unknown): v is CompareSelection {
  const c = v as CompareSelection;
  const periodsOk =
    c?.periods === null ||
    (Array.isArray(c?.periods) && c.periods.length === 2 && c.periods.every((p) => !!p && isStr(p.from) && isStr(p.to)));
  return (
    !!c &&
    (c.mode === 'file' || c.mode === 'dates') &&
    isStr(c.dimension) &&
    isStrOrNull(c.valueColumn) &&
    (c.agg === 'sum' || c.agg === 'count') &&
    Array.isArray(c.labels) &&
    c.labels.every(isStr) &&
    typeof c.swap === 'boolean' &&
    isStrOrNull(c.dateColumn) &&
    periodsOk
  );
}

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
    (s.restRow === undefined || typeof s.restRow === 'boolean') &&
    Array.isArray(s.dateColumns) &&
    s.dateColumns.every(isStr) &&
    CHARTS.includes(s.chart) &&
    isStrOrNull(s.scatterX) &&
    isStrOrNull(s.group) &&
    (s.values === undefined || s.values === null || (Array.isArray(s.values) && s.values.every(isStr))) &&
    (p.kind !== 'compare' || isCompareSelection(s.compare))
  );
}
