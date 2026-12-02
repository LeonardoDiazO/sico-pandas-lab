import { Component, ElementRef, EventEmitter, Input, OnChanges, Output, SimpleChanges, ViewChild } from '@angular/core';
import { Router } from '@angular/router';

import { NotebookDraftService } from '../../core/notebook-draft.service';

import { AnalysisBlock, OutOfRanking } from '../../models/api.models';
import { ChartCanvasComponent, ChartView } from '../chart-canvas/chart-canvas.component';
import { blockRequest, DetailRequest } from '../detail-rows/group-filters';
import { buildParetoRows, formatPct, formatValue, ParetoRow } from '../pareto-data';

export type BlockView = ChartView | 'tabla';

export interface ViewOption {
  value: BlockView;
  label: string;
  hint: string;
}

// A monthly-trend block only makes sense as a line or as its table.
export const TREND_VIEWS: ViewOption[] = [
  { value: 'tendencia', label: 'Línea', hint: 'Cómo cambia mes a mes' },
  { value: 'tabla', label: 'Tabla', hint: 'Los números exactos' },
];

export interface FilterRequest {
  column: string;
  value: string;
}

export const BLOCK_VIEWS: ViewOption[] = [
  { value: 'pareto', label: 'Pareto', hint: 'Barras + % acumulado: dónde se cruza el 80%' },
  { value: 'ranking', label: 'Ranking', hint: 'De mayor a menor, con nombres completos' },
  { value: 'dona', label: 'Participación', hint: 'Qué porción del total es cada una' },
  { value: 'tabla', label: 'Tabla', hint: 'Los números exactos' },
];

/**
 * One card of the automatic dashboard: a single dimension x métrica Pareto,
 * explorable in place. The same normalized rows (pareto-data.ts) feed every
 * view, the table, and the selection readout, so switching views never
 * changes a number. `defaultView` comes from the dashboard-wide "ver todas
 * como" control; picking a view on the card overrides it for that card only
 * until the global control changes again.
 */
@Component({
  selector: 'app-analysis-block',
  standalone: false,
  templateUrl: './analysis-block.component.html',
  styleUrl: './analysis-block.component.scss',
})
export class AnalysisBlockComponent implements OnChanges {
  @Input({ required: true }) bloque!: AnalysisBlock;
  @Input() defaultView: BlockView = 'pareto';
  // "Filtrar todo el tablero por esta categoría" (cross-filter).
  @Output() filterRequested = new EventEmitter<FilterRequest>();
  // "Ver las filas" of the selected category (never on a monthly trend: its
  // months are read by another date parser).
  @Output() detailRequested = new EventEmitter<DetailRequest>();

  @ViewChild('cardChart') private cardChart?: ChartCanvasComponent;
  @ViewChild('bigChart') private bigChart?: ChartCanvasComponent;
  @ViewChild('dialogEl') private dialogEl?: ElementRef<HTMLDialogElement>;

  constructor(
    private draft: NotebookDraftService,
    private router: Router,
  ) {}

  readonly formatValue = formatValue;
  readonly formatPct = formatPct;

  view: BlockView = 'pareto';
  topN: number | null = null;
  selectedIndex: number | null = null;
  rows: ParetoRow[] = [];
  expanded = false;
  readonly uid = `blk-${Math.random().toString(36).slice(2, 9)}`;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultView'] || changes['bloque']) {
      this.view = this.isTrend ? (this.defaultView === 'tabla' ? 'tabla' : 'tendencia') : this.defaultView;
    }
    if (changes['bloque']) {
      this.rows = buildParetoRows(this.records, this.categoryKey, this.bloque.metrica);
      if (this.isTrend) {
        // "80%" means nothing across months: no row is muted.
        this.rows.forEach((r) => (r.vital = true));
      }
      this.selectedIndex = null;
      // More than 10 bars stop being individually readable in a card - unless
      // the backend already folded the tail into "Otros" (bloque.topN), or the
      // card is a trend (every month counts).
      this.topN = this.isTrend || this.bloque.topN ? null : this.rows.length > 10 ? 10 : null;
    }
  }

  get isTrend(): boolean {
    return this.bloque?.tipo === 'tendencia';
  }

  get views(): ViewOption[] {
    return this.isTrend ? TREND_VIEWS : BLOCK_VIEWS;
  }

  get fueraDelRanking(): OutOfRanking[] {
    return this.bloque.fueraDelRanking ?? [];
  }

  // The card's total leaves out the groups outside the ranking: one plain
  // line per group says how many rows and how much, and why
  // ("34 filas sin Representante legal: $ 69.142.907 fuera del ranking").
  get outOfRankingNotes(): string[] {
    return this.fueraDelRanking.map((item) => {
      const rows = typeof item.filas === 'number' ? item.filas : null;
      const rowsText = rows === null ? '' : `${rows.toLocaleString('es-CO')} ${rows === 1 ? 'fila' : 'filas'}`;
      if (item.motivo === 'sin valor en la columna') {
        const who = rowsText ? `${rowsText} sin ${this.bloque.dimension}` : `Las filas sin ${this.bloque.dimension}`;
        return `${who}: ${item.valor} fuera del ranking`;
      }
      const detail = rowsText ? `${item.motivo}, ${rowsText}` : item.motivo;
      return `${item.grupo} (${detail}): ${item.valor} fuera del ranking`;
    });
  }

  // Trend records are keyed by month ("Mes"), not by the date column name
  // the block reports as its dimension.
  get categoryKey(): string {
    return this.isTrend ? 'Mes' : this.bloque.dimension;
  }

  // The folded "Otros (k)" row and trend months are not values of a column.
  canFilter(row: ParetoRow | null): boolean {
    return !!row && !this.isTrend && !/^Otros \(\d+\)$/.test(row.label);
  }

  requestFilter(row: ParetoRow): void {
    if (this.canFilter(row)) {
      this.filterRequested.emit({ column: this.bloque.dimension, value: row.label });
    }
  }

  canOpenRows(row: ParetoRow | null): boolean {
    return !!row && !this.isTrend;
  }

  /** The file's rows behind the category ("Otros (k)": every group it folded). */
  openRows(row: ParetoRow): void {
    if (!this.canOpenRows(row)) {
      return;
    }
    // Only a sum has a total equal to the clicked figure (an average does not).
    const valueColumn = (this.bloque.agg ?? 'sum') === 'sum' ? this.bloque.metrica : null;
    this.detailRequested.emit(
      blockRequest(
        this.bloque.dimension,
        row.label,
        this.rows.map((r) => r.label),
        this.fueraDelRanking.map((f) => f.grupo),
        valueColumn,
      ),
    );
  }

  // "Ver el código": the exact pandas this card ran, opened in the Notebook.
  openCode(): void {
    if (!this.bloque.codigo) {
      return;
    }
    this.draft.enqueue(this.bloque.codigo);
    this.router.navigate(['/notebook']);
  }

  get records(): Record<string, unknown>[] {
    return this.bloque?.resultado?.result_records ?? [];
  }

  get hasData(): boolean {
    return !this.bloque.resultado.error && this.rows.length > 0;
  }

  // The 80/20 sentence counts every group; with the tail folded into
  // "Otros" the rows on screen can't, so the backend's count wins (the chip
  // and the sentence must say the same number).
  get vitalCount(): number {
    return this.bloque?.vitales ?? this.rows.filter((r) => r.vital).length;
  }

  // The card's total: what its table shows - the "Mostrados" groups plus the
  // "Otros (k)" row - taken from the backend's cuadre (exact, rounded once and
  // already adjusted, so the sum is exact) - never a sum of already-rounded
  // rows. An average has no total (null). Without a cuadre (older backend),
  // the previous sum.
  get total(): number | null {
    const cuadre = this.bloque?.cuadre;
    if (cuadre && Array.isArray(cuadre.partes)) {
      if ((this.bloque.agg ?? 'sum') === 'mean' || cuadre.total === null) {
        return null;
      }
      const decimals = Math.max(0, Math.min(cuadre.decimales ?? 0, 4));
      const units = cuadre.partes
        .filter((p) => p.tipo === 'mostrados' || p.tipo === 'otros')
        .reduce((sum, p) => sum + Math.round((p.valor ?? 0) * 10 ** decimals), 0);
      return units / 10 ** decimals;
    }
    return this.rows.reduce((sum, r) => (Number.isFinite(r.value) ? sum + r.value : sum), 0);
  }

  get leader(): ParetoRow | null {
    return this.rows[0] ?? null;
  }

  get selectedRow(): ParetoRow | null {
    return this.selectedIndex === null ? null : (this.rows[this.selectedIndex] ?? null);
  }

  get hiddenCount(): number {
    return this.topN && this.view !== 'dona' && this.view !== 'tabla' ? Math.max(this.rows.length - this.topN, 0) : 0;
  }

  get topNOptions(): { value: number | null; label: string }[] {
    const opts: { value: number | null; label: string }[] = [];
    for (const n of [5, 10]) {
      if (this.rows.length > n) {
        opts.push({ value: n, label: `Top ${n}` });
      }
    }
    // Folded by the backend: "all" are the rows on screen, not every value.
    const folded = !!this.bloque?.topN && this.rows.some((r) => /^Otros \(\d+\)$/.test(r.label));
    opts.push({
      value: null,
      label: folded ? `Las ${this.rows.length} (incluye «Otros»)` : `Todas (${this.rows.length})`,
    });
    return opts;
  }

  get chartView(): ChartView {
    if (this.isTrend) {
      return 'tendencia';
    }
    return this.view === 'tabla' || this.view === 'tendencia' ? 'pareto' : this.view;
  }

  // Ranking grows with its bar count so every category name stays legible.
  rankingHeight(limit: number | null): number {
    const count = limit ? Math.min(limit, this.rows.length) : this.rows.length;
    return Math.max(180, Math.min(count * 30 + 40, 520));
  }

  setView(view: BlockView): void {
    this.view = view;
  }

  // Arrow-key roving across the segmented control (radio-group semantics).
  onViewKeydown(event: KeyboardEvent, index: number): void {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) {
      return;
    }
    event.preventDefault();
    const next = (index + step + this.views.length) % this.views.length;
    this.view = this.views[next].value;
    const group = (event.currentTarget as HTMLElement).parentElement;
    queueMicrotask(() => (group?.children[next] as HTMLElement | undefined)?.focus());
  }

  select(index: number | null): void {
    this.selectedIndex = index === this.selectedIndex ? null : index;
  }

  barWidth(row: ParetoRow): number {
    const max = this.leader && Number.isFinite(this.leader.value) && this.leader.value > 0 ? this.leader.value : 1;
    return Number.isFinite(row.value) ? Math.max((row.value / max) * 100, 0) : 0;
  }

  // Fits short laptop screens: header + padding take ~220px of the dialog.
  get dialogChartHeight(): number {
    const h = typeof window !== 'undefined' ? window.innerHeight : 900;
    return Math.max(280, Math.min(480, h - 230));
  }

  openExpanded(): void {
    this.expanded = true;
    // The dialog's chart is created only while open (no hidden canvases).
    queueMicrotask(() => this.dialogEl?.nativeElement.showModal());
  }

  closeExpanded(): void {
    this.dialogEl?.nativeElement.close();
  }

  onDialogClose(): void {
    this.expanded = false;
  }

  onDialogClick(event: MouseEvent): void {
    // A click on the backdrop lands on the <dialog> element itself.
    if (event.target === this.dialogEl?.nativeElement) {
      this.closeExpanded();
    }
  }

  downloadPng(): void {
    const chart = this.expanded ? this.bigChart : this.cardChart;
    const url = chart?.toPng();
    if (!url) {
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = `${this.bloque.titulo.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'grafica'}.png`;
    link.click();
  }

  downloadCsv(): void {
    const escape = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const header = [this.categoryKey, this.bloque.metrica, '% del total', '% acumulado', 'Parte del 80%'];
    const lines = this.rows.map((r) =>
      [
        r.label,
        Number.isFinite(r.value) ? String(r.value).replace('.', ',') : '',
        r.pct.toFixed(1).replace('.', ','),
        r.cum.toFixed(1).replace('.', ','),
        r.vital ? 'Sí' : 'No',
      ]
        .map(escape)
        .join(';'),
    );
    // BOM + ";" separator: opens with accents and columns intact in Excel
    // configured for es-CO.
    const blob = new Blob(['﻿' + [header.map(escape).join(';'), ...lines].join('\r\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${this.bloque.titulo.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
