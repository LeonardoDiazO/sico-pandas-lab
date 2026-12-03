import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SimpleChange } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';

import { ComparisonFileResult, ExcelProfileColumn, ManualFilter } from '../../models/api.models';
import { CellResultComponent } from '../cell-result/cell-result.component';
import { BoardPin } from '../dashboard-board/board.models';
import { ExplainChangeComponent } from '../explain-change/explain-change.component';
import {
  CompareCutsComponent,
  compareSummaryText,
  defaultPeriods,
  EXPLAIN_WAIT,
  NO_EXPLAIN_COLUMNS,
  periodLabel,
  periodsOverlap,
} from './compare-cuts.component';

const COLUMNS: ExcelProfileColumn[] = [
  { name: 'Zona', type: 'categorica' },
  { name: 'Ciudad', type: 'categorica' },
  { name: 'Saldo', type: 'numerica' },
  { name: 'Fecha', type: 'fecha' },
];
const PROFILE = { variable: 'df', columns: COLUMNS, rows: 10, uploadId: 'u1' };

const SECOND: ComparisonFileResult = {
  rows: 8,
  columns: ['Zona', 'Saldo', 'Extra'],
  sheet: null,
  usableSheets: 1,
  emparejadas: [
    { primero: 'Zona', segundo: 'ZONA' },
    { primero: 'Saldo', segundo: 'Saldo' },
  ],
  solo1: ['Ciudad', 'Fecha'],
  solo2: ['Extra'],
  pocas: false,
  warning: null,
  label: 'noviembre',
  fileName: 'noviembre.xlsx',
};

function ok(data: object) {
  return { success: true, status: 200, message: 'ok', data };
}

function compareData(extra: object = {}) {
  return {
    stdout: '',
    result_html: '<table><tr><td>A</td></tr></table>',
    result_text: null,
    chart_svg: null,
    error: null,
    result_records: [{ Zona: 'A' }, { Zona: 'Total general' }],
    explanation: 'x',
    notices: ['1 valor de Zona solo está en «noviembre» (Nuevo).'],
    labels: ['octubre', 'noviembre'],
    resumen: {
      nuevos: 3, yaNoEstan: 2, enAmbos: 4, grupos: 9, mostrados: 9,
      total1: 100, total2: 1334, diferencia: 1234, variacion: 1234, dinero: true, etiquetas: ['octubre', 'noviembre'],
    },
    ...extra,
  };
}

describe('compare-cuts helpers', () => {
  it('names periods like the server and finds the default months', () => {
    expect(periodLabel({ from: '2026-10-01', to: '2026-10-31' })).toBe('2026-10');
    expect(periodLabel({ from: '2026-10-01', to: '2026-10-15' })).toBe('01/10/2026 a 15/10/2026');
    expect(defaultPeriods('2026-01-17')).toEqual([
      { from: '2025-12-01', to: '2025-12-31' },
      { from: '2026-01-01', to: '2026-01-31' },
    ]);
    expect(periodsOverlap({ from: '2026-10-01', to: '2026-11-05' }, { from: '2026-11-01', to: '2026-11-30' })).toBeTrue();
    expect(periodsOverlap({ from: '2026-10-01', to: '2026-10-31' }, { from: '2026-11-01', to: '2026-11-30' })).toBeFalse();
  });

  it('says the headline in plain words', () => {
    const text = compareSummaryText(compareData().resumen);
    expect(text).toBe('3 nuevos · 2 ya no están · total ▲ $ 1.234 (1.234 %)');
    expect(compareSummaryText({ ...compareData().resumen, nuevos: 1, yaNoEstan: 1, diferencia: -5, variacion: null, dinero: false }))
      .toBe('1 nuevo · 1 ya no está · total ▼ 5');
  });
});

describe('CompareCutsComponent', () => {
  let fixture: ComponentFixture<CompareCutsComponent>;
  let c: CompareCutsComponent;
  let http: HttpTestingController;

  function setInputs(inputs: Partial<{ profile: typeof PROFILE | null; filters: ManualFilter[]; blockedReason: string | null }>) {
    const changes: Record<string, SimpleChange> = {};
    for (const [key, value] of Object.entries(inputs)) {
      const previous = (c as unknown as Record<string, unknown>)[key];
      (c as unknown as Record<string, unknown>)[key] = value;
      changes[key] = new SimpleChange(previous, value, false);
    }
    c.ngOnChanges(changes);
    fixture.detectChanges();
  }

  function uploadSecond(result: ComparisonFileResult = SECOND): void {
    const file = new File(['x'], 'noviembre.xlsx');
    c.onFile({ target: { files: [file], value: 'x' } } as unknown as Event);
    http.expectOne((r) => r.url.endsWith('/comparison-file')).flush(ok(result));
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [CompareCutsComponent, CellResultComponent, ExplainChangeComponent],
      imports: [FormsModule],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(CompareCutsComponent);
    c = fixture.componentInstance;
    c.mainLabel = 'octubre';
    c.profile = PROFILE;
    c.ngOnChanges({ profile: new SimpleChange(null, PROFILE, true) });
    fixture.detectChanges();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('uploads the second file, names the cuts and reports the columns', () => {
    expect(c.compareBlockedReason).toBe('Sube el segundo archivo para comparar.');
    uploadSecond();
    expect(c.label1).toBe('octubre');
    expect(c.label2).toBe('noviembre');
    expect(c.columnsSummary).toBe('2 emparejadas · 2 solo en el primer archivo · 1 solo en el segundo');
    expect(c.renamedPairs).toEqual([{ primero: 'Zona', segundo: 'ZONA' }]);
    expect(c.missingInSecond('Ciudad')).toBeTrue();
    expect(fixture.nativeElement.textContent).toContain('Columnas: 2 emparejadas');
  });

  it('columnas calculadas (13-6): la lista del segundo archivo sigue a las creadas allí y muestra los avisos', () => {
    uploadSecond();
    // El segundo archivo trae su propia «Extra»: una calculada con ese nombre no la quita.
    c.computedApplied(['Neto'], ['En el segundo archivo no se creó «Extra»: ese archivo ya trae una columna con ese nombre.']);
    expect(c.second!.columns).toEqual(['Zona', 'Saldo', 'Extra', 'Neto']);
    expect(c.missingInSecond('Neto')).toBeFalse();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('ya trae una columna con ese nombre');
    // Otra vez, sin «Neto» (renombrada): solo se quita lo que se le había creado.
    c.computedApplied(['Días'], ['nota']);
    expect(c.second!.columns).toEqual(['Zona', 'Saldo', 'Extra', 'Días']);
    expect(c.missingInSecond('Neto')).toBeTrue();
    expect(c.missingInSecond('Extra')).toBeFalse();
    expect(c.second!.computedNotes).toEqual(['nota']);
  });

  it('usesColumn: la comparación elegida usa la columna', () => {
    expect(c.usesColumn('Neto')).toBeFalse();
    c.valueColumn = 'Neto';
    expect(c.usesColumn('Neto')).toBeTrue();
  });

  it('compares with the filters of both cuts, shows the headline and pins a compare piece', () => {
    uploadSecond();
    setInputs({ filters: [{ column: 'Zona', values: ['A'] }] });
    c.dimension = 'Zona';
    c.valueColumn = 'Saldo';
    c.compare();
    const req = http.expectOne((r) => r.url.endsWith('/compare-cuts'));
    expect(req.request.body.compare).toEqual({
      mode: 'file', dimension: 'Zona', valueColumn: 'Saldo', agg: 'sum', labels: ['octubre', 'noviembre'],
      swap: false, dateColumn: null, periods: null,
    });
    expect(req.request.body.filters).toEqual([{ column: 'Zona', values: ['A'] }]);
    req.flush(ok(compareData()));
    fixture.detectChanges();
    expect(c.summaryText).toBe('3 nuevos · 2 ya no están · total ▲ $ 1.234 (1.234 %)');
    expect(fixture.nativeElement.textContent).toContain('solo está en «noviembre» (Nuevo)');
    let pinned: BoardPin | null = null;
    c.pin.subscribe((p: BoardPin) => (pinned = p));
    c.pinToBoard();
    expect(pinned!.kind).toBe('compare');
    expect(pinned!.selection.compare?.dimension).toBe('Zona');
    expect(pinned!.selection.rows).toBe('Zona');
    // A filter change recalculates the comparison.
    setInputs({ filters: [] });
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData()));
  });

  it('blocks a filter whose column is not in the second file, by its name', () => {
    uploadSecond();
    c.dimension = 'Zona';
    setInputs({ filters: [{ column: 'Ciudad', values: ['x'] }] });
    expect(c.compareBlockedReason).toContain('«Ciudad»');
    c.compare();
    http.expectNone((r) => r.url.endsWith('/compare-cuts'));
  });

  it('forgets the second file when it is lost (409) and when the main file changes', () => {
    uploadSecond();
    c.dimension = 'Zona';
    c.compare();
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(
      { success: false, status: 409, message: 'Vuelve a subir el segundo archivo en Comparar cortes.', data: null },
      { status: 409, statusText: 'Conflict' },
    );
    expect(c.error).toBe('Vuelve a subir el segundo archivo en Comparar cortes.');
    expect(c.second).toBeNull();
    // The lost file's name goes with it.
    expect(c.label2).toBe('Segundo archivo');
    uploadSecond();
    setInputs({ profile: { ...PROFILE, uploadId: 'u2' } });
    expect(c.second).toBeNull();
    expect(c.dimension).toBeNull();
  });

  it('swaps the cuts with their names', () => {
    uploadSecond();
    c.swapCuts();
    expect(c.swap).toBeTrue();
    expect([c.label1, c.label2]).toEqual(['noviembre', 'octubre']);
  });

  it('two periods: default months from the last date, names and crossing periods', () => {
    c.setMode('dates');
    expect(c.dateColumn).toBe('Fecha');
    http.expectOne((r) => r.url.endsWith('/column-range')).flush(ok({ min: '2026-01-02', max: '2026-11-20', invalid: 0, error: null }));
    expect(c.periods[1]).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect([c.label1, c.label2]).toEqual(['2026-10', '2026-11']);
    c.dimension = 'Zona';
    c.setPeriod(0, 'to', '2026-11-05');
    expect(c.compareBlockedReason).toBe('Los periodos se cruzan: elige dos periodos que no compartan días.');
    c.setPeriod(0, 'to', '2026-10-31');
    c.compare();
    const req = http.expectOne((r) => r.url.endsWith('/compare-cuts'));
    expect(req.request.body.compare.periods).toEqual([
      { from: '2026-10-01', to: '2026-10-31' },
      { from: '2026-11-01', to: '2026-11-30' },
    ]);
    expect(req.request.body.compare.dateColumn).toBe('Fecha');
    req.flush(ok(compareData()));
  });

  it('a file without a date column can only compare files, and says why', () => {
    setInputs({ profile: { ...PROFILE, uploadId: 'u3', columns: COLUMNS.filter((x) => x.type !== 'fecha') } });
    expect(c.datesUnavailableReason).toContain('no tiene una columna de fecha');
    c.setMode('dates');
    expect(c.mode).toBe('file');
  });

  it('downloads the comparison to Excel', () => {
    spyOn(URL, 'createObjectURL').and.returnValue('blob:x');
    const click = spyOn(HTMLAnchorElement.prototype, 'click');
    uploadSecond();
    c.dimension = 'Zona';
    c.compare();
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData()));
    c.downloadExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-comparison'));
    expect(req.request.body.compare.dimension).toBe('Zona');
    req.flush(new Blob(['xlsx']));
    expect(c.exporting).toBeFalse();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('forgets the second file when the Excel download finds it lost (409)', async () => {
    uploadSecond();
    c.dimension = 'Zona';
    c.compare();
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData()));
    c.downloadExcel();
    const body = new Blob([JSON.stringify({ message: 'Vuelve a subir el segundo archivo en Comparar cortes.' })]);
    http.expectOne((r) => r.url.endsWith('/export-comparison')).flush(body, { status: 409, statusText: 'Conflict' });
    for (let i = 0; i < 50 && !c.exportError; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(c.second).toBeNull();
    expect(c.result).toBeNull();
    expect(c.label2).toBe('Segundo archivo');
    expect(c.exportError).toBe('Vuelve a subir el segundo archivo en Comparar cortes.');
  });

  it('a cleared name goes out as the default shown for it', () => {
    uploadSecond();
    c.dimension = 'Zona';
    c.onLabel(0, '   ');
    c.compare();
    const req = http.expectOne((r) => r.url.endsWith('/compare-cuts'));
    expect(req.request.body.compare.labels).toEqual(['octubre', 'noviembre']);
    req.flush(ok(compareData()));
  });

  it('swapping while blocked clears the old result instead of keeping it under swapped names', () => {
    uploadSecond();
    c.dimension = 'Zona';
    c.compare();
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData()));
    setInputs({ blockedReason: 'Los filtros no dejan filas.' });
    c.swapCuts();
    http.expectNone((r) => r.url.endsWith('/compare-cuts'));
    expect(c.result).toBeNull();
  });

  it('dates typed before the default months arrive are kept', () => {
    c.setMode('dates');
    c.setPeriod(0, 'from', '2026-01-01');
    http.expectOne((r) => r.url.endsWith('/column-range')).flush(ok({ min: '2026-01-02', max: '2026-11-20', invalid: 0, error: null }));
    expect(c.periods[0].from).toBe('2026-01-01');
    expect(c.periods[1]).toEqual({ from: '', to: '' });
  });

  it('the same file reprofiled drops a choice that no longer fits', () => {
    c.dimension = 'Fecha';
    c.valueColumn = 'Saldo';
    // Same names (same identity), other types: Fecha is no longer a date, Saldo no longer a number.
    const columns: ExcelProfileColumn[] = COLUMNS.map((x) =>
      x.name === 'Saldo' ? { ...x, type: 'categorica' } : x.name === 'Fecha' ? { ...x, type: 'numerica' } : x,
    );
    setInputs({ profile: { ...PROFILE, columns } });
    expect(c.dimension).toBeNull();
    expect(c.valueColumn).toBeNull();
  });

  // --- Explicar este cambio (13-5) ---------------------------------------------------

  const ROLES = [
    { name: 'Zona', role: 'dimension' as const },
    { name: 'Ciudad', role: 'dimension' as const },
    { name: 'Codigo', role: 'identificador' as const },
    { name: 'Fecha', role: 'fecha' as const },
  ];

  function compared(extra: object = {}): void {
    c.compare();
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData({ dimensionLabel: 'Zona', ...extra })));
    fixture.detectChanges();
  }

  it('«Explicar este cambio» sends both files as sides and the step-2 dimension columns', () => {
    c.roles = ROLES;
    uploadSecond();
    setInputs({ filters: [{ column: 'Zona', values: ['A'] }] });
    c.dimension = 'Zona';
    c.valueColumn = 'Saldo';
    compared();
    c.explainTotal();
    fixture.detectChanges();
    const req = http.expectOne((r) => r.url.endsWith('/explain-change'));
    expect(req.request.body.before).toEqual({ variable: 'df', filters: [{ column: 'Zona', values: ['A'] }], label: 'octubre' });
    expect(req.request.body.after).toEqual({ variable: 'df_corte_2', filters: [{ column: 'Zona', values: ['A'] }], label: 'noviembre' });
    expect(req.request.body.valueColumns).toEqual(['Saldo']);
    expect(req.request.body.agg).toBe('sum');
    // Identifiers and dates never enter.
    expect(req.request.body.dimensions).toEqual(['Zona', 'Ciudad']);
    req.flush(ok({ before: 1, after: 2, change: 1, changePct: 100, balanced: false, noChange: false, labels: ['octubre', 'noviembre'],
      money: true, dimensions: [], skipped: [], notes: [], error: null }));
    expect(c.explainSubject).toBe('el total');
  });

  it('«Explicar» one row adds its group filter to both sides and leaves its column out', () => {
    c.roles = ROLES;
    uploadSecond();
    c.dimension = 'Zona';
    compared({ result_records: [{ Zona: 'COSTA NORTE' }, { Zona: 'SUR' }, { Zona: 'Total general' }] });
    expect(c.explainRows).toEqual(['COSTA NORTE', 'SUR']);
    c.explainGroup = 'COSTA NORTE';
    c.explainRow();
    fixture.detectChanges();
    const req = http.expectOne((r) => r.url.endsWith('/explain-change'));
    expect(req.request.body.before.filters).toEqual([{ column: 'Zona', group: 'COSTA NORTE' }]);
    expect(req.request.body.after.filters).toEqual([{ column: 'Zona', group: 'COSTA NORTE' }]);
    expect(req.request.body.dimensions).toEqual(['Ciudad']);
    expect(req.request.body.agg).toBe('count');
    expect(req.request.body.valueColumns).toEqual([]);
    expect(c.explainSubject).toBe('Zona = COSTA NORTE');
    req.flush(ok({ before: 1, after: 1, change: 0, changePct: 0, balanced: false, noChange: true, labels: ['a', 'b'],
      money: false, dimensions: [], skipped: [], notes: [], error: null }));
  });

  it('two periods are the same variable with a date filter each', () => {
    const vence = { ...PROFILE, columns: [...COLUMNS, { name: 'Vence', type: 'fecha' as const }] };
    setInputs({ profile: vence });
    c.roles = ROLES;
    c.setMode('dates');
    http.expectOne((r) => r.url.endsWith('/column-range')).flush(ok({ min: '2026-01-02', max: '2026-11-20', invalid: 0, error: null }));
    c.dimension = 'Vence';
    compared({ labels: ['2026-10', '2026-11'], result_records: [{ Zona: '2026-10' }, { Zona: 'Total general' }] });
    c.explainTotal();
    fixture.detectChanges();
    const req = http.expectOne((r) => r.url.endsWith('/explain-change'));
    expect(req.request.body.before).toEqual({
      variable: 'df', filters: [{ column: 'Fecha', from: '2026-10-01', to: '2026-10-31' }], label: '2026-10',
    });
    expect(req.request.body.after.filters).toEqual([{ column: 'Fecha', from: '2026-11-01', to: '2026-11-30' }]);
    req.flush(ok({ before: 1, after: 2, change: 1, changePct: 100, balanced: false, noChange: false, labels: ['2026-10', '2026-11'],
      money: true, dimensions: [], skipped: [], notes: [], error: null }));
    // A row of a date dimension (not the periods' column) is a month.
    c.explainRow('2026-10');
    fixture.detectChanges();
    const row = http.expectOne((r) => r.url.endsWith('/explain-change'));
    expect(row.request.body.before.filters[1]).toEqual({ column: 'Vence', group: '2026-10', month: true });
    row.flush(ok({ before: 1, after: 2, change: 1, changePct: 100, balanced: false, noChange: false, labels: ['a', 'b'],
      money: true, dimensions: [], skipped: [], notes: [], error: null }));
  });

  it('without a grouping column it says how to get one, and a new comparison closes the explanation', () => {
    c.roles = [{ name: 'Zona', role: 'identificador' }];
    uploadSecond();
    c.dimension = 'Zona';
    compared();
    expect(c.explainBlockedReason).toBe(NO_EXPLAIN_COLUMNS);
    c.explainTotal();
    http.expectNone((r) => r.url.endsWith('/explain-change'));
    c.roles = ROLES;
    c.explainTotal();
    fixture.detectChanges();
    http.expectOne((r) => r.url.endsWith('/explain-change'));
    expect(c.explainRequest).not.toBeNull();
    compared();
    expect(c.explainRequest).toBeNull();
  });

  it('a row of the periods own date column is not explained: each month is one period only', () => {
    c.roles = ROLES;
    c.setMode('dates');
    http.expectOne((r) => r.url.endsWith('/column-range')).flush(ok({ min: '2026-01-02', max: '2026-11-20', invalid: 0, error: null }));
    c.dimension = 'Fecha';
    compared({ labels: ['2026-10', '2026-11'], result_records: [{ Zona: '2026-10' }, { Zona: 'Total general' }] });
    expect(c.explainRowBlockedReason).toContain('son los meses de los periodos');
    c.explainRow('2026-10');
    http.expectNone((r) => r.url.endsWith('/explain-change'));
  });

  it('with the cuts swapped, the sides are swapped too', () => {
    c.roles = ROLES;
    uploadSecond();
    c.swapCuts();
    c.dimension = 'Zona';
    c.valueColumn = 'Saldo';
    compared({ labels: ['noviembre', 'octubre'] });
    c.explainTotal();
    fixture.detectChanges();
    const req = http.expectOne((r) => r.url.endsWith('/explain-change'));
    expect(req.request.body.before).toEqual({ variable: 'df_corte_2', filters: [], label: 'noviembre' });
    expect(req.request.body.after).toEqual({ variable: 'df', filters: [], label: 'octubre' });
    req.flush(ok({ before: 1, after: 2, change: 1, changePct: 100, balanced: false, noChange: false, labels: ['noviembre', 'octubre'],
      money: true, dimensions: [], skipped: [], notes: [], error: null }));
  });

  it('without confirmed roles nothing is explained (identifiers could get in)', () => {
    c.roles = null;
    uploadSecond();
    c.dimension = 'Zona';
    compared();
    expect(c.explainDimensions).toEqual([]);
    expect(c.explainBlockedReason).toBe(NO_EXPLAIN_COLUMNS);
    c.explainTotal();
    http.expectNone((r) => r.url.endsWith('/explain-change'));
  });

  it('a row needs another grouping column, and nothing is explained while comparing', () => {
    c.roles = [{ name: 'Zona', role: 'dimension' }];
    uploadSecond();
    c.dimension = 'Zona';
    compared();
    expect(c.explainRowBlockedReason).toBe('Para explicar una fila hace falta otra columna de agrupación además de «Zona».');
    c.explainRow('A');
    http.expectNone((r) => r.url.endsWith('/explain-change'));
    c.compare();
    expect(c.explainBlockedReason).toBe(EXPLAIN_WAIT);
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData({ dimensionLabel: 'Zona' })));
    expect(c.explainBlockedReason).toBeNull();
  });

  it('new roles or filters close an open explanation; a lost second file is forgotten', () => {
    c.roles = ROLES;
    uploadSecond();
    c.dimension = 'Zona';
    compared();
    c.explainTotal();
    fixture.detectChanges();
    http.expectOne((r) => r.url.endsWith('/explain-change')).flush(
      { success: false, status: 409, message: 'Vuelve a subir el segundo archivo en Comparar cortes.', data: null },
      { status: 409, statusText: 'Conflict' },
    );
    fixture.detectChanges();
    expect(c.second).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Reintentar');
    c.roles = [{ name: 'Ciudad', role: 'dimension' }];
    c.ngOnChanges({ roles: new SimpleChange(ROLES, c.roles, false) });
    expect(c.explainRequest).toBeNull();
    uploadSecond();
    compared();
    c.explainTotal();
    fixture.detectChanges();
    http.expectOne((r) => r.url.endsWith('/explain-change'));
    setInputs({ filters: [{ column: 'Zona', values: ['A'] }] });
    expect(c.explainRequest).toBeNull();
    http.expectOne((r) => r.url.endsWith('/compare-cuts')).flush(ok(compareData({ dimensionLabel: 'Zona' })));
  });
});
