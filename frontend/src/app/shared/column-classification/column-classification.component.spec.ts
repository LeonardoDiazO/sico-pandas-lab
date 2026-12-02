import { of } from 'rxjs';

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
