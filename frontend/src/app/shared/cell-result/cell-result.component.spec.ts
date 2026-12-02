import { DomSanitizer } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';

import { CellResultComponent, markTextCells } from './cell-result.component';

describe('markTextCells', () => {
  it('marks text cells so they align left', () => {
    expect(markTextCells('<td>Ana Pérez</td>')).toBe('<td class="txt">Ana Pérez</td>');
    expect(markTextCells('<td>✓ ← 80% aquí</td>')).toBe('<td class="txt">✓ ← 80% aquí</td>');
  });

  it('leaves numbers, percentages, money and empty or missing cells as they are', () => {
    for (const cell of ['$ 1.234.567', '-$ 1.234', '$ -1.234', '-12,5', '46,3 %', '1.234', '', 'NaN', 'NaT', 'None']) {
      expect(markTextCells(`<td>${cell}</td>`)).withContext(cell).toBe(`<td>${cell}</td>`);
    }
  });

  it('does not touch header cells', () => {
    expect(markTextCells('<th>Vendedor</th><td>Ana</td>')).toBe('<th>Vendedor</th><td class="txt">Ana</td>');
  });
});

describe('CellResultComponent', () => {
  it('keeps the same safe HTML between change detections while the table is the same', () => {
    const c = new CellResultComponent(TestBed.inject(DomSanitizer));
    c.alignCells = true;
    c.result = { result_html: '<table><tr><td>Ana</td><td>$ 1</td></tr></table>' } as never;
    const first = c.safeHtml;
    expect(c.safeHtml).toBe(first);
    c.result = { result_html: '<table><tr><td>Luis</td></tr></table>' } as never;
    expect(c.safeHtml).not.toBe(first);
  });
});

describe('CellResultComponent: «Resaltar»', () => {
  const HTML =
    '<table class="dataframe"><thead><tr><th>Vendedor</th><th>Saldo</th><th>% del total</th></tr></thead>' +
    '<tbody><tr><th>Ana</th><td>$ 12.000.000</td><td>60,0 %</td></tr>' +
    '<tr><th>Luis</th><td>$ 500.000</td><td>2,5 %</td></tr>' +
    '<tr><th>Eva</th><td>$ 3.000.000</td><td>15,0 %</td></tr></tbody></table>';

  function render(format: unknown) {
    TestBed.configureTestingModule({ declarations: [CellResultComponent] });
    const fixture = TestBed.createComponent(CellResultComponent);
    fixture.componentInstance.result = { result_html: HTML, result_records: [] } as never;
    fixture.componentInstance.alignCells = true;
    fixture.componentInstance.tableFormat = format as never;
    fixture.detectChanges();
    return fixture;
  }

  it('paints the value cells and writes the traffic-light legend under the table and in the full view', () => {
    const fixture = render({ kind: 'traffic', low: 1_000_000, high: 10_000_000, highIsRed: true });
    const host: HTMLElement = fixture.nativeElement;
    const tds = host.querySelectorAll<HTMLElement>('.table-wrap tbody td');
    expect(tds[0].style.backgroundColor).toBe('rgb(255, 199, 206)');
    expect(tds[2].style.backgroundColor).toBe('rgb(198, 239, 206)');
    expect(tds[4].style.backgroundColor).toBe('rgb(255, 235, 156)');
    expect(tds[1].getAttribute('style')).toBeNull(); // % del total
    expect(host.querySelector('.tf-legend')?.textContent).toBe(
      'Rojo desde $ 10.000.000 · verde por debajo de $ 1.000.000 · amarillo entre ambos',
    );
    fixture.componentInstance.expand('table');
    fixture.detectChanges();
    expect(host.querySelectorAll('.lightbox .tf-legend').length).toBe(1);
    expect(host.querySelector<HTMLElement>('.lightbox-table tbody td')!.style.backgroundColor).toBe('rgb(255, 199, 206)');
  });

  it('an incomplete traffic light, bars or no format write no legend', () => {
    for (const format of [{ kind: 'traffic', low: 1, high: null }, { kind: 'bars' }, null]) {
      TestBed.resetTestingModule();
      const fixture = render(format);
      expect(fixture.nativeElement.querySelector('.tf-legend')).withContext(JSON.stringify(format)).toBeNull();
    }
  });

  it('a new format redraws the table (the cache key includes it)', () => {
    const c = new CellResultComponent(TestBed.inject(DomSanitizer));
    c.result = { result_html: HTML } as never;
    const plain = c.safeHtml;
    c.tableFormat = { kind: 'scale' };
    expect(c.safeHtml).not.toBe(plain);
  });
});

describe('CellResultComponent: "Ver las filas" (clickable)', () => {
  const HTML =
    '<table class="dataframe"><thead><tr><th>Vendedor</th><th>N</th><th>Total general</th></tr></thead>' +
    '<tbody><tr><th>Ana</th><td>$ 10</td><td>$ 30</td></tr><tr><th>Total general</th><td>$ 15</td><td>$ 45</td></tr></tbody></table>';
  const RECORDS = [
    { Vendedor: 'Ana', N: '$ 10', 'Total general': '$ 30' },
    { Vendedor: 'Total general', N: '$ 15', 'Total general': '$ 45' },
  ];

  function render(clickable: boolean) {
    TestBed.configureTestingModule({ declarations: [CellResultComponent] });
    const fixture = TestBed.createComponent(CellResultComponent);
    fixture.componentInstance.result = { result_html: HTML, result_records: RECORDS } as never;
    fixture.componentInstance.clickable = clickable;
    fixture.detectChanges();
    return fixture;
  }

  it('a value cell emits its record and column header; headers and row labels open the full table', () => {
    const fixture = render(true);
    const c = fixture.componentInstance;
    const clicks: unknown[] = [];
    c.cellClick.subscribe((v) => clicks.push(v));
    const cells = fixture.nativeElement.querySelectorAll('tbody td') as NodeListOf<HTMLElement>;
    cells[3].click(); // Total general row x Total general column
    cells[0].click(); // Ana x N
    expect(clicks).toEqual([
      { row: RECORDS[1], column: 'Total general' },
      { row: RECORDS[0], column: 'N' },
    ]);
    expect(c.expanded).toBeNull();
    (fixture.nativeElement.querySelector('tbody th') as HTMLElement).click();
    expect(clicks.length).toBe(2);
    expect(c.expanded).toBe('table');
  });

  it('a two-row header (index name below) and padded names: the record key wins', () => {
    TestBed.configureTestingModule({ declarations: [CellResultComponent] });
    const fixture = TestBed.createComponent(CellResultComponent);
    fixture.componentInstance.result = {
      result_html:
        '<table class="dataframe"><thead><tr><th></th><th> Norte </th></tr><tr><th>Vendedor</th><th></th></tr></thead>' +
        '<tbody><tr><th>Ana</th><td>$ 10</td></tr></tbody></table>',
      result_records: [{ Vendedor: 'Ana', 'Norte ': '$ 10' }],
    } as never;
    fixture.componentInstance.clickable = true;
    fixture.detectChanges();
    const clicks: unknown[] = [];
    fixture.componentInstance.cellClick.subscribe((v) => clicks.push(v));
    (fixture.nativeElement.querySelector('tbody td') as HTMLElement).click();
    expect(clicks).toEqual([{ row: { Vendedor: 'Ana', 'Norte ': '$ 10' }, column: 'Norte ' }]);
  });

  it('without `clickable` a click opens the full table, as before', () => {
    const fixture = render(false);
    const c = fixture.componentInstance;
    const clicks: unknown[] = [];
    c.cellClick.subscribe((v) => clicks.push(v));
    (fixture.nativeElement.querySelector('tbody td') as HTMLElement).click();
    expect(clicks).toEqual([]);
    expect(c.expanded).toBe('table');
  });
});
