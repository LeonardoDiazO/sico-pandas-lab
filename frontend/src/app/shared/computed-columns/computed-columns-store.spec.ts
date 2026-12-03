import { ComputedColumnDef } from '../../models/api.models';
import {
  COMPUTED_STORAGE_KEY,
  defaultMoney,
  describeDef,
  forgetComputed,
  nameProblem,
  operandsOf,
  saveComputed,
  savedComputed,
  suggestedName,
  withComputed,
} from './computed-columns-store';

const PROFILE = {
  variable: 'df',
  rows: 519,
  uploadId: 'u1',
  columns: [
    { name: 'Saldo', type: 'numerica' as const },
    { name: 'Valor', type: 'numerica' as const },
  ],
};
const NETO: ComputedColumnDef = { name: 'Neto', op: 'subtract', a: 'Saldo', b: 'Valor', role: 'metrica', money: true };

describe('computed-columns-store (13-6)', () => {
  afterEach(() => forgetComputed());

  it('nombre: mismos textos que el servidor', () => {
    const taken = ['Saldo', 'Valor'];
    expect(nameProblem('', taken)).toBe('Escribe un nombre para la columna.');
    expect(nameProblem('x'.repeat(61), taken)).toContain('como máximo 60');
    expect(nameProblem('  saldo ', taken)).toBe('Ya hay una columna llamada «Saldo»: elige otro nombre.');
    expect(nameProblem('total general', taken)).toBe('«Total general» es un nombre que usan las tablas: elige otro.');
    expect(nameProblem("x'); import os #", taken)).toBeNull();
  });

  it('fórmula en palabras y nombre sugerido', () => {
    expect(describeDef(NETO)).toBe('Saldo − Valor');
    expect(describeDef({ ...NETO, op: 'percent', a: 'Desc', b: 'Venta' })).toBe('Desc como % de Venta');
    expect(describeDef({ ...NETO, op: 'days', a: 'F.Vencto', b: undefined }, '2026-12-02')).toBe(
      'Días desde F.Vencto hasta hoy (02/12/2026)',
    );
    expect(suggestedName({ op: 'divide', a: 'Saldo', b: 'Valor' })).toBe('Saldo ÷ Valor');
    expect(suggestedName({ op: 'days', a: 'F.Vencto', until: { kind: 'date', date: '2026-10-31' } })).toBe(
      'Días desde F.Vencto hasta el 31/10/2026',
    );
    expect(suggestedName({ op: 'add', a: 'x'.repeat(40), b: 'y'.repeat(40) }).length).toBeLessThanOrEqual(60);
  });

  it('«Es dinero» por defecto según la fórmula', () => {
    expect(defaultMoney('subtract', true, false)).toBeTrue();
    expect(defaultMoney('add', false, false)).toBeFalse();
    expect(defaultMoney('divide', true, false)).toBeTrue();
    expect(defaultMoney('divide', true, true)).toBeFalse();
    expect(defaultMoney('percent', true, true)).toBeFalse();
    expect(defaultMoney('days', true, true)).toBeFalse();
  });

  it('se guardan por archivo; otro archivo o datos dañados empiezan sin calculadas', () => {
    saveComputed(PROFILE, [NETO]);
    expect(savedComputed(PROFILE)).toEqual([NETO]);
    // El perfil con la calculada sigue siendo el mismo archivo.
    expect(savedComputed(withComputed(PROFILE, [{ name: 'Neto', type: 'numerica', computed: true }]))).toEqual([NETO]);
    expect(savedComputed({ ...PROFILE, uploadId: 'u2' })).toEqual([]);
    localStorage.setItem(COMPUTED_STORAGE_KEY, JSON.stringify({ fileKey: 'x', columns: 'nada' }));
    expect(savedComputed(PROFILE)).toEqual([]);
    localStorage.setItem(COMPUTED_STORAGE_KEY, 'no es json');
    expect(savedComputed(PROFILE)).toEqual([]);
    saveComputed(PROFILE, [{ ...NETO, op: 'eval' as never }]);
    expect(savedComputed(PROFILE)).toEqual([]);
    saveComputed(PROFILE, []);
    expect(localStorage.getItem(COMPUTED_STORAGE_KEY)).toBeNull();
  });

  it('operandos y perfil con calculadas al final', () => {
    expect(operandsOf(NETO)).toEqual(['Saldo', 'Valor']);
    expect(operandsOf({ ...NETO, op: 'days', until: { kind: 'column', column: 'Fecha' } })).toEqual(['Saldo', 'Fecha']);
    expect(withComputed(PROFILE, [])).toBe(PROFILE);
    const next = withComputed(PROFILE, [{ name: 'Neto', type: 'numerica', computed: true }]);
    expect(next.columns.map((c) => c.name)).toEqual(['Saldo', 'Valor', 'Neto']);
    expect(next.uploadId).toBe('u1');
  });

  it('el nombre se mide como el servidor y no admite saltos de línea', () => {
    const emoji = '\u{1F4B0}';
    expect(nameProblem(emoji.repeat(60), [])).toBeNull();
    expect(nameProblem(emoji.repeat(61), [])).toContain('como máximo 60');
    expect(nameProblem('Neto\nfinal', [])).toBe('El nombre no puede tener saltos de línea ni tabulaciones.');
    expect(nameProblem('Neto\tfinal', [])).toBe('El nombre no puede tener saltos de línea ni tabulaciones.');
  });
});
