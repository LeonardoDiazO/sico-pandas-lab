import { AfterViewChecked, Component, ElementRef, HostListener, OnDestroy, ViewChild } from '@angular/core';

export type WizardStep = 1 | 2 | 3 | 4;

interface WizardStepInfo {
  n: WizardStep;
  title: string;
  hint: string;
}
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, Subscription } from 'rxjs';

import {
  AnalysisBlock,
  AnalysisSummary,
  ColumnClassification,
  ColumnFilter,
  ColumnRole,
  ComputedApplyResult,
  ComputedColumnDef,
  DataQuality,
  ExcelProfileColumn,
  ManualFilter,
} from '../../models/api.models';
import { DatasetService, DatasetState, ExcelDataset, ORIGIN_LABELS } from '../../core/dataset.service';
import { ToastService } from '../../core/toast.service';
import { NotebookService } from '../../notebook/services/notebook.service';
import { ColumnClassificationComponent } from '../../shared/column-classification/column-classification.component';
import { BoardFileDialogComponent } from '../../shared/board-file-dialog/board-file-dialog.component';
import {
  BOARD_FILE_ERRORS,
  BoardPlan,
  buildBoardFile,
  MAX_BOARD_FILE_BYTES,
  parseBoardFile,
  planBoard,
} from '../../shared/dashboard-board/board-file';
import { BoardStoreService, SavedBoard } from '../../shared/dashboard-board/board-store.service';
import {
  BOARD_FULL_REASON,
  BoardPiece,
  BoardPin,
  exportPiece,
  fileKeyOf,
  readingOrder,
} from '../../shared/dashboard-board/board.models';
import { boardFileLibs, DashboardBoardComponent } from '../../shared/dashboard-board/dashboard-board.component';
import {
  FilteredRows,
  ManualFiltersComponent,
  validSavedFilters,
} from '../../shared/manual-filters/manual-filters.component';
import { getMoneyColumns, parseMoneyValue, setComputedMoney, setMoneyColumns } from '../../shared/money-format';
import {
  isReportType,
  REPORT_TYPE_LABELS,
  ReportType,
  ReportTypeChoice,
  templatePins,
} from '../../shared/report-templates/report-templates';
import { CompareCutsComponent } from '../../shared/compare-cuts/compare-cuts.component';
import {
  forgetComputed,
  operandsOf,
  saveComputed,
  savedComputed,
  withComputed,
} from '../../shared/computed-columns/computed-columns-store';
import { localDate, readBlobMessage, saveBlob } from '../../shared/save-blob';
import { ManualBuilderComponent } from '../../shared/manual-builder/manual-builder.component';
import { DetailRowsDialogComponent } from '../../shared/detail-rows/detail-rows-dialog.component';
import { DetailRequest } from '../../shared/detail-rows/group-filters';

export type Step4Tab = 'build' | 'board' | 'compare';

type ScreenProfile = { variable: string; columns: ExcelProfileColumn[]; rows: number; uploadId?: string };

// The roles confirmed in step 2, kept next to the saved board (same key
// family) so a reload brings step 4 back with them.
export const ROLES_STORAGE_KEY = 'sico-pandas-lab-board-roles';
const ROLES: ColumnRole[] = ['dimension', 'metrica', 'fecha', 'identificador', 'descartar'];

interface SavedRoles {
  fileKey: string;
  roles: { name: string; role: ColumnRole }[];
  // «Tipo de reporte» elegido en el paso 2 (13-7); ausente = ninguno.
  reportType?: ReportType;
}

function saveRoles(profile: ScreenProfile, classifications: ColumnClassification[], reportType: ReportTypeChoice = 'ninguno'): void {
  const saved: SavedRoles = {
    fileKey: fileKeyOf(profile),
    roles: classifications.map((c) => ({ name: c.name, role: c.role })),
    ...(reportType !== 'ninguno' ? { reportType } : {}),
  };
  try {
    localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Storage blocked: the roles live only in this tab.
  }
}

/** The roles saved for this file, or null (none, another file, damaged). */
export function savedRoles(profile: ScreenProfile): ColumnClassification[] | null {
  try {
    const raw = localStorage.getItem(ROLES_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as SavedRoles;
    const valid =
      !!parsed &&
      typeof parsed.fileKey === 'string' &&
      Array.isArray(parsed.roles) &&
      parsed.roles.every((r) => !!r && typeof r.name === 'string' && ROLES.includes(r.role));
    if (!valid || parsed.fileKey !== fileKeyOf(profile)) {
      return null;
    }
    return parsed.roles;
  } catch {
    return null;
  }
}

/** The report type saved with this file's roles; 'ninguno' when none, another file or not valid. */
export function savedReportType(profile: ScreenProfile): ReportTypeChoice {
  if (!savedRoles(profile)) {
    return 'ninguno';
  }
  try {
    const parsed = JSON.parse(localStorage.getItem(ROLES_STORAGE_KEY) ?? 'null') as SavedRoles;
    return isReportType(parsed?.reportType) ? parsed.reportType : 'ninguno';
  } catch {
    return 'ninguno';
  }
}

/** Same kind and same selection (the «Resaltar» of a table doesn't count): already on the board. */
function pinKey(piece: Pick<BoardPiece, 'kind' | 'selection'>): string {
  const { format: _format, ...selection } = (piece.selection ?? {}) as Record<string, unknown>;
  const sorted = Object.keys(selection)
    .sort()
    .map((k) => [k, selection[k]]);
  return `${piece.kind}|${JSON.stringify(sorted)}`;
}

function forgetRoles(): void {
  try {
    localStorage.removeItem(ROLES_STORAGE_KEY);
  } catch {
    // nothing saved
  }
}

// The step-4 filters of the file, same key family: a reload brings them
// (and their chips) back; another file forgets them.
export const FILTERS_STORAGE_KEY = 'sico-pandas-lab-board-filters';

interface SavedFilters {
  fileKey: string;
  filters: ManualFilter[];
}

function saveFilters(profile: ScreenProfile, filters: ManualFilter[]): void {
  try {
    if (!filters.length) {
      localStorage.removeItem(FILTERS_STORAGE_KEY);
      return;
    }
    const saved: SavedFilters = { fileKey: fileKeyOf(profile), filters };
    localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Storage blocked: the filters live only in this tab.
  }
}

/**
 * The filters saved for this file, or [] (none, another file, damaged).
 * Each filter's shape is checked again against the columns by the panel
 * (validSavedFilters).
 */
export function savedFilters(profile: ScreenProfile): ManualFilter[] {
  try {
    const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as SavedFilters;
    if (!parsed || parsed.fileKey !== fileKeyOf(profile) || !Array.isArray(parsed.filters)) {
      return [];
    }
    return validSavedFilters(parsed.filters, profile);
  } catch {
    return [];
  }
}

function forgetFilters(): void {
  try {
    localStorage.removeItem(FILTERS_STORAGE_KEY);
  } catch {
    // nothing saved
  }
}

// Every non-empty sample reads as a number ("4349", "353.0", "$ 1.234").
function samplesAreNumbers(column: ExcelProfileColumn): boolean {
  const samples = (column.sampleValues ?? []).map((v) => v.trim()).filter((v) => v !== '');
  return (
    samples.length > 0 &&
    samples.every((v) => Number.isFinite(Number(v.replace(/[$\s]/g, ''))) || Number.isFinite(parseMoneyValue(v)))
  );
}

// Every non-empty sample reads as a date ("2026-05-11 00:00:00", "20260511", "11/05/2026").
function samplesAreDates(column: ExcelProfileColumn): boolean {
  const samples = (column.sampleValues ?? []).map((v) => v.trim()).filter((v) => v !== '');
  return (
    samples.length > 0 &&
    samples.every((v) => /^(19|20)\d{6}$/.test(v) || (/[-/.]/.test(v) && !Number.isNaN(Date.parse(v))) || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(v))
  );
}

// What each step-2 role means for the type the filters, the builder and the
// board work with: a métrica is a number, a dimensión a category (it filters
// and groups), an identificador filters and groups but is never a "Valor".
const TYPE_BY_ROLE: Record<ColumnRole, ExcelProfileColumn['type']> = {
  metrica: 'numerica',
  dimension: 'categorica',
  fecha: 'fecha',
  identificador: 'categorica',
  descartar: 'descartable',
};

/**
 * The profile with each column's type set by the role confirmed in step 2
 * (the user's word beats the profiler's guess). Columns without a role keep
 * the profiler's type. Returns `profile` itself when nothing changes, so the
 * screens fed with it are not reset for nothing.
 */
export function profileWithRoles(profile: ScreenProfile, classifications: ColumnClassification[] | null): ScreenProfile {
  if (!classifications?.length) {
    return profile;
  }
  const roles = new Map(classifications.map((c) => [c.name, c.role]));
  let changed = false;
  const columns = profile.columns.map((c) => {
    const role = roles.get(c.name);
    let type = role ? TYPE_BY_ROLE[role] : c.type;
    // A role is followed only when the data can take it: a "métrica" of
    // text, or a "fecha" of values that aren't dates, keeps the profiler's
    // type (summing or reading dates from them would fail).
    if (type === 'numerica' && c.type !== 'numerica' && !samplesAreNumbers(c)) {
      type = c.type;
    } else if (type === 'fecha' && c.type !== 'fecha' && !samplesAreDates(c)) {
      type = c.type;
    }
    if (type === c.type) {
      return c;
    }
    changed = true;
    return { ...c, type };
  });
  return changed ? { ...profile, columns } : profile;
}

function sameTypes(a: ScreenProfile | null, b: ScreenProfile | null): boolean {
  if (!a || !b) {
    return a === b;
  }
  return (
    a.variable === b.variable &&
    a.rows === b.rows &&
    a.columns.length === b.columns.length &&
    a.columns.every((c, i) => c.name === b.columns[i].name && c.type === b.columns[i].type)
  );
}

/** "Vd (<1 %)" instead of a "0 %" that contradicts "has empty cells"
 * (and ">99 %" instead of a "100 %" that says the column is all empty). */
export function blankShare(ratio: number): string {
  const pct = Math.round(ratio * 100);
  if (pct < 1) {
    return '<1 %';
  }
  return pct > 99 && ratio < 1 ? '>99 %' : `${pct} %`;
}

/**
 * Standalone screen for the "sin código" workflow: upload an Excel,
 * confirm/correct a suggested role per column, and get an explorable
 * dashboard of Pareto blocks generated automatically - no code editor on
 * this page. The manual "elige columna y tipo de gráfica" panels stay below
 * for the one-off analysis the automatic catalog didn't cover.
 */
@Component({
  selector: 'app-no-code-home',
  standalone: false,
  templateUrl: './no-code-home.component.html',
  styleUrl: './no-code-home.component.scss',
})
export class NoCodeHomeComponent implements OnDestroy, AfterViewChecked {
  @ViewChild('wizardTop') private wizardTop?: ElementRef<HTMLElement>;
  @ViewChild(ColumnClassificationComponent) private classification?: ColumnClassificationComponent;
  @ViewChild(ManualBuilderComponent) private builder?: ManualBuilderComponent;
  @ViewChild(ManualFiltersComponent) private filtersPanel?: ManualFiltersComponent;
  @ViewChild(DashboardBoardComponent) private board?: DashboardBoardComponent;
  @ViewChild('boardStage') private boardStage?: ElementRef<HTMLElement>;
  @ViewChild(DetailRowsDialogComponent) private detailDialog?: DetailRowsDialogComponent;
  @ViewChild(CompareCutsComponent) private compareCuts?: CompareCutsComponent;
  @ViewChild(BoardFileDialogComponent) private boardFileDialog?: BoardFileDialogComponent;
  @ViewChild('boardFileInput') private boardFileInput?: ElementRef<HTMLInputElement>;

  // Step-by-step flow (user feedback: scrolling down a long page to reach the
  // next step was uncomfortable) - one step on screen at a time, moved with
  // Anterior/Siguiente or the clickable step indicator. Steps stay mounted
  // while hidden, so nothing done in a step is lost when moving between them.
  readonly steps: WizardStepInfo[] = [
    { n: 1, title: 'Sube tu archivo', hint: 'Excel .xlsx o .xls' },
    { n: 2, title: 'Confirma las columnas', hint: 'Qué es cada una' },
    { n: 3, title: 'Explora el tablero', hint: 'Gráficas y hallazgos' },
    { n: 4, title: 'Análisis a mano', hint: 'Opcional' },
  ];
  activeStep: WizardStep = 1;
  // Slide direction of the last move (for the transition).
  direction: 'forward' | 'back' = 'forward';

  excelProfile: ScreenProfile | null = null;
  // excelProfile with the types of the roles confirmed in step 2: what the
  // filters, the builder and the board of step 4 work with. Before step 2 is
  // confirmed it is the profile itself.
  effectiveProfile: ScreenProfile | null = null;
  // The roles confirmed in step 2 (13-5: «Explicar este cambio» explains by
  // the 'dimension' columns; the profile alone cannot tell them from the
  // identifiers).
  stepRoles: ColumnClassification[] | null = null;
  // «Tipo de reporte» (13-7): elegido en el paso 2, guardado con los roles.
  reportType: ReportTypeChoice = 'ninguno';
  // Why «Tablero listo» added nothing (no cabe / no se puede).
  templateMessage: string | null = null;
  // A type chosen in step 2 that the confirmed roles don't have yet.
  templateNeedsConfirm = false;
  fileLabel: string | null = null;
  quality: DataQuality | null = null;
  sheetsUsed: string[] = [];
  bloques: AnalysisBlock[] = [];
  resumen: AnalysisSummary | null = null;
  generatingAnalysis = false;
  analysisError: string | null = null;
  // Only the latest request may write results: re-confirming (or uploading a
  // new file) while one is in flight used to let the older, slower response
  // overwrite the newer one.
  private analysisSub?: Subscription;
  private lastClassifications: ColumnClassification[] | null = null;
  // Shared session data (DatasetService): this screen stays alive while you
  // switch tabs, so it follows loads/restarts made from the other screens.
  private appliedVersion = -1;
  private appliedExcel: ExcelDataset | null = null;
  private datasetSub?: Subscription;
  // Shown when the data changed from another screen (dismissible).
  dataChangedNote: string | null = null;

  // Step 4 ("Análisis a mano"): the filter panel feeds the builder and the
  // Excel download.
  manualFilters: ManualFilter[] = [];
  // The filters saved for this file, handed to the panel to bring back.
  filtersToRestore: ManualFilter[] = [];
  filteredRows: FilteredRows | null = null;
  exporting = false;
  // Last download failure, shown next to the button with "Reintentar".
  exportError: string | null = null;
  private exportAttempt = 0;
  private exportSub?: Subscription;

  // Paso 4 tabs: the builder, or "Mi tablero" (the pinned pieces).
  step4Tab: Step4Tab = 'build';
  // Text of the active filters (board header in full screen / PDF / image).
  filterChips: string[] = [];
  // "Presentar": full screen (or an enlarged view when the browser can't).
  presenting = false;
  expanded = false;
  boardExporting: 'excel' | 'pdf' | 'imagen' | null = null;
  boardExportError: string | null = null;
  private boardExportSub?: Subscription;
  // Only the latest board download may show its error.
  private boardExportAttempt = 0;
  readonly step4Tabs: Step4Tab[] = ['build', 'board', 'compare'];
  // «Comparar cortes»: the main file's name without extension (corte 1's default name).
  mainFileLabel: string | null = null;

  // Columnas calculadas (13-6): las definiciones (guardadas en este navegador
  // por archivo), las columnas que devolvió el servidor y el estado de aplicarlas.
  computedDefs: ComputedColumnDef[] = [];
  private computedColumns: ExcelProfileColumn[] = [];
  // Reaplicándolas tras F5 o al volver a abrir el archivo: el paso 4 espera.
  computedPending = false;
  computedSaving = false;
  computedError: string | null = null;
  computedNotes: string[] = [];
  // Reaplicarlas tras F5 falló (red, servidor): se ofrece «Reintentar».
  computedRestoreFailed = false;
  private computedSub?: Subscription;

  // «Guardar / Abrir tablero guardado» (13-8): el archivo leído, a la espera
  // del diálogo, y si se está abriendo (paso a paso).
  private pendingBoardFile: Record<string, unknown> | null = null;
  openingBoard = false;

  constructor(
    private notebook: NotebookService,
    private toast: ToastService,
    private dataset: DatasetService,
    readonly boardStore: BoardStoreService,
  ) {
    this.datasetSub = this.dataset.state$.subscribe((state) => this.onDatasetChange(state));
    // After a reload this screen no longer knows the session's file, but the
    // board saved in this browser does: bring it back as it was.
    if (!this.excelProfile) {
      const saved = this.boardStore.saved();
      if (saved && saved.pieces.length > 0) {
        this.resumeBoard(saved);
      }
    }
  }

  private resumeBoard(saved: SavedBoard): void {
    this.excelProfile = { ...saved.profile };
    // Step 4 comes back with the roles confirmed before the reload.
    this.stepRoles = savedRoles(this.excelProfile);
    this.reportType = savedReportType(this.excelProfile);
    this.fileLabel = `${saved.profile.rows.toLocaleString('es-CO')} filas · ${saved.profile.columns.length} columnas`;
    setMoneyColumns(saved.money);
    this.boardStore.resume(saved);
    this.activeStep = 4;
    this.step4Tab = 'board';
    // Las calculadas se reaplican antes de calcular las piezas (una sesión
    // perdida no las borra: el aviso de siempre y las definiciones se conservan).
    this.computedDefs = savedComputed(this.excelProfile);
    if (this.computedDefs.length && !this.boardStore.sessionLost) {
      this.restoreComputed();
      return;
    }
    this.effectiveProfile = profileWithRoles(this.excelProfile, this.stepRoles);
    this.filtersToRestore = savedFilters(this.excelProfile);
    // The board's first pass already uses them (not all rows, then again).
    this.manualFilters = [...this.filtersToRestore];
  }

  // --- Columnas calculadas (13-6) -------------------------------------------

  /** Perfil del paso 4: el del archivo con los tipos de los roles + las calculadas. */
  private buildEffective(roles: ColumnClassification[] | null = this.stepRoles): ScreenProfile | null {
    if (!this.excelProfile) {
      return null;
    }
    return withComputed(profileWithRoles(this.excelProfile, roles), this.computedColumns);
  }

  /** Reaplica las definiciones guardadas; el paso 4 espera («Preparando…»). */
  private restoreComputed(): void {
    const profile = this.excelProfile;
    if (!profile) {
      return;
    }
    this.computedSub?.unsubscribe();
    this.computedPending = true;
    this.computedError = null;
    this.computedRestoreFailed = false;
    this.effectiveProfile = null;
    this.computedSub = this.notebook.applyComputedColumns(profile.variable, this.computedDefs, localDate()).subscribe({
      next: (res) => {
        this.computedPending = false;
        this.onComputedApplied(res.data, false);
        // Los filtros guardados pueden usar las calculadas: se validan contra el perfil completo.
        this.filtersToRestore = savedFilters(this.effectiveProfile!);
        this.manualFilters = [...this.filtersToRestore];
      },
      error: (err: HttpErrorResponse) => {
        this.computedPending = false;
        this.computedColumns = [];
        this.effectiveProfile = this.buildEffective();
        this.filtersToRestore = savedFilters(this.excelProfile!);
        this.manualFilters = [...this.filtersToRestore];
        this.computedError =
          (typeof err.error?.message === 'string' ? err.error.message : null) ??
          'No se pudieron preparar las columnas calculadas. Revisa tu conexión.';
        // Con la sesión perdida (409) reintentar no sirve: el aviso de siempre basta.
        this.computedRestoreFailed = err.status !== 409;
      },
    });
  }

  /** «Reintentar» tras fallar la preparación: los filtros guardados vuelven con ellas. */
  retryComputedRestore(): void {
    if (!this.computedDefs.length || this.computedPending) {
      return;
    }
    this.restoreComputed();
  }

  /** «Crear columna», «Guardar cambios» o «Borrar»: se aplica la lista completa. */
  onComputedSave(defs: ComputedColumnDef[]): void {
    const profile = this.excelProfile;
    if (!profile || this.computedSaving) {
      return;
    }
    this.computedSaving = true;
    this.computedError = null;
    this.computedSub?.unsubscribe();
    this.computedSub = this.notebook.applyComputedColumns(profile.variable, defs, localDate()).subscribe({
      next: (res) => {
        this.computedSaving = false;
        this.computedRestoreFailed = false;
        this.computedDefs = defs;
        saveComputed(profile, defs);
        this.onComputedApplied(res.data, true);
      },
      error: (err: HttpErrorResponse) => {
        this.computedSaving = false;
        this.computedError =
          (typeof err.error?.message === 'string' ? err.error.message : null) ??
          'No se pudieron guardar las columnas calculadas. Revisa tu conexión e inténtalo otra vez.';
      },
    });
  }

  private onComputedApplied(data: ComputedApplyResult, keepFilters: boolean): void {
    const before = this.computedColumns.map((c) => c.name);
    this.computedColumns = data.columns;
    this.computedNotes = data.notes;
    const names = data.columns.map((c) => c.name);
    const suggested = (this.excelProfile?.columns ?? []).filter((c) => c.money).map((c) => c.name);
    setComputedMoney(
      data.columns.filter((c) => c.money).map((c) => c.name),
      [...new Set([...before, ...names])],
      suggested,
    );
    const next = this.buildEffective();
    if (keepFilters) {
      // El panel de filtros empieza de nuevo con el perfil nuevo: los filtros
      // vivos vuelven con él (las columnas en uso no se pueden borrar).
      this.filtersToRestore = validSavedFilters(this.manualFilters, next);
    }
    // Siempre un perfil nuevo: los datos de la sesión cambiaron aunque los
    // nombres y tipos sean los mismos (otra fórmula), así todo se recalcula.
    this.effectiveProfile = next;
    if (data.second) {
      this.compareCuts?.computedApplied(data.second.created, data.second.notes);
    }
  }

  /** Quién usa una columna (bloquea borrarla o renombrarla). */
  readonly computedUsage = (name: string): string[] => {
    const users: string[] = [];
    if (this.manualFilters.some((f) => f.column === name)) {
      users.push(`el filtro «${name}»`);
    }
    for (const piece of this.boardStore.pieces) {
      const s = piece.selection;
      if (!s) {
        continue;
      }
      const used = [s.rows, s.columnsBy, s.valueColumn, s.scatterX, ...(s.values ?? []), s.compare?.dimension, s.compare?.valueColumn, s.compare?.dateColumn];
      if (used.includes(name)) {
        users.push(`la pieza «${piece.title}»`);
      }
    }
    if (this.builder?.usesColumn(name)) {
      users.push('el análisis de «Armar análisis»');
    }
    if (this.compareCuts?.usesColumn(name)) {
      users.push('la comparación de «Comparar cortes»');
    }
    for (const def of this.computedDefs) {
      if (def.name !== name && operandsOf(def).includes(name)) {
        users.push(`la columna «${def.name}»`);
      }
    }
    return users;
  };

  private forgetComputedState(): void {
    this.computedSub?.unsubscribe();
    this.computedDefs = [];
    this.computedColumns = [];
    this.computedPending = false;
    this.computedSaving = false;
    this.computedError = null;
    this.computedRestoreFailed = false;
    this.computedNotes = [];
  }

  /**
   * What the PDF/Imagen buttons show. The board changes its pending count
   * while it is being checked (a piece starts loading), after this
   * component's bindings were read: the template takes the reason one tick
   * later instead of reading the getter (NG0100 in development).
   */
  boardCaptureShown: string | null = null;

  ngAfterViewChecked(): void {
    const reason = this.boardCaptureBlockedReason;
    if (reason !== this.boardCaptureShown) {
      Promise.resolve().then(() => (this.boardCaptureShown = this.boardCaptureBlockedReason));
    }
  }

  ngOnDestroy(): void {
    this.analysisSub?.unsubscribe();
    this.datasetSub?.unsubscribe();
    this.exportSub?.unsubscribe();
    this.boardExportSub?.unsubscribe();
    this.computedSub?.unsubscribe();
    this.exitPresent();
    // The "Es dinero" marks belong to this screen's file: don't leave them
    // ruling money formatting elsewhere.
    setMoneyColumns(null);
    setComputedMoney([], []);
  }

  onManualFilters(filters: ManualFilter[]): void {
    // The same filters announced again (a restore) don't recalculate the board.
    if (JSON.stringify(filters) !== JSON.stringify(this.manualFilters)) {
      this.manualFilters = filters;
    }
    this.filterChips = this.filtersPanel?.chips.map((c) => c.text) ?? [];
    if (this.excelProfile) {
      saveFilters(this.excelProfile, filters);
    }
  }

  /**
   * The board's header (screen, presentation, PDF, image): the rows the
   * filters leave ("386 de 519 filas · 20 columnas"), the file's otherwise.
   */
  get boardFileLabel(): string | null {
    const rows = this.filteredRows;
    const profile = this.excelProfile;
    if (!profile || !rows || !this.manualFilters.length || rows.rows === rows.total) {
      return this.fileLabel;
    }
    return `${rows.rows.toLocaleString('es-CO')} de ${rows.total.toLocaleString('es-CO')} filas · ${profile.columns.length} columnas`;
  }

  // --- Mi tablero ----------------------------------------------------------

  setStep4Tab(tab: Step4Tab): void {
    this.step4Tab = tab;
  }

  /** ARIA tabs: arrows / Home / End move between the tabs. */
  onStep4TabKey(event: KeyboardEvent): void {
    const tabs = this.step4Tabs;
    const i = tabs.indexOf(this.step4Tab);
    const next =
      event.key === 'ArrowRight'
        ? tabs[(i + 1) % tabs.length]
        : event.key === 'ArrowLeft'
          ? tabs[(i - 1 + tabs.length) % tabs.length]
          : event.key === 'Home'
            ? tabs[0]
            : event.key === 'End'
              ? tabs[tabs.length - 1]
              : null;
    if (!next) {
      return;
    }
    event.preventDefault();
    this.step4Tab = next;
    setTimeout(() => (typeof document !== 'undefined' ? document.getElementById(`tab-${next}`)?.focus() : undefined));
  }

  get pinBlockedReason(): string | null {
    return this.boardStore.full ? BOARD_FULL_REASON : null;
  }

  // --- «Tablero listo» (13-7) ----------------------------------------------

  get readyBoardLabel(): string | null {
    return this.reportType === 'ninguno' ? null : `Tablero listo: ${REPORT_TYPE_LABELS[this.reportType]}`;
  }

  /**
   * Step 2's list changed. A type changes roles that are not confirmed yet:
   * it is saved, with them, at the next confirmation. «Ninguno» changes
   * nothing to apply, so it is saved right away with the confirmed roles.
   */
  onReportTypeChange(choice: ReportTypeChoice): void {
    this.reportType = choice;
    this.templateMessage = null;
    this.templateNeedsConfirm = choice !== 'ninguno';
    if (choice === 'ninguno' && this.excelProfile && this.stepRoles) {
      saveRoles(this.excelProfile, this.stepRoles, choice);
    }
  }

  /**
   * Fixes the template's pieces, built with the roles confirmed right now.
   * All or nothing: never replaces a piece already on the board.
   */
  addTemplateBoard(): void {
    const type = this.reportType;
    if (type === 'ninguno') {
      return;
    }
    const label = REPORT_TYPE_LABELS[type];
    const profile = this.effectiveProfile;
    if (!this.stepRoles || !profile || this.templateNeedsConfirm) {
      this.templateMessage = 'Confirma las columnas en el paso 2 (Generar tablero) para usar la plantilla.';
      return;
    }
    const all = templatePins(type, profile, this.stepRoles, getMoneyColumns() ?? []);
    if (!all.length) {
      this.templateMessage = `Con estas columnas no se puede armar la plantilla de ${label}.`;
      return;
    }
    // Pieces of the template already on the board are not repeated.
    const onBoard = new Set(this.boardStore.pieces.map(pinKey));
    const pins = all.filter((p) => !onBoard.has(pinKey(p)));
    if (!pins.length) {
      this.templateMessage = `Las piezas de la plantilla de ${label} ya están en el tablero.`;
      return;
    }
    const free = this.boardStore.free;
    if (pins.length > free) {
      const room = free === 1 ? 'Cabe 1 pieza' : `Caben ${free} piezas`;
      this.templateMessage = `${room}; la plantilla trae ${pins.length}. Quita algunas.`;
      return;
    }
    this.boardStore.addMany(pins);
    this.templateMessage = null;
    const added = pins.length === 1 ? 'Se agregó 1 pieza' : `Se agregaron ${pins.length} piezas`;
    this.toast.show(`${added} de la plantilla de ${label}.`, true);
  }

  onPin(pin: BoardPin): void {
    if (this.boardStore.add(pin)) {
      this.toast.show(`Agregada a Mi tablero (${this.boardStore.count === 1 ? '1 pieza' : this.boardStore.count + ' piezas'}).`, true);
    }
  }

  /** Why the board can't be downloaded right now (or null). */
  get boardExportBlockedReason(): string | null {
    if (this.boardStore.count === 0) {
      return 'Agrega alguna pieza para poder descargar el tablero.';
    }
    if (this.boardStore.sessionLost) {
      return 'La sesión se reinició: vuelve a subir el archivo.';
    }
    return this.manualBlockedReason;
  }

  /** PDF / image are a picture of the screen: never with pieces half-made. */
  get boardCaptureBlockedReason(): string | null {
    const blocked = this.boardExportBlockedReason;
    if (blocked || !this.board) {
      return blocked;
    }
    const pending = this.board.pendingCount;
    if (pending) {
      return pending === 1 ? 'Espera: 1 pieza se está calculando.' : `Espera: ${pending} piezas se están calculando.`;
    }
    const failed = this.board.failedCount;
    if (failed) {
      return failed === 1
        ? '1 pieza no se pudo calcular: pulsa «Reintentar» en ella antes de descargar.'
        : `${failed} piezas no se pudieron calcular: pulsa «Reintentar» en ellas antes de descargar.`;
    }
    return null;
  }

  async present(): Promise<void> {
    if (this.presenting || this.boardStore.count === 0) {
      return;
    }
    this.presenting = true;
    const el = this.boardStage?.nativeElement;
    try {
      if (el && typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
        return;
      }
    } catch {
      // Not allowed (policy, iframe): the enlarged view below.
    }
    this.expanded = true;
  }

  exitPresent(): void {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => undefined);
    }
    this.presenting = false;
    this.expanded = false;
  }

  @HostListener('document:fullscreenchange')
  onFullscreenChange(): void {
    // Esc in real full screen: the browser leaves it and the board comes back.
    if (!document.fullscreenElement && this.presenting && !this.expanded) {
      if (this.detailDialog?.justUsed()) {
        // That Esc was meant for the rows dialog: it closes and the
        // presentation goes on, enlarged.
        this.detailDialog.close();
        this.expanded = true;
        return;
      }
      this.presenting = false;
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    // An open rows dialog takes the Esc (it closes itself), not the presentation.
    if (this.detailDialog?.justUsed()) {
      return;
    }
    if (this.expanded) {
      this.exitPresent();
    }
  }

  // --- Guardar y abrir el tablero (13-8) ------------------------------------

  /** Why «Guardar tablero» can't be used (or null). Works with a lost session: it rescues the work. */
  get saveBoardBlockedReason(): string | null {
    if (!this.excelProfile) {
      return 'Primero sube tu copia del Excel.';
    }
    return this.boardStore.count === 0 ? 'Agrega alguna pieza para poder guardar el tablero.' : null;
  }

  /** Why «Abrir tablero guardado» can't be used (or null). */
  get openBoardBlockedReason(): string | null {
    if (!this.excelProfile) {
      return 'Primero sube tu copia del Excel.';
    }
    if (this.boardStore.sessionLost) {
      return 'La sesión se reinició: vuelve a subir tu copia del Excel.';
    }
    if (this.openingBoard) {
      return 'Abriendo el tablero…';
    }
    if (this.computedPending || this.computedSaving) {
      return 'Espera: se están preparando las columnas calculadas.';
    }
    return null;
  }

  /** «Guardar tablero»: un .json con las piezas, filtros, roles, dinero, tipo, calculadas y textos (sin filas). */
  saveBoardFile(): void {
    const profile = this.excelProfile;
    if (!profile || this.saveBoardBlockedReason) {
      return;
    }
    const file = buildBoardFile({
      profile,
      roles: this.stepRoles,
      // Sin marcas publicadas todavía, las que sugirió la subida.
      money: getMoneyColumns() ?? profile.columns.filter((c) => c.type === 'numerica' && c.money).map((c) => c.name),
      reportType: this.reportType,
      computed: this.computedDefs,
      filters: this.manualFilters,
      pieces: readingOrder(this.boardStore.pieces),
    });
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    this.saveBlob(blob, `tablero-${this.localDate()}.json`);
    this.toast.show('Tablero guardado en un archivo.', true);
  }

  chooseBoardFile(): void {
    if (this.openBoardBlockedReason) {
      return;
    }
    const input = this.boardFileInput?.nativeElement;
    if (input) {
      input.value = '';
      input.click();
    }
  }

  /** The .json chosen: read (up to 1 MB) and compared before anything changes. */
  async onBoardFileChosen(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const chosen = input?.files?.[0];
    if (input) {
      input.value = '';
    }
    if (!chosen) {
      return;
    }
    await this.readSharedBoard(chosen);
  }

  async readSharedBoard(file: Blob): Promise<void> {
    const profile = this.excelProfile;
    if (!profile || this.openBoardBlockedReason) {
      return;
    }
    this.pendingBoardFile = null;
    if (file.size > MAX_BOARD_FILE_BYTES) {
      this.boardFileDialog?.open({ ok: false, error: BOARD_FILE_ERRORS.tooBig }, this.boardStore.count);
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      this.boardFileDialog?.open({ ok: false, error: BOARD_FILE_ERRORS.notBoard }, this.boardStore.count);
      return;
    }
    if (this.excelProfile !== profile) {
      return; // otro Excel mientras se leía: el plan sería del anterior
    }
    const parsed = parseBoardFile(text);
    if (!parsed.ok) {
      this.boardFileDialog?.open(parsed, this.boardStore.count);
      return;
    }
    this.pendingBoardFile = parsed.file;
    this.boardFileDialog?.open({ ok: true, plan: planBoard(parsed.file, profile) }, this.boardStore.count);
  }

  onBoardFileCancel(): void {
    this.pendingBoardFile = null;
  }

  /**
   * «Abrir»: 1) calculadas (ruta de 13-6); 2) roles, resumen, dinero y tipo, y
   * se confirma el paso 2 (genera el paso 3); 3) filtros; 4) piezas con ids
   * nuevos; 5) Mi tablero. Lo que no se pudo crear se omite y se avisa.
   */
  async openSharedBoard(accepted: BoardPlan): Promise<void> {
    const profile = this.excelProfile;
    const file = this.pendingBoardFile;
    this.pendingBoardFile = null;
    if (!profile) {
      return;
    }
    // Se revisa otra vez al pulsar «Abrir» (algo pudo empezar mientras tanto).
    const blocked = this.openBoardBlockedReason;
    if (blocked) {
      this.toast.show(blocked, false);
      return;
    }
    this.openingBoard = true;
    let plan = accepted;
    const warnings: string[] = [];
    const previous = this.computedDefs;
    try {
      // 1) Columnas calculadas: el tablero abierto reemplaza también las de ahora.
      if (plan.calculadas.length || previous.length) {
        this.computedSub?.unsubscribe();
        const applied = await this.applySharedComputed(profile, plan.calculadas);
        if (this.excelProfile !== profile) {
          return; // otro Excel mientras tanto: esa pantalla empieza de cero
        }
        if (applied.kind !== 'ok') {
          if (applied.kind === 'error' && applied.touched) {
            await this.restoreServerComputed(profile, previous);
          }
          this.toast.show(
            applied.kind === 'lost'
              ? 'La sesión se reinició: vuelve a subir tu copia del Excel.'
              : 'No se pudo abrir el tablero. Revisa tu conexión e inténtalo otra vez.',
            false,
          );
          return;
        }
        if (applied.failed.length) {
          plan = file ? planBoard(file, profile, applied.failed) : { ...plan, piezas: [] };
          warnings.push(...plan.omitidas.filter((t) => !accepted.omitidas.includes(t)));
        }
        // Antes de tocar nada en la pantalla: si ya no queda tablero, el
        // servidor vuelve a las calculadas de antes y nada cambia.
        if (!plan.piezas.length || plan.bloqueado) {
          await this.restoreServerComputed(profile, previous);
          this.toast.show('No se pudo abrir el tablero: no queda ninguna pieza con las columnas de este Excel.', false);
          return;
        }
        this.computedDefs = applied.kept;
        saveComputed(profile, applied.kept);
        this.computedError = null;
        this.computedRestoreFailed = false;
        this.onComputedApplied(applied.data, false);
      }

      // 2) Roles, resumen, dinero y tipo; confirmar el paso 2 genera el paso 3.
      this.reportType = plan.tipoReporte ?? 'ninguno';
      this.templateMessage = null;
      this.templateNeedsConfirm = false;
      const money: Record<string, boolean> = {};
      for (const name of plan.conocidas) {
        money[name] = plan.dinero.includes(name);
      }
      const confirmed = this.classification ? await this.classification.applyShared(plan.roles, money, this.reportType) : null;
      if (this.excelProfile !== profile) {
        return;
      }
      if (!confirmed) {
        // Sin sugerencia o sin Dimensión/Métrica: el paso 4 sigue los roles guardados igual.
        const roles = this.classification?.classifications.length ? this.classification.classifications : plan.roles;
        if (!this.classification?.classifications.length) {
          // Sin el paso 2 nadie publica las marcas «Es dinero»: se toman del archivo
          // para sus columnas y las nuevas conservan las de ahora (o la sugerencia).
          const current = getMoneyColumns() ?? profile.columns.filter((c) => c.type === 'numerica' && c.money).map((c) => c.name);
          setMoneyColumns([...current.filter((n) => !plan.conocidas.includes(n)), ...plan.dinero]);
        }
        this.applyRoles(roles.map((r) => ({ ...r })));
        // El paso 3 no muestra el análisis del tablero anterior.
        this.analysisSub?.unsubscribe();
        this.generatingAnalysis = false;
        this.analysisError = null;
        this.bloques = [];
        this.resumen = null;
        this.lastClassifications = null;
        warnings.push('Revisa las columnas en el paso 2: el tablero automático no se generó.');
      }

      // 3) Filtros, revisados contra el perfil ya con roles y calculadas.
      const effective = this.buildEffective();
      const filters = validSavedFilters(plan.filtros, effective);
      if (filters.length < plan.filtros.length) {
        const n = plan.filtros.length - filters.length;
        warnings.push(n === 1 ? '1 filtro no se aplicó: su columna cambió de tipo.' : `${n} filtros no se aplicaron: sus columnas cambiaron de tipo.`);
      }
      // Un perfil nuevo hace que el panel traiga los filtros (y sus etiquetas).
      this.effectiveProfile = effective ? { ...effective } : effective;
      this.filtersToRestore = filters;
      this.manualFilters = [...filters];
      this.filterChips = [];
      this.filteredRows = null;
      saveFilters(profile, filters);

      // 4) Piezas con ids nuevos (reemplazan al tablero actual).
      const pieces = this.boardStore.replaceAll(plan.piezas);

      // 5) Mi tablero.
      this.direction = 'forward';
      this.activeStep = 4;
      this.step4Tab = 'board';
      this.bringWizardIntoView();
      const opened = `Tablero abierto (${pieces.length} ${pieces.length === 1 ? 'pieza' : 'piezas'}).`;
      this.toast.show(warnings.length ? `${opened} ${warnings.join(' ')}` : opened, !warnings.length);
    } finally {
      this.openingBoard = false;
    }
  }

  /**
   * Abrir no siguió después de cambiar las calculadas en el servidor: se
   * vuelven a poner las de antes. Si tampoco se puede, la pantalla (que sigue
   * con las de antes) ofrece «Reintentar».
   */
  private async restoreServerComputed(profile: ScreenProfile, previous: ComputedColumnDef[]): Promise<void> {
    try {
      await firstValueFrom(this.notebook.applyComputedColumns(profile.variable, previous, localDate()));
    } catch {
      if (previous.length && this.excelProfile === profile) {
        this.computedError = 'No se pudieron volver a preparar las columnas calculadas. Revisa tu conexión.';
        this.computedRestoreFailed = true;
      }
    }
  }

  /**
   * Crea las calculadas del tablero (todo o nada en el servidor). Si el
   * servidor dice que la lista no se puede crear (4xx), se prueban una a una
   * en orden y se omite la que falla con las que dependen de ella. 'lost': la
   * sesión se reinició (409); 'error': sin conexión o falla del servidor (5xx),
   * con `touched` si el servidor ya quedó con otra lista.
   */
  private async applySharedComputed(
    profile: ScreenProfile,
    defs: ComputedColumnDef[],
  ): Promise<
    | { kind: 'ok'; kept: ComputedColumnDef[]; failed: string[]; data: ComputedApplyResult }
    | { kind: 'lost' | 'error'; touched: boolean }
  > {
    const apply = (list: ComputedColumnDef[]) =>
      firstValueFrom(this.notebook.applyComputedColumns(profile.variable, list, localDate()));
    const statusOf = (err: unknown) => (err instanceof HttpErrorResponse ? err.status : 0);
    // Solo un 4xx (salvo 409) quiere decir «esta lista no se puede crear».
    const fault = (err: unknown): 'lost' | 'error' | null => {
      const status = statusOf(err);
      return status === 409 ? 'lost' : status === 0 || status >= 500 ? 'error' : null;
    };
    try {
      return { kind: 'ok', kept: defs, failed: [], data: (await apply(defs)).data };
    } catch (err) {
      const kind = fault(err) ?? (defs.length ? null : 'error');
      if (kind) {
        return { kind, touched: false };
      }
    }
    const kept: ComputedColumnDef[] = [];
    const failed: string[] = [];
    let data: ComputedApplyResult | null = null;
    for (const def of defs) {
      if (operandsOf(def).some((c) => failed.includes(c))) {
        failed.push(def.name);
        continue;
      }
      try {
        data = (await apply([...kept, def])).data;
        kept.push(def);
      } catch (err) {
        const kind = fault(err);
        if (kind) {
          return { kind, touched: data !== null };
        }
        failed.push(def.name);
      }
    }
    if (!data) {
      // Ninguna se pudo crear: se quitan las de antes (el tablero las reemplaza).
      try {
        data = (await apply([])).data;
      } catch (err) {
        return { kind: fault(err) === 'lost' ? 'lost' : 'error', touched: false };
      }
    }
    return { kind: 'ok', kept, failed, data };
  }

  // --- "Ver las filas" --------------------------------------------------------

  /**
   * One dialog for every figure: step 3's cards add their groups to the
   * dashboard's filters, step 4 (builder and board) to the panel's filters.
   */
  openDetail(source: 'step3' | 'step4', request: DetailRequest): void {
    if (!this.excelProfile || !this.detailDialog) {
      return;
    }
    const base: ManualFilter[] = source === 'step3' ? (this.resumen?.filtros ?? []) : this.manualFilters;
    this.detailDialog.open({
      title: request.title,
      filters: [...base, ...request.groups],
      valueColumn: request.valueColumn,
    });
  }

  downloadBoardExcel(): void {
    if (!this.excelProfile || this.boardExporting || this.boardExportBlockedReason) {
      return;
    }
    this.boardExporting = 'excel';
    this.boardExportError = null;
    const attempt = ++this.boardExportAttempt;
    this.boardExportSub?.unsubscribe();
    this.boardExportSub = this.notebook
      .exportExcel({
        variable: this.excelProfile.variable,
        filters: this.manualFilters,
        pieces: readingOrder(this.boardStore.pieces).map(exportPiece),
        dateColumns: (this.effectiveProfile ?? this.excelProfile).columns.filter((c) => c.type === 'fecha').map((c) => c.name),
      })
      .subscribe({
        next: (blob) => {
          this.boardExporting = null;
          this.saveBlob(blob, `tablero-${this.localDate()}.xlsx`);
          this.toast.show('Tablero descargado en Excel.', true);
        },
        error: (err: { error?: unknown }) => {
          this.boardExporting = null;
          this.readBlobMessage(err?.error).then((message) => {
            if (attempt !== this.boardExportAttempt) {
              return; // a newer download (or another file) came since
            }
            this.boardExportError = message ?? 'No se pudo generar el Excel del tablero. Inténtalo otra vez.';
            this.toast.show(this.boardExportError, false);
          });
        },
      });
  }

  /** PDF or PNG of the board as it is on screen, made in the browser. */
  async downloadBoardFile(kind: 'pdf' | 'imagen'): Promise<void> {
    if (!this.board || this.boardExporting || this.boardCaptureBlockedReason) {
      return;
    }
    this.boardExporting = kind;
    this.boardExportError = null;
    const attempt = ++this.boardExportAttempt;
    try {
      // The PDF carries a JPEG (a PNG of three pieces weighed ~7.7 MB).
      const shot = await this.board.snapshot(kind === 'pdf' ? 'jpeg' : 'png');
      const name = `tablero-${this.localDate()}`;
      if (kind === 'imagen') {
        this.saveUrl(shot.dataUrl, `${name}.png`);
      } else {
        const jsPDF = await boardFileLibs.jsPDF();
        const pdf = new jsPDF({
          orientation: shot.width >= shot.height ? 'landscape' : 'portrait',
          unit: 'px',
          format: [shot.width, shot.height],
          hotfixes: ['px_scaling'],
        });
        pdf.addImage(shot.dataUrl, 'JPEG', 0, 0, shot.width, shot.height, undefined, 'FAST');
        pdf.save(`${name}.pdf`);
      }
      this.toast.show(kind === 'pdf' ? 'Tablero descargado en PDF.' : 'Imagen del tablero descargada.', true);
    } catch {
      if (attempt !== this.boardExportAttempt) {
        return;
      }
      this.boardExportError = `No se pudo generar ${kind === 'pdf' ? 'el PDF' : 'la imagen'} del tablero. Inténtalo otra vez.`;
      this.toast.show(this.boardExportError, false);
    } finally {
      this.boardExporting = null;
    }
  }

  private saveUrl(url: string, fileName: string): void {
    if (typeof document === 'undefined') {
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  onFilteredRows(rows: FilteredRows | null): void {
    this.filteredRows = rows;
  }

  // What the download will carry, in plain words.
  get exportSummary(): string {
    return 'La tabla y la gráfica que armaste, las filas filtradas y los filtros, con el formato de tu archivo y el dinero en pesos.';
  }

  // The download is exactly the analysis on screen: not while it is being
  // recalculated, nor before one was armed - and the button says why.
  get exportBlockedReason(): string | null {
    if (this.manualBlockedReason) {
      return this.manualBlockedReason;
    }
    if (this.builder?.loading) {
      return 'Espera a que termine de armarse el análisis.';
    }
    return this.builder?.exportSelection ? null : 'Arma un análisis para poder descargarlo.';
  }

  // Paso 1 shortcut: straight to the builder, skipping the dashboard.
  openBuilder(): void {
    this.goTo(4);
  }

  // Filters that leave no rows: nothing is generated or downloaded, and the
  // buttons say why.
  get manualBlockedReason(): string | null {
    return this.filteredRows?.rows === 0
      ? 'Los filtros no dejan ninguna fila: quita o afloja alguno para continuar.'
      : null;
  }

  downloadExcel(): void {
    if (!this.excelProfile || this.exporting || this.exportBlockedReason) {
      return;
    }
    // Exactly the analysis on screen (the builder's last armed result).
    const selection = this.builder?.exportSelection ?? null;
    this.exporting = true;
    this.exportError = null;
    // A late error message of an older download must not come back after
    // a newer one started.
    const attempt = ++this.exportAttempt;
    this.exportSub?.unsubscribe();
    this.exportSub = this.notebook
      .exportExcel({
        variable: this.excelProfile.variable,
        filters: this.manualFilters,
        groupColumns: selection?.groupColumns ?? [],
        valueColumn: selection?.valueColumn ?? null,
        agg: selection?.agg ?? 'sum',
        columnsBy: selection?.columnsBy ?? null,
        showPercent: selection?.showPercent ?? true,
        topN: selection?.topN ?? null,
        ...(selection?.restRow === false ? { restRow: false } : {}),
        dateColumns: selection?.dateColumns ?? [],
        ...(selection?.values ? { values: selection.values } : {}),
        // «Resaltar» de la tabla: formato condicional nativo en el Excel.
        ...(selection?.format ? { format: selection.format } : {}),
      })
      .subscribe({
        next: (blob) => {
          this.exporting = false;
          this.saveBlob(blob, `analisis-${this.localDate()}.xlsx`);
          this.toast.show('Excel descargado.', true);
        },
        error: (err: { error?: unknown }) => {
          this.exporting = false;
          this.readBlobMessage(err?.error).then((message) => {
            if (attempt !== this.exportAttempt) {
              return;
            }
            this.exportError = message ?? 'No se pudo generar el Excel. Inténtalo otra vez.';
            this.toast.show(this.exportError, false);
          });
        },
      });
  }

  private localDate(): string {
    return localDate();
  }

  // Shared helpers (save-blob.ts); kept as methods so a test can stub the download.
  private saveBlob(blob: Blob, fileName: string): void {
    saveBlob(blob, fileName);
  }

  private readBlobMessage(body: unknown): Promise<string | null> {
    return readBlobMessage(body);
  }

  private onDatasetChange(state: DatasetState): void {
    if (state.version === this.appliedVersion) {
      return;
    }
    const first = this.appliedVersion === -1;
    this.appliedVersion = state.version;
    if (state.excel === this.appliedExcel) {
      return; // e.g. a sico table loaded under its own df_<tabla>: the Excel is unchanged
    }
    const fromElsewhere = !first && state.lastChange.origin !== 'sin-codigo';
    const where = state.lastChange.origin ? ORIGIN_LABELS[state.lastChange.origin] : 'otra pantalla';
    const hadWork = !!this.excelProfile;
    this.appliedExcel = state.excel;
    if (!state.excel) {
      if (first) {
        return; // nothing loaded yet (a saved board may come back)
      }
      this.resetAll();
      if (fromElsewhere && hadWork) {
        this.dataChangedNote = `La sesión se reinició desde ${where}: vuelve a subir tu archivo.`;
      }
      return;
    }
    this.applyExcel(state.excel, first);
    if (fromElsewhere && hadWork) {
      this.dataChangedNote = `Se cargó un archivo nuevo desde ${where}. Confirma de nuevo sus columnas para generar el tablero.`;
    }
  }

  dismissDataNote(): void {
    this.dataChangedNote = null;
  }

  private resetManual(): void {
    this.manualFilters = [];
    this.filteredRows = null;
    this.exportSub?.unsubscribe();
    this.exporting = false;
    this.exportError = null;
    // A board download in flight belongs to the previous file.
    this.boardExportSub?.unsubscribe();
    this.boardExportAttempt++;
    this.boardExporting = null;
    this.boardExportError = null;
    // The "Es dinero" marks belong to the file: the classification step
    // publishes the new file's marks once it loads them.
    setMoneyColumns(null);
    setComputedMoney([], []);
  }

  private resetAll(): void {
    this.resetManual();
    // The session's data is gone: so is its board.
    this.boardStore.clear();
    this.step4Tab = 'build';
    this.analysisSub?.unsubscribe();
    this.generatingAnalysis = false;
    this.analysisError = null;
    this.bloques = [];
    this.resumen = null;
    this.lastClassifications = null;
    this.excelProfile = null;
    this.effectiveProfile = null;
    this.stepRoles = null;
    this.reportType = 'ninguno';
    this.templateMessage = null;
    this.templateNeedsConfirm = false;
    this.mainFileLabel = null;
    forgetRoles();
    forgetFilters();
    forgetComputed();
    this.forgetComputedState();
    this.filtersToRestore = [];
    this.fileLabel = null;
    this.quality = null;
    this.sheetsUsed = [];
    this.activeStep = 1;
  }

  isDone(n: WizardStep): boolean {
    switch (n) {
      case 1:
        return !!this.excelProfile;
      case 2:
        return this.bloques.length > 0;
      case 3:
        return this.bloques.length > 0;
      default:
        return false;
    }
  }

  canGoTo(n: WizardStep): boolean {
    switch (n) {
      case 1:
        return true;
      case 2:
      case 4:
        return !!this.excelProfile;
      case 3:
        return this.generatingAnalysis || this.bloques.length > 0 || !!this.analysisError;
    }
  }

  goTo(n: WizardStep): void {
    if (!this.canGoTo(n) || n === this.activeStep) {
      return;
    }
    this.direction = n > this.activeStep ? 'forward' : 'back';
    this.activeStep = n;
    this.bringWizardIntoView();
  }

  get nextStep(): WizardStep | null {
    return this.activeStep < 4 ? ((this.activeStep + 1) as WizardStep) : null;
  }

  get prevStep(): WizardStep | null {
    return this.activeStep > 1 ? ((this.activeStep - 1) as WizardStep) : null;
  }

  // Why "Siguiente" is disabled, said in plain words next to it.
  get nextBlockedReason(): string | null {
    const next = this.nextStep;
    if (!next || this.canGoTo(next)) {
      return null;
    }
    if (this.activeStep === 1) {
      return 'Sube un archivo para continuar.';
    }
    if (this.activeStep === 2) {
      return this.classification?.missing ?? null;
    }
    return null;
  }

  // Step 2's primary action lives in the fixed bar too: with many columns
  // the "Generar tablero" button at the end of the list was a scroll away.
  get step2Action(): 'generate' | 'update' | 'next' | null {
    if (this.activeStep !== 2 || !this.classification) {
      return null;
    }
    if (this.classification.dirty) {
      return 'update';
    }
    return this.bloques.length > 0 ? 'next' : 'generate';
  }

  get step2ActionDisabled(): boolean {
    const c = this.classification;
    return !c || c.loading || !c.classifications.length || !!c.missing || this.generatingAnalysis;
  }

  runStep2Action(): void {
    if (this.step2Action === 'next') {
      this.goTo(3);
    } else {
      this.classification?.confirm();
    }
  }

  get classificationMissing(): string | null {
    return this.classification?.missing ?? null;
  }

  get nextLabel(): string {
    const next = this.nextStep;
    return next ? `Siguiente: ${this.steps[next - 1].title.toLowerCase()}` : '';
  }

  // A new Excel in the session (from this screen or another): start the
  // analysis over on it. The classification step re-suggests roles itself.
  private applyExcel(excel: ExcelDataset, first = false): void {
    this.resetManual();
    // Another file starts an empty board; the same file (this screen opened
    // after the upload) keeps the board saved for it.
    this.boardStore.start(
      { variable: excel.variable, columns: excel.columns, rows: excel.rows, uploadId: excel.uploadId },
      first,
    );
    if (!first) {
      this.step4Tab = 'build';
    }
    this.analysisSub?.unsubscribe();
    this.generatingAnalysis = false;
    this.analysisError = null;
    this.bloques = [];
    this.resumen = null;
    this.lastClassifications = null;
    this.dataChangedNote = null;
    this.quality = excel.quality;
    this.sheetsUsed = excel.sheetsUsed;
    this.excelProfile = { variable: excel.variable, columns: excel.columns, rows: excel.rows, uploadId: excel.uploadId };
    // Another main file: «Comparar cortes» forgets its second file (new profile).
    this.mainFileLabel = excel.fileName ? excel.fileName.replace(/\.[^.]+$/, '').slice(0, 40) : null;
    // The same file opened again (board kept) keeps its confirmed roles and
    // its filters; another file forgets the previous one's filters.
    this.stepRoles = first ? savedRoles(this.excelProfile) : null;
    // Another file forgets the report type chosen for the previous one.
    this.reportType = first ? savedReportType(this.excelProfile) : 'ninguno';
    this.templateMessage = null;
    this.templateNeedsConfirm = false;
    // `first`: la pantalla se abre con un archivo ya subido (p. ej. volver
    // desde otra pantalla): si es el mismo de antes (misma llave) reaplica sus
    // calculadas. Un archivo subido aquí, aunque sea el mismo, empieza sin ellas.
    this.forgetComputedState();
    if (!first) {
      forgetFilters();
      forgetComputed();
    }
    this.computedDefs = first ? savedComputed(this.excelProfile) : [];
    if (this.computedDefs.length) {
      this.restoreComputed();
    } else {
      this.effectiveProfile = profileWithRoles(this.excelProfile, this.stepRoles);
      this.filtersToRestore = first ? savedFilters(this.excelProfile) : [];
    }
    this.fileLabel = `${excel.rows.toLocaleString('es-CO')} filas · ${excel.columns.length} columnas`;
    if (this.activeStep > 1) {
      this.activeStep = 1;
    }
  }

  onClassificationConfirmed(classifications: ColumnClassification[]): void {
    this.templateNeedsConfirm = false;
    this.applyRoles(classifications);
    this.runAnalysis(classifications, []);
  }

  // Step 4 follows the roles of step 2. A new object only when a type really
  // changes: a new profile resets the filters and the builder.
  private applyRoles(classifications: ColumnClassification[]): void {
    if (!this.excelProfile) {
      return;
    }
    saveRoles(this.excelProfile, classifications, this.reportType);
    this.stepRoles = classifications;
    if (this.computedPending) {
      return; // el perfil se arma cuando terminen de reaplicarse las calculadas
    }
    const next = this.buildEffective(classifications)!;
    if (!sameTypes(next, this.effectiveProfile)) {
      this.effectiveProfile = next;
      // The filter panel starts over on a new profile without telling
      // anyone: the filters kept here would otherwise still narrow the
      // builder, the board and the Excel while none shows on screen.
      this.manualFilters = [];
      this.filterChips = [];
      this.filteredRows = null;
      this.filtersToRestore = [];
      forgetFilters();
    }
  }

  // Cross-filter from the dashboard: same confirmed classification, new filters.
  onFiltersChange(filters: ColumnFilter[]): void {
    if (this.lastClassifications) {
      this.runAnalysis(this.lastClassifications, filters, false);
    }
  }

  get qualityIssues(): { label: string; detail: string }[] {
    const q = this.quality;
    if (!q) {
      return [];
    }
    const issues: { label: string; detail: string }[] = [];
    const blanks = q.columns.filter((c) => c.nullCount > 0).sort((a, b) => b.nullRatio - a.nullRatio);
    if (blanks.length) {
      issues.push({
        label: `${blanks.length} ${blanks.length === 1 ? 'columna tiene' : 'columnas tienen'} celdas vacías`,
        detail: blanks
          .slice(0, 4)
          .map((c) => `${c.name} (${blankShare(c.nullRatio)})`)
          .join(', ') + (blanks.length > 4 ? '…' : ''),
      });
    }
    if (q.duplicateRows > 0) {
      issues.push({
        label: `${q.duplicateRows} ${q.duplicateRows === 1 ? 'fila repetida' : 'filas repetidas'}`,
        detail: 'Filas idénticas en todas sus columnas: revisa si son registros duplicados antes de sumar.',
      });
    }
    const negatives = q.columns.filter((c) => (c.negativeCount ?? 0) > 0);
    if (negatives.length) {
      issues.push({
        label: `Valores negativos en ${negatives.map((c) => c.name).join(', ')}`,
        detail: 'Suelen ser notas crédito o devoluciones: el tablero trabaja con el neto de cada grupo.',
      });
    }
    return issues;
  }

  get qualityCleanups(): string[] {
    const q = this.quality;
    const out: string[] = [];
    if (q?.totalsRowsRemoved) {
      out.push(`${q.totalsRowsRemoved} ${q.totalsRowsRemoved === 1 ? 'fila de totales quitada' : 'filas de totales quitadas'} (para no sumar dos veces)`);
    }
    if (q?.emptyRowsRemoved) {
      out.push(`${q.emptyRowsRemoved} ${q.emptyRowsRemoved === 1 ? 'fila vacía quitada' : 'filas vacías quitadas'}`);
    }
    return out;
  }

  private runAnalysis(classifications: ColumnClassification[], filters: ColumnFilter[], scroll = true): void {
    this.lastClassifications = classifications;
    this.analysisSub?.unsubscribe();
    this.generatingAnalysis = true;
    this.analysisError = null;
    if (scroll) {
      this.bloques = [];
      this.resumen = null;
      // Generating moves straight to the dashboard step (its skeleton shows progress).
      this.direction = 'forward';
      this.activeStep = 3;
      this.bringWizardIntoView();
    }
    this.analysisSub = this.notebook.autoAnalysis(classifications, {}, filters).subscribe({
      next: (res) => {
        this.generatingAnalysis = false;
        this.bloques = res.data.bloques;
        this.resumen = res.data.resumen;
        if (this.bloques.length === 0) {
          this.analysisError = res.message;
        }
      },
      error: () => {
        this.generatingAnalysis = false;
        this.analysisError = 'No se pudo generar el análisis automático. Revisa tu conexión e inténtalo otra vez.';
      },
    });
  }

  retryAnalysis(): void {
    if (this.lastClassifications) {
      this.onClassificationConfirmed(this.lastClassifications);
    }
  }

  onMessage(message: { text: string; ok: boolean }): void {
    this.toast.show(message.text, message.ok);
  }

  // Only scrolls when the step indicator is above the viewport (e.g. after
  // reading a long dashboard) - never a jump when it is already visible.
  private bringWizardIntoView(): void {
    const el = this.wizardTop?.nativeElement;
    if (!el || typeof window === 'undefined') {
      return;
    }
    if (el.getBoundingClientRect().top < 0) {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  }
}
