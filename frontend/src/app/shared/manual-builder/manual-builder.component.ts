import { HttpErrorResponse } from '@angular/common/http';
import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { Observable, Subscription } from 'rxjs';

import {
  Aggregation,
  ApiResponse,
  ChartResult,
  ExcelProfileColumn,
  ManualFilter,
  TableResult,
} from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { TableCellClick } from '../cell-result/cell-result.component';
import { ChartPick, ChartView } from '../chart-canvas/chart-canvas.component';
import type { BoardPin, PieceSelection } from '../dashboard-board/board.models';
import {
  cellRequest,
  chartRequest,
  DetailContext,
  DetailRequest,
  kpiRequest,
  outOfRankingLabels,
} from '../detail-rows/group-filters';
import { looksLikeMoney, moneyColumnsChanged } from '../money-format';
import { ExcelProfileState } from '../no-code-chart/no-code-chart.component';
import { AGG_OPTIONS } from '../no-code-table/no-code-table.component';
import { formatPct, toNumber } from '../pareto-data';
import { normalizeTableFormat, TableFormat } from '../table-format/table-format';

/** Charts drawn in the browser (Chart.js) from the result's records. */
type CanvasChart = ChartView;
/** Charts drawn by the backend (matplotlib, /generate-chart). */
type SvgChart = 'histograma' | 'heatmap' | 'dispersion';
export type BuilderChart = 'auto' | CanvasChart | SvgChart;

const SVG_CHARTS: SvgChart[] = ['histograma', 'heatmap', 'dispersion'];

export const CHART_LABELS: Record<Exclude<BuilderChart, 'auto'>, string> = {
  pareto: 'Pareto (barras + % acumulado)',
  ranking: 'Ranking (barras horizontales)',
  dona: 'Dona (participación)',
  tendencia: 'Línea (por mes)',
  agrupadas: 'Barras agrupadas',
  apiladas: 'Barras apiladas',
  histograma: 'Histograma (distribución del valor)',
  heatmap: 'Mapa de calor',
  dispersion: 'Dispersión (dos valores)',
};

// Same limit as the summary's KPI cards: more groups read better as a table.
const MAX_GROUPS_FOR_CARDS = 8;
// "≤ 6 grupos y %" -> dona by default (Design Notes of the spec).
const MAX_GROUPS_FOR_DONUT = 6;
const PERCENT_KEYS = ['% del total', '% acumulado', '80/20'];
const DEFAULT_TOP_N = 20;
// "Varios valores" (aging buckets: Corriente, 1 - 30, ...): at most this many.
export const MAX_VALUES = 6;
// Header of a row count (same as the backend's COUNT_COLUMN).
const COUNT_LABEL = 'Cantidad de filas';
export const TOP_N_OPTIONS: { value: number | null; label: string }[] = [
  { value: 5, label: 'Los 5 primeros' },
  { value: 10, label: 'Los 10 primeros' },
  { value: 20, label: 'Los 20 primeros' },
  { value: 50, label: 'Los 50 primeros' },
  { value: 100, label: 'Los 100 primeros' },
  { value: null, label: 'Todos' },
];

/** El mismo archivo (variable, filas y columnas del archivo, sin las calculadas). */
function sameFile(a: ExcelProfileState | null | undefined, b: ExcelProfileState | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  const base = (p: ExcelProfileState) =>
    p.columns
      .filter((c) => !c.computed)
      .map((c) => c.name)
      .join('|');
  return a.variable === b.variable && a.rows === b.rows && base(a) === base(b);
}

/** What one "Armar análisis" asked for. */
export interface BuilderParams {
  rows: string;
  columnsBy: string | null;
  valueColumn: string | null;
  agg: Aggregation;
  showPercent: boolean;
  topN: number | null;
  // false: the groups past topN are left out (no "Otros" row).
  restRow: boolean;
  // 2 to MAX_VALUES values side by side (never with columnsBy), else null.
  values: string[] | null;
}

/** What "Descargar Excel" exports: exactly the analysis on screen. */
export interface BuilderSelection {
  groupColumns: string[];
  columnsBy: string | null;
  valueColumn: string | null;
  agg: Aggregation;
  showPercent: boolean;
  topN: number | null;
  restRow: boolean;
  dateColumns: string[];
  values: string[] | null;
  // «Resaltar» de la tabla (13-3), listo para el Excel (null = sin resaltar
  // o semáforo incompleto).
  format: TableFormat | null;
}

export interface BuilderCard {
  label: string;
  value: number;
  pct: number;
}

/**
 * Sin código, paso 4 - one builder like a pivot table: "Filas por",
 * "Columnas por" (optional, cross table), "Valor" + how (sum, average,
 * count), what to show (% del total / % acumulado, Top N + "Otros") and the
 * chart. "Armar análisis" sends ONE request - /summary-table for a plain
 * summary (the same Pareto ranking as the dashboard), /pivot-table for a
 * cross table or rows by month - and shows the table, KPI cards and the
 * chart. Every calculation runs in pandas on the backend. A new filter
 * re-runs what is on screen (the previous request is cancelled and its
 * result cleared first, so numbers from old filters never show).
 */
@Component({
  selector: 'app-manual-builder',
  standalone: false,
  templateUrl: './manual-builder.component.html',
  styleUrl: './manual-builder.component.scss',
})
export class ManualBuilderComponent implements OnChanges, OnDestroy {
  @Input() profile: ExcelProfileState | null = null;
  @Input() filters: ManualFilter[] = [];
  // Set when the filters leave no rows: nothing is requested, and the
  // button says why.
  @Input() blockedReason: string | null = null;
  // "Mi tablero": why nothing more can be pinned (the board is full), or null.
  @Input() pinBlockedReason: string | null = null;
  // "Fijar al tablero": the selection on screen + what kind of piece.
  @Output() pin = new EventEmitter<BoardPin>();
  // "Ver las filas": a bar, a table cell or a figure card was clicked.
  @Output() detailRequested = new EventEmitter<DetailRequest>();

  rowsBy: string | null = null;
  columnsBy: string | null = null;
  valueColumn: string | null = null;
  // "+ Agregar valor": the values shown next to valueColumn (null = not
  // chosen yet).
  extraValues: (string | null)[] = [];
  agg: Aggregation = 'sum';
  showPercent = true;
  topN: number | null = DEFAULT_TOP_N;
  // «Juntar el resto en Otros»: unchecked shows only the first topN.
  restRow = true;
  chart: BuilderChart = 'auto';
  scatterX: string | null = null;
  // «Resaltar» de la tabla en pantalla (13-3): no pide «Armar análisis» de
  // nuevo; se reinicia al armar otra selección.
  tableFormat: TableFormat | null = null;

  readonly aggOptions = AGG_OPTIONS;
  readonly topNOptions = TOP_N_OPTIONS;
  // "71,7%"; a share above zero that rounds to 0 reads "<0,1 %".
  readonly formatPct = formatPct;

  loading = false;
  result: TableResult | null = null;
  requestError: string | null = null;
  // Params of the result on screen (what the Excel exports) and of the last
  // request (what a filter change repeats).
  shown: BuilderParams | null = null;
  private requested: BuilderParams | null = null;
  // A re-run that waited for the "no rows" block to end.
  private pendingRerun = false;

  svgChart: ChartResult | null = null;
  svgLoading = false;

  private sub?: Subscription;
  private svgSub?: Subscription;
  private moneySub: Subscription;

  constructor(private notebook: NotebookService) {
    // "Es dinero" changed in step 2: re-run what is on screen.
    this.moneySub = moneyColumnsChanged.subscribe(() => this.rerun());
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.svgSub?.unsubscribe();
    this.moneySub.unsubscribe();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['profile']) {
      // El mismo archivo con columnas cambiadas (una calculada nueva, 13-6):
      // lo armado se conserva si sus columnas siguen ahí, y se recalcula.
      const previous = changes['profile'].previousValue as ExcelProfileState | null;
      if (this.requested && sameFile(previous, this.profile) && this.paramsFit(this.requested)) {
        this.rerun();
        return;
      }
      this.reset();
      return;
    }
    const filtersChanged = !!changes['filters'] && !changes['filters'].firstChange;
    if (filtersChanged || (changes['blockedReason'] && this.pendingRerun && !this.blockedReason)) {
      this.rerun();
    } else if (changes['blockedReason'] && this.blockedReason) {
      // Never leave numbers on screen that the current filters don't produce.
      this.clearResult();
      this.pendingRerun = !!this.requested;
    }
  }

  /** Las columnas de lo armado siguen en el perfil, con un tipo que sirve. */
  private paramsFit(p: BuilderParams): boolean {
    const groupable = new Set(this.groupableColumns.map((c) => c.name));
    const numeric = new Set(this.numericColumns.map((c) => c.name));
    return (
      groupable.has(p.rows) &&
      (!p.columnsBy || groupable.has(p.columnsBy)) &&
      (!p.valueColumn || numeric.has(p.valueColumn)) &&
      (p.values ?? []).every((v) => numeric.has(v)) &&
      (!this.scatterX || numeric.has(this.scatterX))
    );
  }

  /** «Armar análisis» usa esta columna (en el formulario o en lo armado). */
  usesColumn(name: string): boolean {
    const r = this.requested;
    const used = [this.rowsBy, this.columnsBy, this.valueColumn, this.scatterX, ...this.extraValues];
    if (r) {
      used.push(r.rows, r.columnsBy, r.valueColumn, ...(r.values ?? []));
    }
    return used.includes(name);
  }

  // --- columns -----------------------------------------------------------

  private get columns(): ExcelProfileColumn[] {
    return this.profile?.columns ?? [];
  }

  get groupableColumns(): ExcelProfileColumn[] {
    return this.columns.filter((c) => c.type === 'categorica' || c.type === 'fecha');
  }

  get numericColumns(): ExcelProfileColumn[] {
    return this.columns.filter((c) => c.type === 'numerica');
  }

  get dateColumns(): string[] {
    return this.columns.filter((c) => c.type === 'fecha').map((c) => c.name);
  }

  isDate(name: string | null): boolean {
    return !!name && this.dateColumns.includes(name);
  }

  private isCategory(name: string | null): boolean {
    return !!name && this.columns.some((c) => c.name === name && c.type === 'categorica');
  }

  // --- form state ---------------------------------------------------------

  /** Distinct chosen values (valueColumn first), when there are 2 or more. */
  private get formValues(): string[] | null {
    if (!this.valueColumn) {
      return null;
    }
    const chosen = [this.valueColumn, ...this.extraValues].filter((v): v is string => !!v);
    const distinct = chosen.filter((v, i) => chosen.indexOf(v) === i);
    return distinct.length > 1 ? distinct : null;
  }

  private get formParams(): BuilderParams | null {
    if (!this.rowsBy) {
      return null;
    }
    const values = this.formValues;
    return {
      rows: this.rowsBy,
      columnsBy: this.columnsBy && this.columnsBy !== this.rowsBy ? this.columnsBy : null,
      valueColumn: this.valueColumn,
      agg: this.valueColumn ? this.agg : 'count',
      // Several values show no percentages (they are not parts of one total).
      showPercent: values ? false : this.showPercent,
      topN: this.topN,
      restRow: this.topN === null ? true : this.restRow,
      values,
    };
  }

  /** Cross table (/pivot-table): with "Columnas por", rows by month or several values. */
  private isPivot(p: { rows: string; columnsBy: string | null; values?: string[] | null }): boolean {
    return !!p.columnsBy || this.isDate(p.rows) || !!p.values;
  }

  get formIsPivot(): boolean {
    return (
      !!this.rowsBy && this.isPivot({ rows: this.rowsBy, columnsBy: this.columnsBy, values: this.formValues })
    );
  }

  // --- several values -------------------------------------------------------

  get multiValue(): boolean {
    return this.extraValues.length > 0;
  }

  /** Why "+ Agregar valor" is off right now (or null). */
  get addValueBlockedReason(): string | null {
    if (this.columnsBy) {
      return 'Varios valores no se combinan con «Columnas por»: quita las columnas para agregar otro valor.';
    }
    if (!this.valueColumn || this.agg === 'count') {
      return 'Elige primero un «Valor» para sumar o promediar.';
    }
    if (1 + this.extraValues.length >= MAX_VALUES) {
      return `Puedes mostrar como máximo ${MAX_VALUES} valores a la vez.`;
    }
    return null;
  }

  addValue(): void {
    if (this.addValueBlockedReason) {
      return;
    }
    const used = new Set([this.valueColumn, ...this.extraValues]);
    const next = this.numericColumns.find((c) => !used.has(c.name))?.name ?? null;
    this.extraValues = [...this.extraValues, next];
  }

  removeValue(index: number): void {
    this.extraValues = this.extraValues.filter((_v, i) => i !== index);
  }

  setExtraValue(index: number, value: string | null): void {
    this.extraValues = this.extraValues.map((v, i) => (i === index ? value : v));
  }

  /** Why "Armar análisis" can't run right now, in plain words (or null). */
  get buildBlockedReason(): string | null {
    if (this.blockedReason) {
      return this.blockedReason;
    }
    if (!this.profile) {
      return 'Sube un archivo para armar un análisis.';
    }
    if (!this.rowsBy) {
      return 'Elige qué va en «Filas por».';
    }
    if (this.columnsBy && this.columnsBy === this.rowsBy) {
      return '«Filas por» y «Columnas por» deben ser columnas distintas.';
    }
    if (this.multiValue && this.columnsBy) {
      return 'Varios valores no se combinan con «Columnas por»: quita una de las dos cosas.';
    }
    if (this.multiValue && (!this.valueColumn || this.agg === 'count')) {
      return 'Para ver varios valores elige «Sumar» o «Promediar» y un «Valor».';
    }
    if (this.multiValue && this.extraValues.some((v) => !v)) {
      return 'Elige la columna de cada valor agregado, o quítalo.';
    }
    if (this.multiValue) {
      const chosen = [this.valueColumn, ...this.extraValues];
      if (new Set(chosen).size !== chosen.length) {
        return 'Ese valor ya está elegido: elige otra columna o quítalo.';
      }
    }
    if (!this.valueColumn && this.agg !== 'count') {
      return 'Elige un «Valor», o en «Cómo» elige «Contar filas».';
    }
    if (this.resolveChart(this.formParams!, null) === 'dispersion' && !this.scatterX) {
      return 'La dispersión necesita una segunda columna numérica (eje X).';
    }
    return null;
  }

  /** The form changed since the result on screen was armed. */
  get outdated(): boolean {
    const form = this.formParams;
    return !!this.shown && !!form && JSON.stringify(form) !== JSON.stringify(this.shown);
  }

  // No value -> count rows; choosing a value goes back to adding it up
  // (always the same, whatever is on screen).
  onValueChange(): void {
    this.agg = this.valueColumn ? (this.agg === 'count' ? 'sum' : this.agg) : 'count';
  }

  // A cross table / rows by month shows at most 100 rows, "Todos" included
  // (the backend says so when there are more): nothing to reset here.
  onShapeChange(): void {}

  /**
   * Histogram, heat map and dispersion are drawn by the backend over every
   * filtered row: they can't follow "Promediar"/"Contar filas" or the Top N
   * + "Otros" folding, so they are offered only when adding up.
   */
  get svgChartsNote(): string | null {
    const p = this.formParams;
    if (!p || !p.valueColumn) {
      return null;
    }
    return p.agg === 'sum'
      ? 'Histograma, mapa de calor y dispersión usan todas las filas filtradas, sin juntar el resto en «Otros».'
      : 'Histograma, mapa de calor y dispersión solo están con «Sumar»: no pueden promediar ni contar.';
  }

  // --- chart choice -------------------------------------------------------

  /** Charts that fit the form's shape (the picker only offers these). */
  get chartOptions(): { value: BuilderChart; label: string }[] {
    const p = this.formParams;
    if (!p) {
      return [{ value: 'auto', label: 'Automática' }];
    }
    const groups = this.shown && !this.outdated ? this.groupCount : null;
    const auto = { value: 'auto' as BuilderChart, label: `Automática (${this.chartLabel(this.autoChart(p, groups))})` };
    return [auto, ...this.fittingCharts(p).map((value) => ({ value, label: CHART_LABELS[value] }))];
  }

  private fittingCharts(p: BuilderParams): Exclude<BuilderChart, 'auto'>[] {
    const list: Exclude<BuilderChart, 'auto'>[] = [];
    if (p.values) {
      // One series per value: bars side by side (or stacked).
      return ['agrupadas', 'apiladas'];
    }
    if (p.columnsBy) {
      list.push('agrupadas', 'apiladas');
      if (p.valueColumn && p.agg === 'sum' && this.isCategory(p.rows) && this.isCategory(p.columnsBy)) {
        list.push('heatmap');
      }
    } else if (this.isDate(p.rows)) {
      list.push('tendencia', 'ranking');
    } else {
      list.push('pareto', 'ranking', 'dona');
    }
    if (p.valueColumn && p.agg === 'sum') {
      list.push('histograma');
      if (!p.columnsBy && this.numericColumns.length > 1) {
        list.push('dispersion');
      }
    }
    return list;
  }

  chartLabel(chart: Exclude<BuilderChart, 'auto'>): string {
    return CHART_LABELS[chart].split(' (')[0].toLowerCase();
  }

  /**
   * The chart to draw. "Automática": rows by date -> line; with columns ->
   * grouped bars; ≤ 6 groups with % -> donut; otherwise Pareto. A choice
   * that no longer fits the shape falls back to the automatic one.
   */
  resolveChart(p: BuilderParams, groups: number | null): Exclude<BuilderChart, 'auto'> {
    const chosen = this.chart;
    if (chosen !== 'auto' && this.fittingCharts(p).includes(chosen)) {
      return chosen;
    }
    return this.autoChart(p, groups);
  }

  private autoChart(p: BuilderParams, groups: number | null): Exclude<BuilderChart, 'auto'> {
    if (p.columnsBy || p.values) {
      return 'agrupadas';
    }
    if (this.isDate(p.rows)) {
      return 'tendencia';
    }
    if (p.showPercent && groups !== null && groups > 0 && groups <= MAX_GROUPS_FOR_DONUT) {
      return 'dona';
    }
    return 'pareto';
  }

  get activeChart(): Exclude<BuilderChart, 'auto'> | null {
    return this.shown ? this.resolveChart(this.shown, this.groupCount) : null;
  }

  get canvasView(): ChartView | null {
    const chart = this.activeChart;
    return chart && !SVG_CHARTS.includes(chart as SvgChart) ? (chart as ChartView) : null;
  }

  onChartChange(): void {
    // A canvas chart redraws from the records already here; an SVG chart is
    // asked for once (same data the table used).
    if (this.shown && this.result && !this.result.error) {
      this.loadSvgChart(this.shown);
    }
  }

  // --- arming -------------------------------------------------------------

  build(): void {
    this.onShapeChange();
    const params = this.formParams;
    if (!params || this.buildBlockedReason || this.loading) {
      return;
    }
    if (JSON.stringify(params) !== JSON.stringify(this.requested)) {
      this.tableFormat = null;
    }
    this.run(params);
  }

  private rerun(): void {
    if (!this.requested) {
      return;
    }
    if (this.blockedReason) {
      this.clearResult();
      this.pendingRerun = true;
      return;
    }
    this.run(this.requested);
  }

  private run(params: BuilderParams): void {
    if (!this.profile || this.blockedReason) {
      return;
    }
    this.pendingRerun = false;
    // Only the latest request may show its result; the previous one is
    // cancelled and its numbers cleared right away.
    this.sub?.unsubscribe();
    this.clearResult();
    this.requested = params;
    this.loading = true;
    this.sub = this.request(params).subscribe({
      next: (res) => {
        this.loading = false;
        const data = res.data ?? null;
        if (data && !data.error) {
          this.result = data;
          this.shown = params;
          this.loadSvgChart(params);
        } else {
          // A 200 that carries an execution error: say it in words.
          this.shown = null;
          this.requestError =
            data?.error?.message ?? 'No se pudo armar el análisis. Inténtalo otra vez.';
        }
      },
      error: (err: HttpErrorResponse) => {
        this.loading = false;
        this.shown = null;
        this.requestError =
          (typeof err.error?.message === 'string' ? err.error.message : null) ??
          'No se pudo armar el análisis. Revisa tu conexión e inténtalo otra vez.';
      },
    });
  }

  private request(p: BuilderParams): Observable<ApiResponse<TableResult>> {
    const variable = this.profile!.variable;
    if (this.isPivot(p)) {
      return this.notebook.pivotTable({
        variable,
        rows: [p.rows],
        columnsBy: p.columnsBy,
        valueColumn: p.valueColumn,
        agg: p.agg,
        filters: this.filters ?? [],
        showPercent: p.showPercent,
        topN: p.topN,
        ...(p.restRow ? {} : { restRow: false }),
        dateColumns: this.dateColumns,
        ...(p.values ? { values: p.values } : {}),
      });
    }
    return this.notebook.summaryTable(variable, [p.rows], p.valueColumn, false, this.filters ?? [], p.agg, {
      topN: p.topN,
      showPercent: p.showPercent,
      ...(p.restRow ? {} : { restRow: false }),
    });
  }

  private loadSvgChart(p: BuilderParams): void {
    this.svgSub?.unsubscribe();
    this.svgChart = null;
    this.svgLoading = false;
    const chart = this.resolveChart(p, this.groupCount);
    if (!SVG_CHARTS.includes(chart as SvgChart) || !this.profile || !p.valueColumn) {
      return;
    }
    const columns =
      chart === 'heatmap' ? [p.rows, p.columnsBy!] : chart === 'dispersion' ? [this.scatterX!, p.valueColumn] : [];
    if (chart === 'dispersion' && !this.scatterX) {
      return;
    }
    this.svgLoading = true;
    this.svgSub = this.notebook
      .generateChart(this.profile.variable, columns, p.valueColumn, chart, true, this.filters ?? [])
      .subscribe({
        next: (res) => {
          this.svgLoading = false;
          this.svgChart = res.data ?? null;
        },
        error: (err: HttpErrorResponse) => {
          this.svgLoading = false;
          this.svgChart = {
            stdout: null,
            result_html: null,
            result_text: null,
            chart_svg: null,
            error: {
              type: 'Gráfica',
              message: typeof err.error?.message === 'string' ? err.error.message : 'No se pudo dibujar la gráfica.',
              traceback: '',
            },
            needsConfirmation: false,
            cardinalityWarning: null,
            explanation: null,
          };
        },
      });
  }

  private clearResult(): void {
    this.sub?.unsubscribe();
    this.svgSub?.unsubscribe();
    this.loading = false;
    this.svgLoading = false;
    this.result = null;
    this.svgChart = null;
    this.shown = null;
    this.requestError = null;
  }

  private reset(): void {
    this.clearResult();
    this.requested = null;
    this.pendingRerun = false;
    const names = new Set(this.columns.map((c) => c.name));
    if (!this.rowsBy || !names.has(this.rowsBy)) {
      this.rowsBy = null;
    }
    if (!this.columnsBy || !names.has(this.columnsBy)) {
      this.columnsBy = null;
    }
    if (!this.numericColumns.some((c) => c.name === this.valueColumn)) {
      // Smart default: the first money column, else the first number.
      const money = this.numericColumns.find((c) => looksLikeMoney(c.name));
      this.valueColumn = (money ?? this.numericColumns[0])?.name ?? null;
    }
    this.agg = this.valueColumn ? 'sum' : 'count';
    this.extraValues = [];
    this.scatterX = null;
    this.chart = 'auto';
    this.tableFormat = null;
  }

  // --- result views -------------------------------------------------------

  get notices(): string[] {
    return this.result?.notices ?? [];
  }

  /** Value column the result used ("Cantidad de filas" when counting). */
  get resultValueKey(): string {
    return this.result?.valueColumn ?? this.shown?.valueColumn ?? '';
  }

  get totalLabel(): string {
    return this.result?.totalLabel ?? 'Total general';
  }

  private get records(): Record<string, unknown>[] {
    return this.result?.result_records ?? [];
  }

  /**
   * Rows of the result, without the cross table's totals row - only ever
   * the LAST record of a pivot result (a real group named "Total general"
   * in a plain summary is a group like any other).
   */
  private get bodyRecords(): Record<string, unknown>[] {
    const p = this.shown;
    if (!p) {
      return [];
    }
    const records = this.records;
    const last = records[records.length - 1];
    if (this.isPivot(p) && last && String(last[p.rows]) === this.totalLabel) {
      return records.slice(0, -1);
    }
    return records;
  }

  get groupCount(): number | null {
    return this.shown ? this.bodyRecords.length : null;
  }

  /** Series of the grouped/stacked bars: one per "Columnas por" value (or per value). */
  get seriesKeys(): string[] {
    const first = this.bodyRecords[0];
    const rows = this.shown?.rows;
    const values = this.shown?.values;
    if (first && values) {
      // One series per value, in the order chosen (the record's keys come
      // sorted from the server).
      return values.filter((v) => v in first);
    }
    if (!first || !rows || !this.shown?.columnsBy) {
      return [];
    }
    return Object.keys(first).filter((k) => k !== rows && k !== this.totalLabel && !PERCENT_KEYS.includes(k));
  }

  /**
   * Key the chart formats its values with: a count is never pesos, so it
   * uses "Cantidad de filas" even when a money column was counted.
   */
  get chartValueKey(): string {
    if (this.shown?.agg === 'count') {
      return COUNT_LABEL;
    }
    // Several values: the axis is in pesos only when every value is money.
    const values = this.shown?.values;
    if (values) {
      return values.find((v) => !looksLikeMoney(v)) ?? values[0];
    }
    return this.resultValueKey;
  }

  /** Records for the canvas chart: {row label, value[, % columns]}. */
  get chartRecords(): Record<string, unknown>[] {
    const p = this.shown;
    if (!p) {
      return [];
    }
    if (p.columnsBy || p.values) {
      return this.bodyRecords;
    }
    const valueKey = this.chartValueKey;
    // Rows by month: the pivot's only value column is the totals column.
    const source = this.isPivot(p) ? this.totalLabel : this.resultValueKey;
    if (source === valueKey) {
      return this.bodyRecords;
    }
    return this.bodyRecords.map((r) => {
      const out: Record<string, unknown> = { ...r, [valueKey]: r[source] };
      if (valueKey !== source) {
        delete out[source];
      }
      return out;
    });
  }

  get valueIsMoney(): boolean {
    return !!this.shown && this.shown.agg !== 'count' && looksLikeMoney(this.resultValueKey);
  }

  /** KPI cards: a plain summary with % and a handful of groups. */
  get cards(): BuilderCard[] {
    const p = this.shown;
    if (!p || this.isPivot(p) || !p.showPercent) {
      return [];
    }
    const rows = this.bodyRecords;
    if (!rows.length || rows.length > MAX_GROUPS_FOR_CARDS) {
      return [];
    }
    const valueKey = this.resultValueKey;
    return rows.map((r) => ({
      label: String(r[p.rows] ?? ''),
      value: toNumber(r[valueKey]),
      pct: toNumber(r['% del total']),
    }));
  }

  /** One line saying what is on screen, in plain words. */
  get resultTitle(): string {
    const p = this.shown;
    if (!p) {
      return '';
    }
    const what = p.values ? listEs(p.values) : p.valueColumn;
    const how = p.agg === 'count' || !p.valueColumn
      ? 'Cantidad de filas'
      : p.agg === 'mean'
        ? `Promedio de ${what}`
        : `Suma de ${what}`;
    const by = p.columnsBy ? `${p.rows} y ${p.columnsBy}` : this.isDate(p.rows) ? `${p.rows} (por mes)` : p.rows;
    return `${how} por ${by}`;
  }

  // --- "Ver las filas" ------------------------------------------------------

  /** What the table / chart on screen was armed with (null while arming). */
  get detailContext(): DetailContext | null {
    const p = this.shown;
    const result = this.result;
    if (!p || !result || result.error) {
      return null;
    }
    const pivot = this.isPivot(p);
    return {
      rows: p.rows,
      columnsBy: p.columnsBy,
      valueColumn: p.valueColumn,
      agg: p.agg,
      values: p.values,
      dateColumns: this.dateColumns,
      pivot,
      totalLabel: this.totalLabel,
      rowLabels: this.bodyRecords.map((r) => String(r[p.rows] ?? '')),
      columnLabels: p.columnsBy ? this.seriesKeys : [],
      outOfRanking: pivot ? [] : outOfRankingLabels(result.stdout),
    };
  }

  onChartPick(pick: ChartPick): void {
    const ctx = this.detailContext;
    if (ctx) {
      this.detailRequested.emit(chartRequest(ctx, pick));
    }
  }

  onCellClick(cell: TableCellClick): void {
    const ctx = this.detailContext;
    if (ctx) {
      this.detailRequested.emit(cellRequest(ctx, String(cell.row[ctx.rows] ?? ''), cell.column));
    }
  }

  /** A figure card: the rows of its group. */
  openCardRows(label: string): void {
    const ctx = this.detailContext;
    if (ctx) {
      this.detailRequested.emit(kpiRequest(ctx, label));
    }
  }

  // --- "Fijar al tablero" -------------------------------------------------

  /** The selection on screen, as a board piece keeps it (never its numbers). */
  get pinSelection(): PieceSelection | null {
    const p = this.shown;
    const chart = this.activeChart;
    if (!p || !chart || !this.result) {
      return null;
    }
    return {
      rows: p.rows,
      columnsBy: p.columnsBy,
      valueColumn: p.valueColumn,
      agg: p.agg,
      showPercent: p.showPercent,
      topN: p.topN,
      ...(p.restRow ? {} : { restRow: false }),
      dateColumns: this.dateColumns,
      chart,
      scatterX: this.scatterX,
      ...(p.values ? { values: p.values } : {}),
    };
  }

  /** "Suma de Saldo" / "Cantidad de filas": the measure of the result. */
  private get measureTitle(): string {
    return this.resultTitle.split(' por ')[0];
  }

  pinAs(kind: 'chart' | 'table'): void {
    const selection = this.pinSelection;
    if (!selection || this.pinBlockedReason) {
      return;
    }
    // Solo la tabla se lleva el «Resaltar» (una gráfica no lo usa).
    const withFormat = kind === 'table' && this.tableFormat ? { ...selection, format: { ...this.tableFormat } } : selection;
    this.pin.emit({ kind, title: this.resultTitle, selection: withFormat });
  }

  /** A figure: the total (group null) or one group's value (a KPI card). */
  pinFigure(group: string | null): void {
    const selection = this.pinSelection;
    // Several values have no single figure to pin.
    if (!selection || this.pinBlockedReason || this.shown?.values) {
      return;
    }
    const title = group === null ? `${this.measureTitle} (total)` : `${this.measureTitle}: ${group}`;
    this.pin.emit({ kind: 'kpi', title, selection: { ...selection, group } });
  }

  get exportSelection(): BuilderSelection | null {
    const p = this.shown;
    if (!p) {
      return null;
    }
    return {
      groupColumns: [p.rows],
      columnsBy: p.columnsBy,
      valueColumn: p.valueColumn,
      agg: p.agg,
      showPercent: p.showPercent,
      topN: p.topN,
      restRow: p.restRow,
      dateColumns: this.dateColumns,
      values: p.values,
      format: normalizeTableFormat(this.tableFormat),
    };
  }
}

/** "Corriente, 1 - 30 y Más de 90". */
function listEs(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}
