import { TestBed } from '@angular/core/testing';

import { Cuadre } from '../../models/api.models';
import { CuadreLineComponent, formatCuadreValue } from './cuadre-line.component';

function cuadre(extra: Partial<Cuadre> = {}): Cuadre {
  return {
    metrica: 'Saldo',
    agg: 'sum',
    dimension: 'Subzona',
    filtrado: false,
    total: 427576949,
    filas: 519,
    dinero: true,
    decimales: 0,
    sinNumero: 0,
    partes: [
      { tipo: 'mostrados', etiqueta: 'Mostrados', grupos: 6, filas: 494, valor: 427577000 },
      { tipo: 'neto', etiqueta: 'Fuera del ranking (neto ≤ 0) (3)', grupos: 3, filas: 20, valor: -100 },
      { tipo: 'otros', etiqueta: 'Otros (4)', grupos: 4, filas: 4, valor: 49 },
      { tipo: 'vacio', etiqueta: 'Sin Subzona', grupos: 1, filas: 1, valor: 0 },
    ],
    ...extra,
  };
}

function render(value: Cuadre | null): HTMLElement {
  TestBed.configureTestingModule({ declarations: [CuadreLineComponent] });
  const fixture = TestBed.createComponent(CuadreLineComponent);
  fixture.componentInstance.cuadre = value;
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('CuadreLineComponent', () => {
  it('writes the backend figures as they come: total = parts, in plain words', () => {
    const host = render(cuadre());
    const note = host.querySelector('[role="note"]')!;
    const text = note.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('Total del archivo $ 427.576.949 · 519 filas =');
    expect(text).toContain('Mostrados $ 427.577.000 · 494 filas');
    expect(text).toContain('+ Fuera del ranking (neto ≤ 0) (3) $ -100 · 20 filas');
    expect(text).toContain('+ Otros (4) $ 49 · 4 filas');
    expect(text).toContain('+ Sin Subzona $ 0 · 1 fila');
  });

  it('says "con los filtros" and notes the rows without a number', () => {
    const host = render(cuadre({ filtrado: true, sinNumero: 3 }));
    expect(host.textContent).toContain('Total del archivo (con los filtros)');
    expect(host.querySelector('.cuadre-note')!.textContent).toContain('3 filas sin número en Saldo (cuentan $ 0)');
  });

  it('shows nothing without a cuadre', () => {
    expect(render(null).querySelector('[role="note"]')).toBeNull();
  });

  it('an average adds up rows only, a count shows no "$"', () => {
    const mean = cuadre({
      agg: 'mean',
      total: null,
      partes: [{ tipo: 'mostrados', etiqueta: 'Mostrados', grupos: 2, filas: 519, valor: null }],
    });
    const meanText = render(mean).textContent!;
    expect(meanText).toContain('Total del archivo · 519 filas');
    expect(meanText).not.toContain('$');
    TestBed.resetTestingModule();
    const count = cuadre({
      agg: 'count',
      dinero: false,
      total: 519,
      partes: [{ tipo: 'mostrados', etiqueta: 'Mostrados', grupos: 2, filas: 519, valor: 519 }],
    });
    const countText = render(count).textContent!;
    expect(countText).not.toContain('$');
    expect(countText).toContain('Mostrados · 519 filas');
  });

  it('formats a number that is not money with its decimals', () => {
    expect(formatCuadreValue(10206.57, false, 2)).toBe('10.206,57');
    expect(formatCuadreValue(1234, true, 0)).toBe('$ 1.234');
    // Fixed decimals: never "10.206,5" or "1" next to "10.206,57".
    expect(formatCuadreValue(10206.5, false, 2)).toBe('10.206,50');
    expect(formatCuadreValue(1, false, 2)).toBe('1,00');
  });
});
