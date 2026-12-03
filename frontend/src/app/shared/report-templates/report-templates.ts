import { Aggregation, ColumnClassification, ExcelProfileColumn } from '../../models/api.models';
import type { BoardPin, PieceSelection } from '../dashboard-board/board.models';
import { looksLikeAgingBucket, nameTokens } from '../money-format';

/**
 * Plantillas por tipo de reporte (13-7): atajos opcionales sobre el motor
 * genérico. Reglas fijas sobre las PALABRAS del nombre de cada columna
 * (nameTokens), su tipo y su rol: nunca un nombre exacto de un archivo
 * concreto, nunca IA. Sin tipo, nada cambia.
 */
export type ReportType = 'cartera' | 'ventas' | 'gastos';
export type ReportTypeChoice = ReportType | 'ninguno';

export const REPORT_TYPES: ReportType[] = ['cartera', 'ventas', 'gastos'];

export const REPORT_TYPE_LABELS: Record<ReportTypeChoice, string> = {
  cartera: 'Cartera por edades',
  ventas: 'Ventas',
  gastos: 'Gastos',
  ninguno: 'Ninguno',
};

export function isReportType(value: unknown): value is ReportType {
  return typeof value === 'string' && (REPORT_TYPES as string[]).includes(value);
}

export interface ReportDetection {
  type: ReportType;
  evidence: string[];
}

// Palabras (y su plural) que delatan cada tipo en el nombre de una métrica.
const TYPE_WORDS: Record<ReportType, string[]> = {
  cartera: ['saldo'],
  ventas: ['venta', 'facturado', 'facturacion', 'ingreso'],
  gastos: ['gasto', 'egreso', 'costo', 'compra'],
};
// Lo que suele ser «el valor» de cualquier reporte.
const VALUE_WORDS = ['saldo', 'total', 'neto', 'neta', 'valor'];
// Nunca es «el valor»: unidades, días y porcentajes.
const NOT_VALUE_WORDS = new Set(['cantidad', 'cantidades', 'unidad', 'unidades', 'und', 'unds', 'dia', 'dias']);
// El nombre legible de algo (no su código).
const LABEL_WORDS = ['descripcion', 'nombre'];
// Dimensiones preferidas, en este orden.
const DIMENSION_WORDS: string[][] = [
  ['cliente'],
  ['tercero'],
  ['razon', 'social'],
  ['proveedor'],
  ['vendedor'],
  ['zona'],
  ['cuenta'],
  ['concepto'],
];
// Una columna con más distintos que esto es un código por fila, no un grupo.
const MAX_LABEL_UNIQUE_RATIO = 0.9;
// La tabla de edades: como mucho estos tramos (el máximo de «varios valores»).
const MAX_BUCKETS = 6;
const TOP_N = 10;
const PARETO_TOP_N = 20;

function hasWord(tokens: string[], word: string): boolean {
  return tokens.some((t) => t === word || t === `${word}s` || t === `${word}es`);
}

function hasAnyWord(tokens: string[], words: string[]): boolean {
  return words.some((w) => hasWord(tokens, w));
}

/** Nombre de dinero que no es unidad, días ni porcentaje. */
function canBeValue(name: string): boolean {
  return !name.includes('%') && !nameTokens(name).some((t) => NOT_VALUE_WORDS.has(t));
}

/** 2 = trae la palabra del tipo; 1 = una palabra de valor; 0 = ninguna. */
function valueScore(type: ReportType, name: string): number {
  if (!canBeValue(name)) {
    return 0;
  }
  const tokens = nameTokens(name);
  return (hasAnyWord(tokens, TYPE_WORDS[type]) ? 2 : 0) + (hasAnyWord(tokens, VALUE_WORDS) ? 1 : 0);
}

/** La de mayor puntaje (la primera en el archivo cuando empatan); null sin puntaje. */
function bestValue(type: ReportType, names: string[]): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (const name of names) {
    const score = valueScore(type, name);
    if (score > bestScore) {
      best = name;
      bestScore = score;
    }
  }
  return best;
}

function roleOf(classifications: ColumnClassification[], name: string): ColumnClassification['role'] | null {
  return classifications.find((c) => c.name === name)?.role ?? null;
}

function numericNames(columns: ExcelProfileColumn[]): string[] {
  return columns.filter((c) => c.type === 'numerica').map((c) => c.name);
}

function agingBuckets(columns: ExcelProfileColumn[]): string[] {
  return numericNames(columns).filter((n) => looksLikeAgingBucket(n));
}

function typeMetrics(type: ReportType, names: string[]): string[] {
  return names.filter((n) => hasAnyWord(nameTokens(n), TYPE_WORDS[type]));
}

/**
 * El tipo que parece el archivo, o null. Cartera: 2 o más columnas numéricas
 * con forma de tramo de edad. Ventas / Gastos: una métrica numérica con esas
 * palabras en el nombre. Si encajan varios, gana cartera, luego ventas.
 */
export function detectReportType(
  columns: ExcelProfileColumn[],
  classifications: ColumnClassification[],
): ReportDetection | null {
  const buckets = agingBuckets(columns);
  if (buckets.length >= 2) {
    return { type: 'cartera', evidence: buckets };
  }
  const metrics = numericNames(columns).filter((n) => roleOf(classifications, n) === 'metrica');
  for (const type of ['ventas', 'gastos'] as ReportType[]) {
    const found = typeMetrics(type, metrics);
    if (found.length) {
      // Primero las que más parecen «el valor» (Venta Neta antes que Cantidad Venta).
      const ranked = [...found].sort((a, b) => valueScore(type, b) - valueScore(type, a));
      return { type, evidence: ranked };
    }
  }
  return null;
}

/**
 * Las clasificaciones con los roles de la plantilla: tramos de edad (cartera)
 * y la columna de valor pasan a «métrica · Sumar» (solo si son numéricas);
 * los textos con nombre legible (descripción, nombre, razón social) y menos
 * de 90 % de valores distintos pasan a «dimensión». Lo demás queda igual.
 */
export function templateRoles(
  type: ReportType,
  columns: ExcelProfileColumn[],
  classifications: ColumnClassification[],
): ColumnClassification[] {
  const toMetric = new Set<string>();
  if (type === 'cartera') {
    agingBuckets(columns).forEach((n) => toMetric.add(n));
  }
  const value = bestValue(type, numericNames(columns).filter((n) => !looksLikeAgingBucket(n)));
  if (value) {
    toMetric.add(value);
  }
  const toDimension = new Set(
    columns
      .filter((c) => {
        if (c.type !== 'categorica' || (c.uniqueRatio ?? 1) >= MAX_LABEL_UNIQUE_RATIO) {
          return false;
        }
        const tokens = nameTokens(c.name);
        return hasAnyWord(tokens, LABEL_WORDS) || (hasWord(tokens, 'razon') && hasWord(tokens, 'social'));
      })
      .map((c) => c.name),
  );
  return classifications.map((c) => {
    if (toMetric.has(c.name)) {
      return { ...c, role: 'metrica', agg: 'sum' as Aggregation };
    }
    if (toDimension.has(c.name)) {
      return { name: c.name, role: 'dimension' };
    }
    return { ...c };
  });
}

interface PinProfile {
  columns: ExcelProfileColumn[];
  rows: number;
}

function dimensionWordIndex(name: string): number {
  const tokens = nameTokens(name);
  return DIMENSION_WORDS.findIndex((words) => words.every((w) => hasWord(tokens, w)));
}

function readable(name: string): boolean {
  return hasAnyWord(nameTokens(name), LABEL_WORDS);
}

/**
 * Las dimensiones de la plantilla, solo entre las que tienen más de un valor:
 * primero por las palabras preferidas (en su orden, y entre dos de la misma
 * palabra la legible); si no, la de menos valores distintos. La segunda nunca
 * repite la palabra de la primera. En el respaldo tampoco repite su número
 * exacto de distintos: es una pista (no una prueba) de que son código y
 * nombre de lo mismo; si no coinciden exacto, ambas pueden salir.
 */
function pickDimensions(allDims: ExcelProfileColumn[], rows: number): string[] {
  const picked: ExcelProfileColumn[] = [];
  const usedWords = new Set<number>();
  // Una columna con un solo valor no sirve para agrupar (una sola barra).
  const dims = allDims.filter((c) => c.uniqueRatio === undefined || c.uniqueRatio * rows >= 2);
  const byWord = dims
    .map((c, order) => ({ c, order, word: dimensionWordIndex(c.name) }))
    .filter((d) => d.word >= 0)
    .sort((a, b) => a.word - b.word || Number(readable(b.c.name)) - Number(readable(a.c.name)) || a.order - b.order);
  for (const d of byWord) {
    if (picked.length < 2 && !usedWords.has(d.word)) {
      picked.push(d.c);
      usedWords.add(d.word);
    }
  }
  const varied = [...dims]
    .sort((a, b) => (a.uniqueRatio ?? 1) - (b.uniqueRatio ?? 1));
  for (const c of varied) {
    if (picked.length >= 2) {
      break;
    }
    const sameAsFirst = picked.length === 1 && c.uniqueRatio !== undefined && c.uniqueRatio === picked[0].uniqueRatio;
    if (!picked.includes(c) && !sameAsFirst) {
      picked.push(c);
    }
  }
  return picked.map((c) => c.name);
}

/**
 * Las piezas de la plantilla, armadas con los roles confirmados y el perfil
 * del paso 4. Una pieza que necesita una columna que no hay se omite.
 * `money`: las columnas marcadas «Es dinero».
 */
export function templatePins(
  type: ReportType,
  profile: PinProfile,
  classifications: ColumnClassification[],
  money: readonly string[],
): BoardPin[] {
  const columns = profile.columns;
  const role = (name: string) => roleOf(classifications, name);
  const metrics = columns.filter((c) => c.type === 'numerica' && role(c.name) === 'metrica').map((c) => c.name);
  const buckets = metrics.filter((n) => looksLikeAgingBucket(n));
  const nonBuckets = metrics.filter((n) => !looksLikeAgingBucket(n));
  // En cartera, un tramo nunca hace de «saldo»: sin otra métrica no hay cifra
  // ni ranking (sí la tabla de edades).
  const value =
    bestValue(type, nonBuckets) ??
    nonBuckets.find((n) => money.includes(n)) ??
    (type === 'cartera' ? undefined : metrics.find((n) => money.includes(n))) ??
    nonBuckets[0] ??
    (type === 'cartera' ? undefined : metrics[0]) ??
    null;
  const dims = pickDimensions(
    columns.filter((c) => c.type === 'categorica' && role(c.name) === 'dimension'),
    profile.rows,
  );
  const dateColumns = columns.filter((c) => c.type === 'fecha').map((c) => c.name);
  const date = columns.find((c) => c.type === 'fecha' && role(c.name) === 'fecha')?.name ?? null;
  // Para la cifra total cualquier columna sirve de agrupación (el «Total
  // general» no depende de ella): la dimensión, la fecha o, si no hay, la
  // primera columna que no se descartó y no es la métrica.
  const anyRows =
    columns.find((c) => c.name !== value && !['descartar', 'metrica'].includes(role(c.name) ?? 'descartar'))?.name ??
    null;
  const agg: Aggregation = classifications.find((c) => c.name === value)?.agg === 'mean' ? 'mean' : 'sum';
  const [dim, otherDim] = dims;

  const base = (rows: string, extra: Partial<PieceSelection>): PieceSelection => ({
    rows,
    columnsBy: null,
    valueColumn: value,
    agg,
    showPercent: false,
    topN: TOP_N,
    dateColumns,
    chart: 'ranking',
    scatterX: null,
    ...extra,
  });

  const pins: BoardPin[] = [];
  if (!value && type !== 'cartera') {
    return pins;
  }
  const total = (): void => {
    const rows = dim ?? date ?? anyRows;
    if (value && rows) {
      pins.push({ kind: 'kpi', title: `Total de ${value}`, selection: base(rows, { group: null, topN: null }) });
    }
  };
  const ranking = (by: string | undefined): void => {
    if (value && by) {
      pins.push({ kind: 'chart', title: `${value} por ${by}: ${TOP_N} primeros`, selection: base(by, {}) });
    }
  };
  const pareto = (by: string | undefined): void => {
    if (value && by) {
      pins.push({
        kind: 'chart',
        title: `Pareto de ${value} por ${by}`,
        selection: base(by, { chart: 'pareto', showPercent: true, topN: PARETO_TOP_N }),
      });
    }
  };
  const trend = (): void => {
    if (date) {
      pins.push({ kind: 'chart', title: `${value} por mes`, selection: base(date, { chart: 'tendencia', topN: null }) });
    }
  };

  if (type === 'cartera') {
    total();
    const shown = buckets.slice(0, MAX_BUCKETS);
    if (dim && shown.length >= 2) {
      pins.push({
        kind: 'table',
        title: `Edades por ${dim}`,
        selection: base(dim, { valueColumn: shown[0], values: shown, chart: 'agrupadas', agg: 'sum' }),
      });
    }
    ranking(dim);
    pareto(otherDim);
  } else if (type === 'ventas') {
    total();
    ranking(dim);
    pareto(otherDim);
    trend();
  } else {
    total();
    pareto(dim);
    trend();
    if (dim) {
      pins.push({ kind: 'table', title: `${value} por ${dim}`, selection: base(dim, { showPercent: true }) });
    }
  }
  return pins;
}

/** «Corriente, 1 - 30, 31 - 60…»: hasta tres nombres. */
export function evidenceText(evidence: string[]): string {
  const shown = evidence.slice(0, 3).join(', ');
  return evidence.length > 3 ? `${shown}…` : shown;
}
