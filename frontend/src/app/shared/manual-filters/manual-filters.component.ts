import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  ElementRef,
  EventEmitter,
  HostBinding,
  HostListener,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { Subscription } from 'rxjs';

import { ExcelProfileColumn, ManualFilter } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { looksLikeMoney } from '../money-format';

export type FilterKind = 'values' | 'range' | 'date';

export interface FilterProfile {
  variable: string;
  columns: ExcelProfileColumn[];
  rows?: number;
}

export interface FilteredRows {
  rows: number;
  total: number;
}

/** One filter being edited in the panel. */
export interface FilterState {
  column: string;
  kind: FilterKind;
  open: boolean;
  // Category ("values")
  loading: boolean;
  error: string | null;
  available: string[];
  totalValues: number;
  // More distinct values than the backend lists (500): the filter is then
  // sent as "exclude these" so values never listed are not lost.
  truncated: boolean;
  // How a truncated listing is sent: 'exclude' (the default: drop the
  // unchecked values, unlisted ones stay in) or 'include' (only the checked
  // values - after "Desmarcar todos", which must leave nothing, not just
  // drop the 500 listed). A full listing always uses `selected`.
  mode: 'include' | 'exclude';
  selected: Set<string>; // used when !truncated, or truncated in 'include' mode
  excluded: Set<string>; // used when truncated in 'exclude' mode
  search: string;
  searchResults: string[] | null;
  searching: boolean;
  // Numeric range / date range
  min: number | null;
  max: number | null;
  from: string | null;
  to: string | null;
  hintMin: number | string | null;
  hintMax: number | string | null;
  invalid: number;
  // A saved filter being brought back (applied once its values load).
  restore?: ManualFilter;
}

const KIND_BY_TYPE: Partial<Record<ExcelProfileColumn['type'], FilterKind>> = {
  categorica: 'values',
  numerica: 'range',
  fecha: 'date',
};

// Screens this short (1366x577 with the browser's bars) get the compact
// pinned bar: one line of chips + "Editar filtros".
export const SHORT_SCREEN_QUERY = '(max-height: 639.98px)';

// Debounce for the row counter and for announcing new filters.
const APPLY_DELAY_MS = 350;
const SEARCH_DELAY_MS = 300;

function formatNumber(value: number, column: string): string {
  const text = value.toLocaleString('es-CO', { maximumFractionDigits: 2 });
  return looksLikeMoney(column) ? `$ ${text}` : text;
}

/** The request payload of one filter state, or null when it filters nothing. */
export function filterPayload(f: FilterState): ManualFilter | null {
  if (f.kind === 'values') {
    if (f.loading || f.error) {
      return null;
    }
    if (f.truncated && f.mode === 'exclude') {
      return f.excluded.size ? { column: f.column, values: [...f.excluded], exclude: true } : null;
    }
    if (f.truncated) {
      return { column: f.column, values: [...f.selected] };
    }
    if (f.selected.size === f.available.length) {
      return null;
    }
    return { column: f.column, values: f.available.filter((v) => f.selected.has(v)) };
  }
  if (f.kind === 'range') {
    const min = Number.isFinite(f.min as number) ? f.min : null;
    const max = Number.isFinite(f.max as number) ? f.max : null;
    if (min === null && max === null) {
      return null;
    }
    return { column: f.column, ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}) };
  }
  if (!f.from && !f.to) {
    return null;
  }
  return { column: f.column, ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) };
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNumOrNull = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));
const isDateOrNull = (v: unknown) => v === undefined || v === null || (isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v));

/**
 * Filters read back from storage that still fit `profile`: each one names
 * a column of the file whose kind matches the saved shape (values for a
 * category, min/max for a number, from/to for a date). Anything else is
 * dropped; a damaged list gives [].
 */
export function validSavedFilters(saved: unknown, profile: FilterProfile | null): ManualFilter[] {
  if (!Array.isArray(saved) || !profile) {
    return [];
  }
  const kinds = new Map(profile.columns.map((c) => [c.name, KIND_BY_TYPE[c.type]]));
  const seen = new Set<string>();
  const out: ManualFilter[] = [];
  for (const raw of saved) {
    const f = raw as Record<string, unknown>;
    if (!f || !isStr(f['column']) || seen.has(f['column'])) {
      continue;
    }
    const kind = kinds.get(f['column']);
    const ok =
      kind === 'values'
        ? Array.isArray(f['values']) && (f['values'] as unknown[]).every(isStr) &&
          (f['exclude'] === undefined || typeof f['exclude'] === 'boolean')
        : kind === 'range'
          ? isNumOrNull(f['min']) && isNumOrNull(f['max']) && (f['min'] != null || f['max'] != null)
          : kind === 'date'
            ? isDateOrNull(f['from']) && isDateOrNull(f['to']) && (!!f['from'] || !!f['to'])
            : false;
    if (ok) {
      seen.add(f['column']);
      out.push(f as unknown as ManualFilter);
    }
  }
  return out;
}

/** Short chip text for an active filter. */
export function filterChip(f: FilterState): string | null {
  const payload = filterPayload(f);
  if (!payload) {
    return null;
  }
  if (f.kind === 'values') {
    if (f.truncated && f.mode === 'exclude') {
      const n = f.excluded.size;
      return `${f.column}: sin ${n} ${n === 1 ? 'valor' : 'valores'}`;
    }
    if (f.selected.size === 0) {
      return `${f.column}: ningún valor`;
    }
    if (f.selected.size === 1) {
      return `${f.column}: ${[...f.selected][0]}`;
    }
    const of = f.truncated ? f.totalValues : f.available.length;
    return `${f.column}: ${f.selected.size} de ${of}`;
  }
  const [lo, hi] = f.kind === 'range' ? [f.min, f.max] : [f.from, f.to];
  const fmt = (v: number | string | null) =>
    v === null ? '' : typeof v === 'number' ? formatNumber(v, f.column) : v.split('-').reverse().join('/');
  if (lo !== null && lo !== '' && hi !== null && hi !== '') {
    const [a, b] = f.kind === 'range' && (lo as number) > (hi as number) ? [hi, lo] : [lo, hi];
    return `${f.column}: ${fmt(a)} – ${fmt(b)}`;
  }
  return lo !== null && lo !== '' ? `${f.column}: desde ${fmt(lo)}` : `${f.column}: hasta ${fmt(hi)}`;
}

/**
 * "Análisis a mano" (Sin código, paso 4): one filter panel above the chart
 * and the tables. Category columns filter by values (Excel-style
 * checkboxes, with server-side search past 500 values), numeric columns by
 * a range, date columns by a from/to range. Emits the filters as the
 * request payload every view sends (`filtersChange`) and the "X de N filas"
 * count (`rowsChange`). All filtering happens in pandas on the backend.
 */
@Component({
  selector: 'app-manual-filters',
  standalone: false,
  templateUrl: './manual-filters.component.html',
  styleUrl: './manual-filters.component.scss',
})
export class ManualFiltersComponent implements OnChanges, OnDestroy {
  @Input() profile: FilterProfile | null = null;
  // Paso 4: the panel (count, active chips, "Limpiar todo") stays pinned
  // at the top while the builder's result scrolls under it.
  @Input() @HostBinding('class.is-sticky') sticky = false;
  // Filters saved for this file (a reload): brought back whenever a new
  // profile arrives, then announced like any other change.
  @Input() savedFilters: ManualFilter[] | null = null;
  @Output() filtersChange = new EventEmitter<ManualFilter[]>();
  @Output() rowsChange = new EventEmitter<FilteredRows | null>();

  @ViewChild('editBtn') private editBtn?: ElementRef<HTMLButtonElement>;
  @ViewChild('panel') private panel?: ElementRef<HTMLElement>;

  // Short screen (SHORT_SCREEN_QUERY): the pinned panel shrinks to one line
  // and "Editar filtros" opens the full panel over the result.
  shortScreen = false;
  editing = false;
  private media: MediaQueryList | null = null;
  private onMedia = (e: MediaQueryListEvent) =>
    this.ngZone.run(() => {
      this.shortScreen = e.matches;
      if (!e.matches) {
        this.editing = false;
      }
    });

  @HostBinding('class.is-compact')
  get compact(): boolean {
    return this.sticky && this.shortScreen;
  }

  filters: FilterState[] = [];
  columnToAdd: string | null = null;
  rows: number | null = null;
  total: number | null = null;
  counting = false;
  countNotes: string[] = [];
  countError: string | null = null;

  private lastEmitted = '[]';
  private applyTimer: ReturnType<typeof setTimeout> | null = null;
  private countSub?: Subscription;
  private searchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // One search request per filter: a new term cancels the previous one.
  private searchSubs = new Map<string, Subscription>();
  private subs: Subscription[] = [];

  constructor(
    private notebook: NotebookService,
    private ngZone: NgZone,
  ) {
    if (typeof window !== 'undefined' && window.matchMedia) {
      this.media = window.matchMedia(SHORT_SCREEN_QUERY);
      this.shortScreen = this.media.matches;
      this.media.addEventListener?.('change', this.onMedia);
    }
  }

  openEditor(): void {
    this.editing = true;
    // The focus goes into the panel that just opened.
    setTimeout(() =>
      this.panel?.nativeElement.querySelector<HTMLElement>('button, input, select, textarea')?.focus(),
    );
  }

  closeEditor(): void {
    if (!this.editing) {
      return;
    }
    this.editing = false;
    setTimeout(() => this.editBtn?.nativeElement.focus());
  }

  // Only while the compact panel is open, and only when nothing else (a
  // dialog, the board's presentation) already took this Esc.
  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: Event): void {
    if (!this.compact || !this.editing || event.defaultPrevented) {
      return;
    }
    event.preventDefault();
    this.closeEditor();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['profile']) {
      this.clearAll(false);
      this.total = this.profile?.rows ?? null;
      this.rows = this.total;
      this.lastEmitted = '[]';
      this.restore(validSavedFilters(this.savedFilters, this.profile));
    }
  }

  /** Brings back saved filters (closed); announced once every list loaded. */
  private restore(saved: ManualFilter[]): void {
    if (!saved.length || !this.profile) {
      return;
    }
    this.filters = saved.map((f) => {
      const column = this.profile!.columns.find((c) => c.name === f.column)!;
      const kind = KIND_BY_TYPE[column.type]!;
      const state = this.newFilter(column.name, kind);
      state.open = false;
      if (kind === 'values') {
        state.restore = f;
      } else if (kind === 'range') {
        const r = f as { min?: number | null; max?: number | null };
        state.min = r.min ?? null;
        state.max = r.max ?? null;
      } else {
        const d = f as { from?: string | null; to?: string | null };
        state.from = d.from ?? null;
        state.to = d.to ?? null;
      }
      return state;
    });
    for (const filter of this.filters) {
      if (filter.kind === 'values') {
        this.loadValues(filter);
      } else {
        this.loadRange(filter);
      }
    }
    this.applyWhenLoaded();
  }

  // A restored category filter takes its saved choice once its values are here.
  private applyRestore(filter: FilterState): void {
    const saved = filter.restore as { values: string[]; exclude?: boolean } | undefined;
    filter.restore = undefined;
    if (!saved) {
      return;
    }
    if (saved.exclude) {
      filter.mode = 'exclude';
      filter.excluded = new Set(saved.values);
      if (!filter.truncated) {
        filter.selected = new Set(filter.available.filter((v) => !filter.excluded.has(v)));
      }
    } else if (filter.truncated) {
      filter.mode = 'include';
      filter.selected = new Set(saved.values);
    } else {
      const keep = new Set(saved.values);
      filter.selected = new Set(filter.available.filter((v) => keep.has(v)));
    }
  }

  // Restored filters are announced together, never one list at a time.
  private applyWhenLoaded(): void {
    if (this.filters.some((f) => f.kind === 'values' && f.loading)) {
      return;
    }
    this.apply();
  }

  ngOnDestroy(): void {
    this.cancelPending();
    this.media?.removeEventListener?.('change', this.onMedia);
  }

  get addableColumns(): ExcelProfileColumn[] {
    const active = new Set(this.filters.map((f) => f.column));
    return (this.profile?.columns ?? []).filter((c) => KIND_BY_TYPE[c.type] && !active.has(c.name));
  }

  get payload(): ManualFilter[] {
    return this.filters.map(filterPayload).filter((p): p is ManualFilter => p !== null);
  }

  get chips(): { column: string; text: string }[] {
    return this.filters
      .map((f) => ({ column: f.column, text: filterChip(f) }))
      .filter((c): c is { column: string; text: string } => !!c.text);
  }

  addFilter(): void {
    const column = this.profile?.columns.find((c) => c.name === this.columnToAdd);
    const kind = column ? KIND_BY_TYPE[column.type] : undefined;
    if (!this.profile || !column || !kind) {
      return;
    }
    this.columnToAdd = null;
    const filter = this.newFilter(column.name, kind);
    this.filters.forEach((f) => (f.open = false));
    this.filters = [...this.filters, filter];
    if (kind === 'values') {
      this.loadValues(filter);
    } else {
      this.loadRange(filter);
    }
  }

  private newFilter(column: string, kind: FilterKind): FilterState {
    return {
      column,
      kind,
      open: true,
      loading: true,
      error: null,
      available: [],
      totalValues: 0,
      truncated: false,
      mode: 'exclude',
      selected: new Set(),
      excluded: new Set(),
      search: '',
      searchResults: null,
      searching: false,
      min: null,
      max: null,
      from: null,
      to: null,
      hintMin: null,
      hintMax: null,
      invalid: 0,
    };
  }

  private loadValues(filter: FilterState): void {
    const variable = this.profile!.variable;
    this.subs.push(
      this.notebook.columnValues(variable, filter.column).subscribe({
        next: (res) => {
          const values = (res.data?.result_records ?? []).map((row) => String(row[filter.column]));
          filter.available = values;
          filter.totalValues = res.data?.totalValues ?? values.length;
          filter.truncated = !!res.data?.truncated;
          filter.selected = new Set(values); // Excel default: everything selected
          filter.loading = false;
          if (res.data?.error) {
            filter.error = res.data.error.message;
          }
          if (filter.restore) {
            this.applyRestore(filter);
            this.applyWhenLoaded();
          }
        },
        error: (err: HttpErrorResponse) => {
          filter.loading = false;
          if (filter.restore) {
            // The list didn't come (slow or sleeping server), but the saved
            // choice is known: it keeps filtering, as a long list would.
            filter.truncated = true;
            this.applyRestore(filter);
            this.applyWhenLoaded();
            return;
          }
          filter.error = this.backendMessage(err) ?? `No se pudieron cargar los valores de «${filter.column}».`;
        },
      }),
    );
  }

  private loadRange(filter: FilterState): void {
    const kind = filter.kind === 'date' ? 'fecha' : 'numero';
    this.subs.push(
      this.notebook.columnRange(this.profile!.variable, filter.column, kind).subscribe({
        next: (res) => {
          filter.loading = false;
          filter.hintMin = res.data?.min ?? null;
          filter.hintMax = res.data?.max ?? null;
          filter.invalid = res.data?.invalid ?? 0;
        },
        error: () => {
          filter.loading = false; // hints are optional; the filter still works
        },
      }),
    );
  }

  removeFilter(column: string): void {
    this.cancelSearch(column);
    this.filters = this.filters.filter((f) => f.column !== column);
    this.scheduleApply();
  }

  private cancelSearch(column: string): void {
    const timer = this.searchTimers.get(column);
    if (timer) {
      clearTimeout(timer);
      this.searchTimers.delete(column);
    }
    this.searchSubs.get(column)?.unsubscribe();
    this.searchSubs.delete(column);
  }

  // Truncated listing: which set the checkboxes edit.
  private usesExclude(filter: FilterState): boolean {
    return filter.truncated && filter.mode === 'exclude';
  }

  clearAll(apply = true): void {
    this.cancelPending();
    this.filters = [];
    this.columnToAdd = null;
    this.countNotes = [];
    this.countError = null;
    if (apply) {
      this.scheduleApply();
    }
  }

  toggleOpen(filter: FilterState): void {
    filter.open = !filter.open;
  }

  // --- category values ---------------------------------------------------

  visibleValues(filter: FilterState): string[] {
    if (filter.searchResults) {
      return filter.searchResults;
    }
    const term = filter.search.trim().toLowerCase();
    return term ? filter.available.filter((v) => v.toLowerCase().includes(term)) : filter.available;
  }

  isChecked(filter: FilterState, value: string): boolean {
    return this.usesExclude(filter) ? !filter.excluded.has(value) : filter.selected.has(value);
  }

  toggleValue(filter: FilterState, value: string): void {
    const exclude = this.usesExclude(filter);
    const set = new Set(exclude ? filter.excluded : filter.selected);
    if (set.has(value)) {
      set.delete(value);
    } else {
      set.add(value);
    }
    if (exclude) {
      filter.excluded = set;
    } else {
      filter.selected = set;
    }
    this.scheduleApply();
  }

  // Select / unselect what is listed right now (all of it, or the search hits).
  setVisible(filter: FilterState, checked: boolean): void {
    const visible = this.visibleValues(filter);
    const searching = !!filter.search.trim();
    if (filter.truncated && !searching) {
      // The whole column, not only the listed values: "Desmarcar todos"
      // leaves nothing ('include' with no value), "Marcar todos" everything.
      filter.mode = checked ? 'exclude' : 'include';
      filter.excluded = new Set();
      filter.selected = new Set();
    } else if (this.usesExclude(filter)) {
      const excluded = new Set(filter.excluded);
      visible.forEach((v) => (checked ? excluded.delete(v) : excluded.add(v)));
      filter.excluded = excluded;
    } else {
      const selected = new Set(filter.selected);
      visible.forEach((v) => (checked ? selected.add(v) : selected.delete(v)));
      filter.selected = selected;
    }
    this.scheduleApply();
  }

  onSearch(filter: FilterState): void {
    if (!filter.truncated) {
      return; // the full list is here: filtered locally by visibleValues()
    }
    this.cancelSearch(filter.column);
    // Results of the previous term must not be shown for the new one.
    filter.searchResults = null;
    filter.searching = false;
    const term = filter.search.trim();
    if (!term) {
      return;
    }
    this.searchTimers.set(
      filter.column,
      setTimeout(() => {
        filter.searching = true;
        this.searchSubs.set(
          filter.column,
          this.notebook.columnValues(this.profile!.variable, filter.column, term).subscribe({
            next: (res) => {
              filter.searching = false;
              if (filter.search.trim() === term) {
                filter.searchResults = (res.data?.result_records ?? []).map((row) => String(row[filter.column]));
              }
            },
            error: () => (filter.searching = false),
          }),
        );
      }, SEARCH_DELAY_MS),
    );
  }

  // --- ranges ----------------------------------------------------------------

  onRangeChange(): void {
    this.scheduleApply();
  }

  rangeHint(filter: FilterState): string | null {
    if (filter.hintMin === null || filter.hintMax === null) {
      return null;
    }
    if (filter.kind === 'date') {
      const fmt = (v: number | string) => String(v).split('-').reverse().join('/');
      return `Fechas del archivo: ${fmt(filter.hintMin)} a ${fmt(filter.hintMax)}.`;
    }
    return `Valores del archivo: ${formatNumber(Number(filter.hintMin), filter.column)} a ${formatNumber(
      Number(filter.hintMax),
      filter.column,
    )}.`;
  }

  // --- applying ------------------------------------------------------------

  private scheduleApply(): void {
    if (this.applyTimer) {
      clearTimeout(this.applyTimer);
    }
    this.applyTimer = setTimeout(() => this.apply(), APPLY_DELAY_MS);
  }

  /**
   * Counts the rows the filters leave and only then announces both - the
   * count first, then the filters - so the chart and tables never request
   * with filters that leave no rows (they see the block in the same turn).
   */
  apply(): void {
    this.applyTimer = null;
    const payload = this.payload;
    const key = JSON.stringify(payload);
    if (key === this.lastEmitted) {
      return;
    }
    this.lastEmitted = key;
    this.refreshCount(payload);
  }

  private announce(rows: FilteredRows | null, payload: ManualFilter[]): void {
    this.rowsChange.emit(rows);
    this.filtersChange.emit(payload);
  }

  private refreshCount(payload: ManualFilter[]): void {
    this.countSub?.unsubscribe();
    this.countNotes = [];
    this.countError = null;
    if (!this.profile) {
      return;
    }
    if (!payload.length && this.total !== null) {
      this.counting = false;
      this.rows = this.total;
      this.announce({ rows: this.total, total: this.total }, payload);
      return;
    }
    this.counting = true;
    this.countSub = this.notebook.filteredCount(this.profile.variable, payload).subscribe({
      next: (res) => {
        this.counting = false;
        if (res.data?.rows === null || res.data?.rows === undefined) {
          this.countFailed(res.data?.error?.message ?? null, payload);
          return;
        }
        this.rows = res.data.rows;
        this.total = res.data.total;
        this.countNotes = res.data.notes ?? [];
        this.announce({ rows: this.rows, total: this.total ?? this.rows }, payload);
      },
      error: (err: HttpErrorResponse) => {
        this.counting = false;
        this.countFailed(this.backendMessage(err), payload);
      },
    });
  }

  // Unknown count: the filters still apply (the backend reports its own
  // errors), and re-applying the same filters tries the count again.
  private countFailed(message: string | null, payload: ManualFilter[]): void {
    this.countError = message ?? 'No se pudieron contar las filas.';
    this.rows = null;
    this.lastEmitted = '';
    this.announce(null, payload);
  }

  private cancelPending(): void {
    if (this.applyTimer) {
      clearTimeout(this.applyTimer);
      this.applyTimer = null;
    }
    this.searchTimers.forEach((t) => clearTimeout(t));
    this.searchTimers.clear();
    this.searchSubs.forEach((s) => s.unsubscribe());
    this.searchSubs.clear();
    this.countSub?.unsubscribe();
    this.subs.forEach((s) => s.unsubscribe());
    this.subs = [];
    this.counting = false;
  }

  private backendMessage(err: HttpErrorResponse): string | null {
    return typeof err.error?.message === 'string' ? err.error.message : null;
  }

  rowsLabel(n: number | null): string {
    return n === null ? '—' : n.toLocaleString('es-CO');
  }
}
