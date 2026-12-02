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
