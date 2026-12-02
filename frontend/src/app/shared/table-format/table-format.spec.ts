import {
  formatLegend,
  formatLimit,
  formatTableHtml,
  isCompleteFormat,
  normalizeTableFormat,
  roundSignificant,
  sanitizeTableFormat,
  scaleColor,
  suggestThresholds,
  tableValues,
} from './table-format';

/** A pandas-like table: header row + body rows ([label, ...cells]). */
function table(headers: string[], rows: string[][]): string {
  const head = `<thead><tr style="text-align: right;">${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
  const body = rows.map((r) => `<tr><th>${r[0]}</th>${r.slice(1).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
  return `<table class="dataframe">${head}<tbody>${body}</tbody></table>`;
}

function cells(html: string): HTMLTableCellElement[][] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(doc.querySelectorAll('tbody tr')).map((tr) =>
    Array.from((tr as HTMLTableRowElement).cells) as HTMLTableCellElement[],
  );
}

const styled = (c: HTMLTableCellElement) => !!c.getAttribute('style');

// Saldo por Vendedor, Top 3 + Otros, with % visible (a ranked summary).
const SUMMARY = table(
  ['Vendedor', 'Saldo', '% del total', '% acumulado', '80/20'],
  [
    ['Ana', '$ 500', '50,0 %', '50,0 %', '✓'],
    ['Luis', '$ 300', '30,0 %', '80,0 %', '✓ ← 80% aquí'],
    ['Eva', '$ 100', '10,0 %', '90,0 %', ''],
    ['Otros (4)', '$ 900', '10,0 %', '100,0 %', ''],
  ],
);

// Vendedor x Edad with the totals row and column.
const CROSS = table(
  ['Vendedor', 'Corriente', 'Más de 90', 'Total general', '% del total'],
  [
    ['Ana', '$ 100', '$ 300', '$ 400', '66,7 %'],
    ['Luis', '$ 0', '$ 200', '$ 200', '33,3 %'],
    ['Total general', '$ 100', '$ 500', '$ 600', '100,0 %'],
  ],
);

describe('sanitizeTableFormat / normalizeTableFormat', () => {
  it('keeps a valid format and drops anything else (old or damaged boards)', () => {
    expect(sanitizeTableFormat({ kind: 'bars' })).toEqual({ kind: 'bars' });
    expect(sanitizeTableFormat({ kind: 'traffic', low: 1, high: 2 })).toEqual({ kind: 'traffic', low: 1, high: 2, highIsRed: true });
    for (const bad of [null, undefined, 'bars', 3, {}, { kind: 'glitter' }, { kind: 'traffic', low: 'x', high: 2 },
      { kind: 'traffic', low: NaN, high: 2 }, { kind: 'traffic', low: 1, high: Infinity }, { kind: 'traffic', low: 1, high: 2, highIsRed: 'sí' }]) {
      expect(sanitizeTableFormat(bad)).withContext(JSON.stringify(bad)).toBeNull();
    }
  });

  it('an incomplete traffic light is kept but not drawn; low > high are swapped', () => {
    const incomplete = { kind: 'traffic' as const, low: 1, high: null };
    expect(sanitizeTableFormat(incomplete)).toEqual({ kind: 'traffic', low: 1, high: null, highIsRed: true });
    expect(isCompleteFormat(incomplete)).toBeFalse();
    expect(normalizeTableFormat(incomplete)).toBeNull();
    expect(normalizeTableFormat({ kind: 'traffic', low: 10, high: 1, highIsRed: false })).toEqual({
      kind: 'traffic', low: 1, high: 10, highIsRed: false,
    });
  });
});

describe('formatTableHtml', () => {
  it('bars on a summary: only the ranked values; "Otros", % and 80/20 untouched', () => {
    const out = cells(formatTableHtml(SUMMARY, { kind: 'bars' }));
    expect(out.slice(0, 3).map((r) => styled(r[1]))).toEqual([true, true, true]);
    expect(out[3].some(styled)).withContext('Otros (4)').toBeFalse();
    expect(out.flatMap((r) => r.slice(2)).some(styled)).withContext('% and 80/20').toBeFalse();
    expect(out[0][1].style.backgroundImage).toContain('100%');
    // 300 / 500 of the cell: Otros (900) never counts for the maximum.
    expect(out[1][1].style.backgroundImage).toContain('60%');
  });

  it('bars: a value ≤ 0 gets no bar', () => {
    const html = table(['G', 'Saldo'], [['A', '$ 100'], ['B', '$ -50.000'], ['C', '$ 0']]);
    const out = cells(formatTableHtml(html, { kind: 'bars' }));
    expect(styled(out[0][1])).toBeTrue();
    expect(out[1][1].style.backgroundImage).toBe('');
    expect(out[2][1].style.backgroundImage).toBe('');
  });

  it('scale on a cross table: one range for the whole body, totals intact', () => {
    const out = cells(formatTableHtml(CROSS, { kind: 'scale' }, { crossTable: true }));
    // Body: Corriente and Más de 90 of Ana and Luis.
    expect([out[0][1], out[0][2], out[1][1], out[1][2]].every(styled)).toBeTrue();
    // Total general column, % and totals row: never.
    expect(out.slice(0, 2).some((r) => styled(r[3]) || styled(r[4]))).toBeFalse();
    expect(out[2].some(styled)).toBeFalse();
    // One scale: $ 0 is the minimum color and $ 300 the maximum of the body.
    expect(out[1][1].style.backgroundColor).toBe(scaleColor(0));
    expect(out[0][2].style.backgroundColor).toBe(scaleColor(1));
  });

  it('several values side by side: one scale per column', () => {
    const html = table(['Zona', 'Saldo', 'Cantidad'], [['N', '$ 1.000', '1'], ['S', '$ 9.000', '9'], ['Total general', '$ 10.000', '10']]);
    const out = cells(formatTableHtml(html, { kind: 'scale' }));
    expect(out[0][1].style.backgroundColor).toBe(scaleColor(0));
    expect(out[1][2].style.backgroundColor).toBe(scaleColor(1));
    expect(out[0][2].style.backgroundColor).toBe(scaleColor(0));
  });

  it('traffic light (high in red): ≥ high red, < low green, between yellow', () => {
    const html = table(['G', 'Saldo'], [['A', '$ 12.000.000'], ['B', '$ 500.000'], ['C', '$ 3.000.000'], ['D', '$ 10.000.000']]);
    const out = cells(formatTableHtml(html, { kind: 'traffic', low: 1_000_000, high: 10_000_000, highIsRed: true }));
    expect(out.map((r) => r[1].style.backgroundColor)).toEqual([
      'rgb(255, 199, 206)', 'rgb(198, 239, 206)', 'rgb(255, 235, 156)', 'rgb(255, 199, 206)',
    ]);
    const inverted = cells(formatTableHtml(html, { kind: 'traffic', low: 1_000_000, high: 10_000_000, highIsRed: false }));
    expect(inverted[0][1].style.backgroundColor).toBe('rgb(198, 239, 206)');
    expect(inverted[1][1].style.backgroundColor).toBe('rgb(255, 199, 206)');
  });

  it('an incomplete traffic light leaves the table as it is', () => {
    expect(formatTableHtml(SUMMARY, { kind: 'traffic', low: 1, high: null })).toBe(SUMMARY);
    expect(formatTableHtml(SUMMARY, null)).toBe(SUMMARY);
  });

  it('all equal / one row: the minimum color, no division by zero', () => {
    const html = table(['G', 'Saldo'], [['A', '$ 5'], ['B', '$ 5']]);
    const out = cells(formatTableHtml(html, { kind: 'scale' }));
    expect(out.map((r) => r[1].style.backgroundColor)).toEqual([scaleColor(0), scaleColor(0)]);
    const one = cells(formatTableHtml(table(['G', 'Saldo'], [['A', '$ 5']]), { kind: 'bars' }));
    expect(one[0][1].style.backgroundImage).toContain('100%');
  });

  it('rows by month: "Antes de …" is not highlighted, "(sin fecha)" is; the totals column is the value', () => {
    const html = table(['Fecha', 'Total general', '% del total'], [
      ['Antes de 2026-07 (124 meses)', '$ 900', '90,0 %'],
      ['2026-07', '$ 50', '5,0 %'],
      ['(sin fecha)', '$ 50', '5,0 %'],
      ['Total general', '$ 1.000', '100,0 %'],
    ]);
    const out = cells(formatTableHtml(html, { kind: 'bars' }));
    expect(out.map((r) => styled(r[1]))).toEqual([false, true, true, false]);
  });

  it('text and empty cells are never highlighted; works with any column names', () => {
    const html = table(['Ven\'dedor "X"', 'Sal do', 'Nota'], [['A', '$ 1', 'hola'], ['B', '', 'NaN'], ['C', '$ 3', '12-5']]);
    const out = cells(formatTableHtml(html, { kind: 'scale' }));
    expect(out.map((r) => styled(r[1]))).toEqual([true, false, true]);
    expect(out.some((r) => styled(r[2]))).toBeFalse();
  });
});

describe('thresholds and legend', () => {
  it('suggests 1/3 and 2/3 between the visible min and max, 2 significant figures', () => {
    expect(roundSignificant(1_234_567)).toBe(1_200_000);
    expect(roundSignificant(0.012345)).toBe(0.012);
    expect(suggestThresholds([0, 30_000_000])).toEqual({ low: 10_000_000, high: 20_000_000 });
    expect(suggestThresholds([100, 1_000])).toEqual({ low: 400, high: 700 });
    expect(suggestThresholds([])).toBeNull();
    // From a table: "Otros" does not count.
    expect(tableValues(SUMMARY).values).toEqual([500, 300, 100]);
    expect(tableValues(SUMMARY).money).toBeTrue();
  });

  it('the legend says the limits in words (the color never goes alone)', () => {
    expect(formatLegend({ kind: 'traffic', low: 1_000_000, high: 10_000_000, highIsRed: true }, true)).toBe(
      'Rojo desde $ 10.000.000 · verde por debajo de $ 1.000.000 · amarillo entre ambos',
    );
    expect(formatLegend({ kind: 'traffic', low: 20, high: 1.5, highIsRed: false }, false)).toBe(
      'Verde desde 20 · rojo por debajo de 1,5 · amarillo entre ambos',
    );
    expect(formatLegend({ kind: 'bars' }, true)).toBeNull();
    expect(formatLegend({ kind: 'traffic', low: 1, high: null }, true)).toBeNull();
    expect(formatLimit(-1234.5, false)).toBe('-1.234,5');
  });
});

describe('review fixes', () => {
  it('a header row with the index name (blank cells) never hides the column names', () => {
    // pandas adds a second header row with the index name and the rest blank.
    const html = SUMMARY.replace(
      '</tr></thead>',
      '</tr><tr><th>Vendedor</th><th></th><th></th><th></th><th></th></tr></thead>',
    );
    const out = cells(formatTableHtml(html, { kind: 'scale' }));
    // Only Saldo: % del total, % acumulado and 80/20 stay without color.
    expect(out.slice(0, 3).every((r) => styled(r[1]))).toBeTrue();
    expect(out.some((r) => styled(r[2]) || styled(r[3]) || styled(r[4]))).toBeFalse();
    expect(tableValues(html).values).toEqual([500, 300, 100]);
  });

  it('the legend reads pesos only when every highlighted value is pesos (like the Excel)', () => {
    const mixed = table(['Grupo', 'Saldo', 'Cantidad'], [['A', '$ 10', '1'], ['B', '$ 20', '2']]);
    expect(tableValues(mixed).money).toBeFalse();
    expect(tableValues(table(['Grupo', 'Cantidad'], [['A', '1']])).money).toBeFalse();
    expect(tableValues(table(['Grupo', 'Saldo'], [['A', '$ 1']])).money).toBeTrue();
  });

  it('a narrow range never proposes two equal limits', () => {
    const t = suggestThresholds([1_000, 1_010])!;
    expect(t.low).toBeLessThan(t.high);
    expect(t).toEqual({ low: 1_000, high: 1_010 });
    // All equal: nothing to split, same value twice (no division by zero).
    expect(suggestThresholds([5, 5])).toEqual({ low: 5, high: 5 });
  });

  it('a bar leaves the rest of the cell light, so its dark text reads in dark mode too', () => {
    const out = cells(formatTableHtml(SUMMARY, { kind: 'bars' }));
    const style = out[0][1].getAttribute('style') ?? '';
    expect(style).toContain('rgb(255, 255, 255)');
    expect(style).not.toContain('transparent');
  });

  it('the limits read the same as in the Excel: half up, no "-0", no exponent', () => {
    expect(formatLimit(0.125, false)).toBe('0,13');
    expect(formatLimit(-0.004, false)).toBe('0');
    expect(formatLimit(1e21, false)).toBe('1.000.000.000.000.000.000.000');
    expect(formatLimit(2.5, true)).toBe('$ 2,5');
  });
});
