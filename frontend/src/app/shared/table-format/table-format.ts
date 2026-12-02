import { parseMoneyValue } from '../money-format';

/**
 * "Resaltar" de una tabla (historia 13-3): una capa del navegador sobre el
 * HTML que arma el backend (nunca cambia el cálculo). Las mismas celdas y
 * colores viajan al Excel como formato condicional nativo
 * (backend/app/notebook/excel_export.py, _conditional_format) - si cambia
 * una regla aquí, cambiarla allá también.
 */
export type TableFormatKind = 'bars' | 'traffic' | 'scale';

export interface TableFormat {
  kind: TableFormatKind;
  // Semáforo: los dos límites que escribe la usuaria.
  low?: number | null;
  high?: number | null;
  // Semáforo: true (por defecto) = los valores altos en rojo.
  highIsRed?: boolean;
}

export interface TableFormatOptions {
  totalLabel?: string | null;
  // Tabla cruzada con «Columnas por»: una sola escala para todo el cuerpo.
  crossTable?: boolean;
}

export const TABLE_FORMAT_KINDS: { value: TableFormatKind | null; label: string }[] = [
  { value: null, label: 'Ninguno' },
  { value: 'bars', label: 'Barras' },
  { value: 'traffic', label: 'Semáforo' },
  { value: 'scale', label: 'Escala de color' },
];

export const INCOMPLETE_TRAFFIC_MESSAGE = 'Escribe los dos límites del semáforo';

export const BAR_COLOR = '#5B9BD5';
export const SCALE_MIN = '#F7FBFF';
export const SCALE_MAX = '#6BAED6';
// Colores del semáforo de Excel (relleno / texto).
export const TRAFFIC_COLORS = {
  red: { fill: '#FFC7CE', text: '#9C0006' },
  yellow: { fill: '#FFEB9C', text: '#9C5700' },
  green: { fill: '#C6EFCE', text: '#006100' },
};
// Texto oscuro sobre colores claros: legible también en modo oscuro.
const DARK_TEXT = '#1F1F1F';
// Lo que queda a la derecha de una barra: claro (como la celda de Excel), para
// que el texto oscuro se lea también sobre el fondo del modo oscuro.
export const BAR_TRACK = '#FFFFFF';

// Columnas calculadas que nunca se resaltan (porcentajes y la marca 80/20).
const PERCENT_KEYS = ['% del total', '% acumulado', '% de su grupo', '80/20'];
// «Otros (k)» y «Antes de …»: juntan muchos grupos; aplastarían la escala.
const OTHERS = /^Otros \(\d+\)$/;
const BEFORE = /^Antes de /;
// Una celda de valor: "$ 1.234.567", "$ -12.263", "-1.234,5", "0".
const NUMBER_TEXT = /^\s*-?\s*(?:\$\s*)?-?[\d.,]*\d[\d.,]*\s*$/;

const KINDS: TableFormatKind[] = ['bars', 'traffic', 'scale'];

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Un formato leído de un tablero guardado (o de donde sea): válido o null. */
export function sanitizeTableFormat(v: unknown): TableFormat | null {
  if (!v || typeof v !== 'object') {
    return null;
  }
  const f = v as Record<string, unknown>;
  if (!KINDS.includes(f['kind'] as TableFormatKind)) {
    return null;
  }
  const kind = f['kind'] as TableFormatKind;
  if (kind !== 'traffic') {
    return { kind };
  }
  const limit = (x: unknown): number | null | undefined =>
    x === null || x === undefined ? null : isFiniteNumber(x) ? x : undefined;
  const low = limit(f['low']);
  const high = limit(f['high']);
  if (low === undefined || high === undefined) {
    return null;
  }
  const highIsRed = f['highIsRed'];
  if (highIsRed !== undefined && typeof highIsRed !== 'boolean') {
    return null;
  }
  return { kind, low, high, highIsRed: highIsRed !== false };
}

/** Un semáforo sin uno de sus dos límites no resalta nada. */
export function isCompleteFormat(f: TableFormat | null | undefined): f is TableFormat {
  if (!f) {
    return false;
  }
  return f.kind !== 'traffic' || (isFiniteNumber(f.low) && isFiniteNumber(f.high));
}

/**
 * El formato listo para dibujar o para el Excel: null si no hay o está
 * incompleto; en el semáforo, bajo ≤ alto (si vienen al revés se intercambian).
 */
export function normalizeTableFormat(f: TableFormat | null | undefined): TableFormat | null {
  const clean = sanitizeTableFormat(f);
  if (!clean || !isCompleteFormat(clean)) {
    return null;
  }
  if (clean.kind !== 'traffic') {
    return { kind: clean.kind };
  }
  const low = Math.min(clean.low!, clean.high!);
  const high = Math.max(clean.low!, clean.high!);
  return { kind: 'traffic', low, high, highIsRed: clean.highIsRed !== false };
}

interface Cell {
  el: Element;
  value: number;
  group: number;
}

interface Analysis {
  doc: Document;
  cells: Cell[];
  money: boolean;
}

/**
 * Los nombres de las columnas: la última fila del encabezado que los trae.
 * Una tabla con índice con nombre suma debajo una fila con ese nombre y el
 * resto de celdas vacías; esa fila no nombra columnas (como en `cellAt`).
 */
function headerTexts(table: HTMLTableElement): string[] {
  const rows = Array.from(table.tHead?.rows ?? []);
  for (let i = rows.length - 1; i >= 0; i--) {
    const texts = Array.from(rows[i].cells).map((c) => c.textContent?.trim() ?? '');
    if (texts.slice(1).some((t) => t !== '')) {
      return texts;
    }
  }
  return [];
}

/** Las celdas que se resaltan (ver «Always» del spec 13-3). */
function analyze(html: string, opts: TableFormatOptions): Analysis | null {
  if (!html || typeof DOMParser === 'undefined') {
    return null;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const table = doc.querySelector('table');
  const body = table?.tBodies[0];
  if (!table || !body) {
    return null;
  }
  const total = opts.totalLabel || 'Total general';
  const headers = headerTexts(table);
  const isValueHeader = (h: string) => !PERCENT_KEYS.includes(h) && !OTHERS.test(h) && !BEFORE.test(h);
  // La columna «Total general» solo se resalta cuando es el único valor
  // (filas por mes sin «Columnas por»): ahí es la cifra de cada fila.
  const valueHeaders = headers.slice(1).filter(isValueHeader);
  const totalIsOnlyValue = valueHeaders.length === 1 && valueHeaders[0] === total;
  const rows = Array.from(body.rows);
  const cells: Cell[] = [];
  // Pesos solo si todas las celdas resaltadas lo son (como el Excel: con
  // varios valores, la leyenda lleva «$» solo si todos son pesos).
  let money = true;
  rows.forEach((row, rowIndex) => {
    const label = row.cells[0]?.tagName === 'TH' ? (row.cells[0].textContent?.trim() ?? '') : '';
    const isTotalRow = rowIndex === rows.length - 1 && label === total;
    if (isTotalRow || OTHERS.test(label) || BEFORE.test(label)) {
      return;
    }
    Array.from(row.cells).forEach((cell, index) => {
      if (cell.tagName !== 'TD') {
        return;
      }
      const header = headers[index] ?? '';
      if (!isValueHeader(header) || (header === total && !totalIsOnlyValue)) {
        return;
      }
      const text = cell.textContent ?? '';
      if (!NUMBER_TEXT.test(text)) {
        return;
      }
      const value = parseMoneyValue(text);
      if (!Number.isFinite(value)) {
        return;
      }
      money = money && text.includes('$');
      cells.push({ el: cell, value, group: opts.crossTable ? 0 : index });
    });
  });
  return { doc, cells, money: money && cells.length > 0 };
}

/** Los valores que se resaltarían (para proponer límites) y si son pesos. */
export function tableValues(html: string | null | undefined, opts: TableFormatOptions = {}): { values: number[]; money: boolean } {
  const a = analyze(html ?? '', opts);
  return { values: a ? a.cells.map((c) => c.value) : [], money: !!a?.money };
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Color entre SCALE_MIN (t = 0) y SCALE_MAX (t = 1). */
export function scaleColor(t: number): string {
  const a = hexToRgb(SCALE_MIN);
  const b = hexToRgb(SCALE_MAX);
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  const mix = a.map((x, i) => Math.round(x + (b[i] - x) * k));
  return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

function trafficOf(value: number, f: TableFormat): keyof typeof TRAFFIC_COLORS {
  const highColor = f.highIsRed === false ? 'green' : 'red';
  const lowColor = f.highIsRed === false ? 'red' : 'green';
  if (value >= f.high!) {
    return highColor;
  }
  if (value < f.low!) {
    return lowColor;
  }
  return 'yellow';
}

/**
 * El HTML de la tabla con el resaltado en línea (style por td). Sin formato,
 * con un semáforo incompleto o sin celdas de valor, devuelve el mismo HTML.
 */
export function formatTableHtml(html: string, format: TableFormat | null | undefined, opts: TableFormatOptions = {}): string {
  const f = normalizeTableFormat(format);
  if (!f || !html) {
    return html;
  }
  const a = analyze(html, opts);
  if (!a || !a.cells.length) {
    return html;
  }
  const ranges = new Map<number, { min: number; max: number }>();
  for (const c of a.cells) {
    const r = ranges.get(c.group);
    ranges.set(c.group, r ? { min: Math.min(r.min, c.value), max: Math.max(r.max, c.value) } : { min: c.value, max: c.value });
  }
  for (const c of a.cells) {
    const { min, max } = ranges.get(c.group)!;
    const el = c.el as HTMLElement;
    el.classList.add('tf-cell');
    if (f.kind === 'bars') {
      // Desde 0 hasta el máximo; un valor ≤ 0 no lleva barra.
      if (c.value <= 0 || max <= 0) {
        continue;
      }
      const pct = Math.round((c.value / max) * 1000) / 10;
      el.style.backgroundImage = `linear-gradient(90deg, ${BAR_COLOR} ${pct}%, ${BAR_TRACK} ${pct}%)`;
      el.style.color = DARK_TEXT;
    } else if (f.kind === 'scale') {
      el.style.backgroundColor = scaleColor(max === min ? 0 : (c.value - min) / (max - min));
      el.style.color = DARK_TEXT;
    } else {
      const colors = TRAFFIC_COLORS[trafficOf(c.value, f)];
      el.style.backgroundColor = colors.fill;
      el.style.color = colors.text;
    }
  }
  return a.doc.body.innerHTML;
}

/** Redondeo a 2 cifras significativas (1.234.567 -> 1.200.000). */
export function roundSignificant(value: number, digits = 2): number {
  if (!Number.isFinite(value) || value === 0) {
    return 0;
  }
  const power = digits - Math.ceil(Math.log10(Math.abs(value)));
  const factor = Math.pow(10, power);
  const rounded = Math.round(value * factor) / factor;
  return power > 0 ? Number(rounded.toFixed(power)) : rounded;
}

/** Límites propuestos: a 1/3 y 2/3 entre el mínimo y el máximo visibles. */
export function suggestThresholds(values: number[]): { low: number; high: number } | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length) {
    return null;
  }
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const low = min + (max - min) / 3;
  const high = min + (2 * (max - min)) / 3;
  // Con un rango estrecho (1.000 a 1.010) dos cifras dan dos límites iguales
  // y el amarillo desaparece: se usan más cifras hasta que se separen.
  for (let digits = 2; digits <= 15; digits++) {
    const l = roundSignificant(low, digits);
    const h = roundSignificant(high, digits);
    if (l < h || max === min) {
      return { low: l, high: h };
    }
  }
  return { low, high };
}

/** "10.000.000", "1.234,5"; en pesos "$ 10.000.000" (como las tablas). */
export function formatLimit(value: number, money: boolean): string {
  // Igual que format_limit del Excel: redondeo a 2 decimales hacia arriba en
  // la mitad, y sin «-0» cuando el valor redondeado es cero.
  // (Desde 1e15 no hay decimales que redondear y ×100 perdería precisión.)
  const abs = Math.abs(value) >= 1e15 ? Math.abs(value) : Math.round(Math.abs(value) * 100) / 100;
  const negative = value < 0 && abs !== 0;
  // Sin notación científica ("1e+21") en límites enormes.
  const fixed = abs.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 2 });
  const [int, dec] = fixed.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const text = `${negative ? '-' : ''}${grouped}${dec ? `,${dec}` : ''}`;
  return money ? `$ ${text}` : text;
}

/** La línea bajo un semáforo (el color nunca va solo); null en otro caso. */
export function formatLegend(format: TableFormat | null | undefined, money: boolean): string | null {
  const f = normalizeTableFormat(format);
  if (!f || f.kind !== 'traffic') {
    return null;
  }
  const high = formatLimit(f.high!, money);
  const low = formatLimit(f.low!, money);
  return f.highIsRed === false
    ? `Verde desde ${high} · rojo por debajo de ${low} · amarillo entre ambos`
    : `Rojo desde ${high} · verde por debajo de ${low} · amarillo entre ambos`;
}
