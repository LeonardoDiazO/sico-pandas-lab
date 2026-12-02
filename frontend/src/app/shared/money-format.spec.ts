import { formatValue } from './pareto-data';
import { getMoneyColumns, looksLikeMoney, looksLikeMoneyByName, setMoneyColumns } from './money-format';

describe('looksLikeMoney (whole words, mirrors chart_builder._looks_like_money)', () => {
  it('no longer matches keywords hidden inside other words', () => {
    for (const name of ['Inventario', 'Clientes activa', 'Cuenta privada', 'Iniciativa', 'Tasa nominativa']) {
      expect(looksLikeMoney(name)).withContext(name).toBeFalse();
    }
  });

  it('matches whole words, plurals, separators and camelCase', () => {
    for (const name of ['Valor Total', 'Ventas', 'valor_neto', 'precio-unitario', 'totalVentas', 'Neto']) {
      expect(looksLikeMoney(name)).withContext(name).toBeTrue();
    }
  });

  it('keeps the space-split header and the "cantidad" override', () => {
    expect(looksLikeMoney('N E T O')).toBeTrue();
    expect(looksLikeMoney('Cantidad Venta')).toBeFalse();
  });
});

describe('money registry ("Es dinero" marks from step 2)', () => {
  afterEach(() => setMoneyColumns(null));

  it('the explicit list overrides the name heuristic everywhere', () => {
    expect(looksLikeMoney('Kilos')).toBeFalse();
    setMoneyColumns(['Kilos']);
    expect(looksLikeMoney('Kilos')).toBeTrue();
    expect(looksLikeMoney('Valor Total')).toBeFalse();
    expect(formatValue(1234567, 'Kilos')).toBe(`$ ${(1234567).toLocaleString('es-CO')}`);
    expect(getMoneyColumns()).toEqual(['Kilos']);
  });

  it('without a list the heuristic applies, with the new words', () => {
    expect(getMoneyColumns()).toBeNull();
    for (const name of ['Total', 'Vr. Unitario', 'Comisión', 'Retención', 'Sueldo']) {
      expect(looksLikeMoney(name)).withContext(name).toBeTrue();
    }
    expect(looksLikeMoney('% del total')).toBeFalse();
    expect(looksLikeMoneyByName('Total')).toBeTrue();
  });
});
