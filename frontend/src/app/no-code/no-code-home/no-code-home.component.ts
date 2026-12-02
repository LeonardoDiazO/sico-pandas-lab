import { Component, ElementRef, HostListener, OnDestroy, ViewChild } from '@angular/core';

export type WizardStep = 1 | 2 | 3 | 4;

interface WizardStepInfo {
  n: WizardStep;
  title: string;
  hint: string;
}
import { Subscription } from 'rxjs';

import {
  AnalysisBlock,
  AnalysisSummary,
  ColumnClassification,
  ColumnFilter,
  DataQuality,
  ExcelProfileColumn,
  ManualFilter,
} from '../../models/api.models';
import { DatasetService, DatasetState, ExcelDataset, ORIGIN_LABELS } from '../../core/dataset.service';
import { ToastService } from '../../core/toast.service';
import { NotebookService } from '../../notebook/services/notebook.service';
import { ColumnClassificationComponent } from '../../shared/column-classification/column-classification.component';
import { BoardStoreService, SavedBoard } from '../../shared/dashboard-board/board-store.service';
import { BOARD_FULL_REASON, BoardPin, exportPiece, readingOrder } from '../../shared/dashboard-board/board.models';
import { boardFileLibs, DashboardBoardComponent } from '../../shared/dashboard-board/dashboard-board.component';
import { FilteredRows, ManualFiltersComponent } from '../../shared/manual-filters/manual-filters.component';
import { setMoneyColumns } from '../../shared/money-format';
import { ManualBuilderComponent } from '../../shared/manual-builder/manual-builder.component';

export type Step4Tab = 'build' | 'board';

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
export class NoCodeHomeComponent implements OnDestroy {
  @ViewChild('wizardTop') private wizardTop?: ElementRef<HTMLElement>;
  @ViewChild(ColumnClassificationComponent) private classification?: ColumnClassificationComponent;
  @ViewChild(ManualBuilderComponent) private builder?: ManualBuilderComponent;
  @ViewChild(ManualFiltersComponent) private filtersPanel?: ManualFiltersComponent;
  @ViewChild(DashboardBoardComponent) private board?: DashboardBoardComponent;
  @ViewChild('boardStage') private boardStage?: ElementRef<HTMLElement>;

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

  excelProfile: { variable: string; columns: ExcelProfileColumn[]; rows: number } | null = null;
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
  readonly step4Tabs: Step4Tab[] = ['build', 'board'];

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
    this.fileLabel = `${saved.profile.rows.toLocaleString('es-CO')} filas · ${saved.profile.columns.length} columnas`;
    setMoneyColumns(saved.money);
    this.boardStore.resume(saved);
    this.activeStep = 4;
    this.step4Tab = 'board';
  }

  ngOnDestroy(): void {
    this.analysisSub?.unsubscribe();
    this.datasetSub?.unsubscribe();
    this.exportSub?.unsubscribe();
    this.boardExportSub?.unsubscribe();
    this.exitPresent();
    // The "Es dinero" marks belong to this screen's file: don't leave them
    // ruling money formatting elsewhere.
    setMoneyColumns(null);
  }

  onManualFilters(filters: ManualFilter[]): void {
    this.manualFilters = filters;
    this.filterChips = this.filtersPanel?.chips.map((c) => c.text) ?? [];
  }

  // --- Mi tablero ----------------------------------------------------------

  setStep4Tab(tab: Step4Tab): void {
    this.step4Tab = tab;
  }

  /** ARIA tabs: arrows / Home / End move between the two tabs. */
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

  onPin(pin: BoardPin): void {
    if (this.boardStore.add(pin)) {
      this.toast.show(`Fijado en Mi tablero (${this.boardStore.count}).`, true);
    }
  }

  /** Why the board can't be downloaded right now (or null). */
  get boardExportBlockedReason(): string | null {
    if (this.boardStore.count === 0) {
      return 'Fija alguna pieza para poder descargar el tablero.';
    }
    if (this.boardStore.sessionLost) {
      return 'La sesión se reinició: vuelve a subir el archivo.';
    }
    return this.manualBlockedReason;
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
      this.presenting = false;
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.expanded) {
      this.exitPresent();
    }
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
        dateColumns: this.excelProfile.columns.filter((c) => c.type === 'fecha').map((c) => c.name),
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
    if (!this.board || this.boardExporting || this.boardExportBlockedReason) {
      return;
    }
    this.boardExporting = kind;
    this.boardExportError = null;
    const attempt = ++this.boardExportAttempt;
    try {
      const shot = await this.board.snapshot();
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
        pdf.addImage(shot.dataUrl, 'PNG', 0, 0, shot.width, shot.height);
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
        dateColumns: selection?.dateColumns ?? [],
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

  // YYYY-MM-DD in the user's own time zone (toISOString is UTC: late in
  // the evening in Colombia it already says tomorrow).
  private localDate(): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  private saveBlob(blob: Blob, fileName: string): void {
    if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // A failed blob request still carries the backend's JSON ApiResponse.
  private async readBlobMessage(body: unknown): Promise<string | null> {
    try {
      if (body instanceof Blob) {
        const parsed = JSON.parse(await body.text());
        return typeof parsed?.message === 'string' ? parsed.message : null;
      }
    } catch {
      return null;
    }
    return null;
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
    this.excelProfile = { variable: excel.variable, columns: excel.columns, rows: excel.rows };
    this.fileLabel = `${excel.rows.toLocaleString('es-CO')} filas · ${excel.columns.length} columnas`;
    if (this.activeStep > 1) {
      this.activeStep = 1;
    }
  }

  onClassificationConfirmed(classifications: ColumnClassification[]): void {
    this.runAnalysis(classifications, []);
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
          .map((c) => `${c.name} (${Math.round(c.nullRatio * 100)}%)`)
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
