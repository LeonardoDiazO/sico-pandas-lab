import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ChangeDetectorRef, ElementRef, NgZone, SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { SessionService } from '../../core/session.service';
import { ExcelProfileColumn, ManualFilter } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { setMoneyColumns } from '../money-format';
import { BoardStoreService } from './board-store.service';
import { BoardPin, cutCommentText, exportPiece, firstFreeSlot, isBoardPiece, MAX_BOARD_PIECES, PieceSelection, readingOrder } from './board.models';
import { SharedModule } from '../shared-module';
import { boardFileLibs, CELL_HEIGHT, DashboardBoardComponent, fitTablesForCapture } from './dashboard-board.component';

const COLUMNS: ExcelProfileColumn[] = [
  { name: 'Vendedor', type: 'categorica' },
  { name: 'Zona', type: 'categorica' },
  { name: 'Saldo', type: 'numerica' },
];
const PROFILE = { variable: 'df', columns: COLUMNS, rows: 10 };

const SUMMARY: PieceSelection = {
  rows: 'Vendedor',
  columnsBy: null,
  valueColumn: 'Saldo',
  agg: 'sum',
  showPercent: true,
  topN: 20,
  dateColumns: [],
  chart: 'pareto',
  scatterX: null,
};

function ok(data: object) {
  return {
    success: true,
    status: 200,
    message: 'ok',
    data: { stdout: '', result_html: '<table></table>', result_text: null, chart_svg: null, error: null, explanation: null, ...data },
  };
}

const SUMMARY_RECORDS = [
  { Vendedor: 'Ana', Saldo: '$ 300', '% del total': 75, '% acumulado': 75, '80/20': '✓' },
  { Vendedor: 'Luis', Saldo: '$ 100', '% del total': 25, '% acumulado': 100, '80/20': '' },
];

function clearStorage(): void {
  try {
    localStorage.removeItem('sico-pandas-lab-board');
  } catch {
    // blocked
  }
}

describe('board models', () => {
  it('places a new piece in the first free spot and reads the canvas top to bottom, left to right', () => {
    const pieces = [
      { id: 'a', kind: 'chart' as const, title: 'A', x: 0, y: 0, w: 6, h: 5 },
      { id: 'b', kind: 'kpi' as const, title: 'B', x: 6, y: 0, w: 3, h: 2 },
    ];
    expect(firstFreeSlot(pieces, 3, 2)).toEqual({ x: 9, y: 0 });
    expect(firstFreeSlot(pieces, 6, 5)).toEqual({ x: 6, y: 2 });
    const order = readingOrder([{ ...pieces[0], y: 4 }, pieces[1], { ...pieces[1], id: 'c', x: 0, y: 0 }]);
    expect(order.map((p) => p.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('board models: several values', () => {
  const AGING: PieceSelection = {
    ...SUMMARY,
    valueColumn: 'Corriente',
    showPercent: false,
    chart: 'agrupadas',
    values: ['Corriente', '1 - 30', 'Más de 90'],
  };

  it('a piece with several values exports them and survives a reload; a damaged list is dropped', () => {
    const piece = { id: 'a', kind: 'table' as const, title: 'Edades', x: 0, y: 0, w: 6, h: 5, selection: AGING };
    expect(exportPiece(piece).values).toEqual(['Corriente', '1 - 30', 'Más de 90']);
    expect(isBoardPiece(JSON.parse(JSON.stringify(piece)))).toBeTrue();
    expect(isBoardPiece({ ...piece, selection: { ...AGING, values: [1, 2] } })).toBeFalse();
    // Older saved pieces have no `values`.
    expect(isBoardPiece({ ...piece, selection: SUMMARY })).toBeTrue();
  });
});

describe('board models: «Resaltar» (13-3)', () => {
  const piece = { id: 'a', kind: 'table' as const, title: 'T', x: 0, y: 0, w: 6, h: 5, selection: SUMMARY };

  it('a table piece exports its complete format; other pieces and incomplete ones send null', () => {
    const traffic = { kind: 'traffic' as const, low: 10, high: 1, highIsRed: true };
    expect(exportPiece({ ...piece, selection: { ...SUMMARY, format: traffic } }).format).toEqual({
      kind: 'traffic', low: 1, high: 10, highIsRed: true,
    });
    expect(exportPiece({ ...piece, kind: 'chart', selection: { ...SUMMARY, format: { kind: 'bars' } } }).format).toBeNull();
    expect(exportPiece({ ...piece, selection: { ...SUMMARY, format: { kind: 'traffic', low: 1, high: null } } }).format).toBeNull();
    // A damaged format never makes the piece itself invalid.
    expect(isBoardPiece({ ...piece, selection: { ...SUMMARY, format: { kind: 'glitter' } } })).toBeTrue();
  });
});

describe('board models: «Comparar cortes» (13-4)', () => {
  const COMPARE: PieceSelection = {
    ...SUMMARY,
    rows: 'Zona',
    showPercent: false,
    topN: null,
    chart: 'ranking',
    compare: {
      mode: 'file', dimension: 'Zona', valueColumn: 'Saldo', agg: 'sum', labels: ['Oct', 'Nov'],
      swap: false, dateColumn: null, periods: null,
    },
  };
  const piece = { id: 'c', kind: 'compare' as const, title: 'Cortes', x: 0, y: 0, w: 8, h: 6, selection: COMPARE };

  it('a compare piece exports its comparison and survives a reload; a damaged one is dropped', () => {
    expect(exportPiece(piece)).toEqual({ kind: 'compare', title: 'Cortes', compare: COMPARE.compare!, dateColumns: [] });
    expect(isBoardPiece(JSON.parse(JSON.stringify(piece)))).toBeTrue();
    expect(isBoardPiece({ ...piece, selection: { ...COMPARE, compare: { ...COMPARE.compare, agg: 'mean' } } })).toBeFalse();
    expect(isBoardPiece({ ...piece, selection: { ...COMPARE, compare: null } })).toBeFalse();
  });
});

describe('board models: comentario (13-7)', () => {
  it('an analysis piece exports its comment (only fields with text); a note never does', () => {
    const piece = { id: 'a', kind: 'chart' as const, title: 'T', x: 0, y: 0, w: 6, h: 5, selection: SUMMARY };
    expect(exportPiece(piece).comment).toBeUndefined();
    expect(exportPiece({ ...piece, comment: { what: 'Subió', why: '' } }).comment).toEqual({ what: 'Subió' });
    const note = { id: 'n', kind: 'note' as const, title: 'Nota', x: 0, y: 0, w: 4, h: 2, text: 'x', comment: { what: 'y' } };
    expect(exportPiece(note).comment).toBeUndefined();
  });

  it('a «Comparar cortes» piece exports its comment too', () => {
    const compare = {
      id: 'c', kind: 'compare' as const, title: 'Cortes', x: 0, y: 0, w: 6, h: 5,
      selection: { ...SUMMARY, compare: { mode: 'file', dimension: 'Zona', valueColumn: 'Saldo', agg: 'sum', labels: ['Oct', 'Nov'] } },
      comment: { why: 'Pagó el cliente' },
    } as unknown as Parameters<typeof exportPiece>[0];
    const out = exportPiece(compare);
    expect(out.kind).toBe('compare');
    expect(out.comment).toEqual({ why: 'Pagó el cliente' });
  });

  it('exports without spaces on the edges and never cuts an emoji in half', () => {
    const piece = { id: 'a', kind: 'chart' as const, title: 'T', x: 0, y: 0, w: 6, h: 5, selection: SUMMARY };
    const smile = String.fromCodePoint(0x1f600);
    const long = 'a'.repeat(499) + smile + smile;
    const out = exportPiece({ ...piece, comment: { what: '  Subió  ', why: long, next: 'x\uD83D' } }).comment!;
    expect(out.what).toBe('Subió');
    expect(out.why).toBe('a'.repeat(499) + smile);
    expect(out.next).toBe('x');
    expect(cutCommentText('hola ')).toBe('hola '); // while typing, the space stays
  });
});

describe('BoardStoreService', () => {
  beforeEach(clearStorage);
  afterEach(clearStorage);

  const pin: BoardPin = { kind: 'chart', title: 'Suma de Saldo por Vendedor', selection: SUMMARY };

  it('keeps at most 12 pieces and saves them for this file', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    for (let i = 0; i < MAX_BOARD_PIECES + 2; i++) {
      store.add(pin);
    }
    expect(store.count).toBe(MAX_BOARD_PIECES);
    expect(store.full).toBeTrue();
    expect(store.addNote()).toBeNull();
    expect(store.saved()?.pieces.length).toBe(MAX_BOARD_PIECES);
    // No two pieces overlap
    const cells = new Set<string>();
    for (const p of store.pieces) {
      for (let x = p.x; x < p.x + p.w; x++) {
        for (let y = p.y; y < p.y + p.h; y++) {
          expect(cells.has(`${x},${y}`)).toBeFalse();
          cells.add(`${x},${y}`);
        }
      }
    }
  });

  it('the same file keeps its board; another file starts empty', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    store.add(pin);
    const again = new BoardStoreService(new SessionService());
    again.start(PROFILE, true);
    expect(again.count).toBe(1);
    again.start({ ...PROFILE, rows: 99 }, true);
    expect(again.count).toBe(0);
  });

  it('"Subir/Bajar" swaps a piece with its neighbour in reading order', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    const a = store.add(pin)!;
    const b = store.add({ ...pin, title: 'B' })!;
    store.move(b.id, -1);
    expect(readingOrder(store.pieces).map((p) => p.id)).toEqual([b.id, a.id]);
  });

  it('an old or damaged saved board is dropped instead of breaking step 4', () => {
    const store = new BoardStoreService(new SessionService());
    localStorage.setItem('sico-pandas-lab-board', JSON.stringify({ fileKey: 'x', profile: { variable: 'df' }, pieces: [] }));
    expect(store.saved()).toBeNull();
    expect(localStorage.getItem('sico-pandas-lab-board')).toBeNull();
    localStorage.setItem(
      'sico-pandas-lab-board',
      JSON.stringify({ fileKey: 'x', profile: PROFILE, pieces: [{ id: 'a', kind: 'chart', title: 'A', x: 0, y: 0, w: 6, h: 5, selection: { rows: 'Vendedor' } }] }),
    );
    expect(store.saved()).toBeNull();
    localStorage.setItem('sico-pandas-lab-board', '{not json');
    expect(store.saved()).toBeNull();
  });

  it('a saved piece with an old or damaged «Resaltar» loads without it; a valid one is kept', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'T', selection: SUMMARY });
    store.add({ kind: 'table', title: 'U', selection: SUMMARY });
    const [a, b] = store.pieces;
    store.update(a.id, { format: { kind: 'scale' } });
    const raw = JSON.parse(localStorage.getItem('sico-pandas-lab-board')!);
    expect(raw.pieces[0].selection.format).toEqual({ kind: 'scale' });
    raw.pieces[1].selection.format = { kind: 'traffic', low: 'mucho', high: 2 };
    localStorage.setItem('sico-pandas-lab-board', JSON.stringify(raw));
    const saved = new BoardStoreService(new SessionService()).saved()!;
    expect(saved.pieces.length).toBe(2);
    expect(saved.pieces[0].selection!.format).toEqual({ kind: 'scale' });
    expect(saved.pieces[1].selection!.format).toBeNull();
    expect(saved.pieces[1].id).toBe(b.id);
  });

  it('«Tablero listo» (13-7): addMany adds every pin or none, never replacing a piece', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    store.add(pin);
    const added = store.addMany([pin, { ...pin, kind: 'kpi', title: 'Total' }]);
    expect(added?.length).toBe(2);
    expect(store.count).toBe(3);
    expect(store.pieces[0].title).toBe('Suma de Saldo por Vendedor');
    for (let i = 0; i < 7; i++) {
      store.add(pin);
    }
    expect(store.free).toBe(2);
    expect(store.addMany([pin, pin, pin])).toBeNull();
    expect(store.count).toBe(10);
    expect(store.addMany([])).toBeNull();
  });

  it('a comment (13-7) keeps only its fields with text, cut to 500; a damaged one is dropped on reload, the piece stays', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    const a = store.add(pin)!;
    const b = store.add({ ...pin, title: 'B' })!;
    const note = store.addNote()!;
    store.update(a.id, { comment: { what: 'x'.repeat(600), why: '   ', next: 'Cobrar' } });
    expect(store.pieces[0].comment).toEqual({ what: 'x'.repeat(500), next: 'Cobrar' });
    store.update(note.id, { comment: { what: 'No' } });
    expect(store.pieces[2].comment).toBeUndefined();
    store.update(a.id, { comment: { what: '', next: '' } });
    expect(store.pieces[0].comment).toBeUndefined();
    store.update(a.id, { comment: { why: 'Porque sí' } });

    const raw = JSON.parse(localStorage.getItem('sico-pandas-lab-board')!);
    raw.pieces[1].comment = 'dañado';
    localStorage.setItem('sico-pandas-lab-board', JSON.stringify(raw));
    const saved = new BoardStoreService(new SessionService()).saved()!;
    expect(saved.pieces.length).toBe(3);
    expect(saved.pieces[0].comment).toEqual({ why: 'Porque sí' });
    expect(saved.pieces[1].id).toBe(b.id);
    expect(saved.pieces[1].comment).toBeUndefined();
    expect(isBoardPiece(raw.pieces[1])).toBeTrue();
  });

  it('another upload of a look-alike file is another board', () => {
    const store = new BoardStoreService(new SessionService());
    store.start({ ...PROFILE, uploadId: 'u1' }, false);
    store.add(pin);
    const again = new BoardStoreService(new SessionService());
    again.start({ ...PROFILE, uploadId: 'u2' }, true);
    expect(again.count).toBe(0);
  });

  it('works without localStorage', () => {
    spyOn(localStorage, 'setItem').and.throwError('blocked');
    spyOn(localStorage, 'getItem').and.throwError('blocked');
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, true);
    store.add(pin);
    expect(store.count).toBe(1);
    expect(store.saved()).toBeNull();
  });
});

describe('DashboardBoardComponent', () => {
  let http: HttpTestingController;
  let store: BoardStoreService;
  let c: DashboardBoardComponent;

  function setFilters(filters: ManualFilter[], blocked: string | null = null): void {
    const prev = c.filters;
    c.filters = filters;
    c.blockedReason = blocked;
    c.ngOnChanges({
      filters: new SimpleChange(prev, filters, false),
      blockedReason: new SimpleChange(null, blocked, false),
    });
  }

  beforeEach(() => {
    clearStorage();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    const cdr = { detectChanges: () => undefined } as unknown as ChangeDetectorRef;
    c = new DashboardBoardComponent(
      TestBed.inject(NotebookService),
      store,
      TestBed.inject(NgZone),
      cdr,
      new ElementRef(document.createElement('div')),
    );
    c.profile = PROFILE;
    c.visible = true;
    c.ngOnChanges({ profile: new SimpleChange(null, PROFILE, true), visible: new SimpleChange(false, true, true) });
  });

  afterEach(() => {
    http.verify();
    c.ngOnDestroy();
    setMoneyColumns(null);
    clearStorage();
  });

  it('a pinned chart is calculated with the current filters and drawn from its records', () => {
    c.filters = [{ column: 'Zona', values: ['Norte'] }];
    const piece = store.add({ kind: 'chart', title: 'Saldo', selection: SUMMARY })!;
    const req = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(req.request.body).toEqual(
      jasmine.objectContaining({ columns: ['Vendedor'], valueColumn: 'Saldo', topN: 20, filters: c.filters }),
    );
    req.flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    const st = c.state(piece.id);
    expect(st.loading).toBeFalse();
    expect(st.view).toBe('pareto');
    expect(st.records.length).toBe(2);
    expect(st.money).toBeTrue();
  });

  it('a compare piece is recalculated with the filters, never opens rows, and says when its second file is gone', () => {
    const selection: PieceSelection = {
      ...SUMMARY,
      rows: 'Zona',
      chart: 'ranking',
      compare: {
        mode: 'file', dimension: 'Zona', valueColumn: 'Saldo', agg: 'sum', labels: ['Oct', 'Nov'],
        swap: false, dateColumn: null, periods: null,
      },
    };
    c.filters = [{ column: 'Zona', values: ['Norte'] }];
    const piece = store.add({ kind: 'compare', title: 'Cortes', selection })!;
    const req = http.expectOne((r) => r.url.endsWith('/compare-cuts'));
    expect(req.request.body).toEqual(
      jasmine.objectContaining({ variable: 'df', filters: c.filters, compare: selection.compare }),
    );
    req.flush(ok({ result_records: [{ Zona: 'Norte' }, { Zona: 'Total general' }] }));
    expect(c.state(piece.id).empty).toBeFalse();
    expect(c.detailContext(piece)).toBeNull();
    setFilters([]);
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(
      { success: false, status: 409, message: 'Vuelve a subir el segundo archivo en Comparar cortes.', data: null },
      { status: 409, statusText: 'Conflict' },
    );
    expect(c.state(piece.id).error).toBe('Vuelve a subir el segundo archivo en Comparar cortes.');
  });

  it('"Ver las filas": a bar, a cell and a figure ask for their rows; never while capturing', () => {
    const asked: unknown[] = [];
    c.detailRequested.subscribe((r) => asked.push(r));
    const chart = store.add({ kind: 'chart', title: 'Saldo', selection: SUMMARY })!;
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    const total = store.add({ kind: 'kpi', title: 'Total', selection: { ...SUMMARY, group: null } })!;
    http.expectOne((r) => r.url.endsWith('/pivot-table')).flush(
      ok({ valueColumn: 'Saldo', totalLabel: 'Total general', result_records: [{ Vendedor: 'Total general', 'Total general': 400 }] }),
    );
    c.onChartPick(chart, { label: 'Luis', series: null });
    c.onCellClick(chart, { row: { Vendedor: 'Ana' }, column: '% del total' });
    c.onKpiClick(total);
    expect(asked).toEqual([
      { title: 'Vendedor = Luis', groups: [{ column: 'Vendedor', group: 'Luis' }], valueColumn: 'Saldo' },
      { title: 'Vendedor = Ana', groups: [{ column: 'Vendedor', group: 'Ana' }], valueColumn: 'Saldo' },
      { title: 'Todas las filas filtradas', groups: [], valueColumn: 'Saldo' },
    ]);
    c.capturing = true;
    c.onChartPick(chart, { label: 'Ana', series: null });
    c.onKpiClick(total);
    expect(asked.length).toBe(3);
  });

  it('asks the server for at most two pieces at a time; the rest wait their turn (and count as pending)', () => {
    for (const t of ['A', 'B', 'C', 'D']) {
      store.add({ kind: 'chart', title: t, selection: SUMMARY });
    }
    const [a, b] = http.match(() => true);
    expect(http.match(() => true).length).toBe(0);
    expect(b).toBeDefined();
    expect(c.pendingCount).toBe(4);
    a.flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    const third = http.match(() => true);
    expect(third.length).toBe(1); // the third one started in the freed slot
    third[0].flush(
      { success: false, status: 500, message: 'La ejecución superó el límite de tiempo permitido.' },
      { status: 500, statusText: 'x' },
    );
    const fourth = http.match(() => true);
    expect(fourth.length).toBe(1);
    [b, fourth[0]].forEach((r) => r.flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS })));
    expect(c.pendingCount).toBe(0);
    expect(c.failedCount).toBe(1);
  });

  it('changing a filter recalculates every piece, cancelling the old requests; an error stays in its piece', () => {
    store.add({ kind: 'chart', title: 'Uno', selection: SUMMARY });
    store.add({ kind: 'table', title: 'Dos', selection: { ...SUMMARY, columnsBy: 'Zona', chart: 'agrupadas' } });
    const first = http.match(() => true);
    expect(first.length).toBe(2);

    setFilters([{ column: 'Zona', values: ['Sur'] }]);
    expect(first.every((r) => r.cancelled)).toBeTrue();
    const [a, b] = store.pieces;
    expect(c.state(a.id).loading).toBeTrue();
    expect(c.state(b.id).loading).toBeTrue();
    expect(c.state(a.id).result).toBeNull(); // never numbers of the old filters

    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    http
      .expectOne((r) => r.url.endsWith('/pivot-table'))
      .flush({ success: false, status: 400, message: 'La columna «Zona» no está en el archivo.' }, { status: 400, statusText: 'x' });
    expect(c.state(a.id).result).not.toBeNull();
    expect(c.state(b.id).error).toContain('Zona');
  });

  it('filters with no rows: every piece says so without asking, and comes back when relaxed', () => {
    const piece = store.add({ kind: 'table', title: 'T', selection: SUMMARY })!;
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    setFilters([{ column: 'Zona', values: [] }], 'Los filtros no dejan ninguna fila');
    http.expectNone(() => true);
    expect(c.state(piece.id).empty).toBeTrue();
    setFilters([]);
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    expect(c.state(piece.id).empty).toBeFalse();
  });

  it('a total figure reads the "Total general" of the cross table; a group figure its row', () => {
    const total = store.add({ kind: 'kpi', title: 'Saldo total', selection: { ...SUMMARY, group: null } })!;
    const group = store.add({ kind: 'kpi', title: 'Saldo de Luis', selection: { ...SUMMARY, group: 'Luis' } })!;
    const pivot = http.expectOne((r) => r.url.endsWith('/pivot-table'));
    expect(pivot.request.body).toEqual(jasmine.objectContaining({ columnsBy: null, showPercent: false }));
    pivot.flush(
      ok({
        valueColumn: 'Saldo',
        totalLabel: 'Total general',
        result_records: [
          { Vendedor: 'Ana', 'Total general': '$ 300' },
          { Vendedor: 'Total general', 'Total general': '$ 1.400' },
        ],
      }),
    );
    const summary = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(summary.request.body.topN).toBeNull(); // the group is never folded into "Otros"
    summary.flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    expect(c.state(total.id).kpi).toBe(1400);
    expect(c.state(group.id).kpi).toBe(100);
    expect(c.state(group.id).money).toBeTrue();
  });

  it('a lost server session asks to upload the file again', () => {
    const piece = store.add({ kind: 'table', title: 'T', selection: SUMMARY })!;
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(
      ok({ error: { type: 'NameError', message: "name 'df' is not defined", traceback: '' } }),
    );
    expect(c.state(piece.id).error).toContain('vuelve a subir el archivo');
  });

  it('nothing is requested while the board is hidden; stale pieces catch up when it shows', () => {
    c.visible = false;
    c.ngOnChanges({ visible: new SimpleChange(true, false, false) });
    store.add({ kind: 'table', title: 'T', selection: SUMMARY });
    http.expectNone(() => true);
    c.visible = true;
    c.ngOnChanges({ visible: new SimpleChange(false, true, false) });
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    expect(c.state(store.pieces[0].id).result).not.toBeNull();
  });

  it('"Es dinero" changes recalculate the pieces', () => {
    store.add({ kind: 'table', title: 'T', selection: SUMMARY });
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    setMoneyColumns(['Saldo']);
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    expect(c.state(store.pieces[0].id).result).not.toBeNull();
    expect(store.saved()?.money).toEqual(['Saldo']);
  });

  it('keyboard: arrows move the piece, Shift+arrows resize it, Delete asks before removing', () => {
    const note = store.addNote()!;
    const key = (k: string, shift = false) => {
      const el = document.createElement('article');
      const event = new KeyboardEvent('keydown', { key: k, shiftKey: shift });
      Object.defineProperty(event, 'target', { value: el });
      Object.defineProperty(event, 'currentTarget', { value: el });
      c.onPieceKey(event, store.pieces.find((p) => p.id === note.id)!);
    };
    c.narrow = false;
    key('ArrowRight');
    key('ArrowDown');
    expect(store.pieces[0]).toEqual(jasmine.objectContaining({ x: 1, y: 1 }));
    key('ArrowRight', true);
    expect(store.pieces[0].w).toBe(5);
    expect(c.announcement).toContain('Tamaño');
    key('Delete');
    expect(c.confirmRemove).toBe(note.id);
    expect(store.count).toBe(1); // not yet
    c.remove(store.pieces[0]);
    expect(store.count).toBe(0);
  });

  it('titles and notes are saved once typing stops; an emptied title goes back to the automatic name', () => {
    jasmine.clock().install();
    try {
      const piece = store.add({ kind: 'table', title: 'Suma de Saldo por Vendedor', selection: SUMMARY })!;
      http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
      const writes = spyOn(localStorage, 'setItem').and.callThrough();
      c.setTitle(piece, 'P');
      c.setTitle(piece, 'Pa');
      c.setTitle(piece, 'Para la junta');
      expect(writes).not.toHaveBeenCalled();
      jasmine.clock().tick(300);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(store.saved()?.pieces[0].title).toBe('Para la junta');

      const input = document.createElement('input');
      input.value = '  ';
      c.setTitle(store.pieces[0], '  ');
      c.commitTitle(store.pieces[0], input);
      expect(input.value).toBe('Suma de Saldo por Vendedor');
      expect(store.pieces[0].title).toBe('Suma de Saldo por Vendedor');

      const note = store.addNote()!;
      c.setText(note, 'Revisar cartera');
      c.ngOnDestroy(); // leaving flushes what was typed
      expect(store.saved()?.pieces[1].text).toBe('Revisar cartera');
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('«Comentar» (13-7): the three fields are saved once typing stops, like titles and notes', () => {
    jasmine.clock().install();
    try {
      const piece = store.add({ kind: 'table', title: 'Saldo', selection: SUMMARY })!;
      http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
      c.toggleComment(piece);
      expect(c.commentOpen).toBe(piece.id);
      c.setComment(piece, 'what', 'Subió la cartera');
      c.setComment(piece, 'next', 'Llamar');
      expect(c.commentText(piece, 'what')).toBe('Subió la cartera');
      expect(store.pieces[0].comment).toBeUndefined();
      jasmine.clock().tick(300);
      expect(store.saved()?.pieces[0].comment).toEqual({ what: 'Subió la cartera', next: 'Llamar' });
      expect(c.commented).toEqual([
        {
          id: piece.id,
          title: 'Saldo',
          lines: [
            { label: 'Qué pasó', text: 'Subió la cartera' },
            { label: 'Qué se hará', text: 'Llamar' },
          ],
        },
      ]);
      // Emptied: no comment left.
      c.setComment(store.pieces[0], 'what', '');
      c.setComment(store.pieces[0], 'next', ' ');
      c.toggleComment(store.pieces[0]);
      expect(c.commentOpen).toBeNull();
      expect(store.pieces[0].comment).toBeUndefined();
      expect(c.commented).toEqual([]);
      const note = store.addNote()!;
      c.toggleComment(note);
      expect(c.commentOpen).toBeNull();
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('several values (edades de cartera) go to /pivot-table and draw one series per value', () => {
    setMoneyColumns(['Saldo', 'Corriente', '1 - 30']);
    const selection: PieceSelection = {
      ...SUMMARY,
      valueColumn: 'Corriente',
      showPercent: false,
      chart: 'agrupadas',
      values: ['Corriente', '1 - 30'],
    };
    const piece = store.add({ kind: 'chart', title: 'Edades', selection })!;
    const req = http.expectOne((r) => r.url.endsWith('/pivot-table'));
    expect(req.request.body).toEqual(jasmine.objectContaining({ values: ['Corriente', '1 - 30'], columnsBy: null }));
    req.flush(
      ok({
        valueColumn: 'Corriente',
        totalLabel: 'Total general',
        result_records: [
          { Vendedor: 'Ana', Corriente: '$ 10', '1 - 30': '$ 5', 'Total general': '$ 15' },
          { Vendedor: 'Total general', Corriente: '$ 10', '1 - 30': '$ 5', 'Total general': '$ 15' },
        ],
      }),
    );
    const st = c.state(piece.id);
    expect(st.view).toBe('agrupadas');
    expect(st.series).toEqual(['Corriente', '1 - 30']);
    expect(st.records.length).toBe(1);
    expect(st.money).toBeTrue();
  });

  it('rows by month go to /pivot-table and the chart reads its "Total general"', () => {
    const piece = store.add({
      kind: 'chart',
      title: 'Por mes',
      selection: { ...SUMMARY, rows: 'Fecha', dateColumns: ['Fecha'], chart: 'tendencia' },
    })!;
    const req = http.expectOne((r) => r.url.endsWith('/pivot-table'));
    expect(req.request.body).toEqual(jasmine.objectContaining({ rows: ['Fecha'], dateColumns: ['Fecha'] }));
    req.flush(
      ok({
        valueColumn: 'Saldo',
        totalLabel: 'Total general',
        result_records: [
          { Fecha: '2026-01', 'Total general': '$ 10' },
          { Fecha: '2026-02', 'Total general': '$ 20' },
          { Fecha: 'Total general', 'Total general': '$ 30' },
        ],
      }),
    );
    const st = c.state(piece.id);
    expect(st.view).toBe('tendencia');
    expect(st.records.map((r) => r['Saldo'])).toEqual(['$ 10', '$ 20']);
  });

  it('a server-drawn chart says why when it cannot be drawn', () => {
    const noValue = store.add({
      kind: 'chart',
      title: 'Histograma',
      selection: { ...SUMMARY, valueColumn: null, agg: 'count', chart: 'histograma' },
    })!;
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Cantidad de filas', result_records: SUMMARY_RECORDS }));
    expect(c.state(noValue.id).error).toContain('columna de valor');

    const lost = store.add({ kind: 'chart', title: 'Histograma', selection: { ...SUMMARY, chart: 'histograma' } })!;
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: SUMMARY_RECORDS }));
    http.expectOne((r) => r.url.endsWith('/generate-chart')).flush(
      ok({ error: { type: 'NameError', message: "name 'df' is not defined", traceback: '' } }),
    );
    expect(c.state(lost.id).svg).toBeNull();
    expect(c.state(lost.id).error).toContain('vuelve a subir el archivo');
  });
});

describe('DashboardBoardComponent (rendered)', () => {
  beforeEach(() => {
    clearStorage();
    TestBed.configureTestingModule({
      imports: [SharedModule],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
  });

  afterEach(() => {
    TestBed.inject(HttpTestingController).match(() => true);
    clearStorage();
  });

  it('puts every piece on the canvas, and drops the editing controls when presenting', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.addNote();
    store.add({ kind: 'table', title: 'Saldo por vendedor', selection: SUMMARY });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const items = host.querySelectorAll<HTMLElement>('.grid-stack-item');
    expect(items.length).toBe(2);
    expect((items[0] as unknown as { gridstackNode?: unknown }).gridstackNode).toBeTruthy();
    expect(host.querySelectorAll('.piece-title-input').length).toBe(2);

    store.add({ kind: 'kpi', title: 'Total', selection: { ...SUMMARY, group: null } });
    fixture.detectChanges();
    const third = host.querySelectorAll<HTMLElement>('.grid-stack-item')[2];
    expect((third as unknown as { gridstackNode?: unknown }).gridstackNode).toBeTruthy();

    fixture.componentRef.setInput('presenting', true);
    fixture.detectChanges();
    expect(host.querySelectorAll('.piece-title-input').length).toBe(0);
    expect(host.querySelector('.board-print-head')?.textContent).toContain('Sin filtros');
    fixture.destroy();
  });

  it('the drag handle is an icon with a name, and a table piece has one scrolling box (no capped inner one)', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'Saldo por vendedor', selection: SUMMARY });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const handle = host.querySelector('.drag-dot')!;
    expect(handle.getAttribute('aria-label')).toContain('Arrastrar');
    expect(handle.querySelector('svg')).not.toBeNull();
    expect(handle.textContent!.trim()).toBe('');

    const id = store.pieces[0].id;
    const st = fixture.componentInstance.state(id);
    st.result = { result_html: '<table class="dataframe"><tbody><tr><th>Ana</th><td>$ 1</td></tr></tbody></table>' } as never;
    fixture.detectChanges();
    const wrap = host.querySelector<HTMLElement>('.piece-body .table-wrap')!;
    expect(getComputedStyle(wrap).maxHeight).toBe('none');
    expect(getComputedStyle(wrap).overflowY).toBe('visible');
    expect(getComputedStyle(host.querySelector<HTMLElement>('.piece-body')!).overflowY).toBe('auto');
    fixture.destroy();
  });

  it('a table piece shows its cuadre line under it (also when presenting); a figure piece does not', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'Saldo por vendedor', selection: SUMMARY });
    store.add({ kind: 'kpi', title: 'Total', selection: { ...SUMMARY, group: null } });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.detectChanges();
    const cuadre = {
      total: 400,
      filas: 6,
      dinero: true,
      decimales: 0,
      sinNumero: 0,
      partes: [
        { tipo: 'mostrados' as const, etiqueta: 'Mostrados', grupos: 2, filas: 5, valor: 450 },
        { tipo: 'neto' as const, etiqueta: 'Fuera del ranking (neto ≤ 0) (1)', grupos: 1, filas: 1, valor: -50 },
      ],
    };
    const [table, kpi] = store.pieces;
    const st = fixture.componentInstance.state(table.id);
    st.result = { result_html: '<table class="dataframe"></table>', cuadre } as never;
    const kst = fixture.componentInstance.state(kpi.id);
    kst.result = { result_html: '', cuadre } as never;
    kst.kpi = 400;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const lines = host.querySelectorAll('.piece-cuadre [role="note"]');
    expect(lines.length).toBe(1);
    expect(lines[0].textContent!.replace(/\s+/g, ' ')).toContain('Fuera del ranking (neto ≤ 0) (1) $ -50 · 1 fila');
    fixture.componentRef.setInput('presenting', true);
    fixture.detectChanges();
    expect(host.querySelectorAll('.piece-cuadre [role="note"]').length).toBe(1);
    fixture.destroy();
  });

  it('«Resaltar» in a table piece: the picker is editable, saved with the piece and hidden when presenting or capturing', async () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'Saldo por vendedor', selection: SUMMARY });
    store.add({ kind: 'chart', title: 'Gráfica', selection: SUMMARY });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.detectChanges();
    const [table, chart] = store.pieces;
    const html =
      '<table class="dataframe"><thead><tr><th>Vendedor</th><th>Saldo</th></tr></thead>' +
      '<tbody><tr><th>Ana</th><td>$ 300</td></tr><tr><th>Luis</th><td>$ 100</td></tr></tbody></table>';
    fixture.componentInstance.state(table.id).result = { result_html: html } as never;
    fixture.componentInstance.state(chart.id).result = { result_html: html } as never;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    // Only the table piece has the picker.
    expect(host.querySelectorAll('app-table-format-picker').length).toBe(1);
    expect(host.querySelector('app-table-format-picker')!.classList).toContain('no-capture');
    fixture.componentInstance.setFormat(store.pieces[0], { kind: 'traffic', low: 150, high: 250, highIsRed: true });
    fixture.detectChanges();
    expect(store.pieces[0].selection!.format).toEqual({ kind: 'traffic', low: 150, high: 250, highIsRed: true });
    const td = host.querySelector<HTMLElement>('.piece-table tbody td')!;
    expect(td.style.backgroundColor).toBe('rgb(255, 199, 206)');
    expect(host.querySelector('.piece-table .tf-legend')?.textContent).toContain('Rojo desde $ 250');

    // Capturing (PDF / image): colors and legend stay, the picker goes.
    const original = { ...boardFileLibs };
    let pickersWhileCapturing = -1;
    let legendWhileCapturing = '';
    boardFileLibs.toPng = () => {
      pickersWhileCapturing = host.querySelectorAll('app-table-format-picker').length;
      legendWhileCapturing = host.querySelector('.piece-table .tf-legend')?.textContent ?? '';
      return Promise.resolve('data:image/png;base64,x');
    };
    try {
      await fixture.componentInstance.snapshot();
    } finally {
      Object.assign(boardFileLibs, original);
    }
    expect(pickersWhileCapturing).toBe(0);
    expect(legendWhileCapturing).toContain('Rojo desde $ 250');

    fixture.componentRef.setInput('presenting', true);
    fixture.detectChanges();
    expect(host.querySelectorAll('app-table-format-picker').length).toBe(0);
    expect(host.querySelector<HTMLElement>('.piece-table tbody td')!.style.backgroundColor).toBe('rgb(255, 199, 206)');
    fixture.destroy();
  });

  it('presenting stretches the rows to the screen height and leaving restores them', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'A', selection: SUMMARY });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    const board = fixture.componentInstance;
    board.profile = PROFILE;
    board.narrow = false;
    fixture.detectChanges();
    const piece = store.pieces[0];
    const before = { x: piece.x, y: piece.y, w: piece.w, h: piece.h };
    const normalChart = board.chartHeight(piece);

    fixture.componentRef.setInput('presenting', true);
    fixture.detectChanges();
    board.fitToScreen();
    const rows = piece.y + piece.h;
    const top = Math.max(host(fixture).querySelector('.grid-stack')!.getBoundingClientRect().top, 0);
    const expected = Math.min(220, Math.max(40, Math.floor((window.innerHeight - top - 40) / rows)));
    expect(board.cellHeight).toBe(expected);
    if (expected > CELL_HEIGHT) {
      expect(board.chartHeight(piece)).toBeGreaterThan(normalChart);
    }

    // Narrowed to one column while presenting: back to the normal row height.
    board.narrow = true;
    board.fitToScreen();
    expect(board.cellHeight).toBe(CELL_HEIGHT);
    board.narrow = false;
    fixture.detectChanges();
    board.fitToScreen();
    expect(board.cellHeight).toBe(expected);

    fixture.componentRef.setInput('presenting', false);
    fixture.detectChanges();
    expect(board.cellHeight).toBe(CELL_HEIGHT);
    expect(board.chartHeight(piece)).toBe(normalChart);
    const after = store.pieces[0];
    expect({ x: after.x, y: after.y, w: after.w, h: after.h }).toEqual(before);
    fixture.destroy();
  });

  it('«Comentarios» (13-7): only presenting or capturing, in reading order, with the mark on the piece', async () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    const a = store.add({ kind: 'table', title: 'Saldo por vendedor', selection: SUMMARY })!;
    const b = store.add({ kind: 'kpi', title: 'Total', selection: { ...SUMMARY, group: null } })!;
    store.add({ kind: 'chart', title: 'Sin comentario', selection: SUMMARY });
    store.update(a.id, { comment: { what: 'Bajó', next: 'Revisar' } });
    store.update(b.id, { comment: { why: '=SUMA(A1)' } });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.board-comments')).toBeNull();
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.icon-btn')).map((x) => x.textContent!.trim());
    expect(buttons.filter((t) => t === 'Con comentario').length).toBe(2);
    expect(buttons.filter((t) => t === 'Comentar').length).toBe(1);

    fixture.componentRef.setInput('presenting', true);
    fixture.detectChanges();
    const section = host.querySelector('.board-sheet .board-comments')!;
    expect(section.querySelector('h4')?.textContent).toBe('Comentarios');
    const titles = Array.from(section.querySelectorAll('h5')).map((h) => h.textContent);
    expect(titles).toEqual(['Saldo por vendedor', 'Total']);
    expect(section.textContent).toContain('Qué pasó:');
    expect(section.textContent).toContain('=SUMA(A1)');
    expect(section.textContent).not.toContain('Por qué: Bajó');
    expect(host.querySelectorAll('.comment-mark').length).toBe(2);
    fixture.componentRef.setInput('presenting', false);
    fixture.detectChanges();

    // The capture shows the section too, and never the editing fields.
    fixture.componentInstance.toggleComment(store.pieces[2]);
    fixture.detectChanges();
    expect(host.querySelector('.piece-comment')).not.toBeNull();
    let seen = { section: false, editor: true };
    const original = { ...boardFileLibs };
    boardFileLibs.toPng = (el) => {
      seen = { section: !!el.querySelector('.board-comments'), editor: !!el.querySelector('.piece-comment') };
      return Promise.resolve('data:image/png;base64,x');
    };
    try {
      await fixture.componentInstance.snapshot();
    } finally {
      Object.assign(boardFileLibs, original);
    }
    expect(seen).toEqual({ section: true, editor: false });
    fixture.destroy();
  });

  it('with no comment the presentation has no «Comentarios» section', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'T', selection: SUMMARY });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.componentRef.setInput('presenting', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.board-comments')).toBeNull();
    expect(fixture.nativeElement.querySelector('.comment-mark')).toBeNull();
    fixture.destroy();
  });

  it('the PDF snapshot is a JPEG at a lower pixel ratio; the image stays a PNG', async () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.addNote();
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.narrow = false;
    fixture.detectChanges();
    const calls: { kind: string; options: Record<string, unknown> }[] = [];
    const original = { ...boardFileLibs };
    boardFileLibs.toPng = (_el, options) => (calls.push({ kind: 'png', options: options as never }), Promise.resolve('data:image/png;base64,x'));
    boardFileLibs.toJpeg = (_el, options) => (calls.push({ kind: 'jpeg', options: options as never }), Promise.resolve('data:image/jpeg;base64,x'));
    try {
      const jpeg = await fixture.componentInstance.snapshot('jpeg');
      const png = await fixture.componentInstance.snapshot();
      expect(jpeg.dataUrl).toContain('image/jpeg');
      expect(png.dataUrl).toContain('image/png');
    } finally {
      Object.assign(boardFileLibs, original);
    }
    expect(calls[0]).toEqual({ kind: 'jpeg', options: jasmine.objectContaining({ pixelRatio: 1.5, quality: 0.85 }) });
    expect(calls[1]).toEqual({ kind: 'png', options: jasmine.objectContaining({ pixelRatio: 2 }) });
    fixture.destroy();
  });

  it('the capture leaves room for the padding of the box around the table (last column whole)', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div class="piece-body" style="width:300px;height:400px;padding:0;overflow:hidden">' +
      '<div class="piece-table"><div class="result-block" style="padding:0 15px">' +
      '<table style="width:500px;border-collapse:collapse"><tbody><tr><td>Fila</td></tr></tbody></table>' +
      '</div></div></div>';
    document.body.appendChild(root);
    try {
      const table = root.querySelector<HTMLElement>('table')!;
      const wrap = root.querySelector<HTMLElement>('.result-block')!;
      const undo = fitTablesForCapture(root);
      const innerRight = wrap.getBoundingClientRect().right - 15;
      expect(table.getBoundingClientRect().right).toBeLessThanOrEqual(innerRight + 0.5);
      undo();
    } finally {
      root.remove();
    }
  });

  it('the capture fits a wide table to its piece and says how many rows did not fit', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div class="piece-body" style="width:200px;height:90px;padding:0;overflow:hidden">' +
      '<div class="piece-table"><table style="width:600px;border-collapse:collapse"><tbody>' +
      Array.from({ length: 10 }, (_v, i) => `<tr style="height:20px"><td>Fila ${i}</td></tr>`).join('') +
      '<tr style="height:20px"><th>Total general</th></tr>' +
      '</tbody></table></div></div>';
    document.body.appendChild(root);
    try {
      const table = root.querySelector<HTMLElement>('table')!;
      const undo = fitTablesForCapture(root);
      expect(Number(table.style.zoom)).toBeLessThan(1);
      const note = root.querySelector('.piece-body p');
      expect(note?.textContent).toMatch(/^\+ \d+ filas más \(ver Excel\)$/);
      const hidden = [...root.querySelectorAll<HTMLElement>('tbody tr')].filter((r) => r.style.display === 'none');
      expect(hidden.length).toBeGreaterThan(0);
      // The totals row stays and is not counted among the rows left out.
      const total = [...root.querySelectorAll<HTMLElement>('tbody tr')].find((r) => r.textContent === 'Total general')!;
      expect(total.style.display).toBe('');
      expect(hidden).not.toContain(total);
      expect(note?.textContent).toBe(`+ ${hidden.length} filas más (ver Excel)`);
      undo();
      expect(table.style.zoom).toBe('');
      expect(root.querySelector('.piece-body p')).toBeNull();
      expect([...root.querySelectorAll<HTMLElement>('tbody tr')].every((r) => r.style.display === '')).toBeTrue();
    } finally {
      root.remove();
    }
  });

  it('while capturing, the piece body draws no scroll bar', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.add({ kind: 'table', title: 'Saldo por vendedor', selection: SUMMARY });
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.profile = PROFILE;
    fixture.componentInstance.narrow = false;
    fixture.componentInstance.capturing = true;
    fixture.detectChanges();
    const body = host(fixture).querySelector<HTMLElement>('.piece-body')!;
    expect(getComputedStyle(body).overflowY).toBe('hidden');
    fixture.destroy();
  });

  it('under 768 px the board is one column in reading order with Subir/Bajar', () => {
    const store = TestBed.inject(BoardStoreService);
    store.start(PROFILE, false);
    store.addNote();
    store.addNote();
    const fixture = TestBed.createComponent(DashboardBoardComponent);
    fixture.componentInstance.narrow = true;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.grid-stack')).toBeNull();
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.column-item button')].map((b) => b.textContent?.trim());
    expect(buttons.filter((t) => t === 'Subir').length).toBe(2);
    expect(host.querySelector<HTMLButtonElement>('.column-item button')?.disabled).toBeTrue(); // first can't go up
    fixture.destroy();
  });
});

function host(fixture: { nativeElement: HTMLElement }): HTMLElement {
  return fixture.nativeElement;
}
