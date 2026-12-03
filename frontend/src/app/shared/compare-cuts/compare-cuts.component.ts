import { HttpErrorResponse } from '@angular/common/http';
import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { Subscription } from 'rxjs';

import {
  ColumnClassification,
  CompareMode,
  ComparePeriod,
  CompareRequest,
  CompareResult,
  CompareSelection,
  CompareSummary,
  ComparisonFileResult,
  ExcelProfileColumn,
  ExplainChangeRequest,
  ExplainSide,
  GroupFilter,
  ManualFilter,
} from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { BoardPin, fileKeyOf } from '../dashboard-board/board.models';
import { localDate, readBlobMessage, saveBlob } from '../save-blob';

type ScreenProfile = { variable: string; columns: ExcelProfileColumn[]; rows: number; uploadId?: string };

export const MAX_CUT_LABEL = 40;
export const SECOND_FILE_LOST = 'Vuelve a subir el segundo archivo en Comparar cortes.';
// Name of the second file in the session (backend compare_builder.SECOND_VARIABLE;
// backend/tests/test_change_explainer.py checks that both are the same).
export const SECOND_VARIABLE = 'df_corte_2';
export const NO_EXPLAIN_COLUMNS =
  'Para explicar el cambio, marca en el paso 2 alguna columna como «agrupación».';
export const EXPLAIN_WAIT = 'Espera a que termine la comparación para explicarla.';

const pad = (n: number) => String(n).padStart(2, '0');

/** The whole month (`month0`: 0-11) as a period. */
export function monthPeriod(year: number, month0: number): ComparePeriod {
  const last = new Date(year, month0 + 1, 0).getDate();
  return { from: `${year}-${pad(month0 + 1)}-01`, to: `${year}-${pad(month0 + 1)}-${pad(last)}` };
}

/** Default periods: the month before the last date with data, and that last month. */
export function defaultPeriods(lastDate: string): [ComparePeriod, ComparePeriod] {
  const [year, month] = lastDate.slice(0, 7).split('-').map(Number);
  const before = month === 1 ? monthPeriod(year - 1, 11) : monthPeriod(year, month - 2);
  return [before, monthPeriod(year, month - 1)];
}

/** "2026-10" for a whole month, else "01/10/2026 a 15/10/2026" (same as the server). */
export function periodLabel(p: ComparePeriod): string {
  const [a, b] = p.from <= p.to ? [p.from, p.to] : [p.to, p.from];
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  if (d1 === 1 && y1 === y2 && m1 === m2 && d2 === new Date(y2, m2, 0).getDate()) {
    return a.slice(0, 7);
  }
  const es = (y: number, m: number, d: number) => `${pad(d)}/${pad(m)}/${y}`;
  return `${es(y1, m1, d1)} a ${es(y2, m2, d2)}`;
}

/** The two periods share at least one day. */
export function periodsOverlap(a: ComparePeriod, b: ComparePeriod): boolean {
  const [a1, a2] = a.from <= a.to ? [a.from, a.to] : [a.to, a.from];
  const [b1, b2] = b.from <= b.to ? [b.from, b.to] : [b.to, b.from];
  return a1 <= b2 && b1 <= a2;
}

function formatAmount(value: number, money: boolean): string {
  return money
    ? `$ ${Math.round(value).toLocaleString('es-CO')}`
    : value.toLocaleString('es-CO', { maximumFractionDigits: 2 });
}

/** "3 nuevos · 2 ya no están · total ▲ $ 1.234 (12,5 %)". */
export function compareSummaryText(s: CompareSummary): string {
  const parts = [
    `${s.nuevos} ${s.nuevos === 1 ? 'nuevo' : 'nuevos'}`,
    `${s.yaNoEstan} ${s.yaNoEstan === 1 ? 'ya no está' : 'ya no están'}`,
  ];
  if (s.diferencia !== null) {
    const arrow = s.diferencia > 0 ? '▲' : s.diferencia < 0 ? '▼' : '=';
    let total = `total ${arrow} ${formatAmount(Math.abs(s.diferencia), s.dinero)}`;
    if (s.variacion !== null) {
      total += ` (${s.variacion.toLocaleString('es-CO', { maximumFractionDigits: 1 })} %)`;
    }
    parts.push(total);
  }
  return parts.join(' · ');
}

/**
 * «Comparar cortes» (Sin código, paso 4): the same report at two moments,
 * side by side by one column - each cut's value, the difference, the %
 * change, "▲ Sube / ▼ Baja / = Igual" and "Nuevo / Ya no está / En
 * ambos", with a "Total general" row. Corte 1 is the main file; corte 2 a
 * second file uploaded here (its columns matched by name; the main file is
 * never replaced) or, with a date column, two periods of it. The step-4
 * filters apply to both cuts. Downloads to Excel and pins to "Mi tablero".
 */
@Component({
  selector: 'app-compare-cuts',
  standalone: false,
  templateUrl: './compare-cuts.component.html',
  styleUrl: './compare-cuts.component.scss',
})
export class CompareCutsComponent implements OnChanges, OnDestroy {
  @Input() profile: ScreenProfile | null = null;
  @Input() filters: ManualFilter[] = [];
  // Filters that leave no rows: nothing is compared.
  @Input() blockedReason: string | null = null;
  @Input() pinBlockedReason: string | null = null;
  // The main file's name without extension (default name of corte 1).
  @Input() mainLabel: string | null = null;
  // Roles confirmed in step 2: «Explicar este cambio» uses the 'dimension' ones.
  @Input() roles: ColumnClassification[] | null = null;
  @Output() pin = new EventEmitter<BoardPin>();

  readonly maxLabel = MAX_CUT_LABEL;
  readonly uid = `cc-${Math.random().toString(36).slice(2, 9)}`;

  mode: CompareMode = 'file';
  second: ComparisonFileResult | null = null;
  uploading = false;
  uploadError: string | null = null;

  dimension: string | null = null;
  // null = "Contar filas".
  valueColumn: string | null = null;
  dateColumn: string | null = null;
  periods: [ComparePeriod, ComparePeriod] = [
    { from: '', to: '' },
    { from: '', to: '' },
  ];
  swap = false;
  label1 = '';
  label2 = '';
  // A name the user typed is never replaced by a default.
  private labelEdited: [boolean, boolean] = [false, false];
  // Dates the user typed are never replaced by the late default months.
  private periodsEdited = false;

  loading = false;
  error: string | null = null;
  result: CompareResult | null = null;
  // What the result on screen was calculated with (pin / Excel use it).
  shown: CompareSelection | null = null;
  exporting = false;
  exportError: string | null = null;
  // «Explicar este cambio» (13-5): what is being explained (null: closed).
  explainRequest: ExplainChangeRequest | null = null;
  explainSubject = 'el total';
  // The comparison row chosen for «Explicar» (its group key).
  explainGroup: string | null = null;

  private fileKey: string | null = null;
  private requested = false;
  private pendingRerun = false;
  private sub?: Subscription;
  private uploadSub?: Subscription;
  private exportSub?: Subscription;
  private rangeSub?: Subscription;
  private exportAttempt = 0;

  constructor(private notebook: NotebookService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['profile']) {
      const key = this.profile ? fileKeyOf(this.profile) : null;
      if (key !== this.fileKey) {
        // Another main file: the second one (and everything) is forgotten.
        this.fileKey = key;
        this.reset();
        return;
      }
      this.dropStaleChoices();
    }
    if (changes['mainLabel']) {
      this.applyDefaultLabels();
    }
    const filtersChanged = !!changes['filters'] && !changes['filters'].firstChange;
    if (filtersChanged || (changes['roles'] && !changes['roles'].firstChange)) {
      // An open explanation was computed with the old filters or columns.
      this.closeExplain();
    }
    if (filtersChanged || (changes['blockedReason'] && this.pendingRerun && !this.blockedReason)) {
      this.rerun();
    } else if (changes['blockedReason'] && this.blockedReason) {
      this.clearResult();
      this.pendingRerun = this.requested;
    }
  }

  /**
   * Las calculadas (13-6) se aplicaron también al segundo archivo: ahora
   * existen allí exactamente `created`. Solo se quitan las que se le habían
   * creado antes: una columna propia del archivo con el mismo nombre que una
   * calculada sigue en la lista.
   */
  computedApplied(created: string[], notes: string[]): void {
    if (!this.second) {
      return;
    }
    const before = new Set(this.second.computedCreated ?? []);
    const own = this.second.columns.filter((c) => !before.has(c));
    this.second = {
      ...this.second,
      columns: [...own, ...created.filter((c) => !own.includes(c))],
      computedCreated: [...created],
      computedNotes: notes,
    };
  }

  /** La comparación elegida o mostrada usa esta columna (bloquea borrarla o renombrarla, 13-6). */
  usesColumn(name: string): boolean {
    const s = this.shown;
    return [this.dimension, this.valueColumn, this.dateColumn, s?.dimension, s?.valueColumn, s?.dateColumn].includes(name);
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.uploadSub?.unsubscribe();
    this.exportSub?.unsubscribe();
    this.rangeSub?.unsubscribe();
  }

  // --- columns -------------------------------------------------------------

  get groupableColumns(): ExcelProfileColumn[] {
    return (this.profile?.columns ?? []).filter((c) => c.type === 'categorica' || c.type === 'fecha');
  }

  get numericColumns(): ExcelProfileColumn[] {
    return (this.profile?.columns ?? []).filter((c) => c.type === 'numerica');
  }

  get dateColumns(): string[] {
    return (this.profile?.columns ?? []).filter((c) => c.type === 'fecha').map((c) => c.name);
  }

  get datesUnavailableReason(): string | null {
    return this.dateColumns.length ? null : 'Tu archivo no tiene una columna de fecha: compara con un segundo archivo.';
  }

  /** In file mode a column must be in the second file too. */
  missingInSecond(column: string): boolean {
    return this.mode === 'file' && !!this.second && !this.second.columns.includes(column);
  }

  /** The first filter whose column is not in the second file (never ignored in silence). */
  get filterProblem(): string | null {
    if (this.mode !== 'file' || !this.second) {
      return null;
    }
    const missing = (this.filters ?? []).find((f) => !this.second!.columns.includes(f.column));
    return missing
      ? `El filtro de «${missing.column}» usa una columna que no está en el segundo archivo: quítalo para comparar.`
      : null;
  }

  get columnsSummary(): string {
    const s = this.second;
    if (!s) {
      return '';
    }
    return `${s.emparejadas.length} emparejadas · ${s.solo1.length} solo en el primer archivo · ${s.solo2.length} solo en el segundo`;
  }

  /** Pairs whose name changed ("Razón" ↔ "RAZON"). */
  get renamedPairs(): { primero: string; segundo: string }[] {
    return (this.second?.emparejadas ?? []).filter((p) => p.primero !== p.segundo);
  }

  // --- mode, file, periods ------------------------------------------------------

  setMode(mode: CompareMode): void {
    if (mode === this.mode || (mode === 'dates' && this.datesUnavailableReason)) {
      return;
    }
    this.mode = mode;
    this.swap = false;
    this.clearResult();
    this.requested = false;
    if (mode === 'dates' && !this.dateColumn && this.dateColumns.length) {
      this.dateColumn = this.dateColumns[0];
      this.loadDefaultPeriods();
    }
    this.applyDefaultLabels();
  }

  onFile(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (input) {
      input.value = ''; // the same file can be picked again
    }
    if (!file) {
      return;
    }
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      this.uploadError = `"${file.name}" no es un Excel. Sube un archivo .xlsx o .xls.`;
      return;
    }
    this.uploading = true;
    this.uploadError = null;
    this.uploadSub?.unsubscribe();
    this.uploadSub = this.notebook.uploadComparison(file).subscribe({
      next: (res) => {
        this.uploading = false;
        this.second = res.data;
        this.clearResult();
        this.requested = false;
        this.applyDefaultLabels();
      },
      error: (err: HttpErrorResponse) => {
        this.uploading = false;
        this.uploadError = this.messageOf(err, 'No se pudo leer el segundo archivo. Inténtalo otra vez.');
      },
    });
  }

  onDateColumnChange(): void {
    this.periodsEdited = false;
    this.loadDefaultPeriods();
  }

  setPeriod(index: 0 | 1, bound: 'from' | 'to', value: string): void {
    this.periodsEdited = true;
    const next = { ...this.periods[index], [bound]: value };
    this.periods = (index === 0 ? [next, this.periods[1]] : [this.periods[0], next]) as [ComparePeriod, ComparePeriod];
    this.applyDefaultLabels();
  }

  private loadDefaultPeriods(): void {
    const column = this.dateColumn;
    if (!column || !this.profile) {
      return;
    }
    this.rangeSub?.unsubscribe();
    this.rangeSub = this.notebook.columnRange(this.profile.variable, column, 'fecha').subscribe({
      next: (res) => {
        const max = res.data?.max;
        if (!this.periodsEdited && typeof max === 'string' && /^\d{4}-\d{2}/.test(max)) {
          this.periods = defaultPeriods(max);
          this.swap = false;
          this.applyDefaultLabels();
        }
      },
      error: () => undefined, // the user types the dates
    });
  }

  // --- labels ------------------------------------------------------------

  get defaultLabels(): [string, string] {
    if (this.mode === 'dates') {
      const [a, b] = this.periods;
      return [a.from && a.to ? periodLabel(a) : 'Periodo 1', b.from && b.to ? periodLabel(b) : 'Periodo 2'];
    }
    const main = (this.mainLabel || 'Archivo principal').slice(0, MAX_CUT_LABEL);
    const second = (this.second?.label || 'Segundo archivo').slice(0, MAX_CUT_LABEL);
    return this.swap ? [second, main] : [main, second];
  }

  onLabel(index: 0 | 1, value: string): void {
    this.labelEdited[index] = value.trim() !== '';
    if (index === 0) {
      this.label1 = value;
    } else {
      this.label2 = value;
    }
  }

  private applyDefaultLabels(): void {
    const [d1, d2] = this.defaultLabels;
    if (!this.labelEdited[0]) {
      this.label1 = d1;
    }
    if (!this.labelEdited[1]) {
      this.label2 = d2;
    }
  }

  /** «Intercambiar»: corte 1 becomes corte 2 (names included). */
  swapCuts(): void {
    if (this.mode === 'dates') {
      this.periods = [this.periods[1], this.periods[0]];
    } else {
      this.swap = !this.swap;
    }
    [this.label1, this.label2] = [this.label2, this.label1];
    this.labelEdited = [this.labelEdited[1], this.labelEdited[0]];
    this.applyDefaultLabels();
    // Blocked: the unswapped result never stays under swapped names.
    this.rerun();
  }

  // --- compare -----------------------------------------------------------------

  get compareBlockedReason(): string | null {
    if (this.blockedReason) {
      return this.blockedReason;
    }
    if (this.mode === 'file' && !this.second) {
      return 'Sube el segundo archivo para comparar.';
    }
    if (!this.dimension) {
      return 'Elige la columna de «Comparar por».';
    }
    if (this.missingInSecond(this.dimension)) {
      return `«${this.dimension}» no está en el segundo archivo.`;
    }
    if (this.valueColumn && this.missingInSecond(this.valueColumn)) {
      return `«${this.valueColumn}» no está en el segundo archivo.`;
    }
    if (this.filterProblem) {
      return this.filterProblem;
    }
    if (this.mode === 'dates') {
      if (!this.dateColumn) {
        return 'Elige la columna de fecha de los periodos.';
      }
      if (this.periods.some((p) => !p.from || !p.to)) {
        return 'Completa las fechas de los dos periodos.';
      }
      if (periodsOverlap(this.periods[0], this.periods[1])) {
        return 'Los periodos se cruzan: elige dos periodos que no compartan días.';
      }
    }
    return null;
  }

  private get selection(): CompareSelection | null {
    if (!this.dimension) {
      return null;
    }
    const dates = this.mode === 'dates';
    // A cleared name goes out as the default shown for it (never the server's generic one).
    const [d1, d2] = this.defaultLabels;
    return {
      mode: this.mode,
      dimension: this.dimension,
      valueColumn: this.valueColumn,
      agg: this.valueColumn ? 'sum' : 'count',
      labels: [(this.label1.trim() || d1).slice(0, MAX_CUT_LABEL), (this.label2.trim() || d2).slice(0, MAX_CUT_LABEL)],
      swap: dates ? false : this.swap,
      dateColumn: dates ? this.dateColumn : null,
      periods: dates ? this.periods.map((p) => ({ ...p })) : null,
    };
  }

  private request(selection: CompareSelection): CompareRequest {
    return {
      variable: this.profile!.variable,
      filters: this.filters ?? [],
      compare: selection,
      dateColumns: this.dateColumns,
    };
  }

  compare(): void {
    const selection = this.selection;
    if (!this.profile || !selection || this.compareBlockedReason) {
      return;
    }
    this.requested = true;
    this.pendingRerun = false;
    this.loading = true;
    this.error = null;
    this.exportError = null;
    this.sub?.unsubscribe();
    this.sub = this.notebook.compareCuts(this.request(selection)).subscribe({
      next: (res) => {
        this.loading = false;
        const data = res.data ?? null;
        if (!data || data.error) {
          this.result = null;
          this.shown = null;
          this.error = data?.error?.message || res.message || 'No se pudo comparar.';
          return;
        }
        this.result = data;
        this.shown = selection;
        this.explainRequest = null;
        this.explainGroup = null;
      },
      error: (err: HttpErrorResponse) => {
        this.loading = false;
        this.result = null;
        this.shown = null;
        const message = this.messageOf(err, 'No se pudo comparar. Revisa tu conexión e inténtalo otra vez.');
        if (err.status === 409 && this.mode === 'file') {
          this.forgetSecond();
        }
        this.error = message;
      },
    });
  }

  retry(): void {
    this.compare();
  }

  private rerun(): void {
    if (!this.requested) {
      return;
    }
    if (this.compareBlockedReason) {
      this.clearResult();
      this.pendingRerun = true;
      return;
    }
    this.compare();
  }

  get summaryText(): string | null {
    return this.result?.resumen ? compareSummaryText(this.result.resumen) : null;
  }

  get resultTitle(): string {
    const s = this.shown;
    if (!s) {
      return '';
    }
    const what = s.valueColumn ? `Suma de ${s.valueColumn}` : 'Cantidad de filas';
    return `${what} por ${s.dimension}: ${this.result?.labels?.[0] ?? s.labels[0]} y ${this.result?.labels?.[1] ?? s.labels[1]}`;
  }

  // --- Excel and board ------------------------------------------------------------

  downloadExcel(): void {
    if (!this.shown || !this.profile || this.exporting) {
      return;
    }
    this.exporting = true;
    this.exportError = null;
    const attempt = ++this.exportAttempt;
    this.exportSub?.unsubscribe();
    this.exportSub = this.notebook.exportComparison(this.request(this.shown)).subscribe({
      next: (blob) => {
        this.exporting = false;
        saveBlob(blob, `comparacion-${localDate()}.xlsx`);
      },
      error: (err: { error?: unknown; status?: number }) => {
        this.exporting = false;
        const lost = err?.status === 409 && this.mode === 'file';
        readBlobMessage(err?.error).then((message) => {
          if (attempt === this.exportAttempt) {
            if (lost) {
              // The comparison on screen no longer exists on the server.
              this.clearResult();
              this.forgetSecond();
            }
            this.exportError = message ?? 'No se pudo generar el Excel. Inténtalo otra vez.';
          }
        });
      },
    });
  }

  pinToBoard(): void {
    const s = this.shown;
    if (!s || this.pinBlockedReason) {
      return;
    }
    this.pin.emit({
      kind: 'compare',
      title: this.resultTitle,
      selection: {
        rows: s.dimension,
        columnsBy: null,
        valueColumn: s.valueColumn,
        agg: s.agg,
        showPercent: false,
        topN: null,
        dateColumns: this.dateColumns,
        chart: 'ranking',
        scatterX: null,
        compare: { ...s, labels: [...(this.result?.labels ?? s.labels)] },
      },
    });
  }

  // --- explicar el cambio (13-5) ------------------------------------------------------

  /** Columns with role 'dimension' confirmed in step 2 (profile order,
   *  dates never). Without confirmed roles there are none: the profile
   *  alone cannot tell a grouping column from an identifier. */
  get explainDimensions(): string[] {
    const dims = new Set((this.roles ?? []).filter((r) => r.role === 'dimension').map((r) => r.name));
    return (this.profile?.columns ?? []).filter((c) => c.type !== 'fecha' && dims.has(c.name)).map((c) => c.name);
  }

  /** The comparison's rows (without "Total general"), as group keys. */
  get explainRows(): string[] {
    const key = this.result?.dimensionLabel ?? this.shown?.dimension;
    const records = this.result?.result_records ?? [];
    if (!key || records.length < 2) {
      return [];
    }
    return records.slice(0, -1).map((r) => String(r[key] ?? ''));
  }

  get explainBlockedReason(): string | null {
    if (this.loading) {
      return EXPLAIN_WAIT; // the comparison on screen is about to change
    }
    return this.explainDimensions.length ? null : NO_EXPLAIN_COLUMNS;
  }

  /** A row is explained by the other columns: none left, nothing to do. */
  get explainRowBlockedReason(): string | null {
    if (this.explainBlockedReason) {
      return null; // already said
    }
    const dimension = this.shown?.dimension;
    if (this.shown?.mode === 'dates' && dimension && dimension === this.shown.dateColumn) {
      // Each row is a month of one period only: the comparison already says it.
      return `Las filas de «${dimension}» son los meses de los periodos: elige otra columna en «Comparar por» para explicar una fila.`;
    }
    return this.explainDimensions.some((d) => d !== dimension)
      ? null
      : `Para explicar una fila hace falta otra columna de agrupación además de «${dimension}».`;
  }

  /** The two sides of what is on screen: two files = two variables; two
   *  periods = the same variable with a date filter each. */
  private explainSides(s: CompareSelection, extra: ManualFilter[]): [ExplainSide, ExplainSide] {
    const variable = this.profile!.variable;
    const filters = [...(this.filters ?? [])];
    const labels = this.result?.labels ?? s.labels;
    if (s.mode === 'dates' && s.dateColumn && s.periods?.length === 2) {
      return [0, 1].map((i) => ({
        variable,
        filters: [...filters, { column: s.dateColumn!, from: s.periods![i].from, to: s.periods![i].to }, ...extra],
        label: labels[i],
      })) as [ExplainSide, ExplainSide];
    }
    const variables = s.swap ? [SECOND_VARIABLE, variable] : [variable, SECOND_VARIABLE];
    return [0, 1].map((i) => ({ variable: variables[i], filters: [...filters, ...extra], label: labels[i] })) as [
      ExplainSide,
      ExplainSide,
    ];
  }

  private explainRequestFor(extra: ManualFilter[], dimensions: string[]): ExplainChangeRequest | null {
    const s = this.shown;
    if (!s || !this.profile || !dimensions.length) {
      return null;
    }
    const [before, after] = this.explainSides(s, extra);
    return {
      before,
      after,
      valueColumns: s.valueColumn ? [s.valueColumn] : [],
      agg: s.valueColumn ? 'sum' : 'count',
      dimensions,
    };
  }

  /** «Explicar este cambio» over the comparison's total. */
  explainTotal(): void {
    const request = this.explainRequestFor([], this.explainDimensions);
    if (request) {
      this.explainSubject = 'el total';
      this.explainRequest = request;
    }
  }

  /** «Explicar» one row: both sides filtered to that group (13-1's group
   *  filter) and its column left out of the explained ones. */
  explainRow(group: string | null = this.explainGroup): void {
    const s = this.shown;
    if (!s || group === null || this.explainBlockedReason || this.explainRowBlockedReason) {
      return;
    }
    const filter: GroupFilter = { column: s.dimension, group };
    if (this.dateColumns.includes(s.dimension)) {
      filter.month = true;
    }
    const request = this.explainRequestFor(
      [filter],
      this.explainDimensions.filter((d) => d !== s.dimension),
    );
    if (request) {
      this.explainSubject = `${s.dimension} = ${group}`;
      this.explainRequest = request;
    }
  }

  closeExplain(): void {
    this.explainRequest = null;
  }

  /** The explanation got a 409: the second file is gone, as in compare(). */
  onExplainLost(message: string): void {
    if (message === SECOND_FILE_LOST && this.shown?.mode === 'file') {
      this.forgetSecond();
    }
  }

  // --- helpers -----------------------------------------------------------------

  private messageOf(err: HttpErrorResponse, fallback: string): string {
    const message = (err?.error as { message?: unknown } | null)?.message;
    return typeof message === 'string' && message ? message : fallback;
  }

  /** The second file is no longer in the session: forgotten, names included. */
  private forgetSecond(): void {
    this.second = null;
    this.applyDefaultLabels();
  }

  /** The same file reprofiled: a choice that no longer fits its list is dropped. */
  private dropStaleChoices(): void {
    if (this.dimension && !this.groupableColumns.some((c) => c.name === this.dimension)) {
      this.dimension = null;
    }
    if (this.valueColumn && !this.numericColumns.some((c) => c.name === this.valueColumn)) {
      this.valueColumn = null;
    }
    if (this.dateColumn && !this.dateColumns.includes(this.dateColumn)) {
      this.dateColumn = null;
      if (this.mode === 'dates') {
        this.mode = 'file';
      }
    }
  }

  private clearResult(): void {
    this.explainRequest = null;
    this.explainGroup = null;
    this.sub?.unsubscribe();
    this.loading = false;
    this.result = null;
    this.shown = null;
    this.error = null;
    this.exportError = null;
  }

  private reset(): void {
    this.clearResult();
    this.uploadSub?.unsubscribe();
    this.rangeSub?.unsubscribe();
    this.exportSub?.unsubscribe();
    this.exporting = false;
    this.uploading = false;
    this.uploadError = null;
    this.second = null;
    this.mode = 'file';
    this.dimension = null;
    this.valueColumn = null;
    this.dateColumn = null;
    this.periods = [
      { from: '', to: '' },
      { from: '', to: '' },
    ];
    this.swap = false;
    this.labelEdited = [false, false];
    this.periodsEdited = false;
    this.requested = false;
    this.pendingRerun = false;
    this.applyDefaultLabels();
  }
}
