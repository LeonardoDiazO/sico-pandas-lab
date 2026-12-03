import {
  Aggregation,
  ColumnClassification,
  ColumnRole,
  ComputedColumnDef,
  ExcelProfileColumn,
  ManualFilter,
} from '../../models/api.models';
import { isComputedDef, MAX_COMPUTED, nameProblem, operandsOf } from '../computed-columns/computed-columns-store';
import { validSavedFilters } from '../manual-filters/manual-filters.component';
import { isReportType, ReportType, ReportTypeChoice } from '../report-templates/report-templates';
import { sanitizeTableFormat } from '../table-format/table-format';
import {
  BOARD_COLUMNS,
  BoardPiece,
  cleanComment,
  isBoardPiece,
  MAX_BOARD_PIECES,
  MIN_SIZES,
} from './board.models';

/**
 * «Guardar tablero» / «Abrir tablero guardado» (13-8): el tablero en un
 * archivo .json, sin filas del Excel ni fotos de las cifras. Funciones puras:
 * el archivo se lee como datos que no son de confianza (JSON.parse y las
 * mismas guardas del almacenamiento local) y el plan se calcula sin efectos;
 * solo la pantalla lo aplica, al pulsar «Abrir».
 */
export const BOARD_FILE_FORMAT = 'sico-pandas-lab-tablero';
export const BOARD_FILE_VERSION = 1;
export const MAX_BOARD_FILE_BYTES = 1024 * 1024;
export const MAX_PIECE_TITLE = 200;
export const MAX_NOTE_TEXT = 4000;

export const BOARD_FILE_ERRORS = {
  notBoard: 'Este archivo no es un tablero guardado.',
  tooBig: 'El archivo es muy grande.',
  newer: 'Este tablero se guardó con una versión más nueva de la aplicación.',
};
export const NO_COLUMNS_LEFT = 'Este Excel no tiene las columnas que usa el tablero.';
export const NO_PIECES_LEFT = 'El archivo no trae ninguna pieza que se pueda abrir.';
export const BOARD_MATCHES = 'El Excel coincide con el tablero.';

const ROLES: ColumnRole[] = ['dimension', 'metrica', 'fecha', 'identificador', 'descartar'];
const AGGS: Aggregation[] = ['sum', 'mean', 'count'];
const TYPES: ExcelProfileColumn['type'][] = ['categorica', 'numerica', 'fecha', 'descartable'];
const TYPE_WORDS: Record<ExcelProfileColumn['type'], string> = {
  categorica: 'texto',
  numerica: 'número',
  fecha: 'fecha',
  descartable: 'vacía',
};

export interface BoardFileRole {
  name: string;
  role: ColumnRole;
  agg?: Aggregation;
}

/** El archivo tal como se descarga. */
export interface BoardFile {
  formato: typeof BOARD_FILE_FORMAT;
  version: number;
  guardado: string;
  archivo: { filas: number; columnas: { name: string; type: ExcelProfileColumn['type'] }[] };
  roles: BoardFileRole[];
  dinero: string[];
  tipoReporte?: ReportType;
  calculadas: ComputedColumnDef[];
  filtros: ManualFilter[];
  piezas: BoardPiece[];
}

/** Lo que la pantalla tiene ahora (lo que se guarda). */
export interface BoardFileState {
  // El perfil del archivo (sus columnas, sin las calculadas).
  profile: { rows: number; columns: ExcelProfileColumn[] };
  roles: ColumnClassification[] | null;
  money: string[] | null;
  reportType: ReportTypeChoice;
  computed: ComputedColumnDef[];
  filters: ManualFilter[];
  pieces: BoardPiece[];
  now?: Date;
}

/** El Excel cargado contra el que se compara. */
export interface BoardFileTarget {
  rows: number;
  columns: ExcelProfileColumn[];
}

export interface BoardPlan {
  calculadas: ComputedColumnDef[];
  roles: BoardFileRole[];
  // Las marcas «Es dinero» de las columnas que existen.
  dinero: string[];
  // Columnas del guardado que también están en el Excel (su «Es dinero» se toma
  // del archivo; las nuevas conservan la sugerencia).
  conocidas: string[];
  tipoReporte: ReportType | null;
  filtros: ManualFilter[];
  piezas: BoardPiece[];
  diferencias: {
    faltan: string[];
    sobran: string[];
    tipo: { name: string; antes: string; ahora: string }[];
    filas: { guardado: number; actual: number } | null;
  };
  omitidas: string[];
  descartadas: number;
  coincide: boolean;
  // Cuándo se guardó (ISO), si el archivo lo dice.
  guardado: string | null;
  // Por qué no se puede abrir (o null).
  bloqueado: string | null;
}

export type BoardFileParse = { ok: true; file: Record<string, unknown> } | { ok: false; error: string };
export type BoardFileRead = { ok: true; plan: BoardPlan } | { ok: false; error: string };

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Hasta `max` caracteres sin partir un emoji. */
function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

/** Las columnas que usa una pieza (las de fecha del perfil no cuentan: se recortan). */
export function pieceColumns(piece: BoardPiece): string[] {
  const s = piece.selection;
  if (piece.kind === 'note' || !s) {
    return [];
  }
  const used = [s.rows, s.columnsBy, s.valueColumn, s.scatterX, ...(s.values ?? [])];
  if (piece.kind === 'compare' && s.compare) {
    used.push(s.compare.dimension, s.compare.valueColumn, s.compare.dateColumn);
  }
  return [...new Set(used.filter((c): c is string => isStr(c) && c.length > 0))];
}

/** El objeto versionado que descarga «Guardar tablero». */
export function buildBoardFile(state: BoardFileState): BoardFile {
  const base = state.profile.columns.filter((c) => !c.computed);
  const roles = (state.roles ?? []).map((r) => ({
    name: r.name,
    role: r.role,
    ...(r.role === 'metrica' && r.agg ? { agg: r.agg } : {}),
  }));
  return {
    formato: BOARD_FILE_FORMAT,
    version: BOARD_FILE_VERSION,
    guardado: (state.now ?? new Date()).toISOString(),
    archivo: { filas: state.profile.rows, columnas: base.map((c) => ({ name: c.name, type: c.type })) },
    roles,
    dinero: [...(state.money ?? [])],
    ...(state.reportType !== 'ninguno' ? { tipoReporte: state.reportType } : {}),
    calculadas: state.computed.map((d) => ({ ...d })),
    filtros: state.filters.map((f) => ({ ...f })),
    piezas: state.pieces.slice(0, MAX_BOARD_PIECES).map((p) => JSON.parse(JSON.stringify(p)) as BoardPiece),
  };
}

/** El texto del archivo leído: un objeto con formato y versión válidos, o el error. */
export function parseBoardFile(text: string): BoardFileParse {
  if (new Blob([text]).size > MAX_BOARD_FILE_BYTES) {
    return { ok: false, error: BOARD_FILE_ERRORS.tooBig };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: BOARD_FILE_ERRORS.notBoard };
  }
  if (!isObj(raw) || raw['formato'] !== BOARD_FILE_FORMAT) {
    return { ok: false, error: BOARD_FILE_ERRORS.notBoard };
  }
  const version = raw['version'];
  if (typeof version === 'number' && Number.isFinite(version) && version > BOARD_FILE_VERSION) {
    return { ok: false, error: BOARD_FILE_ERRORS.newer };
  }
  if (version !== BOARD_FILE_VERSION) {
    return { ok: false, error: BOARD_FILE_ERRORS.notBoard };
  }
  return { ok: true, file: raw };
}

/** Una pieza leída del archivo, con sus textos recortados y su lugar dentro del lienzo. */
function cleanPiece(raw: unknown): BoardPiece | null {
  if (!isObj(raw)) {
    return null;
  }
  // El id no viaja como dato útil (se regenera al abrir).
  const candidate = { ...raw, id: isStr(raw['id']) ? raw['id'] : 'archivo' };
  if (!isBoardPiece(candidate)) {
    return null;
  }
  const piece = JSON.parse(JSON.stringify(candidate)) as BoardPiece;
  piece.title = cut(piece.title, MAX_PIECE_TITLE);
  if (isStr(piece.defaultTitle)) {
    piece.defaultTitle = cut(piece.defaultTitle, MAX_PIECE_TITLE);
  } else {
    delete piece.defaultTitle;
  }
  if (piece.kind === 'note') {
    piece.text = cut(piece.text ?? '', MAX_NOTE_TEXT);
    delete piece.selection;
    delete piece.comment;
  } else {
    delete piece.text;
    const comment = cleanComment(piece.comment);
    if (comment) {
      piece.comment = comment;
    } else {
      delete piece.comment;
    }
    const s = piece.selection!;
    if (s.format !== undefined) {
      s.format = piece.kind === 'table' ? sanitizeTableFormat(s.format) : null;
    }
    if (piece.kind !== 'compare') {
      delete s.compare;
    }
  }
  const min = MIN_SIZES[piece.kind];
  const w = Math.min(BOARD_COLUMNS, Math.max(min.w, Math.round(piece.w)));
  piece.w = w;
  piece.h = Math.min(60, Math.max(min.h, Math.round(piece.h)));
  piece.x = Math.min(BOARD_COLUMNS - w, Math.max(0, Math.round(piece.x)));
  piece.y = Math.min(1000, Math.max(0, Math.round(piece.y)));
  return piece;
}

/** Qué se omite por cada causa, en el orden en que aparece. */
class Omissions {
  private readonly groups = new Map<string, { pieces: string[]; filters: string[]; computed: string[] }>();

  add(cause: string, what: 'pieces' | 'filters' | 'computed', name: string): void {
    const group = this.groups.get(cause) ?? { pieces: [], filters: [], computed: [] };
    group[what].push(name);
    this.groups.set(cause, group);
  }

  texts(): string[] {
    const out: string[] = [];
    for (const [cause, g] of this.groups) {
      const parts: string[] = [];
      if (g.pieces.length) {
        parts.push(`${g.pieces.length === 1 ? 'la pieza' : 'las piezas'} ${g.pieces.map((p) => `«${p}»`).join(', ')}`);
      }
      if (g.filters.length) {
        parts.push(`${g.filters.length === 1 ? 'el filtro' : 'los filtros'} ${g.filters.map((f) => `«${f}»`).join(', ')}`);
      }
      if (g.computed.length) {
        parts.push(
          `${g.computed.length === 1 ? 'la columna calculada' : 'las columnas calculadas'} ${g.computed.map((c) => `«${c}»`).join(', ')}`,
        );
      }
      const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}` : parts[0];
      const n = g.pieces.length + g.filters.length + g.computed.length;
      out.push(`${cause}: ${n === 1 ? 'se omite' : 'se omiten'} ${list}.`);
    }
    return out;
  }
}

/**
 * El plan para abrir `file` sobre el Excel `target`. `failedComputed`: las
 * calculadas que el servidor no pudo crear (se omiten con lo que dependa de ellas).
 */
export function planBoard(file: Record<string, unknown>, target: BoardFileTarget, failedComputed: string[] = []): BoardPlan {
  const baseColumns = target.columns.filter((c) => !c.computed);
  const excelTypes = new Map(baseColumns.map((c) => [c.name, c.type]));

  const archivo = isObj(file['archivo']) ? file['archivo'] : {};
  const savedColumns = (Array.isArray(archivo['columnas']) ? archivo['columnas'] : []).filter(
    (c): c is { name: string; type: ExcelProfileColumn['type'] } => isObj(c) && isStr(c['name']) && TYPES.includes(c['type'] as never),
  );
  const savedNames = new Set(savedColumns.map((c) => c.name));
  const savedRows = typeof archivo['filas'] === 'number' && Number.isFinite(archivo['filas']) ? archivo['filas'] : null;

  const faltan = savedColumns.filter((c) => !excelTypes.has(c.name)).map((c) => c.name);
  const sobran = baseColumns.filter((c) => !savedNames.has(c.name)).map((c) => c.name);
  const tipo = savedColumns
    .filter((c) => excelTypes.has(c.name) && excelTypes.get(c.name) !== c.type)
    .map((c) => ({ name: c.name, antes: TYPE_WORDS[c.type], ahora: TYPE_WORDS[excelTypes.get(c.name)!] }));
  const filas = savedRows !== null && savedRows !== target.rows ? { guardado: savedRows, actual: target.rows } : null;

  // Columnas que se pueden usar y, para las que no, la causa con que se nombran.
  const available = new Set(excelTypes.keys());
  const causeOf = new Map<string, string>();
  const omissions = new Omissions();
  const failed = new Set(failedComputed);
  const missingCause = (name: string) => causeOf.get(name) ?? `Sin la columna «${name}»`;
  const blocker = (columns: string[]) => columns.find((c) => !available.has(c) || causeOf.has(c));

  // 1) Calculadas, en orden (una puede usar las anteriores).
  const rawComputed = Array.isArray(file['calculadas']) ? file['calculadas'] : [];
  const calculadas: ComputedColumnDef[] = [];
  for (const raw of rawComputed.filter(isComputedDef).slice(0, MAX_COMPUTED)) {
    const def = { ...raw } as ComputedColumnDef;
    const missing = blocker(operandsOf(def));
    if (missing) {
      causeOf.set(def.name, missingCause(missing));
      omissions.add(missingCause(missing), 'computed', def.name);
      continue;
    }
    if (failed.has(def.name)) {
      causeOf.set(def.name, `La columna calculada «${def.name}» no se pudo crear con este Excel`);
      omissions.add(causeOf.get(def.name)!, 'computed', def.name);
      continue;
    }
    if (nameProblem(def.name, [...available])) {
      // El Excel ya trae una columna con ese nombre (u otra calculada): no se pisa.
      causeOf.set(def.name, `La columna calculada «${def.name}» no se crea porque el Excel ya tiene una columna con ese nombre`);
      omissions.add(causeOf.get(def.name)!, 'computed', def.name);
      continue;
    }
    calculadas.push(def);
    available.add(def.name);
  }

  // 2) Roles y dinero de las columnas del archivo que siguen.
  // Una columna que cambió de tipo vuelve a lo que sugiere la aplicación (el
  // rol guardado era para el tipo de antes).
  const changedType = new Set(tipo.map((t) => t.name));
  const roles: BoardFileRole[] = (Array.isArray(file['roles']) ? file['roles'] : [])
    .filter((r): r is BoardFileRole => isObj(r) && isStr(r['name']) && ROLES.includes(r['role'] as ColumnRole))
    .filter((r) => excelTypes.has(r.name) && !changedType.has(r.name))
    .map((r) => ({
      name: r.name,
      role: r.role,
      ...(r.role === 'metrica' && AGGS.includes(r.agg as Aggregation) ? { agg: r.agg } : {}),
    }));
  const dinero = [...new Set((Array.isArray(file['dinero']) ? file['dinero'] : []).filter(isStr))].filter(
    (name) => excelTypes.has(name),
  );
  const conocidas = savedColumns.map((c) => c.name).filter((name) => excelTypes.has(name));
  const tipoReporte = isReportType(file['tipoReporte']) ? file['tipoReporte'] : null;

  // 3) Filtros: la forma se revisa con la guarda del panel (cada uno con el
  // tipo que pide su forma; el tipo real se vuelve a revisar al aplicarlos).
  const filtros: ManualFilter[] = [];
  for (const raw of Array.isArray(file['filtros']) ? file['filtros'] : []) {
    if (!isObj(raw) || !isStr(raw['column'])) {
      continue;
    }
    const column = raw['column'];
    const type: ExcelProfileColumn['type'] =
      'values' in raw ? 'categorica' : 'min' in raw || 'max' in raw ? 'numerica' : 'fecha';
    const [valid] = validSavedFilters([raw], { variable: '', columns: [{ name: column, type }] });
    if (!valid || filtros.some((f) => f.column === column)) {
      continue;
    }
    const missing = blocker([column]);
    if (missing) {
      omissions.add(missingCause(missing), 'filters', column);
      continue;
    }
    filtros.push(valid);
  }

  // 4) Piezas: las válidas (máximo 12) que tienen sus columnas.
  const rawPieces = Array.isArray(file['piezas']) ? file['piezas'] : [];
  const valid = rawPieces.map(cleanPiece).filter((p): p is BoardPiece => p !== null);
  const kept = valid.slice(0, MAX_BOARD_PIECES);
  const descartadas = rawPieces.length - kept.length;
  const piezas: BoardPiece[] = [];
  for (const piece of kept) {
    const missing = blocker(pieceColumns(piece));
    if (missing) {
      omissions.add(missingCause(missing), 'pieces', piece.title || 'Sin título');
      continue;
    }
    if (piece.selection) {
      // Las columnas de fecha que ya no están no tumban la pieza.
      piece.selection.dateColumns = piece.selection.dateColumns.filter((c) => available.has(c));
    }
    piezas.push(piece);
  }

  const withColumns = kept.filter((p) => pieceColumns(p).length > 0).length;
  const keptWithColumns = piezas.filter((p) => pieceColumns(p).length > 0).length;
  // Sin piezas válidas el archivo no sirve; si las piezas con columnas se
  // omiten todas, unas notas solas no bastan para abrirlo.
  const bloqueado = !kept.length
    ? NO_PIECES_LEFT
    : !piezas.length || (withColumns > 0 && keptWithColumns === 0)
      ? NO_COLUMNS_LEFT
      : null;
  const savedAt = file['guardado'];
  const guardado = isStr(savedAt) && !Number.isNaN(Date.parse(savedAt)) ? savedAt : null;
  const omitidas = omissions.texts();
  const coincide =
    !faltan.length && !sobran.length && !tipo.length && !filas && !omitidas.length && !descartadas && !bloqueado;
  return {
    calculadas,
    roles,
    dinero,
    conocidas,
    tipoReporte,
    filtros,
    piezas,
    diferencias: { faltan, sobran, tipo, filas },
    omitidas,
    descartadas,
    coincide,
    guardado,
    bloqueado,
  };
}

/** Lee el texto del archivo contra el Excel cargado: un error en español o el plan. */
export function readBoardFile(text: string, target: BoardFileTarget): BoardFileRead {
  const parsed = parseBoardFile(text);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, plan: planBoard(parsed.file, target) };
}

/** «Guardado el 3 de diciembre de 2026.» (o null si el archivo no lo dice). */
export function savedOnText(plan: BoardPlan): string | null {
  if (!plan.guardado) {
    return null;
  }
  const date = new Date(plan.guardado);
  return `Guardado el ${date.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}.`;
}

/** Las líneas del resumen del diálogo. */
export function planSummary(plan: BoardPlan): string[] {
  if (plan.coincide) {
    return [BOARD_MATCHES];
  }
  const lines: string[] = [];
  const names = (list: string[]) => list.map((n) => `«${n}»`).join(', ');
  const d = plan.diferencias;
  if (d.faltan.length) {
    lines.push(`${d.faltan.length === 1 ? 'Falta en este Excel la columna' : 'Faltan en este Excel las columnas'} ${names(d.faltan)}.`);
  }
  if (d.sobran.length) {
    lines.push(
      `${d.sobran.length === 1 ? 'Este Excel trae una columna nueva' : 'Este Excel trae columnas nuevas'}: ${names(d.sobran)}. Quedan con el uso que sugiere la aplicación.`,
    );
  }
  for (const t of d.tipo) {
    lines.push(
      `La columna «${t.name}» cambió de tipo: antes era ${t.antes} y ahora es ${t.ahora}. Queda con el uso que sugiere la aplicación.`,
    );
  }
  if (d.filas) {
    lines.push(
      `Las cifras pueden ser distintas: el tablero se guardó con ${d.filas.guardado.toLocaleString('es-CO')} filas y este archivo tiene ${d.filas.actual.toLocaleString('es-CO')}.`,
    );
  }
  lines.push(...plan.omitidas);
  if (plan.descartadas) {
    lines.push(
      plan.descartadas === 1
        ? 'Se descartó 1 pieza dañada o que pasaba del máximo de 12.'
        : `Se descartaron ${plan.descartadas} piezas dañadas o que pasaban del máximo de 12.`,
    );
  }
  return lines;
}
