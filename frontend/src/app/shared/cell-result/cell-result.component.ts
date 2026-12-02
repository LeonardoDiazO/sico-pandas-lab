import { Component, HostListener, Input } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

import { CellResult } from '../../models/api.models';

type ExpandedView = 'table' | 'chart' | null;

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

  expanded: ExpandedView = null;

  private htmlKey: string | null = null;
  private htmlValue: SafeHtml | null = null;

  constructor(private sanitizer: DomSanitizer) {}

  // The HTML is produced by our own backend (pandas.to_html) for an internal
  // tool, so trusting it is acceptable here. Cached: a new SafeHtml on every
  // change detection rewrote the table's DOM each time.
  get safeHtml(): SafeHtml | null {
    const html = this.result?.result_html;
    if (!html) {
      return null;
    }
    const key = (this.alignCells ? '1' : '0') + html;
    if (key !== this.htmlKey) {
      this.htmlKey = key;
      this.htmlValue = this.sanitizer.bypassSecurityTrustHtml(this.alignCells ? markTextCells(html) : html);
    }
    return this.htmlValue;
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

  close(): void {
    this.expanded = null;
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.close();
  }
}
