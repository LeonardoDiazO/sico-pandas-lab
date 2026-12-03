import { of, Subject, throwError } from 'rxjs';

import { getMoneyColumns, looksLikeMoney, setMoneyColumns } from '../money-format';

import { NotebookService } from '../../notebook/services/notebook.service';
import { ColumnClassificationComponent, suggestAggregation } from './column-classification.component';

describe('ColumnClassificationComponent aggregation', () => {
  afterEach(() => setMoneyColumns(null));

  it('suggests averaging rates and prices, summing everything else', () => {
    expect(suggestAggregation('Precio unitario')).toBe('mean');
    expect(suggestAggregation('% descuento')).toBe('mean');
    expect(suggestAggregation('Tasa de cambio')).toBe('mean');
    expect(suggestAggregation('Valor neto')).toBe('sum');
  });

  it('averages days, ages and terms, but adds up aging buckets', () => {
    expect(suggestAggregation('Dias')).toBe('mean');
    expect(suggestAggregation('Días mora')).toBe('mean');
    expect(suggestAggregation('Edad')).toBe('mean');
    expect(suggestAggregation('Plazo')).toBe('mean');
    expect(suggestAggregation('1 - 30 días')).toBe('sum');
    expect(suggestAggregation('Más de 90')).toBe('sum');
    expect(suggestAggregation('Vendedor')).toBe('sum');
  });

  it('gives every suggested métrica an aggregation and sends it on confirm', () => {
    const notebook = {
      classifyColumns: () =>
        of({
          success: true,
          status: 200,
          message: 'ok',
          data: {
            usedAssistant: false,
            classifications: [
              { name: 'Cliente', role: 'dimension' },
              { name: 'Precio', role: 'metrica' },
              { name: 'Neto', role: 'metrica' },
            ],
          },
        }),
    } as unknown as NotebookService;
    const component = new ColumnClassificationComponent(notebook);
    component.profile = { variable: 'df', columns: [] };
    component.fetchSuggestion();
    let sent: unknown = null;
    component.confirmed.subscribe((c) => (sent = c));

    component.setAgg('Neto', 'count');
    component.confirm();

    expect(sent).toEqual([
      { name: 'Cliente', role: 'dimension' },
      { name: 'Precio', role: 'metrica', agg: 'mean' },
      { name: 'Neto', role: 'metrica', agg: 'count' },
    ]);
  });
});

describe('ColumnClassificationComponent "Es dinero"', () => {
  afterEach(() => setMoneyColumns(null));

  function make() {
    const notebook = {
      classifyColumns: () =>
        of({
          success: true,
          status: 200,
          message: 'ok',
          data: {
            usedAssistant: false,
            classifications: [
              { name: 'Cliente', role: 'dimension' },
              { name: 'Total', role: 'metrica' },
              { name: 'Kilos', role: 'metrica' },
            ],
          },
        }),
    } as unknown as NotebookService;
    const component = new ColumnClassificationComponent(notebook);
    component.profile = {
      variable: 'df',
      columns: [
        { name: 'Cliente', type: 'categorica' },
        { name: 'Total', type: 'numerica', money: true },
        { name: 'Kilos', type: 'numerica', money: false },
      ],
    };
    component.fetchSuggestion();
    return component;
  }

  it('starts from the upload suggestion and publishes it to the money registry', () => {
    const c = make();
    expect(c.isNumeric('Cliente')).toBeFalse();
    expect(c.moneyColumns).toEqual(['Total']);
    expect(getMoneyColumns()).toEqual(['Total']);
  });

  it('marking "Kilos" as money changes every money decision and counts as a change', () => {
    const c = make();
    c.confirm();
    c.setMoney('Kilos', true);
    expect(looksLikeMoney('Kilos')).toBeTrue();
    expect(c.isChanged('Kilos')).toBeTrue();
    expect(c.dirty).toBeTrue();
    c.resetToSuggestion();
    expect(looksLikeMoney('Kilos')).toBeFalse();
  });
});

describe('ColumnClassificationComponent aging buckets and examples', () => {
  afterEach(() => setMoneyColumns(null));

  function make(columns: { name: string; type: 'categorica' | 'numerica'; money?: boolean; sampleValues?: string[] }[]) {
    const notebook = {
      classifyColumns: () =>
        of({
          success: true,
          status: 200,
          message: 'ok',
          data: { usedAssistant: false, classifications: columns.map((c) => ({ name: c.name, role: 'metrica' })) },
        }),
    } as unknown as NotebookService;
    const component = new ColumnClassificationComponent(notebook);
    component.profile = { variable: 'df', columns };
    component.fetchSuggestion();
    return component;
  }

  it('marks aging buckets as money when the file has another money column', () => {
    const c = make([
      { name: 'Saldo', type: 'numerica' },
      { name: 'Corriente', type: 'numerica' },
      { name: '1 - 30', type: 'numerica' },
      { name: 'Más de 90', type: 'numerica' },
      { name: 'Dias', type: 'numerica' },
    ]);
    expect(c.moneyColumns.sort()).toEqual(['1 - 30', 'Corriente', 'Más de 90', 'Saldo']);
    expect(c.classifications.find((x) => x.name === 'Dias')?.agg).toBe('mean');
  });

  it('does not mark aging buckets when the file has no money', () => {
    const c = make([
      { name: '1 - 30', type: 'numerica' },
      { name: 'Kilos', type: 'numerica' },
    ]);
    expect(c.moneyColumns).toEqual([]);
  });

  it('shows up to 3 example values per column', () => {
    const c = make([{ name: 'Zona', type: 'categorica', sampleValues: ['COSTA NORTE', 'CARIBE', ' ', 'CENTRO', 'SUR'] }]);
    expect(c.examples('Zona')).toBe('COSTA NORTE · CARIBE · CENTRO');
    expect(c.examples('Otra')).toBeNull();
  });
});

describe('ColumnClassificationComponent «Tipo de reporte» (13-7)', () => {
  afterEach(() => setMoneyColumns(null));

  // Columnas como las de una cartera por edades (perfil de cxc_rptvzd_ADMON.xls).
  const carteraColumns = [
    { name: 'Razon Social', type: 'categorica' as const, uniqueRatio: 0.19 },
    { name: 'Representante legal', type: 'categorica' as const, uniqueRatio: 0.19 },
    { name: 'Corriente', type: 'numerica' as const, uniqueRatio: 0.002 },
    { name: '1 - 30', type: 'numerica' as const, uniqueRatio: 0.07 },
    { name: '31 - 60', type: 'numerica' as const, uniqueRatio: 0.05 },
    { name: 'Saldo', type: 'numerica' as const, uniqueRatio: 0.5 },
  ];

  function make(
    columns: { name: string; type: 'categorica' | 'numerica' | 'fecha'; uniqueRatio?: number }[],
    roles: { name: string; role: string }[],
  ) {
    const notebook = {
      classifyColumns: () =>
        of({ success: true, status: 200, message: 'ok', data: { usedAssistant: false, classifications: roles } }),
    } as unknown as NotebookService;
    const component = new ColumnClassificationComponent(notebook);
    component.profile = { variable: 'df', columns };
    const emitted: string[] = [];
    component.reportTypeChange.subscribe((t) => emitted.push(t));
    component.fetchSuggestion();
    return { component, emitted };
  }

  it('offers the detected type, applies its roles only when accepted and marks them as changed', () => {
    const { component, emitted } = make(carteraColumns, [
      { name: 'Razon Social', role: 'dimension' },
      { name: 'Representante legal', role: 'dimension' },
      { name: 'Corriente', role: 'descartar' },
      { name: '1 - 30', role: 'metrica' },
      { name: '31 - 60', role: 'metrica' },
      { name: 'Saldo', role: 'identificador' },
    ]);

    expect(component.offerText).toBe('Parece un reporte de cartera por edades (por Corriente, 1 - 30, 31 - 60).');
    // Offered, never applied by itself.
    expect(component.classifications.find((c) => c.name === 'Saldo')?.role).toBe('identificador');

    component.useDetected();

    expect(emitted).toEqual(['cartera']);
    expect(component.reportType).toBe('cartera');
    expect(component.offerText).toBeNull();
    expect(component.classifications.find((c) => c.name === 'Corriente')).toEqual({ name: 'Corriente', role: 'metrica', agg: 'sum' });
    expect(component.classifications.find((c) => c.name === 'Saldo')?.role).toBe('metrica');
    expect(component.isChanged('Saldo')).toBeTrue();
    expect(component.isChanged('Razon Social')).toBeFalse();
  });

  it('«No, gracias» hides the offer and changes nothing', () => {
    const { component, emitted } = make(carteraColumns, carteraColumns.map((c) => ({ name: c.name, role: 'dimension' })));
    component.dismissOffer();
    expect(component.offerText).toBeNull();
    expect(component.reportType).toBe('ninguno');
    expect(emitted).toEqual([]);
    expect(component.modifiedFromSuggestion).toBeFalse();
  });

  it('shows no offer when nothing fits and the list stays at «Ninguno»', () => {
    const { component } = make(
      [
        { name: 'A', type: 'categorica', uniqueRatio: 0.1 },
        { name: 'B', type: 'categorica', uniqueRatio: 0.2 },
        { name: 'Medida 1', type: 'numerica', uniqueRatio: 0.5 },
      ],
      [
        { name: 'A', role: 'dimension' },
        { name: 'B', role: 'dimension' },
        { name: 'Medida 1', role: 'metrica' },
      ],
    );
    expect(component.detected).toBeNull();
    expect(component.offerText).toBeNull();
    expect(component.reportType).toBe('ninguno');
    expect(component.modifiedFromSuggestion).toBeFalse();
  });

  it('«Volver a la sugerencia» leaves the template', () => {
    const { component, emitted } = make(carteraColumns, carteraColumns.map((c) => ({ name: c.name, role: 'dimension' })));
    component.chooseReportType('cartera');
    expect(component.modifiedFromSuggestion).toBeTrue();

    component.resetToSuggestion();

    expect(component.reportType).toBe('ninguno');
    expect(component.modifiedFromSuggestion).toBeFalse();
    expect(emitted).toEqual(['cartera', 'ninguno']);
  });

  it('brings back the type chosen before a reload, with its roles and without announcing it again', () => {
    const notebook = {
      classifyColumns: () =>
        of({
          success: true,
          status: 200,
          message: 'ok',
          data: { usedAssistant: false, classifications: carteraColumns.map((c) => ({ name: c.name, role: 'dimension' })) },
        }),
    } as unknown as NotebookService;
    const component = new ColumnClassificationComponent(notebook);
    component.profile = { variable: 'df', columns: carteraColumns };
    component.reportTypeToRestore = 'cartera';
    const emitted: string[] = [];
    component.reportTypeChange.subscribe((t) => emitted.push(t));
    component.fetchSuggestion();

    expect(component.reportType).toBe('cartera');
    expect(component.classifications.find((c) => c.name === 'Saldo')?.role).toBe('metrica');
    expect(emitted).toEqual([]);
  });

  it('switching type starts from the roles before any type, and «Ninguno» puts them back', () => {
    const columns = [...carteraColumns, { name: 'Venta Neta', type: 'numerica' as const, uniqueRatio: 0.6 }];
    const { component, emitted } = make(
      columns,
      columns.map((c) => ({ name: c.name, role: c.name === 'Venta Neta' ? 'metrica' : 'identificador' })),
    );
    component.setRole('Representante legal', 'descartar'); // a change by hand before any type
    component.chooseReportType('cartera');
    expect(component.classifications.find((c) => c.name === 'Corriente')?.role).toBe('metrica');

    component.chooseReportType('ventas');
    // Cartera's buckets and Saldo go back to what they were.
    expect(component.classifications.find((c) => c.name === 'Corriente')?.role).toBe('identificador');
    expect(component.classifications.find((c) => c.name === 'Saldo')?.role).toBe('identificador');
    expect(component.classifications.find((c) => c.name === 'Venta Neta')?.role).toBe('metrica');

    component.chooseReportType('ninguno');
    expect(component.classifications.find((c) => c.name === 'Venta Neta')?.role).toBe('metrica');
    expect(component.classifications.find((c) => c.name === 'Corriente')?.role).toBe('identificador');
    expect(component.classifications.find((c) => c.name === 'Representante legal')?.role).toBe('descartar');
    expect(component.isChanged('Corriente')).toBeFalse();
    expect(emitted).toEqual(['cartera', 'ventas', 'ninguno']);
  });

  it('when the suggestion fails, the list keeps the type kept in «Mi tablero»', () => {
    const notebook = { classifyColumns: () => throwError(() => new Error('x')) } as unknown as NotebookService;
    const component = new ColumnClassificationComponent(notebook);
    component.profile = { variable: 'df', columns: carteraColumns };
    component.reportTypeToRestore = 'cartera';
    component.fetchSuggestion();
    expect(component.errorMessage).toBeTruthy();
    expect(component.reportType).toBe('cartera');
  });
});

describe('ColumnClassificationComponent.applyShared (13-8)', () => {
  afterEach(() => setMoneyColumns(null));

  const suggestion = {
    success: true,
    status: 200,
    message: 'ok',
    data: {
      usedAssistant: false,
      classifications: [
        { name: 'Zona', role: 'dimension' },
        { name: 'Dias', role: 'metrica' },
        { name: 'Saldo', role: 'metrica' },
        { name: 'Nueva', role: 'descartar' },
      ],
    },
  };
  const columns = [
    { name: 'Zona', type: 'categorica' as const },
    { name: 'Dias', type: 'numerica' as const },
    { name: 'Saldo', type: 'numerica' as const, money: false },
    { name: 'Nueva', type: 'numerica' as const, money: true },
  ];

  it('waits for the suggestion, applies roles/summary/money on existing columns and confirms', async () => {
    const pending = new Subject<typeof suggestion>();
    const notebook = { classifyColumns: () => pending.asObservable() } as unknown as NotebookService;
    const c = new ColumnClassificationComponent(notebook);
    c.profile = { variable: 'df', columns };
    c.fetchSuggestion();
    let sent: unknown = null;
    c.confirmed.subscribe((x) => (sent = x));

    const result = c.applyShared(
      [
        { name: 'Dias', role: 'dimension' },
        { name: 'Saldo', role: 'metrica', agg: 'mean' },
        { name: 'No existe', role: 'metrica' },
      ],
      { Saldo: true, 'No existe': true },
      'cartera',
    );
    expect(sent).toBeNull();
    pending.next(suggestion);
    pending.complete();
    const confirmed = await result;

    expect(confirmed).toEqual([
      { name: 'Zona', role: 'dimension' },
      { name: 'Dias', role: 'dimension', agg: undefined },
      { name: 'Saldo', role: 'metrica', agg: 'mean' },
      { name: 'Nueva', role: 'descartar' },
    ]);
    expect(sent).toEqual(confirmed);
    expect(c.reportType).toBe('cartera');
    // «Nueva» (no estaba en el guardado) conserva su sugerencia de dinero.
    expect(getMoneyColumns()?.sort()).toEqual(['Nueva', 'Saldo']);
    expect(c.dirty).toBeFalse();
  });

  it('confirms nothing when a Dimensión or Métrica would be missing', async () => {
    const notebook = { classifyColumns: () => of(suggestion) } as unknown as NotebookService;
    const c = new ColumnClassificationComponent(notebook);
    c.profile = { variable: 'df', columns };
    c.fetchSuggestion();
    let sent: unknown = null;
    c.confirmed.subscribe((x) => (sent = x));
    const confirmed = await c.applyShared(
      [
        { name: 'Dias', role: 'descartar' },
        { name: 'Saldo', role: 'descartar' },
      ],
      {},
    );
    expect(confirmed).toBeNull();
    expect(sent).toBeNull();
  });

  it('returns null when the suggestion failed', async () => {
    const notebook = { classifyColumns: () => throwError(() => new Error('x')) } as unknown as NotebookService;
    const c = new ColumnClassificationComponent(notebook);
    c.profile = { variable: 'df', columns };
    c.fetchSuggestion();
    expect(await c.applyShared([{ name: 'Zona', role: 'dimension' }], {})).toBeNull();
  });

  it('stops waiting (null) when the component is destroyed during the suggestion', async () => {
    const pending = new Subject<typeof suggestion>();
    const notebook = { classifyColumns: () => pending.asObservable() } as unknown as NotebookService;
    const c = new ColumnClassificationComponent(notebook);
    c.profile = { variable: 'df', columns };
    c.fetchSuggestion();
    const result = c.applyShared([{ name: 'Zona', role: 'dimension' }], {});
    c.ngOnDestroy();
    expect(await result).toBeNull();
  });

  it('stops waiting (null) when another file replaces the suggestion in flight', async () => {
    const first = new Subject<typeof suggestion>();
    const second = new Subject<typeof suggestion>();
    const queue = [first, second];
    const notebook = { classifyColumns: () => queue.shift()!.asObservable() } as unknown as NotebookService;
    const c = new ColumnClassificationComponent(notebook);
    c.profile = { variable: 'df', columns };
    c.fetchSuggestion();
    let sent: unknown = null;
    c.confirmed.subscribe((x) => (sent = x));
    const result = c.applyShared([{ name: 'Zona', role: 'dimension' }], {});
    c.profile = { variable: 'df', columns: [...columns] };
    c.fetchSuggestion();
    expect(await result).toBeNull();
    expect(sent).toBeNull();
  });
});

