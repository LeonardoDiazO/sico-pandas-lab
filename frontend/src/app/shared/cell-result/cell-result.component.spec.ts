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
