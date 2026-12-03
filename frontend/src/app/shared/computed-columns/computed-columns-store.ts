import { ComputedColumnDef, ComputedOp, ExcelProfileColumn } from '../../models/api.models';
import { BoardProfile, fileKeyOf } from '../dashboard-board/board.models';

// Columnas calculadas (13-6): las definiciones viven en este navegador, por
// archivo (misma familia de llaves que los roles y los filtros). Otro archivo
// (o volver a subirlo) empieza sin calculadas.
export const COMPUTED_STORAGE_KEY = 'sico-pandas-lab-computed-columns';
export const MAX_COMPUTED = 20;
export const MAX_COMPUTED_NAME = 60;
// Nombres que ya usan las tablas (backend MARGIN_LABEL, COUNT_COLUMN, ...).
export const RESERVED_NAMES = ['Total general', 'Cantidad de filas', 'Otros', '(vacío)'];

export const OPS: ComputedOp[] = ['subtract', 'add', 'divide', 'percent', 'days'];
export const OP_LABELS: Record<ComputedOp, string> = {
  subtract: 'Restar (A − B)',
  add: 'Sumar (A + B)',
  divide: 'Dividir (A ÷ B)',
  percent: 'Porcentaje (A como % de B)',
  days: 'Días entre fechas',
};
const SYMBOLS: Partial<Record<ComputedOp, string>> = { subtract: '−', add: '+', divide: '÷' };

interface SavedComputed {
  fileKey: string;
  columns: ComputedColumnDef[];
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** La forma de una definición leída del almacenamiento (los nombres los revisa el servidor). */
export function isComputedDef(raw: unknown): raw is ComputedColumnDef {
  const d = raw as Record<string, unknown>;
  if (!d || !isStr(d['name']) || !OPS.includes(d['op'] as ComputedOp) || !isStr(d['a'])) {
    return false;
  }
  if (d['role'] !== 'metrica' && d['role'] !== 'dimension') {
    return false;
  }
  if (typeof d['money'] !== 'boolean') {
    return false;
  }
  if (d['op'] === 'days') {
    const u = d['until'] as Record<string, unknown> | undefined;
    if (!u) {
      return true;
    }
    return (
      u['kind'] === 'today' ||
      (u['kind'] === 'date' && typeof u['date'] === 'string' && ISO.test(u['date'])) ||
      (u['kind'] === 'column' && isStr(u['column']))
    );
  }
  return isStr(d['b']);
}

export function saveComputed(profile: BoardProfile, columns: ComputedColumnDef[]): void {
  try {
    if (!columns.length) {
      localStorage.removeItem(COMPUTED_STORAGE_KEY);
      return;
    }
    const saved: SavedComputed = { fileKey: fileKeyOf(profile), columns };
    localStorage.setItem(COMPUTED_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Almacenamiento bloqueado: viven solo en esta pestaña.
  }
}

/** Las calculadas guardadas para este archivo, o [] (ninguna, otro archivo, dañadas). */
export function savedComputed(profile: BoardProfile): ComputedColumnDef[] {
  try {
    const raw = localStorage.getItem(COMPUTED_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as SavedComputed;
    if (!parsed || parsed.fileKey !== fileKeyOf(profile) || !Array.isArray(parsed.columns)) {
      return [];
    }
    const columns = parsed.columns.filter(isComputedDef).slice(0, MAX_COMPUTED);
    return columns.length === parsed.columns.length ? columns : [];
  } catch {
    return [];
  }
}

export function forgetComputed(): void {
  try {
    localStorage.removeItem(COMPUTED_STORAGE_KEY);
  } catch {
    // nada guardado
  }
}

const key = (name: string) => name.trim().toLocaleLowerCase('es');
// Saltos de línea, tabulaciones y demás caracteres de control.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Por qué `name` no sirve (o null). `taken`: los nombres que ya existen
 * (columnas del archivo y las demás calculadas). Mismos textos que el servidor
 * (computed_columns.name_problem).
 */
export function nameProblem(name: string, taken: readonly string[]): string | null {
  if (!name || !name.trim()) {
    return 'Escribe un nombre para la columna.';
  }
  // Caracteres como los cuenta el servidor (un emoji es uno, no dos).
  if (Array.from(name.trim()).length > MAX_COMPUTED_NAME) {
    return `El nombre puede tener como máximo ${MAX_COMPUTED_NAME} caracteres.`;
  }
  if (CONTROL_CHARS.test(name)) {
    return 'El nombre no puede tener saltos de línea ni tabulaciones.';
  }
  const k = key(name);
  const reserved = RESERVED_NAMES.find((r) => key(r) === k);
  if (reserved) {
    return `«${reserved}» es un nombre que usan las tablas: elige otro.`;
  }
  const other = taken.find((t) => key(t) === k);
  if (other) {
    return `Ya hay una columna llamada «${other.trim()}»: elige otro nombre.`;
  }
  return null;
}

/** «31/10/2026» de «2026-10-31». */
export function dateText(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** La fórmula en palabras (igual que computed_columns.describe_definition). */
export function describeDef(def: ComputedColumnDef, today?: string): string {
  const symbol = SYMBOLS[def.op];
  if (symbol) {
    return `${def.a} ${symbol} ${def.b}`;
  }
  if (def.op === 'percent') {
    return `${def.a} como % de ${def.b}`;
  }
  const until = def.until ?? { kind: 'today' };
  if (until.kind === 'column') {
    return `Días desde ${def.a} hasta ${until.column}`;
  }
  if (until.kind === 'date' && until.date) {
    return `Días desde ${def.a} hasta el ${dateText(until.date)}`;
  }
  return `Días desde ${def.a} hasta hoy` + (today ? ` (${dateText(today)})` : '');
}

/** El nombre sugerido mientras la contadora no lo edite (máximo 60 caracteres). */
export function suggestedName(def: Pick<ComputedColumnDef, 'op' | 'a' | 'b' | 'until'>): string {
  let name: string;
  if (def.op === 'days') {
    const until = def.until ?? { kind: 'today' };
    name =
      until.kind === 'column'
        ? `Días desde ${def.a} hasta ${until.column ?? ''}`
        : until.kind === 'date' && until.date
          ? `Días desde ${def.a} hasta el ${dateText(until.date)}`
          : `Días desde ${def.a} hasta hoy`;
  } else {
    name = describeDef({ ...def, name: '', role: 'metrica', money: false } as ComputedColumnDef);
  }
  return name.trim().slice(0, MAX_COMPUTED_NAME).trim();
}

/**
 * «Es dinero» por defecto: resta/suma si A o B es dinero; división si A es
 * dinero y B no; porcentaje y días nunca.
 */
export function defaultMoney(op: ComputedOp, aMoney: boolean, bMoney: boolean): boolean {
  if (op === 'subtract' || op === 'add') {
    return aMoney || bMoney;
  }
  if (op === 'divide') {
    return aMoney && !bMoney;
  }
  return false;
}

/** Las columnas que usa una calculada. */
export function operandsOf(def: ComputedColumnDef): string[] {
  if (def.op === 'days') {
    return def.until?.kind === 'column' && def.until.column ? [def.a, def.until.column] : [def.a];
  }
  return def.b ? [def.a, def.b] : [def.a];
}

/** El perfil con las calculadas al final (las del servidor, ya con su tipo). */
export function withComputed<T extends { columns: ExcelProfileColumn[] }>(profile: T, computed: ExcelProfileColumn[]): T {
  if (!computed.length) {
    return profile;
  }
  const names = new Set(computed.map((c) => c.name));
  return { ...profile, columns: [...profile.columns.filter((c) => !names.has(c.name)), ...computed] };
}
