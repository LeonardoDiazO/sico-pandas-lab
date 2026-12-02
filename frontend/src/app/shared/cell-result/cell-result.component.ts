import { Component, EventEmitter, HostListener, Input, Output } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

import { CellResult } from '../../models/api.models';
import { formatLegend, formatTableHtml, normalizeTableFormat, TableFormat, tableValues } from '../table-format/table-format';

type ExpandedView = 'table' | 'chart' | null;

/** A value cell of the table: its record (result_records) and its column header. */
export interface TableCellClick {
  row: Record<string, unknown>;
  column: string;
}

// A cell that reads as a number ("$ 1.234.567", "-$ 1.234", "-12,5", "46,3 %")
// or is empty/missing ("", "NaN", "NaT", "None").
const NUMBER_CELL = /^\s*-?\s*(?:\$\s*)?-?[\d.,]+(?:\s*%)?\s*$|^\s*(?:NaN|nan|NaT|None|&lt;NA&gt;)?\s*$/;

/**
 * Marks every text cell of a pandas to_html table with class "txt", so text
 * aligns left and numbers right (a table of names was all right-aligned).
 */
export function markTextCells(html: string): string {
  return html.replace(/<td>([^<]*)<\/td>/g, (cell, content: string) =>
    NUMBER_CELL.test(content) ? cell : `<td class="txt">${content}</td>`,
  );
}

@Component({
  selector: 'app-cell-result',
  standalone: false,
  templateUrl: './cell-result.component.html',
  styleUrl: './cell-result.component.scss',
})
export class CellResultComponent {
  @Input() result: CellResult | null = null;
  // Story 10.1: the automatic dashboard (analysis-dashboard.component) now
  // renders its own Chart.js canvas (app-chart-canvas) fed from
  // result_records instead of this component's chart_svg image, to avoid
  // showing both. Every other caller (free notebook, guided module) never
  // sets this, so it stays false and their chart_svg rendering is
  // untouched - non-regression requirement UX-DR5.
  @Input() hideChart = false;
  // Sin código tables: names (row labels and text cells) to the left,
  // numbers to the right. Off for the notebook, which keeps pandas' look.
  @Input() alignCells = false;
  // A board piece: the table takes the piece's height (no 420px cap and no
  // scroll of its own - the piece is the only scrolling box).
  @Input() fill = false;
  // "Ver las filas": a click on a value cell emits `cellClick` (row labels
  // and headers are ignored) instead of opening the full table.
  @Input() clickable = false;
  @Output() cellClick = new EventEmitter<TableCellClick>();
  // «Resaltar» (13-3): barras, semáforo o escala sobre las celdas de valor,
  // dibujado aquí (el HTML del backend no cambia). `crossTable`: tabla con
  // «Columnas por», una sola escala para todo el cuerpo.
  @Input() tableFormat: TableFormat | null | undefined = null;
  @Input() crossTable = false;

  expanded: ExpandedView = null;

  private htmlKey: string | null = null;
  private htmlValue: SafeHtml | null = null;
  private legendKey: string | null = null;
  private legendValue: string | null = null;

  constructor(private sanitizer: DomSanitizer) {}

  // The HTML is produced by our own backend (pandas.to_html) for an internal
  // tool, so trusting it is acceptable here. Cached: a new SafeHtml on every
  // change detection rewrote the table's DOM each time.
  get safeHtml(): SafeHtml | null {
    const html = this.result?.result_html;
    if (!html) {
      return null;
    }
    const format = normalizeTableFormat(this.tableFormat);
    const key = `${this.alignCells ? '1' : '0'}${this.crossTable ? '1' : '0'}${JSON.stringify(format)}|${html}`;
    if (key !== this.htmlKey) {
      this.htmlKey = key;
      const aligned = this.alignCells ? markTextCells(html) : html;
      const shown = format ? formatTableHtml(aligned, format, this.formatOptions) : aligned;
      this.htmlValue = this.sanitizer.bypassSecurityTrustHtml(shown);
    }
    return this.htmlValue;
  }

  private get formatOptions(): { totalLabel: string | null; crossTable: boolean } {
    const totalLabel = (this.result as { totalLabel?: string } | null)?.totalLabel ?? null;
    return { totalLabel, crossTable: this.crossTable };
  }

  /** La línea bajo un semáforo con sus límites (el color nunca va solo). */
  get legend(): string | null {
    const html = this.result?.result_html;
    const format = normalizeTableFormat(this.tableFormat);
    if (!html || format?.kind !== 'traffic') {
      return null;
    }
    const key = `${JSON.stringify(format)}${this.crossTable ? '1' : '0'}|${html}`;
    if (key !== this.legendKey) {
      this.legendKey = key;
      this.legendValue = formatLegend(format, tableValues(html, this.formatOptions).money);
    }
    return this.legendValue;
  }

  // Inline SVG (not an <img src="data:image/png;base64,...">) - user
  // feedback: "sería bueno tener un tooltip... para diferenciar[los]" -
  // native <title> hover tooltips (execution.py's _inject_svg_tooltips)
  // only fire when the SVG markup is inline in the DOM, not referenced via
  // <img>. Same trust rationale as safeHtml above - our own backend
  // (matplotlib) produced it.
  get safeChartSvg(): SafeHtml | null {
    if (this.hideChart || !this.result?.chart_svg) {
      return null;
    }
    return this.sanitizer.bypassSecurityTrustHtml(this.result.chart_svg);
  }

  // User feedback: a chart/table squeezed into a small dashboard card is
  // hard to read - click either one to see it full-size in an overlay,
  // same content (safeHtml/safeChartSvg), just rendered without the card's
  // width/height constraints.
  expand(view: ExpandedView): void {
    this.expanded = view;
  }

  /**
   * Click delegation over the table pandas rendered (innerHTML): the cell's
   * row in <tbody> is its record, the header above it is its column. Only
   * <td> cells count - the row label is a <th>, like every header.
   */
  onTableClick(event: MouseEvent): void {
    const hit = this.clickable ? this.cellAt(event.target) : null;
    if (hit) {
      event.stopPropagation();
      this.cellClick.emit(hit);
      return;
    }
    // Anywhere else (a header, a row label): the full table, as always.
    this.expand('table');
  }

  /** The full-size table: a value cell opens its rows too. */
  onLightboxTableClick(event: MouseEvent): void {
    const hit = this.clickable ? this.cellAt(event.target) : null;
    if (hit) {
      this.cellClick.emit(hit);
    }
  }

  private cellAt(target: EventTarget | null): TableCellClick | null {
    const cell = target instanceof Element ? target.closest('td') : null;
    const row = cell?.parentElement;
    const body = row?.parentElement;
    const table = body?.closest('table');
    if (!cell || !row || !body || body.tagName !== 'TBODY' || !table) {
      return null;
    }
    const rowIndex = Array.from(body.children).indexOf(row);
    const record = this.result?.result_records?.[rowIndex];
    const headRows = table.tHead?.rows;
    const header = headRows?.length ? headRows[headRows.length - 1].cells[(cell as HTMLTableCellElement).cellIndex] : null;
    // The record's own key wins (exact text); the header only when the cells
    // and the keys do not line up. A blank header (index-name row) never counts.
    const keys = Object.keys(record ?? {});
    const index = (cell as HTMLTableCellElement).cellIndex;
    const headerText = header?.textContent?.trim() || null;
    const column = (row as HTMLTableRowElement).cells.length === keys.length ? keys[index] : (headerText ?? keys[index]);
    if (!record || !column) {
      return null;
    }
    return { row: record, column };
  }

  close(): void {
    this.expanded = null;
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.close();
  }
}
