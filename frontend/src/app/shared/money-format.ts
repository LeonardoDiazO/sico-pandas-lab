import { Subject } from 'rxjs';

// User feedback (real file: "detallado comfenalco"): a money column (neto,
// valor total, costo...) needs a "$" sign and Colombian-style "." thousands
// separator to actually read as currency - a plain quantity column (Cant,
// Consec) must NOT get a "$" prefix. The Excel profiler has no concept of
// "this numeric column is money" (it only classifies categorica/numerica/
// fecha/descartable), so this is a word heuristic on the column name -
// imperfect but good enough without asking the user to tag every column.
//
// Duplicated in backend/app/notebook/chart_builder.py's _MONEY_KEYWORDS (no
// shared module between the Python backend and the TypeScript frontend) -
// keep both keyword lists in sync if this one changes.
const MONEY_KEYWORDS = [
  'valor',
  'venta',
  'costo',
  'neto',
  'precio',
  'monto',
  'pago',
  'saldo',
  'ingreso',
  'egreso',
  'factura',
  'flete',
  'descuento',
  'iva',
  'bruto',
  'importe',
  'subtotal',
  // Spec "Análisis a mano" (2026-12) - same words added in chart_builder.py.
  'total',
  'vr',
  'vlr',
  'comision',
  'abono',
  'cartera',
  'cobro',
  'deuda',
  'cuota',
  'recaudo',
  'gasto',
  'utilidad',
  'honorario',
  'salario',
  'sueldo',
  'impuesto',
  'retencion',
];

// Explicit "Es dinero" marks confirmed/corrected by the user in step 2 of Sin
// código. null = no explicit list yet, use the name heuristic. Every money
// decision in the front (tables, cards, charts, dashboard) goes through
// looksLikeMoney(), so setting this changes them all; the same list travels
// to the backend as `moneyColumns` (NotebookService).
let moneyColumnsRegistry: ReadonlySet<string> | null = null;

// Fires when the list actually changes, so what is already on screen (step
// 4 chart and tables) can be recalculated with the new marks.
export const moneyColumnsChanged = new Subject<void>();

function sameList(a: ReadonlySet<string> | null, b: ReadonlySet<string> | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.size === b.size && [...a].every((c) => b.has(c));
}

// The step-2 marks (or the saved ones) as set by setMoneyColumns, and the
// "Es dinero" of the computed columns of step 4 (13-6), kept apart: step 2
// publishes only the file's columns and must not erase the computed ones.
let baseMoney: ReadonlySet<string> | null = null;
let computedMarked: ReadonlySet<string> = new Set();
let computedAll: ReadonlySet<string> = new Set();
let suggestedMoney: readonly string[] = [];

function recompute(): void {
  let next: ReadonlySet<string> | null = baseMoney;
  if (computedAll.size) {
    // Sent = (step-2 marks, or the upload's suggestion) − unmarked computed ∪ marked.
    const base = baseMoney ?? new Set(suggestedMoney);
    next = new Set([...base].filter((c) => !computedAll.has(c)).concat([...computedMarked]));
  }
  if (sameList(moneyColumnsRegistry, next)) {
    return;
  }
  moneyColumnsRegistry = next;
  moneyColumnsChanged.next();
}

export function setMoneyColumns(columns: readonly string[] | null): void {
  baseMoney = columns ? new Set(columns) : null;
  recompute();
}

/**
 * The "Es dinero" of the computed columns (13-6): `marked` are money, the
 * rest of `all` are not. `suggested`: the upload's money suggestion, used
 * when step 2 has not published its marks yet. ([], []) forgets them.
 */
export function setComputedMoney(marked: readonly string[], all: readonly string[], suggested: readonly string[] = []): void {
  computedMarked = new Set(marked);
  computedAll = new Set(all);
  suggestedMoney = [...suggested];
  recompute();
}

export function getMoneyColumns(): string[] | null {
  return moneyColumnsRegistry ? [...moneyColumnsRegistry] : null;
}

// Units: "Total kilos", "Total unidades", "Horas" are not pesos. Same set as
// chart_builder.py's _NEGATIVE_MONEY_TOKENS - keep both in sync.
const NEGATIVE_MONEY_TOKENS = new Set([
  'cantidad',
  'cantidades',
  'unidad',
  'unidades',
  'kilo',
  'kilos',
  'kg',
  'gramo',
  'gramos',
  'litro',
  'litros',
  'hora',
  'horas',
  'caja',
  'cajas',
  'pieza',
  'piezas',
  'registro',
  'registros',
  'item',
  'items',
  'dia',
  'dias',
  'porcentaje',
  '%',
]);

function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Splits a column name into lower-case words: separators (spaces, _, -, .,
// /) and camelCase boundaries. A header spelled one letter per cell ("N E T
// O", "V A L O R   T O T A L") is re-joined: runs of single letters
// separated by single spaces become one word, and a name made only of single
// letters becomes one word. Same rules as chart_builder.py's _name_tokens().
export function nameTokens(columnName: string): string[] {
  const name = columnName
    .trim()
    .replace(/([a-záéíóúñ])(?=[A-ZÁÉÍÓÚÑ])/g, '$1 ')
    // Letters glued to digits are separate words ("Venta2026").
    .replace(/([A-Za-zÀ-ÿ])(?=\d)|(\d)(?=[A-Za-zÀ-ÿ])/g, '$1$2 ');
  const groups = name.split(/\s{2,}/).filter((g) => g.length > 0);
  let words: string[] = [];
  for (const group of groups) {
    const pieces = group.split(' ');
    if (pieces.length > 1 && pieces.every((p) => p.length === 1)) {
      words.push(pieces.join(''));
    } else {
      // Any non-letter/digit run separates words ("Valor($)", "Neto:").
      words.push(...group.split(/[^0-9A-Za-zÀ-ÿ]+/));
    }
  }
  words = words.filter((w) => w.length > 0);
  if (words.length > 1 && words.every((w) => w.length === 1)) {
    words = [words.join('')];
  }
  return words.map((w) => stripAccents(w.toLowerCase()));
}

export function looksLikeMoney(columnName: string | null | undefined): boolean {
  // Decided per WORD of the column name, never by substring (auditoría
  // 2026-11-18: "Inventario" contains "venta" and "Clientes activa" contains
  // "iva", and both were shown as pesos). A keyword counts when it is a whole
  // word - exactly or in plural ("Ventas", "Valores"). "N E T O" style
  // headers are re-joined (nameTokens) and the word "cantidad" overrides any
  // money word ("Cantidad Venta" is a unit count). Same rules as
  // backend/app/notebook/chart_builder.py's _looks_like_money() - keep both
  // in sync.
  if (!columnName) {
    return false;
  }
  if (moneyColumnsRegistry) {
    return moneyColumnsRegistry.has(columnName);
  }
  return looksLikeMoneyByName(columnName);
}

// The name heuristic alone, ignoring the registry (used to suggest the mark).
export function looksLikeMoneyByName(columnName: string | null | undefined): boolean {
  if (!columnName) {
    return false;
  }
  // Percentage columns ("% del total", "Margen %") are never pesos.
  if (columnName.includes('%')) {
    return false;
  }
  const tokens = nameTokens(columnName);
  if (tokens.some((t) => NEGATIVE_MONEY_TOKENS.has(t))) {
    return false;
  }
  return tokens.some((t) => MONEY_KEYWORDS.some((k) => t === k || t === `${k}s` || t === `${k}es`));
}

// Aging buckets of a receivables report ("Corriente", "1 - 30", "31 - 60",
// "Más de 90", "Vencido"): pesos when the file has another money column
// (alone, "1 - 30" could be anything). Same pattern as chart_builder.py's
// _AGING_BUCKET - keep both in sync.
const AGING_BUCKET =
  /^\s*(corriente|vencid[oa]s?|por vencer|sin vencer|(m[aá]s de|mayor a|mayores a|\+)\s*\d+(\s*d[ií]as)?|(de\s+)?\d+\s*(-|–|a)\s*\d+(\s*d[ií]as)?)\s*$/i;

export function looksLikeAgingBucket(columnName: string | null | undefined): boolean {
  return !!columnName && AGING_BUCKET.test(columnName);
}

// A money-looking value column (see looksLikeMoney) arrives from the
// backend already formatted for display, not as a raw number - table_
// builder.py's _money_format_expr renders it as "$ 12.345" ("$ " prefix +
// "." thousands separators, no decimals). Anything that consumes those
// values numerically (e.g. chart-canvas.component.ts building a Chart.js
// dataset) needs to undo that formatting first. Kept here rather than
// inlined at each call site so this stays the single place money-format
// heuristics live, in sync with the backend.
//
// Tables also arrive with every number in Spanish ("1.234,5", "46,3 %"):
// "." is always a thousands separator and "," the decimal one.
export function parseMoneyValue(raw: string): number {
  const cleaned = raw
    .replace(/[$%\s]/g, '')
    .replace(/\./g, '')
    .replace(',', '.');
  if (cleaned === '') {
    return NaN;
  }
  const parsed = Number(cleaned);
  // NaN (not 0) when it doesn't parse - Chart.js renders a gap for a NaN
  // data point instead of a misleading zero-height bar, and 0 would be
  // indistinguishable from a real zero value.
  return Number.isFinite(parsed) ? parsed : NaN;
}
