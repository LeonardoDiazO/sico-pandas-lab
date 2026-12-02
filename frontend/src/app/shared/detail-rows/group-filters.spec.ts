import {
  axisGroup,
  blockRequest,
  cellRequest,
  chartRequest,
  DetailContext,
  describeGroups,
  kpiRequest,
  outOfRankingLabels,
} from './group-filters';

const PIVOT: DetailContext = {
  rows: 'Vendedor',
  columnsBy: 'Subzona',
  valueColumn: 'Saldo',
  agg: 'sum',
  values: null,
  dateColumns: ['Fecha'],
  pivot: true,
  totalLabel: 'Total general',
  rowLabels: ['A', 'B', 'Otros (12)'],
  columnLabels: ['N', 'S', 'Otros (3)'],
  outOfRanking: [],
};

describe('group filters ("Ver las filas")', () => {
  it('a cross cell is its row AND its column; the "Total general" column is only the row', () => {
    const cell = cellRequest(PIVOT, 'A', 'S');
    expect(cell.groups).toEqual([
      { column: 'Vendedor', group: 'A' },
      { column: 'Subzona', group: 'S' },
    ]);
    expect(cell.valueColumn).toBe('Saldo');
    expect(cell.title).toBe('Vendedor = A · Subzona = S');
    expect(cellRequest(PIVOT, 'A', 'Total general').groups).toEqual([{ column: 'Vendedor', group: 'A' }]);
    expect(cellRequest(PIVOT, 'A', '% del total').groups).toEqual([{ column: 'Vendedor', group: 'A' }]);
  });

  it('the "Total general" row has no row condition', () => {
    expect(cellRequest(PIVOT, 'Total general', 'N').groups).toEqual([{ column: 'Subzona', group: 'N' }]);
    expect(cellRequest(PIVOT, 'Total general', 'Total general').groups).toEqual([]);
    expect(cellRequest(PIVOT, 'Total general', 'Total general').title).toBe('Todas las filas filtradas');
  });

  it('"Otros (k)" opens everything that is not shown, on either axis', () => {
    const rows = cellRequest(PIVOT, 'Otros (12)', 'Otros (3)');
    expect(rows.groups).toEqual([
      { column: 'Vendedor', group: 'Otros (12)', rest: ['A', 'B'] },
      { column: 'Subzona', group: 'Otros (3)', rest: ['N', 'S'] },
    ]);
    expect(rows.title).toBe('Vendedor: Otros (12) · Subzona: Otros (3)');
  });

  it('a month axis keys by month, "(sin fecha)" included; "Antes de" opens the older months', () => {
    const ctx: DetailContext = {
      ...PIVOT,
      rows: 'Fecha',
      columnsBy: null,
      rowLabels: ['Antes de 2026-01 (4 meses)', '2026-01', '2026-02', '(sin fecha)'],
      columnLabels: [],
    };
    expect(cellRequest(ctx, '2026-02', 'Total general').groups).toEqual([
      { column: 'Fecha', group: '2026-02', month: true },
    ]);
    expect(cellRequest(ctx, '(sin fecha)', null).groups).toEqual([
      { column: 'Fecha', group: '(sin fecha)', month: true },
    ]);
    expect(cellRequest(ctx, 'Antes de 2026-01 (4 meses)', null).groups).toEqual([
      { column: 'Fecha', group: 'Antes de 2026-01 (4 meses)', month: true, rest: ['2026-01', '2026-02', '(sin fecha)'] },
    ]);
  });

  it('a summary\'s "Otros" leaves the groups out of the ranking out too', () => {
    const ctx: DetailContext = {
      ...PIVOT,
      columnsBy: null,
      pivot: false,
      rowLabels: ['A', 'B', 'Otros (3)'],
      outOfRanking: ['(vacío)', 'Z'],
    };
    expect(cellRequest(ctx, 'Otros (3)', 'Saldo').groups).toEqual([
      { column: 'Vendedor', group: 'Otros (3)', rest: ['A', 'B', '(vacío)', 'Z'] },
    ]);
    // A real group called "Total general" in a summary is a group like any other.
    expect(cellRequest(ctx, 'Total general', 'Saldo').groups.length).toBe(1);
  });

  it('counting has no sum; several values sum the clicked value', () => {
    expect(cellRequest({ ...PIVOT, agg: 'count', valueColumn: null }, 'A', 'N').valueColumn).toBeNull();
    // An average is not the sum of its rows: no total in the dialog.
    expect(cellRequest({ ...PIVOT, agg: 'mean' }, 'A', 'N').valueColumn).toBeNull();
    expect(kpiRequest({ ...PIVOT, agg: 'mean' }, null).valueColumn).toBeNull();
    const multi: DetailContext = { ...PIVOT, columnsBy: null, values: ['Corriente', '1 - 30'], columnLabels: [] };
    const cell = cellRequest(multi, 'A', '1 - 30');
    expect(cell.valueColumn).toBe('1 - 30');
    expect(cell.groups).toEqual([{ column: 'Vendedor', group: 'A' }]);
    expect(cellRequest(multi, 'A', 'Total general').valueColumn).toBeNull();
  });

  it('a chart pick: grouped bars carry the series; the donut\'s own "Otros" opens the rest', () => {
    expect(chartRequest(PIVOT, { label: 'B', series: 'N' }).groups).toEqual([
      { column: 'Vendedor', group: 'B' },
      { column: 'Subzona', group: 'N' },
    ]);
    const donut = chartRequest({ ...PIVOT, columnsBy: null }, { label: 'Otros (1)', series: null, shownLabels: ['A'] });
    expect(donut.groups).toEqual([{ column: 'Vendedor', group: 'Otros (1)', rest: ['A'] }]);
  });

  it('a total figure is every filtered row; a group figure is its group', () => {
    expect(kpiRequest(PIVOT, null)).toEqual({ title: 'Todas las filas filtradas', groups: [], valueColumn: 'Saldo' });
    expect(kpiRequest({ ...PIVOT, pivot: false }, 'A').groups).toEqual([{ column: 'Vendedor', group: 'A' }]);
  });

  it('step 3 cards and the out-of-ranking lines of a summary', () => {
    const req = blockRequest('Cliente', 'Otros (80)', ['C0', 'C1', 'Otros (80)'], ['(vacío)'], 'Saldo');
    expect(req.groups).toEqual([{ column: 'Cliente', group: 'Otros (80)', rest: ['C0', 'C1', '(vacío)'] }]);
    expect(outOfRankingLabels('3 de 5 categorías concentran el 80% del total.\nFuera del ranking: X = $ -5 (neto ≤ 0; 2 filas)')).toEqual(['X']);
    expect(axisGroup('Zona', '', [], false)).toEqual({ column: 'Zona', group: '' });
    expect(describeGroups([{ column: 'Zona', group: '' }])).toBe('Zona = (vacío)');
  });
});
