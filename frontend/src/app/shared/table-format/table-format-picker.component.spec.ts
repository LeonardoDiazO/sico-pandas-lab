import { TestBed } from '@angular/core/testing';

import { SharedModule } from '../shared-module';
import { TableFormat } from './table-format';
import { TableFormatPickerComponent } from './table-format-picker.component';

const HTML =
  '<table><thead><tr><th>G</th><th>Saldo</th></tr></thead><tbody>' +
  '<tr><th>A</th><td>$ 0</td></tr><tr><th>B</th><td>$ 30.000.000</td></tr><tr><th>Otros (3)</th><td>$ 90.000.000</td></tr>' +
  '</tbody></table>';

describe('TableFormatPickerComponent', () => {
  function render(format: TableFormat | null) {
    TestBed.configureTestingModule({ imports: [SharedModule] });
    const fixture = TestBed.createComponent(TableFormatPickerComponent);
    const c = fixture.componentInstance;
    c.format = format;
    c.html = HTML;
    const emitted: (TableFormat | null)[] = [];
    c.formatChange.subscribe((f) => emitted.push(f));
    fixture.detectChanges();
    return { fixture, c, emitted };
  }

  it('offers Ninguno, Barras, Semáforo and Escala de color', () => {
    const { fixture } = render(null);
    const options = Array.from(fixture.nativeElement.querySelectorAll('option') as NodeListOf<HTMLOptionElement>).map((o) =>
      o.textContent?.trim(),
    );
    expect(options).toEqual(['Ninguno', 'Barras', 'Semáforo', 'Escala de color']);
    expect(fixture.nativeElement.querySelector('input')).toBeNull();
  });

  it('choosing Semáforo proposes the limits at 1/3 and 2/3 of the visible values, red for high values', () => {
    const { c, emitted } = render(null);
    c.onKind('traffic');
    // 0 .. 30.000.000 ("Otros" does not count).
    expect(emitted).toEqual([{ kind: 'traffic', low: 10_000_000, high: 20_000_000, highIsRed: true }]);
    c.onKind('bars');
    c.onKind(null);
    expect(emitted.slice(1)).toEqual([{ kind: 'bars' }, null]);
  });

  it('shows the limits, the checkbox and a warning when one limit is missing', () => {
    const { fixture, c, emitted } = render({ kind: 'traffic', low: 1, high: null, highIsRed: true });
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('input.tf-limit').length).toBe(2);
    expect(el.textContent).toContain('Rojo para los valores altos');
    expect(el.querySelector('.tf-warning')?.textContent).toContain('Escribe los dos límites del semáforo');
    c.onLimit('high', 5);
    c.onHighIsRed(false);
    c.onLimit('low', '');
    expect(emitted).toEqual([
      { kind: 'traffic', low: 1, high: 5, highIsRed: true },
      { kind: 'traffic', low: 1, high: null, highIsRed: false },
      { kind: 'traffic', low: null, high: null, highIsRed: true },
    ]);
  });

  it('reads the limits as the accountant writes them (thousands with dots, decimals with a comma)', () => {
    const { fixture, c, emitted } = render({ kind: 'traffic', low: 1_000_000, high: 10_000_000, highIsRed: true });
    const inputs = fixture.nativeElement.querySelectorAll('input.tf-limit') as NodeListOf<HTMLInputElement>;
    // Shown with thousands separators, never "10000000".
    expect(inputs[0].value).toBe('1.000.000');
    expect(inputs[1].value).toBe('10.000.000');
    expect(inputs[0].type).toBe('text');
    inputs[1].value = '12.500.000';
    inputs[1].dispatchEvent(new Event('change'));
    c.onLimit('low', '$ 1.234,5');
    c.onLimit('low', '-');
    expect(emitted).toEqual([
      { kind: 'traffic', low: 1_000_000, high: 12_500_000, highIsRed: true },
      { kind: 'traffic', low: 1234.5, high: 10_000_000, highIsRed: true },
      { kind: 'traffic', low: null, high: 10_000_000, highIsRed: true },
    ]);
  });

  it('saves a limit only when it leaves the field, and not when it did not change', () => {
    const { fixture, emitted } = render({ kind: 'traffic', low: 1, high: 5, highIsRed: true });
    const input = fixture.nativeElement.querySelector('input.tf-limit') as HTMLInputElement;
    input.value = '12';
    input.dispatchEvent(new Event('input'));
    expect(emitted).toEqual([]);
    input.value = '1';
    input.dispatchEvent(new Event('change'));
    expect(emitted).toEqual([]);
    // Text that is not a number empties the limit (and the warning shows).
    input.value = 'abc';
    input.dispatchEvent(new Event('change'));
    expect(emitted).toEqual([{ kind: 'traffic', low: null, high: 5, highIsRed: true }]);
  });

  it('a complete traffic light shows no warning', () => {
    const { fixture } = render({ kind: 'traffic', low: 1, high: 5, highIsRed: true });
    expect(fixture.nativeElement.querySelector('.tf-warning')).toBeNull();
  });
});
