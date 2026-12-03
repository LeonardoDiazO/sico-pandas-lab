import { ComputedColumnDef, ExcelProfileColumn } from '../../models/api.models';
import {
  BOARD_FILE_ERRORS,
  BOARD_MATCHES,
  BoardFileState,
  buildBoardFile,
  NO_COLUMNS_LEFT,
  NO_PIECES_LEFT,
  pieceColumns,
  planBoard,
  planSummary,
  readBoardFile,
  savedOnText,
} from './board-file';
import { BoardPiece, PieceSelection } from './board.models';

type T = ExcelProfileColumn['type'];
const cols = (list: [string, T][]): ExcelProfileColumn[] => list.map(([name, type]) => ({ name, type }));

// Los perfiles reales de los dos archivos de prueba (excel_profiler.py).
const CXC = cols([
  ['Zn', 'categorica'], ['Zona', 'categorica'], ['Subz', 'categorica'], ['Subzona', 'categorica'],
  ['Codigo', 'categorica'], ['Suc', 'categorica'], ['Razon Social', 'categorica'], ['Representante legal', 'categorica'],
  ['Tp', 'categorica'], ['Documento', 'categorica'], ['Linea', 'categorica'], ['Fecha', 'fecha'], ['F.Vencto', 'fecha'],
  ['Dias', 'numerica'], ['Corriente', 'numerica'], ['1 - 30', 'numerica'], ['31 - 60', 'numerica'], ['61 - 90', 'numerica'],
  ['Más de 90', 'numerica'], ['Saldo', 'numerica'], ['Valor', 'numerica'], ['Detalle', 'categorica'],
  ['Direccion', 'categorica'], ['Vd', 'categorica'], ['Nombre vendedor', 'categorica'],
]);
const PROVEEDOR = cols([
  ['proveedor Codigo', 'categorica'], ['Proveedor Descripcion', 'categorica'], ['Vdor', 'categorica'],
  ['Vendedor Descripcion', 'categorica'], ['Articulo', 'categorica'], ['Articulo Descripcion', 'categorica'],
  ['Cantidad Venta', 'numerica'], ['Cantidad Devolucion', 'numerica'], ['Cantidad Total', 'numerica'],
  ['Valor Gravado', 'numerica'], ['Valor Excluido', 'numerica'], ['Valor Descuento', 'numerica'],
  ['Venta I.V.A.', 'numerica'], ['Venta Neta', 'numerica'], ['Valor Devolucion', 'numerica'],
  ['Descuento Devolucion', 'numerica'], ['Devolucion I.V.A.', 'categorica'], ['Devolucion Neta', 'categorica'], ['N E T O', 'numerica'],
]);

function sel(rows: string, valueColumn: string | null, extra: Partial<PieceSelection> = {}): PieceSelection {
  return {
    rows,
    columnsBy: null,
    valueColumn,
    agg: 'sum',
    showPercent: true,
    topN: 20,
    dateColumns: ['Fecha', 'F.Vencto'],
    chart: 'pareto',
    scatterX: null,
    ...extra,
  };
}

const CXC_PIECES: BoardPiece[] = [
  { id: 'a', kind: 'chart', title: 'Saldo por Zona', x: 0, y: 0, w: 6, h: 5, selection: sel('Zona', 'Saldo'), comment: { what: 'Subió la cartera' } },
  { id: 'b', kind: 'table', title: 'Saldo por Subzona', x: 6, y: 0, w: 6, h: 5, selection: sel('Subzona', 'Saldo', { format: { kind: 'bars' } }) },
  { id: 'c', kind: 'kpi', title: 'Total Saldo', x: 0, y: 5, w: 3, h: 2, selection: sel('Zona', 'Saldo', { group: null }) },
  { id: 'd', kind: 'note', title: 'Nota', text: 'Revisar con cartera', x: 3, y: 5, w: 4, h: 2 },
  {
    id: 'e', kind: 'chart', title: 'Vencido por vendedor', x: 0, y: 7, w: 6, h: 5,
    selection: sel('Nombre vendedor', null, { values: ['1 - 30', 'Más de 90'], chart: 'agrupadas' }),
  },
];

function cxcState(extra: Partial<BoardFileState> = {}): BoardFileState {
  return {
    profile: { rows: 519, columns: CXC },
    roles: [
      { name: 'Zona', role: 'dimension' },
      { name: 'Subzona', role: 'dimension' },
      { name: 'Saldo', role: 'metrica', agg: 'sum' },
      { name: 'Dias', role: 'metrica', agg: 'mean' },
    ],
    money: ['Saldo', '1 - 30', 'Más de 90'],
    reportType: 'cartera',
    computed: [],
    filters: [{ column: 'Zona', values: ['COSTA NORTE'] }, { column: 'Subzona', values: ['X'] }],
    pieces: CXC_PIECES,
    now: new Date('2026-12-03T10:00:00Z'),
    ...extra,
  };
}

const text = (state: BoardFileState) => JSON.stringify(buildBoardFile(state));

function planOf(state: BoardFileState, columns: ExcelProfileColumn[], rows = 519) {
  const read = readBoardFile(text(state), { rows, columns });
  if (!read.ok) {
    throw new Error(read.error);
  }
  return read.plan;
}

describe('board file (13-8)', () => {
  it('builds a versioned file without rows of the Excel', () => {
    const file = buildBoardFile(cxcState());
    expect(file.formato).toBe('sico-pandas-lab-tablero');
    expect(file.version).toBe(1);
    expect(file.guardado).toBe('2026-12-03T10:00:00.000Z');
    expect(file.archivo).toEqual({ filas: 519, columnas: CXC.map((c) => ({ name: c.name, type: c.type })) });
    expect(file.tipoReporte).toBe('cartera');
    expect(file.roles).toContain({ name: 'Dias', role: 'metrica', agg: 'mean' });
    expect(JSON.stringify(file)).not.toContain('sampleValues');
  });

  it('mismo archivo: round trip build → JSON → read gives the same board', () => {
    const plan = planOf(cxcState(), CXC);
    expect(plan.coincide).toBeTrue();
    expect(planSummary(plan)).toEqual([BOARD_MATCHES]);
    expect(plan.bloqueado).toBeNull();
    expect(plan.piezas).toEqual(CXC_PIECES);
    expect(plan.filtros).toEqual(cxcState().filters);
    expect(plan.roles).toEqual(cxcState().roles as never);
    expect(plan.dinero).toEqual(['Saldo', '1 - 30', 'Más de 90']);
    expect(plan.tipoReporte).toBe('cartera');
    expect(plan.descartadas).toBe(0);
  });

  it('otro reporte: no column matches, «Abrir» is blocked', () => {
    const plan = planOf(cxcState(), PROVEEDOR, 607);
    expect(plan.bloqueado).toBe(NO_COLUMNS_LEFT);
    expect(plan.coincide).toBeFalse();
    expect(plan.diferencias.faltan.length).toBe(CXC.length);
    // The opposite way too: a board of the other report over the cartera file.
    const other = cxcState({
      profile: { rows: 607, columns: PROVEEDOR },
      roles: [],
      filters: [],
      money: ['N E T O'],
      reportType: 'ninguno',
      pieces: [{ id: 'x', kind: 'chart', title: 'Neto', x: 0, y: 0, w: 6, h: 5, selection: sel('Vendedor Descripcion', 'N E T O', { dateColumns: [] }) }],
    });
    expect(planOf(other, CXC).bloqueado).toBe(NO_COLUMNS_LEFT);
  });

  it('falta una columna: its piece and filter are left out and named', () => {
    const plan = planOf(cxcState(), CXC.filter((c) => c.name !== 'Subzona'));
    expect(plan.bloqueado).toBeNull();
    expect(plan.piezas.map((p) => p.title)).toEqual(['Saldo por Zona', 'Total Saldo', 'Nota', 'Vencido por vendedor']);
    expect(plan.filtros.map((f) => f.column)).toEqual(['Zona']);
    expect(plan.diferencias.faltan).toEqual(['Subzona']);
    expect(plan.omitidas).toEqual(['Sin la columna «Subzona»: se omiten la pieza «Saldo por Subzona» y el filtro «Subzona».']);
    expect(plan.roles.some((r) => r.name === 'Subzona')).toBeFalse();
  });

  it('a missing date column is only trimmed from the pieces', () => {
    const plan = planOf(cxcState(), CXC.filter((c) => c.name !== 'F.Vencto'));
    expect(plan.piezas.length).toBe(5);
    expect(plan.piezas[0].selection?.dateColumns).toEqual(['Fecha']);
  });

  it('columnas extra / otras filas: opens everything and warns about the rows', () => {
    const plan = planOf(cxcState(), [...CXC, { name: 'Columna nueva', type: 'numerica' }], 530);
    expect(plan.piezas.length).toBe(5);
    expect(plan.diferencias.sobran).toEqual(['Columna nueva']);
    expect(plan.conocidas).not.toContain('Columna nueva');
    const lines = planSummary(plan);
    expect(lines).toContain('Las cifras pueden ser distintas: el tablero se guardó con 519 filas y este archivo tiene 530.');
    expect(lines.some((l) => l.includes('«Columna nueva»'))).toBeTrue();
  });

  it('a column that changed type is only reported', () => {
    const plan = planOf(cxcState(), CXC.map((c) => (c.name === 'Dias' ? { ...c, type: 'categorica' as T } : c)));
    expect(plan.diferencias.tipo).toEqual([{ name: 'Dias', antes: 'número', ahora: 'texto' }]);
    expect(plan.piezas.length).toBe(5);
    // Its saved role was for the old type: it goes back to the suggestion.
    expect(plan.roles.some((r) => r.name === 'Dias')).toBeFalse();
    expect(plan.roles.some((r) => r.name === 'Saldo')).toBeTrue();
    expect(planSummary(plan)).toContain(
      'La columna «Dias» cambió de tipo: antes era número y ahora es texto. Queda con el uso que sugiere la aplicación.',
    );
  });

  it('a column of the other report that changed type keeps the rest (proveedores)', () => {
    const state = cxcState({
      profile: { rows: 607, columns: PROVEEDOR },
      roles: [{ name: 'Vendedor Descripcion', role: 'dimension' }, { name: 'Devolucion Neta', role: 'dimension' }],
      filters: [],
      money: ['N E T O'],
      reportType: 'ninguno',
      pieces: [{ id: 'x', kind: 'chart', title: 'Neto', x: 0, y: 0, w: 6, h: 5, selection: sel('Vendedor Descripcion', 'N E T O', { dateColumns: [] }) }],
    });
    const changed = PROVEEDOR.map((c) => (c.name === 'Devolucion Neta' ? { ...c, type: 'numerica' as T } : c));
    const plan = planOf(state, changed, 607);
    expect(plan.roles.map((r) => r.name)).toEqual(['Vendedor Descripcion']);
    expect(plan.bloqueado).toBeNull();
  });

  it('shows when the board was saved', () => {
    const plan = planOf(cxcState(), CXC);
    expect(plan.guardado).toBe('2026-12-03T10:00:00.000Z');
    expect(savedOnText(plan)).toBe(`Guardado el ${new Date('2026-12-03T10:00:00Z').toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}.`);
    const file = buildBoardFile(cxcState()) as unknown as Record<string, unknown>;
    file['guardado'] = 'ayer';
    const read = readBoardFile(JSON.stringify(file), { rows: 519, columns: CXC });
    expect(read.ok && savedOnText(read.plan)).toBeNull();
  });

  it('a file with only damaged pieces says so (not a column problem)', () => {
    const file = buildBoardFile(cxcState()) as unknown as Record<string, unknown>;
    file['piezas'] = [{ id: 'x', kind: 'chart', title: 'Mala', x: 0, y: 0, w: 6, h: 5, selection: { rows: 'Zona', agg: 'eval' } }];
    const read = readBoardFile(JSON.stringify(file), { rows: 519, columns: CXC });
    expect(read.ok && read.plan.bloqueado).toBe(NO_PIECES_LEFT);
    // A board with only notes opens (nothing of it needs columns).
    file['piezas'] = [CXC_PIECES[3]];
    const notes = readBoardFile(JSON.stringify(file), { rows: 519, columns: PROVEEDOR });
    expect(notes.ok && notes.plan.bloqueado).toBeNull();
  });

  describe('columna calculada', () => {
    const neto: ComputedColumnDef = { name: 'Vencido', op: 'subtract', a: 'Saldo', b: 'Corriente', role: 'metrica', money: true };
    const pct: ComputedColumnDef = { name: '% vencido', op: 'percent', a: 'Vencido', b: 'Saldo', role: 'metrica', money: false };
    const withComputed = () =>
      cxcState({
        computed: [neto, pct],
        pieces: [
          ...CXC_PIECES,
          { id: 'f', kind: 'chart', title: '% vencido por Zona', x: 6, y: 7, w: 6, h: 5, selection: sel('Zona', '% vencido') },
        ],
        filters: [{ column: 'Vencido', min: 1 }],
      });

    it('is created again before the pieces and the piece that uses it opens', () => {
      const plan = planOf(withComputed(), CXC);
      expect(plan.calculadas).toEqual([neto, pct]);
      expect(plan.piezas.map((p) => p.title)).toContain('% vencido por Zona');
      expect(plan.filtros).toEqual([{ column: 'Vencido', min: 1 }]);
    });

    it('when its source is missing, it goes with everything that depends on it', () => {
      const plan = planOf(withComputed(), CXC.filter((c) => c.name !== 'Corriente'));
      expect(plan.calculadas).toEqual([]);
      expect(plan.piezas.map((p) => p.title)).not.toContain('% vencido por Zona');
      expect(plan.filtros).toEqual([]);
      expect(plan.omitidas).toEqual([
        'Sin la columna «Corriente»: se omiten la pieza «% vencido por Zona», el filtro «Vencido» y las columnas calculadas «Vencido», «% vencido».',
      ]);
    });

    it('when the server could not create it, it is left out with its dependents', () => {
      const read = readBoardFile(text(withComputed()), { rows: 519, columns: CXC });
      expect(read.ok).toBeTrue();
      const file = JSON.parse(text(withComputed()));
      // planBoard with failedComputed (what the screen does after the route).
      const plan = planBoard(file, { rows: 519, columns: CXC }, ['Vencido']);
      expect(plan.calculadas).toEqual([]);
      expect(plan.omitidas[0]).toContain('La columna calculada «Vencido» no se pudo crear con este Excel');
    });

    it('never overwrites a column of the Excel with the same name', () => {
      const plan = planOf(withComputed(), [...CXC, { name: 'Vencido', type: 'numerica' }]);
      expect(plan.calculadas).toEqual([]);
      expect(plan.piezas.map((p) => p.title)).not.toContain('% vencido por Zona');
      expect(plan.omitidas[0]).toContain('el Excel ya tiene una columna con ese nombre');
    });
  });

  it('nombres raros: match by exact name', () => {
    const odd = cols([
      ["Cliente 'A' \"B\"", 'categorica'],
      ['{valor}\nneto', 'numerica'],
      ['Año fiscal ñ', 'categorica'],
    ]);
    const state = cxcState({
      profile: { rows: 3, columns: odd },
      roles: [{ name: '{valor}\nneto', role: 'metrica', agg: 'sum' }],
      money: ['{valor}\nneto'],
      filters: [{ column: 'Año fiscal ñ', values: ['2026'] }],
      pieces: [{ id: 'o', kind: 'table', title: 'Raro', x: 0, y: 0, w: 6, h: 5, selection: sel("Cliente 'A' \"B\"", '{valor}\nneto', { dateColumns: [] }) }],
    });
    const plan = planOf(state, odd, 3);
    expect(plan.coincide).toBeTrue();
    expect(plan.piezas[0].selection?.valueColumn).toBe('{valor}\nneto');
    // Same name with other spacing or case is another column.
    const renamed = planOf(state, odd.map((c) => (c.name === '{valor}\nneto' ? { ...c, name: '{Valor} neto' } : c)), 3);
    expect(renamed.bloqueado).toBe(NO_COLUMNS_LEFT);
  });

  it('archivo dañado: nothing opens', () => {
    const target = { rows: 519, columns: CXC };
    expect(readBoardFile('{no es json', target)).toEqual({ ok: false, error: BOARD_FILE_ERRORS.notBoard });
    expect(readBoardFile('{"version":1}', target)).toEqual({ ok: false, error: BOARD_FILE_ERRORS.notBoard });
    expect(readBoardFile('PK\u0003\u0004 binario de un xlsx', target)).toEqual({ ok: false, error: BOARD_FILE_ERRORS.notBoard });
    expect(readBoardFile('[1,2]', target)).toEqual({ ok: false, error: BOARD_FILE_ERRORS.notBoard });
    const big = JSON.stringify({ formato: 'sico-pandas-lab-tablero', version: 1, relleno: 'x'.repeat(1024 * 1024) });
    expect(readBoardFile(big, target)).toEqual({ ok: false, error: BOARD_FILE_ERRORS.tooBig });
  });

  it('versión nueva: nothing opens', () => {
    const file = { ...buildBoardFile(cxcState()), version: 2 };
    expect(readBoardFile(JSON.stringify(file), { rows: 519, columns: CXC })).toEqual({ ok: false, error: BOARD_FILE_ERRORS.newer });
  });

  it('piezas dañadas: the first 12 valid ones, texts cut, and how many were dropped', () => {
    const file = buildBoardFile(cxcState()) as unknown as Record<string, unknown>;
    const note = (i: number) => ({ id: `n${i}`, kind: 'note', title: `Nota ${i}`, text: 'x'.repeat(10000), x: 0, y: i * 2, w: 4, h: 2 });
    const evil = { ...CXC_PIECES[0], selection: { ...CXC_PIECES[0].selection, agg: 'eval' } };
    file['piezas'] = [evil, ...Array.from({ length: 13 }, (_, i) => note(i)), { ...CXC_PIECES[0], title: 'T'.repeat(500), x: -4, w: 40 }];
    const read = readBoardFile(JSON.stringify(file), { rows: 519, columns: CXC });
    if (!read.ok) {
      throw new Error(read.error);
    }
    const plan = read.plan;
    expect(plan.piezas.length).toBe(12);
    expect(plan.piezas[0].text!.length).toBe(4000);
    expect(plan.descartadas).toBe(3);
    expect(planSummary(plan)).toContain('Se descartaron 3 piezas dañadas o que pasaban del máximo de 12.');
    // A long title is cut to 200 and the piece stays inside the canvas.
    file['piezas'] = [{ ...CXC_PIECES[0], title: 'T'.repeat(500), x: -4, w: 40 }];
    const one = readBoardFile(JSON.stringify(file), { rows: 519, columns: CXC });
    expect(one.ok && one.plan.piezas[0].title.length).toBe(200);
    expect(one.ok && [one.plan.piezas[0].x, one.plan.piezas[0].w]).toEqual([0, 12]);
  });

  it('a file without calculadas, tipoReporte or format still opens', () => {
    const file = buildBoardFile(cxcState({ reportType: 'ninguno' })) as unknown as Record<string, unknown>;
    delete file['calculadas'];
    delete file['tipoReporte'];
    const read = readBoardFile(JSON.stringify(file), { rows: 519, columns: CXC });
    expect(read.ok).toBeTrue();
    if (read.ok) {
      expect(read.plan.calculadas).toEqual([]);
      expect(read.plan.tipoReporte).toBeNull();
      expect(read.plan.piezas[0].selection?.format).toBeUndefined();
    }
  });

  it('pieceColumns names every column a piece uses (not the date list)', () => {
    expect(pieceColumns(CXC_PIECES[4])).toEqual(['Nombre vendedor', '1 - 30', 'Más de 90']);
    expect(pieceColumns(CXC_PIECES[3])).toEqual([]);
    const compare: BoardPiece = {
      id: 'k', kind: 'compare', title: 'Comparar', x: 0, y: 0, w: 8, h: 6,
      selection: sel('Zona', 'Saldo', {
        compare: { mode: 'dates', dimension: 'Zona', valueColumn: 'Saldo', agg: 'sum', labels: ['a', 'b'], swap: false, dateColumn: 'Fecha', periods: null },
      }),
    };
    expect(pieceColumns(compare)).toEqual(['Zona', 'Saldo', 'Fecha']);
  });
});
