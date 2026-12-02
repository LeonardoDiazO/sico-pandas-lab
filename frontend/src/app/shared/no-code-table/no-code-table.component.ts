import { HttpErrorResponse } from '@angular/common/http';
import { Component, Input, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { Subscription } from 'rxjs';

import { Aggregation, ExcelProfileColumn, ManualFilter, ParetoStats, TableResult } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { looksLikeMoney, moneyColumnsChanged } from '../money-format';
import { toNumber } from '../pareto-data';
import { ExcelProfileState } from '../no-code-chart/no-code-chart.component';

// Same set Story 7.2 already established for chart grouping - a numeric
// column doesn't make sense to group BY, only to sum.
const GROUPABLE_TYPES: ExcelProfileColumn['type'][] = ['categorica', 'fecha'];

// User feedback (real file: "detallado comfenalco"): a summary with only a
// handful of groups (e.g. 3 cost types, 96%/2.4%/1.4%) reads better as KPI
// cards than as a table row-by-row - but a table is still the right shape
// once there are enough groups that cards would just wrap into a wall of
// boxes. Chosen well below chart_builder.py's HIGH_CARDINALITY_THRESHOLD
// (15): that threshold is about pie/bar legibility, this is about "still
// scannable as cards at a glance," a stricter bar.
const MAX_GROUPS_FOR_CARDS = 8;

// The columns build_summary_code() always adds on top of the group-name
// column and the value column itself (table_builder.py) - used to find
// "whatever key is left" as the group's label, without hardcoding the
// grouping column's actual name (which the user picks freely).
const SUMMARY_METRIC_KEYS = ['% del total', '% acumulado', '80/20'];

export interface SummaryCard {
  label: string;
  value: number;
  pctTotal: number;
  pctAcum: number;
  marker: string;
}

// Matches table_builder.py's _pareto_marker_lines() printed sentence exactly
// (e.g. "42 de 171 filas concentran el 80% del total." or "1 de 3 categoría
// concentra el 80% del total.") - captures n_cruce, n_total, pct_cruce.
const PARETO_SENTENCE_PATTERN = /(\d+) de (\d+) .+ el (\d+)% del total\./;

interface ParetoInfo {
  nCruce: number;
  nTotal: number;
  pctCruce: number;
}

// Forms of summarizing a group (same as the dashboard's metric aggregation).
export const AGG_OPTIONS: { value: Aggregation; label: string }[] = [
  { value: 'sum', label: 'Sumar' },
  { value: 'mean', label: 'Promediar' },
  { value: 'count', label: 'Contar filas' },
];

interface SortParams {
  column: string;
  ascending: boolean;
}

interface SummaryParams {
  groupColumns: string[];
  valueColumn: string;
  agg: Aggregation;
  detail: boolean;
}

/**
 * Story 8.1: sort the raw rows of a bound DataFrame by a numeric column, no
 * Python involved - the simplest of Epic 8's "no-code table" flows. Reuses
 * app-cell-result to render the result table (same sanitized-HTML path the
 * free notebook already uses for any cell whose last expression is a
 * DataFrame), so this component only owns the column/direction selectors.
 */
@Component({
  selector: 'app-no-code-table',
  standalone: false,
  templateUrl: './no-code-table.component.html',
  styleUrl: './no-code-table.component.scss',
})
export class NoCodeTableComponent implements OnChanges, OnDestroy {
  @Input() profile: ExcelProfileState | null = null;
  // Filters of the shared "Análisis a mano" panel (manual-filters) - applied
  // before sorting/grouping. When they change, whatever was already
  // generated here is recalculated with them.
  @Input() filters: ManualFilter[] = [];
  // Set when the filters leave no rows: the buttons are disabled and this
  // says why (no request is sent).
  @Input() blockedReason: string | null = null;

  selectedValueColumn: string | null = null;
  // "Mayor a menor" first - matches the literal user request ("ordenar el
  // neto de toda la factura", read as biggest-first).
  ascending = false;
  sorting = false;
  sortResult: TableResult | null = null;

  // Story 8.2: group-by columns (checkboxes, same pattern as Story 7.2's
  // chart grouping) + a required value column to sum and take percentages
  // of - deliberately no "count rows" mode without a value column (out of
  // scope, the feedback was specifically about percentage of *value*).
  selectedGroupColumns: string[] = [];
  selectedSummaryValueColumn: string | null = null;
  summarizing = false;
  summaryResult: TableResult | null = null;
  // User feedback: the aggregate total per group wasn't enough - "faltaria
  // un resumen detallado, en el que por ejemplo salga LATIN LOGISTICS ...
  // las n veces". Off by default (keeps the original aggregate-only view
  // as the default experience); checking it asks the backend for the
  // subtotal-plus-individual-rows shape instead (build_summary_detail_code).
  showDetail = false;
  // Defaulted to cards whenever a new eligible summary arrives (set in
  // summarizeTable() below); the user can still flip back to the table.
  viewAsCards = false;

  // How each group is summarized ("Forma de resumir").
  agg: Aggregation = 'sum';
  readonly aggOptions = AGG_OPTIONS;

  // Params of the table on screen (or on its way) - what a recalculation
  // repeats - and of the last one that succeeded - what the Excel exports.
  private sortParams: SortParams | null = null;
  private summaryParams: SummaryParams | null = null;
  private sortShown: SortParams | null = null;
  private summaryShown: SummaryParams | null = null;
  // A recalculation that arrived while the filters left no rows.
  private pendingRecalc = false;
  private sortSub?: Subscription;
  private summarySub?: Subscription;
  private moneySub: Subscription;

  constructor(private notebook: NotebookService) {
    // "Es dinero" changed in step 2: recalculate what is on screen.
    this.moneySub = moneyColumnsChanged.subscribe(() => this.recalculate());
  }

  ngOnDestroy(): void {
    this.sortSub?.unsubscribe();
    this.summarySub?.unsubscribe();
    this.moneySub.unsubscribe();
  }

  private recalculate(): void {
    if (!this.sortParams && !this.summaryParams) {
      return;
    }
    if (this.blockedReason) {
      this.pendingRecalc = true;
      return;
    }
    this.pendingRecalc = false;
    if (this.sortParams) {
      this.runSort(this.sortParams);
    }
    if (this.summaryParams) {
      this.runSummary(this.summaryParams);
    }
  }

  get filtersPayload(): ManualFilter[] {
    return this.filters ?? [];
  }

  // Cards only make sense for the aggregate view (one row per group) - the
  // detail view's records are individual source rows plus subtotal rows, a
  // shape cards were never designed to represent.
  get cardsEligible(): boolean {
    const records = this.summaryResult?.result_records;
    return (
      !this.showDetail &&
      !this.summaryResult?.error &&
      !!records &&
      records.length > 0 &&
      records.length <= MAX_GROUPS_FOR_CARDS
    );
  }

  // The value column is the same for every card in a given summary - whether
  // it's money is a property of that column, not of each individual group.
  get summaryValueIsMoney(): boolean {
    return this.agg !== 'count' && looksLikeMoney(this.selectedSummaryValueColumn);
  }

  get summaryCards(): SummaryCard[] {
    const records = this.summaryResult?.result_records;
    const valueKey = this.selectedSummaryValueColumn;
    if (!records || !valueKey) {
      return [];
    }
    return records.map((row) => {
      const labelKey = Object.keys(row).find(
        (key) => key !== valueKey && !SUMMARY_METRIC_KEYS.includes(key),
      );
      return {
        label: labelKey ? String(row[labelKey]) : '',
        value: toNumber(row[valueKey]),
        pctTotal: toNumber(row['% del total']),
        pctAcum: toNumber(row['% acumulado']),
        marker: row['80/20'] ? String(row['80/20']) : '',
      };
    });
  }

  // User feedback: replaces the removed NL-assistant question box - "al
  // final dejar algo directamente que nos ayude con un análisis" - then,
  // after trying a deterministic/hardcoded version, explicit correction:
  // "eso está mal porque debe hacerse con una IA... mandandole el promt
  // adecuado". Then a further reversal ("por qué no manda todo... para que
  // gemini pueda sacar un analisis más completo" -> "Todo (los 88 grupos y
  // las 171 filas completos)"): this getter assembles the FULL row/group
  // record lists (see pareto_narrative.py's updated security notes), not
  // just a single top entity - generateNarrative() below sends them to the
  // real assistant and displays whatever it returns. Parses each result's
  // own already-computed printed sentence (table_builder.py's
  // _pareto_marker_lines) for the crossing counts, rather than re-deriving
  // them from result_records, which is capped at MAX_RESULT_ROWS and would
  // silently undercount on a larger file.
  get paretoStatsReady(): boolean {
    return this.buildNarrativeStats() !== null;
  }

  narrativeLoading = false;
  narrativeText: string | null = null;
  narrativeError: string | null = null;

  // Decisión #2: nothing reaches the assistant until the user confirms a
  // dialog stating how many rows/groups and which columns are sent.
  consentPreview: { rows: number; groups: number; columns: string[] } | null = null;
  // The exact payload shown in the dialog - sent as-is on confirm.
  private approvedStats: ReturnType<NoCodeTableComponent['buildNarrativeStats']> = null;

  askNarrativeConsent(): void {
    const stats = this.buildNarrativeStats();
    if (!stats) {
      return;
    }
    const columns = new Set<string>();
    for (const record of [...stats.rowRecords.slice(0, 1), ...stats.groupRecords.slice(0, 1)]) {
      Object.keys(record).forEach((k) => columns.add(k));
    }
    this.approvedStats = stats;
    this.consentPreview = { rows: stats.rowRecords.length, groups: stats.groupRecords.length, columns: [...columns] };
  }

  cancelNarrativeConsent(): void {
    this.consentPreview = null;
    this.approvedStats = null;
  }

  generateNarrative(): void {
    const stats = this.approvedStats;
    this.consentPreview = null;
    this.approvedStats = null;
    if (!stats) {
      return;
    }
    this.narrativeLoading = true;
    this.narrativeText = null;
    this.narrativeError = null;
    this.notebook
      .paretoNarrative(
        stats.valueColumnRow,
        stats.rowStats,
        stats.rowRecords,
        stats.groupColumnsLabel,
        stats.valueColumnGroup,
        stats.groupStats,
        stats.groupRecords,
      )
      .subscribe({
        next: (res) => {
          this.narrativeLoading = false;
          this.narrativeText = res.data?.narrative ?? null;
        },
        error: (err: HttpErrorResponse) => {
          this.narrativeLoading = false;
          const backendMessage = typeof err.error?.message === 'string' ? err.error.message : null;
          this.narrativeError = backendMessage ?? 'No se pudo contactar el asistente.';
        },
      });
  }

  private buildNarrativeStats(): {
    valueColumnRow: string;
    rowStats: ParetoStats;
    rowRecords: Record<string, unknown>[];
    groupColumnsLabel: string;
    valueColumnGroup: string;
    groupStats: ParetoStats;
    groupRecords: Record<string, unknown>[];
  } | null {
    if (!this.sortResult || this.sortResult.error || this.ascending) {
      return null; // Pareto only computed for "mayor a menor" (see build_sort_code)
    }
    if (!this.summaryResult || this.summaryResult.error || this.showDetail) {
      return null; // detail mode's records mix subtotal/individual rows - not a clean top group
    }
    const rowInfo = this.parseParetoSentence(this.sortResult.stdout);
    const groupInfo = this.parseParetoSentence(this.summaryResult.stdout);
    const valueKey = this.selectedValueColumn;
    const summaryValueKey = this.selectedSummaryValueColumn;
    const rowRecords = this.sortResult.result_records;
    const groupRecords = this.summaryResult.result_records;
    if (!rowInfo || !groupInfo || !valueKey || !summaryValueKey || !rowRecords?.length || !groupRecords?.length) {
      return null;
    }

    const rowPct = Math.round((rowInfo.nCruce / rowInfo.nTotal) * 1000) / 10;
    const groupPct = Math.round((groupInfo.nCruce / groupInfo.nTotal) * 1000) / 10;

    // User feedback: "busquemos la manera de enviarselo a gemini de la
    // manera optima y que si pueda responder bien". A raw sort-table row
    // carries every original column (invoice #, seller, gross/net/tax
    // breakdowns, etc.) - only the grouping column(s) (so Gemini can
    // correlate one row back to its group/client, the exact correlation
    // that let it wrongly guess "small scattered invoices" before) and the
    // value/percentage/marker columns are relevant to this comparison.
    // Projecting down to those keeps every row (the user's "todo" - all
    // 171, not just the top one) while dropping noise that would only cost
    // tokens and distract the model from the actual question asked.
    const relevantKeys = new Set([...this.selectedGroupColumns, valueKey, ...SUMMARY_METRIC_KEYS]);
    const rowRecordsProjected = rowRecords.map((record) => {
      const projected: Record<string, unknown> = {};
      for (const key of Object.keys(record)) {
        if (relevantKeys.has(key)) {
          projected[key] = record[key];
        }
      }
      return projected;
    });

    return {
      valueColumnRow: valueKey,
      rowStats: {
        total: rowInfo.nTotal,
        cruce_80: rowInfo.nCruce,
        pct_base: rowPct,
      },
      rowRecords: rowRecordsProjected,
      groupColumnsLabel: this.selectedGroupColumns.join(' + ') || 'grupo',
      valueColumnGroup: summaryValueKey,
      groupStats: {
        total: groupInfo.nTotal,
        cruce_80: groupInfo.nCruce,
        pct_base: groupPct,
      },
      // Already narrow (grouping column(s) + value + '% del total'/'%
      // acumulado'/'80/20' - see build_summary_code) and already sorted
      // descending by value - sent as-is, every group.
      groupRecords,
    };
  }

  private parseParetoSentence(stdout: string | null): ParetoInfo | null {
    const match = stdout?.match(PARETO_SENTENCE_PATTERN);
    if (!match) {
      return null;
    }
    return { nCruce: Number(match[1]), nTotal: Number(match[2]), pctCruce: Number(match[3]) };
  }

  get numericColumns(): ExcelProfileColumn[] {
    return this.profile?.columns.filter((c) => c.type === 'numerica') ?? [];
  }

  get groupableColumns(): ExcelProfileColumn[] {
    return this.profile?.columns.filter((c) => GROUPABLE_TYPES.includes(c.type)) ?? [];
  }

  get canSort(): boolean {
    return !!this.profile && !!this.selectedValueColumn && !this.sorting && !this.blockedReason;
  }

  get canSummarize(): boolean {
    return (
      !!this.profile &&
      this.selectedGroupColumns.length > 0 &&
      !!this.selectedSummaryValueColumn &&
      !this.summarizing &&
      !this.blockedReason
    );
  }

  // What "Descargar Excel" includes besides the rows: only views that were
  // generated (what the user is looking at).
  get exportSelection(): {
    groupColumns: string[];
    valueColumn: string | null;
    agg: Aggregation;
    sortColumn: string | null;
    ascending: boolean;
  } {
    // The params the shown tables were generated with, not the dropdowns'
    // current values (they may have changed without generating again).
    const summary = this.summaryShown;
    const sort = this.sortShown;
    return {
      groupColumns: summary ? summary.groupColumns : [],
      valueColumn: summary ? summary.valueColumn : null,
      agg: summary ? summary.agg : 'sum',
      sortColumn: sort ? sort.column : null,
      ascending: sort ? sort.ascending : false,
    };
  }

  ngOnChanges(changes: SimpleChanges): void {
    const filtersChanged = !!changes['filters'] && !changes['filters'].firstChange;
    if ((filtersChanged || changes['blockedReason']) && !changes['profile']) {
      // New filters: recalculate what was already generated, same choices;
      // or run the recalculation that waited for the "no rows" block to end.
      if (filtersChanged || (this.pendingRecalc && !this.blockedReason)) {
        this.recalculate();
      }
    }
    if (changes['profile']) {
      // Smart default (user feedback): auto-pick the first numeric column
      // for both the sort and summary value selectors on a fresh profile,
      // instead of leaving them empty - one less click, and avoids the
      // reported confusion where forgetting to pick a value column
      // silently changes what's being shown.
      if (!this.numericColumns.some((c) => c.name === this.selectedValueColumn)) {
        this.selectedValueColumn = this.numericColumns[0]?.name ?? null;
      }
      if (!this.numericColumns.some((c) => c.name === this.selectedSummaryValueColumn)) {
        this.selectedSummaryValueColumn = this.numericColumns[0]?.name ?? null;
      }
      const groupable = new Set(this.groupableColumns.map((c) => c.name));
      this.selectedGroupColumns = this.selectedGroupColumns.filter((name) => groupable.has(name));
      // Reverted: auto-picking groupableColumns[0] regardless of type/
      // meaning (e.g. a junk placeholder column that happens to sort first)
      // produced a confusing first summary nobody asked for - same reasoning
      // that reverted this default in no-code-chart.component.ts (real bug:
      // it broke línea there by picking a non-"fecha" column). Grouping
      // selection stays manual; only the value-column default below is kept.
      this.sortSub?.unsubscribe();
      this.summarySub?.unsubscribe();
      this.sorting = false;
      this.summarizing = false;
      this.sortResult = null;
      this.summaryResult = null;
      this.sortParams = this.summaryParams = this.sortShown = this.summaryShown = null;
      this.pendingRecalc = false;
      this.agg = 'sum';
      this.resetNarrative();
    }
  }

  private resetNarrative(): void {
    this.narrativeText = null;
    this.narrativeError = null;
  }

  toggleGroupColumn(name: string): void {
    const index = this.selectedGroupColumns.indexOf(name);
    if (index === -1) {
      this.selectedGroupColumns = [...this.selectedGroupColumns, name];
    } else {
      this.selectedGroupColumns = this.selectedGroupColumns.filter((c) => c !== name);
    }
  }

  summarizeTable(): void {
    if (!this.profile || !this.canSummarize || !this.selectedSummaryValueColumn) {
      return;
    }
    this.runSummary({
      groupColumns: [...this.selectedGroupColumns],
      valueColumn: this.selectedSummaryValueColumn,
      agg: this.agg,
      detail: this.showDetail,
    });
  }

  private runSummary(params: SummaryParams): void {
    if (!this.profile || this.blockedReason) {
      return;
    }
    // Only the latest request may show its table.
    this.summarySub?.unsubscribe();
    this.summaryParams = params;
    this.summarizing = true;
    this.summaryResult = null;
    this.resetNarrative();
    this.summarySub = this.notebook
      .summaryTable(
        this.profile.variable,
        params.groupColumns,
        params.valueColumn,
        params.detail,
        this.filtersPayload,
        params.agg,
      )
      .subscribe({
        next: (res) => {
          this.summarizing = false;
          this.summaryResult = res.data ?? null;
          this.summaryShown = this.summaryResult && !this.summaryResult.error ? params : null;
          this.viewAsCards = this.cardsEligible;
        },
        error: (err: HttpErrorResponse) => {
          this.summarizing = false;
          this.summaryShown = null;
          const backendMessage = typeof err.error?.message === 'string' ? err.error.message : null;
          this.summaryResult = {
            stdout: null,
            result_html: null,
            result_text: null,
            chart_svg: null,
            error: {
              type: 'RedError',
              message: backendMessage ?? 'No se pudo contactar el servidor.',
              traceback: '',
            },
            explanation: null,
          };
          this.viewAsCards = false;
        },
      });
  }

  sortTable(): void {
    if (!this.profile || !this.selectedValueColumn || !this.canSort) {
      return;
    }
    this.runSort({ column: this.selectedValueColumn, ascending: this.ascending });
  }

  private runSort(params: SortParams): void {
    if (!this.profile || this.blockedReason) {
      return;
    }
    // Only the latest request may show its table.
    this.sortSub?.unsubscribe();
    this.sortParams = params;
    this.sorting = true;
    this.sortResult = null;
    this.resetNarrative();
    this.sortSub = this.notebook
      .sortTable(this.profile.variable, params.column, params.ascending, this.filtersPayload)
      .subscribe({
      next: (res) => {
        this.sorting = false;
        this.sortResult = res.data ?? null;
        this.sortShown = this.sortResult && !this.sortResult.error ? params : null;
      },
      error: (err: HttpErrorResponse) => {
        // Same pattern as no-code-chart's generateChart() error handling -
        // surface the backend's specific message instead of a generic one.
        this.sorting = false;
        this.sortShown = null;
        const backendMessage = typeof err.error?.message === 'string' ? err.error.message : null;
        this.sortResult = {
          stdout: null,
          result_html: null,
          result_text: null,
          chart_svg: null,
          error: {
            type: 'RedError',
            message: backendMessage ?? 'No se pudo contactar el servidor.',
            traceback: '',
          },
          explanation: null,
        };
      },
    });
  }
}
