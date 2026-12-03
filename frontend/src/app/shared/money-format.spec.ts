import { formatValue } from './pareto-data';
import {
  getMoneyColumns,
  looksLikeMoney,
  looksLikeMoneyByName,
  moneyColumnsChanged,
  setComputedMoney,
  setMoneyColumns,
} from './money-format';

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

describe('setComputedMoney (columnas calculadas, 13-6)', () => {
  afterEach(() => {
    setComputedMoney([], []);
    setMoneyColumns(null);
  });

  it('sent = step-2 marks − unmarked computed ∪ marked computed', () => {
    setMoneyColumns(['Saldo', 'Valor', 'Saldo − Valor']);
    setComputedMoney(['Neto'], ['Neto', 'Saldo − Valor']);
    expect(getMoneyColumns()?.sort()).toEqual(['Neto', 'Saldo', 'Valor']);
    expect(looksLikeMoney('Saldo − Valor')).toBeFalse();
    expect(looksLikeMoney('Neto')).toBeTrue();
  });

  it('step 2 publishing its marks again keeps the computed ones', () => {
    setComputedMoney(['Neto'], ['Neto']);
    setMoneyColumns(['Saldo']);
    expect(getMoneyColumns()?.sort()).toEqual(['Neto', 'Saldo']);
  });

  it('before step 2 uses the upload suggestion, and ([], []) forgets', () => {
    setComputedMoney(['Neto'], ['Neto', 'Días'], ['Saldo']);
    expect(getMoneyColumns()?.sort()).toEqual(['Neto', 'Saldo']);
    setComputedMoney([], []);
    expect(getMoneyColumns()).toBeNull();
  });

  it('announces only real changes', () => {
    let fired = 0;
    const sub = moneyColumnsChanged.subscribe(() => fired++);
    setComputedMoney(['Neto'], ['Neto'], []);
    setComputedMoney(['Neto'], ['Neto'], []);
    sub.unsubscribe();
    expect(fired).toBe(1);
  });
});
