import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ExcelProfileColumn, ManualFilter } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { setMoneyColumns } from '../money-format';
import { SharedModule } from '../shared-module';
import { ManualBuilderComponent } from './manual-builder.component';

const COLUMNS: ExcelProfileColumn[] = [
  { name: 'Vendedor', type: 'categorica' },
  { name: 'Zona', type: 'categorica' },
  { name: 'Fecha', type: 'fecha' },
  { name: 'Kilos', type: 'numerica' },
  { name: 'Saldo', type: 'numerica' },
];

function ok(data: object) {
  return {
    success: true,
    status: 200,
    message: 'ok',
    data: { stdout: '', result_html: '<table></table>', result_text: null, chart_svg: null, error: null, explanation: null, ...data },
  };
}

describe('ManualBuilderComponent', () => {
  let http: HttpTestingController;
  let c: ManualBuilderComponent;

  function setProfile(): void {
    c.profile = { variable: 'df', columns: COLUMNS };
    c.ngOnChanges({ profile: new SimpleChange(null, c.profile, true) });
  }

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
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    c = new ManualBuilderComponent(TestBed.inject(NotebookService));
    setProfile();
  });

  afterEach(() => {
    http.verify();
    setMoneyColumns(null);
    c.ngOnDestroy();
  });

  it('defaults the value to the money column and says what is missing', () => {
    expect(c.valueColumn).toBe('Saldo');
    expect(c.buildBlockedReason).toContain('Filas por');
    c.rowsBy = 'Vendedor';
    expect(c.buildBlockedReason).toBeNull();
  });

  it('a simple summary goes to /summary-table with Top N and %, and shows KPI cards', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    const req = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(req.request.body).toEqual(
      jasmine.objectContaining({ columns: ['Vendedor'], valueColumn: 'Saldo', agg: 'sum', topN: 20, showPercent: true }),
    );
    req.flush(
      ok({
        valueColumn: 'Saldo',
        result_records: [
          { Vendedor: 'Ana', Saldo: '$ 300', '% del total': 75, '% acumulado': 75, '80/20': '✓' },
          { Vendedor: 'Luis', Saldo: '$ 100', '% del total': 25, '% acumulado': 100, '80/20': '' },
        ],
      }),
    );
    expect(c.cards.map((x) => x.value)).toEqual([300, 100]);
    expect(c.activeChart).toBe('dona'); // ≤ 6 groups with %
    expect(c.exportSelection).toEqual(
      jasmine.objectContaining({ groupColumns: ['Vendedor'], columnsBy: null, valueColumn: 'Saldo', topN: 20 }),
    );
  });

  it('reads the Spanish numbers of the table ("1.234,5", "46,3 %") for the cards', () => {
    c.rowsBy = 'Vendedor';
    c.valueColumn = 'Kilos';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(
      ok({
        valueColumn: 'Kilos',
        result_records: [
          { Vendedor: 'Ana', Kilos: '1.234,5', '% del total': '46,3 %', '% acumulado': '46,3 %', '80/20': '✓' },
          { Vendedor: 'Luis', Kilos: '1.432', '% del total': '53,7 %', '% acumulado': '100,0 %', '80/20': '✓' },
        ],
      }),
    );
    expect(c.cards.map((x) => [x.value, x.pct])).toEqual([
      [1234.5, 46.3],
      [1432, 53.7],
    ]);
  });

  it('the value and group lists follow the types it is given (the roles of step 2)', () => {
    // Step 2 said Documento is a métrica and Saldo a dimensión.
    c.profile = {
      variable: 'df',
      columns: [
        { name: 'Vendedor', type: 'categorica' },
        { name: 'Documento', type: 'numerica' },
        { name: 'Saldo', type: 'categorica' },
      ],
    };
    c.ngOnChanges({ profile: new SimpleChange(null, c.profile, false) });
    expect(c.numericColumns.map((x) => x.name)).toEqual(['Documento']);
    expect(c.groupableColumns.map((x) => x.name)).toEqual(['Vendedor', 'Saldo']);
    expect(c.valueColumn).toBe('Documento');
  });

  it('with "Columnas por" it asks for a cross table and draws grouped bars per column', () => {
    c.rowsBy = 'Vendedor';
    c.columnsBy = 'Zona';
    c.build();
    const req = http.expectOne((r) => r.url.endsWith('/pivot-table'));
    expect(req.request.body).toEqual(
      jasmine.objectContaining({ rows: ['Vendedor'], columnsBy: 'Zona', valueColumn: 'Saldo', dateColumns: ['Fecha'] }),
    );
    req.flush(
      ok({
        valueColumn: 'Saldo',
        totalLabel: 'Total general',
        notices: ['Hay 15 valores de Zona; muestro los 12 con más valor y el resto en «Otros».'],
        result_records: [
          { Vendedor: 'Ana', Norte: '$ 1', Sur: '$ 2', 'Total general': '$ 3', '% del total': 60 },
          { Vendedor: 'Total general', Norte: '$ 1', Sur: '$ 4', 'Total general': '$ 5', '% del total': 100 },
        ],
      }),
    );
    expect(c.activeChart).toBe('agrupadas');
    expect(c.seriesKeys).toEqual(['Norte', 'Sur']);
    expect(c.chartRecords.length).toBe(1); // never the totals row
    expect(c.notices.length).toBe(1);
    expect(c.cards).toEqual([]);
  });

  it('counting rows without a value sends count, and rows by date go by month as a line', () => {
    c.rowsBy = 'Fecha';
    c.valueColumn = null;
    c.onValueChange();
    expect(c.agg).toBe('count');
    c.build();
    const req = http.expectOne((r) => r.url.endsWith('/pivot-table'));
    expect(req.request.body.agg).toBe('count');
    expect(req.request.body.valueColumn).toBeNull();
    req.flush(
      ok({
        valueColumn: 'Cantidad de filas',
        result_records: [
          { Fecha: '2026-01', 'Total general': 4 },
          { Fecha: 'Total general', 'Total general': 4 },
        ],
      }),
    );
    expect(c.activeChart).toBe('tendencia');
    expect(c.chartRecords).toEqual([{ Fecha: '2026-01', 'Cantidad de filas': 4 }]);
  });

  it('a filter change re-runs, cancelling the old request and never showing its numbers', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ result_records: [{ Vendedor: 'Ana', Saldo: 1 }] }));
    expect(c.result).not.toBeNull();

    setFilters([{ column: 'Zona', values: ['Norte'] }]);
    expect(c.result).toBeNull(); // old numbers gone at once
    const first = http.expectOne((r) => r.url.endsWith('/summary-table'));
    setFilters([{ column: 'Zona', values: ['Sur'] }]);
    expect(first.cancelled).toBeTrue();
    const second = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(second.request.body.filters).toEqual([{ column: 'Zona', values: ['Sur'] }]);
    second.flush(ok({ result_records: [{ Vendedor: 'Luis', Saldo: 2 }] }));
    expect(c.result?.result_records?.[0]['Vendedor']).toBe('Luis');
  });

  it('filters that leave no rows clear the result, block the button and re-run once lifted', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ result_records: [] }));

    setFilters([{ column: 'Zona', values: [] }], 'Los filtros no dejan ninguna fila.');
    http.expectNone((r) => r.url.endsWith('/summary-table'));
    expect(c.result).toBeNull();
    expect(c.buildBlockedReason).toContain('ninguna fila');

    setFilters([], null);
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ result_records: [] }));
  });

  it('a backend error is shown in plain words and nothing is exported', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    http
      .expectOne((r) => r.url.endsWith('/summary-table'))
      .flush({ success: false, message: 'Los filtros no son válidos.' }, { status: 400, statusText: 'Bad' });
    expect(c.requestError).toBe('Los filtros no son válidos.');
    expect(c.exportSelection).toBeNull();
  });

  it('heat map is drawn by the backend with both columns', () => {
    c.rowsBy = 'Vendedor';
    c.columnsBy = 'Zona';
    c.chart = 'heatmap';
    c.build();
    http.expectOne((r) => r.url.endsWith('/pivot-table')).flush(ok({ result_records: [] }));
    const chart = http.expectOne((r) => r.url.endsWith('/generate-chart'));
    expect(chart.request.body).toEqual(
      jasmine.objectContaining({ chartType: 'heatmap', columns: ['Vendedor', 'Zona'], valueColumn: 'Saldo', force: true }),
    );
    chart.flush(ok({ chart_svg: '<svg></svg>', needsConfirmation: false, cardinalityWarning: null }));
    expect(c.svgChart?.chart_svg).toBe('<svg></svg>');
    expect(c.canvasView).toBeNull();
  });

  it('a 200 that carries an execution error shows its message', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    http
      .expectOne((r) => r.url.endsWith('/summary-table'))
      .flush(ok({ error: { type: 'KeyError', message: 'No existe la columna.', traceback: '' } }));
    expect(c.requestError).toBe('No existe la columna.');
    expect(c.result).toBeNull();
    expect(c.exportSelection).toBeNull();
  });

  it('"Todos" stays chosen for a cross table (the backend shows up to 100 rows)', () => {
    c.rowsBy = 'Vendedor';
    c.topN = null;
    c.columnsBy = 'Zona';
    c.onShapeChange();
    expect(c.topN).toBeNull();
    c.build();
    const req = http.expectOne((r) => r.url.endsWith('/pivot-table'));
    expect(req.request.body.topN).toBeNull();
    expect(req.request.body.restRow).toBeUndefined();
  });

  it('«Juntar el resto en Otros» unchecked sends restRow false to the table, the board and the Excel', () => {
    c.rowsBy = 'Vendedor';
    c.topN = 50;
    c.restRow = false;
    c.build();
    const req = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(req.request.body).toEqual(jasmine.objectContaining({ topN: 50, restRow: false }));
    req.flush(ok({ valueColumn: 'Saldo', result_records: [{ Vendedor: 'Ana', Saldo: '$ 300', '% del total': 100, '% acumulado': 100, '80/20': '✓' }] }));
    expect(c.exportSelection).toEqual(jasmine.objectContaining({ topN: 50, restRow: false }));
    expect(c.pinSelection).toEqual(jasmine.objectContaining({ restRow: false }));
  });

  it('with «Todos» there is no rest to leave out: restRow is not sent', () => {
    c.rowsBy = 'Vendedor';
    c.topN = null;
    c.restRow = false;
    c.build();
    const req = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(req.request.body.restRow).toBeUndefined();
  });

  it('choosing a value always goes back from counting to adding up', () => {
    c.valueColumn = null;
    c.onValueChange();
    expect(c.agg).toBe('count');
    c.valueColumn = 'Kilos';
    c.onValueChange();
    expect(c.agg).toBe('sum');
  });

  it('a count of a money column is charted as a count, not as pesos', () => {
    c.rowsBy = 'Vendedor';
    c.agg = 'count';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(
      ok({ valueColumn: 'Saldo', result_records: [{ Vendedor: 'Ana', Saldo: 3, '% del total': 100 }] }),
    );
    expect(c.chartValueKey).toBe('Cantidad de filas');
    expect(c.chartRecords[0]['Cantidad de filas']).toBe(3);
    expect(c.valueIsMoney).toBeFalse();
  });

  it('backend-drawn charts are offered only when adding up, and say why', () => {
    c.rowsBy = 'Vendedor';
    c.columnsBy = 'Zona';
    expect(c.chartOptions.map((o) => o.value)).toContain('heatmap');
    c.agg = 'mean';
    expect(c.chartOptions.map((o) => o.value)).not.toContain('heatmap');
    expect(c.chartOptions.map((o) => o.value)).not.toContain('histograma');
    expect(c.svgChartsNote).toContain('solo están con «Sumar»');
  });

  it('a real group named "Total general" in a plain summary is kept', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(
      ok({ valueColumn: 'Saldo', result_records: [{ Vendedor: 'Ana', Saldo: 1 }, { Vendedor: 'Total general', Saldo: 2 }] }),
    );
    expect(c.groupCount).toBe(2);
  });

  describe('"Fijar al tablero"', () => {
    function arm(): void {
      c.rowsBy = 'Vendedor';
      c.build();
      http.expectOne((r) => r.url.endsWith('/summary-table')).flush(
        ok({
          valueColumn: 'Saldo',
          result_records: [
            { Vendedor: 'Ana', Saldo: '$ 300', '% del total': 75, '% acumulado': 75, '80/20': '✓' },
            { Vendedor: 'Luis', Saldo: '$ 100', '% del total': 25, '% acumulado': 100, '80/20': '' },
          ],
        }),
      );
    }

    it('pins the selection on screen (not its numbers) as a chart, a table or a figure', () => {
      const pins: unknown[] = [];
      c.pin.subscribe((p) => pins.push(p));
      expect(c.pinSelection).toBeNull();
      arm();
      c.pinAs('chart');
      c.pinAs('table');
      c.pinFigure(null);
      c.pinFigure('Luis');
      expect(pins.length).toBe(4);
      expect(pins[0]).toEqual({
        kind: 'chart',
        title: 'Suma de Saldo por Vendedor',
        selection: jasmine.objectContaining({ rows: 'Vendedor', valueColumn: 'Saldo', agg: 'sum', topN: 20, chart: 'dona' }),
      });
      expect(pins[2]).toEqual(
        jasmine.objectContaining({ kind: 'kpi', title: 'Suma de Saldo (total)', selection: jasmine.objectContaining({ group: null }) }),
      );
      expect(pins[3]).toEqual(
        jasmine.objectContaining({ kind: 'kpi', title: 'Suma de Saldo: Luis', selection: jasmine.objectContaining({ group: 'Luis' }) }),
      );
    });

    it('«Resaltar»: only the table pin and the Excel carry it; it resets when another selection is armed', () => {
      const pins: { kind: string; selection: { format?: unknown } }[] = [];
      c.pin.subscribe((p) => pins.push(p as never));
      arm();
      c.tableFormat = { kind: 'traffic', low: 1, high: null, highIsRed: true };
      // An incomplete traffic light never goes to the Excel.
      expect(c.exportSelection?.format).toBeNull();
      c.tableFormat = { kind: 'traffic', low: 500, high: 100, highIsRed: true };
      expect(c.exportSelection?.format).toEqual({ kind: 'traffic', low: 100, high: 500, highIsRed: true });
      c.pinAs('chart');
      c.pinAs('table');
      c.pinFigure(null);
      expect(pins[0].selection.format).toBeUndefined();
      expect(pins[1].selection.format).toEqual({ kind: 'traffic', low: 500, high: 100, highIsRed: true });
      expect(pins[2].selection.format).toBeUndefined();
      // The same selection armed again keeps it; another one starts without it.
      c.build();
      http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: [] }));
      expect(c.tableFormat).not.toBeNull();
      c.rowsBy = 'Zona';
      c.build();
      http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: [] }));
      expect(c.tableFormat).toBeNull();
    });

    it('a new filter keeps «Resaltar» (it is recalculated with the new values)', () => {
      arm();
      c.tableFormat = { kind: 'scale' };
      setFilters([{ column: 'Zona', values: ['Norte'] } as never]);
      http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: [] }));
      expect(c.tableFormat).toEqual({ kind: 'scale' });
    });

    it('does not pin when the board is full', () => {
      const pins: unknown[] = [];
      c.pin.subscribe((p) => pins.push(p));
      arm();
      c.pinBlockedReason = 'El tablero ya tiene 12 piezas';
      c.pinAs('chart');
      c.pinFigure(null);
      expect(pins.length).toBe(0);
    });
  });

  describe('varios valores', () => {
    const AGING: ExcelProfileColumn[] = [
      { name: 'Vendedor', type: 'categorica' },
      { name: 'Zona', type: 'categorica' },
      { name: 'Saldo', type: 'numerica' },
      { name: 'Corriente', type: 'numerica' },
      { name: '1 - 30', type: 'numerica' },
      { name: '31 - 60', type: 'numerica' },
      { name: '61 - 90', type: 'numerica' },
      { name: 'Más de 90', type: 'numerica' },
      { name: 'Dias', type: 'numerica' },
    ];

    beforeEach(() => {
      setMoneyColumns(['Saldo', 'Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90']);
      c.profile = { variable: 'df', columns: AGING };
      c.ngOnChanges({ profile: new SimpleChange(null, c.profile, true) });
    });

    function armAging(): void {
      c.rowsBy = 'Vendedor';
      c.valueColumn = 'Corriente';
      for (const v of ['1 - 30', '31 - 60', '61 - 90', 'Más de 90']) {
        c.addValue();
        c.setExtraValue(c.extraValues.length - 1, v);
      }
    }

    it('edades de cartera: one column per value, grouped bars, no %, pinned and exported the same', () => {
      armAging();
      expect(c.buildBlockedReason).toBeNull();
      c.build();
      const req = http.expectOne((r) => r.url.endsWith('/pivot-table'));
      expect(req.request.body).toEqual(
        jasmine.objectContaining({
          rows: ['Vendedor'],
          columnsBy: null,
          values: ['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90'],
          showPercent: false,
        }),
      );
      req.flush(
        ok({
          valueColumn: 'Corriente',
          values: ['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90'],
          totalLabel: 'Total general',
          result_records: [
            { Vendedor: 'Ana', Corriente: '$ 10', '1 - 30': '$ 5', '31 - 60': '$ 0', '61 - 90': '$ 0', 'Más de 90': '$ 1', 'Total general': '$ 16' },
            { Vendedor: 'Total general', Corriente: '$ 10', '1 - 30': '$ 5', '31 - 60': '$ 0', '61 - 90': '$ 0', 'Más de 90': '$ 1', 'Total general': '$ 16' },
          ],
        }),
      );
      expect(c.activeChart).toBe('agrupadas');
      expect(c.seriesKeys).toEqual(['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90']);
      expect(c.chartRecords.length).toBe(1);
      expect(c.cards).toEqual([]);
      expect(c.resultTitle).toBe('Suma de Corriente, 1 - 30, 31 - 60, 61 - 90 y Más de 90 por Vendedor');
      expect(c.chartOptions.map((o) => o.value)).toEqual(['auto', 'agrupadas', 'apiladas']);

      let pinned: unknown = null;
      c.pin.subscribe((p) => (pinned = p));
      c.pinAs('table');
      expect(pinned).toEqual(
        jasmine.objectContaining({
          selection: jasmine.objectContaining({ values: ['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90'] }),
        }),
      );
      expect(c.exportSelection?.values).toEqual(['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90']);
    });

    it('a 7th value is not offered and says why', () => {
      armAging();
      c.addValue();
      expect(c.extraValues.length).toBe(5);
      expect(c.addValueBlockedReason).toContain('6');
      c.addValue();
      expect(c.extraValues.length).toBe(5);
    });

    it('never together with «Columnas por»: the button is off with its reason', () => {
      c.rowsBy = 'Vendedor';
      c.columnsBy = 'Zona';
      expect(c.addValueBlockedReason).toContain('Columnas por');
      c.addValue();
      expect(c.extraValues).toEqual([]);
      c.columnsBy = null;
      c.addValue();
      c.columnsBy = 'Zona';
      expect(c.buildBlockedReason).toContain('Columnas por');
    });

    it('a repeated value blocks the build with a plain reason (no silent single-value table)', () => {
      c.rowsBy = 'Vendedor';
      c.valueColumn = 'Corriente';
      c.extraValues = ['Corriente'];
      expect(c.buildBlockedReason).toBe('Ese valor ya está elegido: elige otra columna o quítalo.');
      c.extraValues = ['1 - 30', '1 - 30'];
      expect(c.buildBlockedReason).toBe('Ese valor ya está elegido: elige otra columna o quítalo.');
      c.build();
      http.expectNone(() => true);
      c.extraValues = ['1 - 30'];
      expect(c.buildBlockedReason).toBeNull();
    });

    it('an added value without a column blocks the build until chosen or removed', () => {
      c.rowsBy = 'Vendedor';
      c.extraValues = [null];
      expect(c.buildBlockedReason).toContain('Elige la columna');
      c.removeValue(0);
      expect(c.buildBlockedReason).toBeNull();
    });
  });
});

describe('ManualBuilderComponent: "Ver las filas"', () => {
  let http: HttpTestingController;
  let c: ManualBuilderComponent;
  let asked: unknown[];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    c = new ManualBuilderComponent(TestBed.inject(NotebookService));
    c.profile = { variable: 'df', columns: COLUMNS };
    c.ngOnChanges({ profile: new SimpleChange(null, c.profile, true) });
    asked = [];
    c.detailRequested.subscribe((r) => asked.push(r));
  });

  afterEach(() => {
    http.verify();
    c.ngOnDestroy();
  });

  it('a cell of the cross table asks for its row and column; the totals row and column add nothing', () => {
    c.rowsBy = 'Vendedor';
    c.columnsBy = 'Zona';
    c.build();
    http.expectOne((r) => r.url.endsWith('/pivot-table')).flush(
      ok({
        valueColumn: 'Saldo',
        totalLabel: 'Total general',
        result_records: [
          { Vendedor: 'Ana', Norte: '$ 1', 'Otros (3)': '$ 2', 'Total general': '$ 3', '% del total': 60 },
          { Vendedor: 'Total general', Norte: '$ 1', 'Otros (3)': '$ 4', 'Total general': '$ 5', '% del total': 100 },
        ],
      }),
    );
    c.onCellClick({ row: { Vendedor: 'Ana' }, column: 'Norte' });
    c.onCellClick({ row: { Vendedor: 'Total general' }, column: 'Otros (3)' });
    c.onCellClick({ row: { Vendedor: 'Ana' }, column: 'Total general' });
    expect(asked).toEqual([
      {
        title: 'Vendedor = Ana · Zona = Norte',
        groups: [
          { column: 'Vendedor', group: 'Ana' },
          { column: 'Zona', group: 'Norte' },
        ],
        valueColumn: 'Saldo',
      },
      {
        title: 'Zona: Otros (3)',
        groups: [{ column: 'Zona', group: 'Otros (3)', rest: ['Norte'] }],
        valueColumn: 'Saldo',
      },
      { title: 'Vendedor = Ana', groups: [{ column: 'Vendedor', group: 'Ana' }], valueColumn: 'Saldo' },
    ]);
  });

  it('a bar of the summary, its "Otros" (without the groups out of the ranking) and a figure card', () => {
    c.rowsBy = 'Vendedor';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(
      ok({
        valueColumn: 'Saldo',
        stdout: '1 de 2 categorías concentran el 80% del total.\nFuera del ranking: Pedro = $ -5 (neto ≤ 0; 1 fila)',
        result_records: [
          { Vendedor: 'Ana', Saldo: '$ 300', '% del total': 75, '% acumulado': 75, '80/20': '✓' },
          { Vendedor: 'Otros (4)', Saldo: '$ 100', '% del total': 25, '% acumulado': 100, '80/20': '' },
        ],
      }),
    );
    c.onChartPick({ label: 'Ana', series: null });
    c.onChartPick({ label: 'Otros (4)', series: null });
    c.openCardRows('Ana');
    expect((asked[0] as { groups: unknown }).groups).toEqual([{ column: 'Vendedor', group: 'Ana' }]);
    expect((asked[1] as { groups: unknown }).groups).toEqual([
      { column: 'Vendedor', group: 'Otros (4)', rest: ['Ana', 'Pedro'] },
    ]);
    expect(asked[2]).toEqual(asked[0]);
  });

  it('nothing is asked while there is no result', () => {
    c.onChartPick({ label: 'Ana', series: null });
    expect(asked).toEqual([]);
  });
});

describe('ManualBuilderComponent: cuadre al peso (13-2)', () => {
  const cuadre = {
    total: 400,
    filas: 6,
    dinero: true,
    decimales: 0,
    sinNumero: 0,
    partes: [
      { tipo: 'mostrados' as const, etiqueta: 'Mostrados', grupos: 2, filas: 5, valor: 400 },
      { tipo: 'vacio' as const, etiqueta: 'Sin Vendedor', grupos: 1, filas: 1, valor: 0 },
    ],
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [SharedModule],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
  });

  afterEach(() => {
    TestBed.inject(HttpTestingController).match(() => true);
    setMoneyColumns(null);
  });

  function buildWith(data: object): HTMLElement {
    const fixture = TestBed.createComponent(ManualBuilderComponent);
    const c = fixture.componentInstance;
    c.profile = { variable: 'df', columns: COLUMNS };
    c.ngOnChanges({ profile: new SimpleChange(null, c.profile, true) });
    c.rowsBy = 'Vendedor';
    c.build();
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/summary-table'))
      .flush(
        ok({
          valueColumn: 'Saldo',
          result_records: [
            { Vendedor: 'Ana', Saldo: '$ 300', '% del total': 75, '% acumulado': 75, '80/20': '✓' },
            { Vendedor: 'Luis', Saldo: '$ 100', '% del total': 25, '% acumulado': 100, '80/20': '' },
          ],
          ...data,
        }),
      );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    fixture.destroy();
    return host;
  }

  it('shows the line under the table when the backend sends a cuadre', () => {
    const host = buildWith({ cuadre });
    const text = host.querySelector('app-cuadre-line [role="note"]')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain('Total del archivo $ 400 · 6 filas');
    expect(text).toContain('Sin Vendedor $ 0 · 1 fila');
  });

  it('shows no line without a cuadre (several values, older backend)', () => {
    expect(buildWith({}).querySelector('app-cuadre-line [role="note"]')).toBeNull();
  });

  it('keeps «Gráfica» folded while it is «Automática», and open once another chart is chosen', () => {
    const fixture = TestBed.createComponent(ManualBuilderComponent);
    const c = fixture.componentInstance;
    c.profile = { variable: 'df', columns: COLUMNS };
    c.ngOnChanges({ profile: new SimpleChange(null, c.profile, true) });
    c.rowsBy = 'Vendedor';
    fixture.detectChanges();
    const details = (fixture.nativeElement as HTMLElement).querySelector('details.mb-chart') as HTMLDetailsElement;
    const summary = details.querySelector('summary')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(details.open).toBeFalse();
    expect(summary).toContain('Gráfica: Automática');
    expect(summary).toContain('opcional');

    c.chart = 'histograma';
    fixture.detectChanges();
    expect(details.open).toBeTrue();
    fixture.destroy();
  });

  it('names the board buttons «Agregar a Mi tablero» once there is a result', () => {
    const host = buildWith({});
    const pin = host.querySelector('.mb-pin')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(pin).toContain('Agregar a Mi tablero:');
    expect(pin).toContain('la gráfica');
    expect(pin).toContain('la tabla');
    expect(pin).not.toContain('Fijar');
  });
});

describe('ManualBuilderComponent con columnas calculadas (13-6)', () => {
  let http: HttpTestingController;
  let c: ManualBuilderComponent;
  const BASE = { variable: 'df', rows: 10, columns: COLUMNS };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    c = new ManualBuilderComponent(TestBed.inject(NotebookService));
    c.profile = BASE;
    c.ngOnChanges({ profile: new SimpleChange(null, BASE, true) });
  });

  afterEach(() => {
    http.verify();
    c.ngOnDestroy();
  });

  function arm(): void {
    c.rowsBy = 'Vendedor';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Saldo', result_records: [] }));
  }

  function change(next: typeof BASE): void {
    const prev = c.profile;
    c.profile = next;
    c.ngOnChanges({ profile: new SimpleChange(prev, next, false) });
  }

  it('mismo archivo con una calculada nueva: conserva lo armado y lo recalcula', () => {
    arm();
    change({ ...BASE, columns: [...COLUMNS, { name: 'Neto', type: 'numerica', computed: true }] });
    expect(c.rowsBy).toBe('Vendedor');
    const req = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(req.request.body).toEqual(jasmine.objectContaining({ columns: ['Vendedor'], valueColumn: 'Saldo' }));
    req.flush(ok({ valueColumn: 'Saldo', result_records: [] }));
    expect(c.numericColumns.map((col) => col.name)).toContain('Neto');
    expect(c.usesColumn('Saldo')).toBeTrue();
    expect(c.usesColumn('Neto')).toBeFalse();
  });

  it('si lo armado usaba una columna que ya no está, empieza de nuevo', () => {
    c.valueColumn = 'Neto';
    change({ ...BASE, columns: [...COLUMNS, { name: 'Neto', type: 'numerica', computed: true }] });
    c.rowsBy = 'Vendedor';
    c.valueColumn = 'Neto';
    c.build();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok({ valueColumn: 'Neto', result_records: [] }));
    change(BASE);
    expect(c.result).toBeNull();
    expect(c.valueColumn).toBe('Saldo');
  });

  it('otro archivo: empieza de nuevo', () => {
    arm();
    change({ ...BASE, rows: 99 });
    expect(c.result).toBeNull();
    http.expectNone((r) => r.url.endsWith('/summary-table'));
  });
});
