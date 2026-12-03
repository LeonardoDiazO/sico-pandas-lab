import { HttpErrorResponse } from '@angular/common/http';
import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  QueryList,
  SimpleChanges,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import { GridItemHTMLElement, GridStack, GridStackNode } from 'gridstack';
import { Observable, Subscription, finalize } from 'rxjs';

import { ApiResponse, ChartResult, ManualFilter, PieceComment, TableResult } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { TableCellClick } from '../cell-result/cell-result.component';
import { ChartPick, ChartView } from '../chart-canvas/chart-canvas.component';
import {
  cellRequest,
  chartRequest,
  DetailContext,
  DetailRequest,
  kpiRequest,
  outOfRankingLabels,
} from '../detail-rows/group-filters';
import { moneyColumnsChanged } from '../money-format';
import { TableFormat } from '../table-format/table-format';
import { BoardStoreService } from './board-store.service';
import {
  BOARD_COLUMNS,
  BoardPiece,
  cleanComment,
  COMMENT_FIELDS,
  cutCommentText,
  hasComment,
  MAX_COMMENT_TEXT,
  BoardProfile,
  MAX_BOARD_PIECES,
  MIN_SIZES,
  PieceSelection,
  readingOrder,
} from './board.models';
import {
  bodyRecords,
  canvasView,
  chartRecords,
  chartValueKey,
  isSvgChart,
  kpiValue,
  NO_ROWS_MESSAGE,
  pieceErrorMessage,
  seriesKeys,
  SESSION_LOST_MESSAGE,
  usesPivot,
  valueIsMoney,
} from './piece-data';

// Grid cell height and gap (px): a piece's chart is drawn to its own size.
export const CELL_HEIGHT = 60;
// "Presentar": the cell height is stretched (or shrunk) so the board fills
// the screen's height, within these bounds.
const PRESENT_MIN_CELL = 40;
const PRESENT_MAX_CELL = 220;
// Bottom padding of the presented sheet and stage, kept free (px).
const PRESENT_BOTTOM_GAP = 40;
const CELL_MARGIN = 6;
// Piece header + padding, taken off the chart's height.
const PIECE_CHROME = 64;
const NARROW_QUERY = '(max-width: 767.98px)';
// Default top N of a total figure's cross table (the total covers every row).
// The Excel export asks the same (routes.BOARD_KPI_TOP).
const KPI_TOP = 20;
// Titles and notes are saved this long after the last keystroke.
const EDIT_DEBOUNCE_MS = 300;
// Pieces calculated at the same time (the rest wait their turn).
export const MAX_IN_FLIGHT = 2;

/**
 * The PDF/image libraries, loaded only when used (and replaceable in tests).
 */
export const boardFileLibs = {
  toPng: async (el: HTMLElement, options: object): Promise<string> => {
    const { toPng } = await import('html-to-image');
    return toPng(el, options);
  },
  toJpeg: async (el: HTMLElement, options: object): Promise<string> => {
    const { toJpeg } = await import('html-to-image');
    return toJpeg(el, options);
  },
  jsPDF: async () => (await import('jspdf')).jsPDF,
};

/** What one piece shows right now (recomputed on every filter change). */
export interface PieceState {
  loading: boolean;
  error: string | null;
  empty: boolean;
  result: TableResult | null;
  // Cached chart inputs (a getter would hand the chart new arrays on every
  // change detection and redraw it each time).
  view: ChartView | null;
  records: Record<string, unknown>[];
  series: string[];
  valueKey: string;
  money: boolean;
  kpi: number;
  svg: ChartResult | null;
  svgLoading: boolean;
  stale: boolean;
}

function emptyState(): PieceState {
  return {
    loading: false,
    error: null,
    empty: false,
    result: null,
    view: null,
    records: [],
    series: [],
    valueKey: '',
    money: false,
    kpi: NaN,
    svg: null,
    svgLoading: false,
    stale: true,
  };
}

/**
 * "Mi tablero" (Sin código, paso 4): a free canvas (gridstack) where the
 * pieces pinned from the builder - chart, table, figure - and text notes
 * are placed, moved and resized. Each piece keeps the builder selection that
 * produced it and is recalculated whenever the filters or the "Es dinero"
 * marks change: its previous request is cancelled, it shows "cargando" on
 * its own, and an error stays inside that piece. Under 768 px the canvas
 * becomes one column in reading order with "Subir/Bajar". Keyboard: a
 * focused piece moves with the arrows and resizes with Shift+arrows.
 */
@Component({
  selector: 'app-dashboard-board',
  standalone: false,
  templateUrl: './dashboard-board.component.html',
  styleUrl: './dashboard-board.component.scss',
})
export class DashboardBoardComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() profile: BoardProfile | null = null;
  @Input() filters: ManualFilter[] = [];
  // Filters that leave no rows: nothing is requested.
  @Input() blockedReason: string | null = null;
  // Requests only run while the board is on screen (stale pieces catch up
  // when it shows again).
  @Input() visible = false;
  // Full screen / export: no editing controls.
  @Input() presenting = false;
  @Input() fileLabel: string | null = null;
  @Input() filterChips: string[] = [];
  // "Ver las filas": a bar, a table cell or a figure was clicked (never
  // while the board is being captured to PDF / image).
  @Output() detailRequested = new EventEmitter<DetailRequest>();

  @ViewChildren('gsItem') private gsItems?: QueryList<ElementRef<HTMLElement>>;

  pieces: BoardPiece[] = [];
  states = new Map<string, PieceState>();
  narrow = false;
  capturing = false;
  confirmRemove: string | null = null;
  // «Comentar» (13-7): the piece whose three fields are open.
  commentOpen: string | null = null;
  readonly commentFields = COMMENT_FIELDS;
  readonly maxCommentText = MAX_COMMENT_TEXT;
  readonly hasComment = hasComment;
  announcement = '';
  readonly maxPieces = MAX_BOARD_PIECES;
  // Date on the header: read when presenting or capturing starts.
  shownAt = new Date();
  // Row height of the canvas: CELL_HEIGHT, or the one that fills the screen
  // while presenting.
  cellHeight = CELL_HEIGHT;
  private destroyed = false;

  private grid: GridStack | null = null;
  private gridHost: HTMLElement | null = null;
  private subs = new Map<string, Subscription>();
  private svgSubs = new Map<string, Subscription>();
  private queue: BoardPiece[] = [];
  private inFlight = new Set<string>();
  private storeSub: Subscription;
  private moneySub: Subscription;
  private itemsSub?: Subscription;
  private pendingEdits = new Map<string, { title?: string; text?: string; comment?: PieceComment }>();
  private editTimer: ReturnType<typeof setTimeout> | null = null;
  private media: MediaQueryList | null = null;
  private onMedia = (e: MediaQueryListEvent) => this.ngZone.run(() => this.setNarrow(e.matches));

  constructor(
    private notebook: NotebookService,
    readonly store: BoardStoreService,
    private ngZone: NgZone,
    private cdr: ChangeDetectorRef,
    readonly host: ElementRef<HTMLElement>,
  ) {
    this.storeSub = this.store.pieces$.subscribe((pieces) => this.onPieces(pieces));
    // "Es dinero" changed in step 2: every piece formats with the new marks.
    this.moneySub = moneyColumnsChanged.subscribe(() => {
      this.store.persist();
      this.refreshAll();
    });
    if (typeof window !== 'undefined' && window.matchMedia) {
      this.media = window.matchMedia(NARROW_QUERY);
      this.narrow = this.media.matches;
      this.media.addEventListener?.('change', this.onMedia);
    }
  }

  @ViewChild('gridEl')
  set gridEl(ref: ElementRef<HTMLElement> | undefined) {
    const el = ref?.nativeElement ?? null;
    if (el === this.gridHost) {
      return;
    }
    this.destroyGrid();
    this.gridHost = el;
    if (el) {
      this.initGrid(el);
    }
  }

  ngAfterViewInit(): void {
    this.itemsSub = this.gsItems?.changes.subscribe(() => this.syncWidgets());
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['profile'] && !changes['profile'].firstChange) {
      this.cancelAll();
    }
    if (changes['presenting']) {
      this.confirmRemove = null;
      this.commentOpen = null;
      if (this.presenting) {
        this.shownAt = new Date();
      }
      this.grid?.setStatic(this.presenting);
      if (this.presenting) {
        // After the full screen (or the enlarged view) took its size.
        setTimeout(() => this.fitToScreen());
      } else {
        // Inside this change detection: the pieces redraw in this same pass.
        this.setCellHeight(CELL_HEIGHT, false);
      }
    }
    const dataChanged =
      (changes['filters'] && !changes['filters'].firstChange) ||
      (changes['blockedReason'] && !changes['blockedReason'].firstChange) ||
      (changes['profile'] && !changes['profile'].firstChange);
    if (dataChanged) {
      this.refreshAll();
    } else if (changes['visible'] && this.visible) {
      this.computeStale();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.resizeFrame !== null) {
      cancelAnimationFrame(this.resizeFrame);
    }
    this.flushEdits();
    this.cancelAll();
    this.storeSub.unsubscribe();
    this.moneySub.unsubscribe();
    this.itemsSub?.unsubscribe();
    this.media?.removeEventListener?.('change', this.onMedia);
    this.destroyGrid();
  }

  // --- pieces ------------------------------------------------------------

  get ordered(): BoardPiece[] {
    return readingOrder(this.pieces);
  }

  state(id: string): PieceState {
    let s = this.states.get(id);
    if (!s) {
      s = emptyState();
      this.states.set(id, s);
    }
    return s;
  }

  trackPiece = (_: number, p: BoardPiece) => p.id;

  private onPieces(pieces: BoardPiece[]): void {
    const removed = this.pieces.filter((p) => !pieces.some((n) => n.id === p.id));
    for (const p of removed) {
      this.removeWidget(p.id);
      this.cancel(p.id);
      this.states.delete(p.id);
    }
    const added = pieces.filter((p) => !this.states.has(p.id));
    this.pieces = pieces;
    for (const p of added) {
      this.state(p.id);
    }
    if (added.length) {
      this.computeStale();
    }
  }

  /** Every piece is recalculated (filters, "Es dinero" or file changed). */
  refreshAll(): void {
    for (const p of this.pieces) {
      this.cancel(p.id);
      this.states.set(p.id, emptyState());
    }
    this.computeStale();
  }

  private computeStale(): void {
    if (!this.visible) {
      return;
    }
    for (const p of this.pieces) {
      const s = this.state(p.id);
      if (s.stale) {
        this.compute(p);
      }
    }
  }

  private compute(piece: BoardPiece): void {
    const s = this.state(piece.id);
    s.stale = false;
    this.cancel(piece.id);
    if (piece.kind === 'note' || !piece.selection) {
      return;
    }
    const fresh = emptyState();
    fresh.stale = false;
    this.states.set(piece.id, fresh);
    if (this.store.sessionLost) {
      fresh.error = SESSION_LOST_MESSAGE;
      return;
    }
    if (!this.profile) {
      fresh.error = SESSION_LOST_MESSAGE;
      return;
    }
    if (this.blockedReason) {
      fresh.empty = true;
      return;
    }
    fresh.loading = true;
    // Queued: the server runs one notebook worker, so a board that asked for
    // every piece at once made them all wait in line until they timed out.
    this.queue.push(piece);
    this.pump();
  }

  // Starts queued pieces while fewer than MAX_IN_FLIGHT are running.
  private pump(): void {
    while (this.inFlight.size < MAX_IN_FLIGHT && this.queue.length) {
      const piece = this.queue.shift()!;
      const st = this.states.get(piece.id);
      if (!st?.loading || this.subs.has(piece.id) || !piece.selection) {
        continue;
      }
      this.inFlight.add(piece.id);
      const done = () => {
        if (this.inFlight.delete(piece.id) && !this.destroyed) {
          this.pump();
        }
      };
      this.subs.set(
        piece.id,
        this.request(piece.kind, piece.selection)
          .pipe(finalize(done))
          .subscribe({
            next: (res) => this.onResult(piece, res),
            error: (err: HttpErrorResponse) => {
              const s = this.state(piece.id);
              s.loading = false;
              s.error = pieceErrorMessage({
                message:
                  typeof err.error?.message === 'string' ? err.error.message : 'No se pudo calcular esta pieza. Revisa tu conexión.',
              });
            },
          }),
      );
    }
  }

  /** Pieces still calculating (queued or running), and pieces that failed. */
  get pendingCount(): number {
    return this.pieces.filter((p) => {
      const s = this.states.get(p.id);
      return !!s && (s.loading || s.svgLoading);
    }).length;
  }

  get failedCount(): number {
    return this.pieces.filter((p) => !!this.states.get(p.id)?.error).length;
  }

  private request(kind: string, s: PieceSelection): Observable<ApiResponse<TableResult>> {
    const variable = this.profile!.variable;
    if (kind === 'compare' && s.compare) {
      // «Comparar cortes»: both cuts with the board's filters.
      return this.notebook.compareCuts({ variable, filters: this.filters ?? [], compare: s.compare, dateColumns: s.dateColumns });
    }
    if (usesPivot(kind, s)) {
      const total = kind === 'kpi';
      return this.notebook.pivotTable({
        variable,
        rows: [s.rows],
        columnsBy: total ? null : s.columnsBy,
        valueColumn: s.valueColumn,
        agg: s.agg,
        filters: this.filters ?? [],
        showPercent: total ? false : s.showPercent,
        topN: total ? KPI_TOP : s.topN,
        ...(!total && s.restRow === false ? { restRow: false } : {}),
        dateColumns: s.dateColumns,
        ...(total || !s.values || s.values.length < 2 ? {} : { values: s.values }),
      });
    }
    // A group figure looks its group up among all the groups.
    const topN = kind === 'kpi' ? null : s.topN;
    return this.notebook.summaryTable(variable, [s.rows], s.valueColumn, false, this.filters ?? [], s.agg, {
      topN,
      showPercent: kind === 'kpi' ? true : s.showPercent,
      ...(kind !== 'kpi' && s.restRow === false ? { restRow: false } : {}),
    });
  }

  private onResult(piece: BoardPiece, res: ApiResponse<TableResult>): void {
    const st = this.state(piece.id);
    const s = piece.selection!;
    st.loading = false;
    const data = res.data ?? null;
    if (!data || data.error) {
      st.error = pieceErrorMessage(data?.error ?? { message: 'No se pudo calcular esta pieza.' });
      return;
    }
    st.result = data;
    st.money = valueIsMoney(s, data);
    if (piece.kind === 'kpi') {
      st.kpi = kpiValue(s, data);
      st.empty = Number.isNaN(st.kpi);
      return;
    }
    if (piece.kind === 'compare') {
      // Only the "Total general" row: neither cut has rows with these filters.
      st.empty = (data.result_records ?? []).length <= 1;
      return;
    }
    if (bodyRecords(piece.kind, s, data).length === 0) {
      st.empty = true;
      return;
    }
    if (piece.kind === 'chart') {
      st.view = canvasView(s);
      st.records = chartRecords(s, data);
      st.series = seriesKeys(s, data);
      st.valueKey = chartValueKey(s, data);
      if (isSvgChart(s.chart)) {
        this.loadSvg(piece);
      }
    }
  }

  private loadSvg(piece: BoardPiece): void {
    const s = piece.selection!;
    const st = this.state(piece.id);
    if (!s.valueColumn || !this.profile || (s.chart === 'dispersion' && !s.scatterX)) {
      st.error = 'Esta gráfica necesita una columna de valor: vuelve a armarla en «Armar análisis».';
      return;
    }
    const columns = s.chart === 'heatmap' ? [s.rows, s.columnsBy ?? ''] : s.chart === 'dispersion' ? [s.scatterX ?? '', s.valueColumn] : [];
    st.svgLoading = true;
    this.svgSubs.set(
      piece.id,
      this.notebook.generateChart(this.profile.variable, columns, s.valueColumn, s.chart, true, this.filters ?? []).subscribe({
        next: (res) => {
          st.svgLoading = false;
          const data = res.data ?? null;
          if (!data || data.error || (!data.chart_svg && data.needsConfirmation)) {
            st.error = pieceErrorMessage(data?.error ?? { message: res.message || 'No se pudo dibujar la gráfica de esta pieza.' });
            return;
          }
          st.svg = data;
        },
        error: () => {
          st.svgLoading = false;
          st.error = 'No se pudo dibujar la gráfica de esta pieza.';
        },
      }),
    );
  }

  private cancel(id: string): void {
    this.queue = this.queue.filter((p) => p.id !== id);
    const sub = this.subs.get(id);
    this.subs.delete(id);
    sub?.unsubscribe(); // its finalize frees the slot and starts the next one
    this.svgSubs.get(id)?.unsubscribe();
    this.svgSubs.delete(id);
  }

  private cancelAll(): void {
    for (const id of [...this.subs.keys(), ...this.svgSubs.keys()]) {
      this.cancel(id);
    }
  }

  retry(piece: BoardPiece): void {
    this.compute(piece);
  }

  chartHeight(p: BoardPiece): number {
    if (this.narrow) {
      return 280;
    }
    return Math.max(120, p.h * this.cellHeight + (p.h - 1) * CELL_MARGIN - PIECE_CHROME);
  }

  // --- "Ver las filas" --------------------------------------------------------

  /** What a piece's table / chart / figure was calculated with (null while it isn't ready). */
  detailContext(piece: BoardPiece): DetailContext | null {
    const s = piece.selection;
    const result = this.states.get(piece.id)?.result ?? null;
    // A comparison mixes two files: its cells never open rows.
    if (!s || !result || result.error || piece.kind === 'compare') {
      return null;
    }
    const pivot = usesPivot(piece.kind, s);
    return {
      rows: s.rows,
      columnsBy: piece.kind === 'kpi' ? null : s.columnsBy,
      valueColumn: s.valueColumn,
      agg: s.agg,
      values: s.values ?? null,
      dateColumns: s.dateColumns,
      pivot,
      totalLabel: result.totalLabel ?? 'Total general',
      rowLabels: bodyRecords(piece.kind, s, result).map((r) => String(r[s.rows] ?? '')),
      columnLabels: s.columnsBy ? seriesKeys(s, result) : [],
      outOfRanking: pivot ? [] : outOfRankingLabels(result.stdout),
    };
  }

  private emitDetail(piece: BoardPiece, build: (ctx: DetailContext) => DetailRequest): void {
    if (this.capturing) {
      return;
    }
    const ctx = this.detailContext(piece);
    if (ctx) {
      this.detailRequested.emit(build(ctx));
    }
  }

  onChartPick(piece: BoardPiece, pick: ChartPick): void {
    this.emitDetail(piece, (ctx) => chartRequest(ctx, pick));
  }

  onCellClick(piece: BoardPiece, cell: TableCellClick): void {
    this.emitDetail(piece, (ctx) => cellRequest(ctx, String(cell.row[ctx.rows] ?? ''), cell.column));
  }

  onKpiClick(piece: BoardPiece): void {
    this.emitDetail(piece, (ctx) => kpiRequest(ctx, piece.selection?.group ?? null));
  }

  // --- presenting ----------------------------------------------------------

  // One fit per frame, however many resize events arrive.
  private resizeFrame: number | null = null;

  @HostListener('window:resize')
  onResize(): void {
    if (!this.presenting || this.resizeFrame !== null) {
      return;
    }
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = null;
      this.fitToScreen();
    });
  }

  /**
   * "Presentar": the row height that makes the board's rows fill the
   * screen below the header, so pieces grow with the screen (the charts
   * redraw to their new height). Positions and sizes in cells don't change,
   * so leaving restores the board exactly.
   */
  fitToScreen(): void {
    if (this.destroyed || !this.presenting || typeof window === 'undefined') {
      return;
    }
    if (this.narrow || !this.gridHost) {
      // One column: pieces have their own fixed height, no stretched rows.
      this.setCellHeight(CELL_HEIGHT);
      return;
    }
    const rows = Math.max(0, ...this.pieces.map((p) => p.y + p.h));
    if (rows === 0) {
      return;
    }
    const top = this.gridHost.getBoundingClientRect().top;
    const available = window.innerHeight - Math.max(top, 0) - PRESENT_BOTTOM_GAP;
    const fitted = Math.floor(available / rows);
    this.setCellHeight(Math.min(PRESENT_MAX_CELL, Math.max(PRESENT_MIN_CELL, fitted)));
  }

  private setCellHeight(height: number, detect = true): void {
    if (height === this.cellHeight) {
      return;
    }
    this.cellHeight = height;
    this.grid?.cellHeight(height);
    if (detect) {
      this.cdr.detectChanges();
    }
  }

  // --- editing -----------------------------------------------------------

  addNote(): void {
    const piece = this.store.addNote();
    if (piece) {
      this.announce('Nota agregada al tablero.');
    }
  }

  /** «Resaltar» de una pieza tabla (13-3): se guarda con la pieza, sin recalcular. */
  setFormat(piece: BoardPiece, format: TableFormat | null): void {
    this.store.update(piece.id, { format });
  }

  setTitle(piece: BoardPiece, title: string): void {
    this.queueEdit(piece.id, { title });
  }

  setText(piece: BoardPiece, text: string): void {
    this.queueEdit(piece.id, { text });
  }

  // --- «Comentar» (13-7) ----------------------------------------------------

  toggleComment(piece: BoardPiece): void {
    if (piece.kind === 'note') {
      return;
    }
    this.flushEdits();
    const opening = this.commentOpen !== piece.id;
    this.commentOpen = opening ? piece.id : null;
    if (opening) {
      this.focusLater(`[data-piece-id="${piece.id}"] .piece-comment textarea`);
    }
  }

  commentText(piece: BoardPiece, key: keyof PieceComment): string {
    return this.pendingEdits.get(piece.id)?.comment?.[key] ?? piece.comment?.[key] ?? '';
  }

  /** Saved with the same delay as titles and notes. */
  setComment(piece: BoardPiece, key: keyof PieceComment, text: string): void {
    const current = this.pendingEdits.get(piece.id)?.comment ?? { ...piece.comment };
    this.queueEdit(piece.id, { comment: { ...current, [key]: cutCommentText(text) } });
  }

  /** «Comentarios» under the board (Presentar, PDF, Imagen): reading order, only the fields with text. */
  get commented(): { id: string; title: string; lines: { label: string; text: string }[] }[] {
    return readingOrder(this.pieces)
      .filter((p) => hasComment(p))
      .map((p) => {
        const comment = cleanComment(p.comment, true) ?? {};
        return {
          id: p.id,
          title: p.title,
          lines: COMMENT_FIELDS.filter((f) => !!comment[f.key]).map((f) => ({ label: f.label, text: comment[f.key]! })),
        };
      });
  }

  /** Leaving the title: an empty one goes back to the automatic name. */
  commitTitle(piece: BoardPiece, input: HTMLInputElement): void {
    if (!input.value.trim()) {
      input.value = this.fallbackTitle(piece);
      this.queueEdit(piece.id, { title: input.value });
    }
    this.flushEdits();
  }

  private fallbackTitle(piece: BoardPiece): string {
    return piece.defaultTitle || (piece.kind === 'note' ? 'Nota' : 'Sin título');
  }

  private queueEdit(id: string, patch: { title?: string; text?: string; comment?: PieceComment }): void {
    this.pendingEdits.set(id, { ...this.pendingEdits.get(id), ...patch });
    if (this.editTimer) {
      clearTimeout(this.editTimer);
    }
    this.editTimer = setTimeout(() => this.flushEdits(), EDIT_DEBOUNCE_MS);
  }

  /** Saves the titles/notes typed so far (one write for the whole burst). */
  flushEdits(): void {
    if (this.editTimer) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    for (const [id, patch] of this.pendingEdits) {
      const piece = this.pieces.find((p) => p.id === id);
      if (!piece) {
        continue;
      }
      const title = patch.title !== undefined && !patch.title.trim() ? this.fallbackTitle(piece) : patch.title;
      this.store.update(id, { ...patch, ...(title !== undefined ? { title } : {}) });
    }
    this.pendingEdits.clear();
  }

  askRemove(piece: BoardPiece): void {
    this.confirmRemove = piece.id;
    // The question takes the focus (its "Sí, quitar" button).
    this.focusLater(`[data-piece-id="${piece.id}"] .piece-confirm button`);
  }

  cancelRemove(): void {
    this.confirmRemove = null;
  }

  remove(piece: BoardPiece): void {
    this.confirmRemove = null;
    const order = readingOrder(this.pieces);
    const index = order.findIndex((p) => p.id === piece.id);
    const next = order[index + 1] ?? order[index - 1] ?? null;
    this.pendingEdits.delete(piece.id);
    this.store.remove(piece.id);
    this.announce(`Se quitó «${piece.title}» del tablero.`);
    // Focus goes to the next piece (or the board's heading).
    this.focusLater(next ? `[data-piece-id="${next.id}"]` : '.board-heading');
  }

  cancelRemoveAndFocus(piece: BoardPiece): void {
    this.confirmRemove = null;
    this.focusLater(`[data-piece-id="${piece.id}"]`);
  }

  private focusLater(selector: string): void {
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus());
  }

  moveInColumn(piece: BoardPiece, direction: -1 | 1): void {
    this.store.move(piece.id, direction);
    this.announce(direction < 0 ? `«${piece.title}» subió.` : `«${piece.title}» bajó.`);
  }

  /** Arrows move the focused piece one cell; Shift+arrows resize it. */
  onPieceKey(event: KeyboardEvent, piece: BoardPiece): void {
    if (event.target !== event.currentTarget || this.presenting) {
      return; // typing in the title or the note
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.askRemove(piece);
      return;
    }
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = delta[event.key];
    if (!d) {
      return;
    }
    event.preventDefault();
    if (this.narrow) {
      if (d[1] !== 0) {
        this.moveInColumn(piece, d[1] as -1 | 1);
      }
      return;
    }
    const min = MIN_SIZES[piece.kind];
    let { x, y, w, h } = piece;
    if (event.shiftKey) {
      w = Math.min(BOARD_COLUMNS - x, Math.max(min.w, w + d[0]));
      h = Math.max(min.h, h + d[1]);
    } else {
      x = Math.min(BOARD_COLUMNS - w, Math.max(0, x + d[0]));
      y = Math.max(0, y + d[1]);
    }
    const el = this.itemEl(piece.id);
    if (this.grid && el) {
      this.grid.update(el, { x, y, w, h });
      this.syncLayout();
    } else {
      this.store.setLayout([{ id: piece.id, x, y, w, h }]);
    }
    const now = this.pieces.find((p) => p.id === piece.id) ?? piece;
    this.announce(
      event.shiftKey
        ? `Tamaño: ${now.w} de ancho por ${now.h} de alto.`
        : `Posición: columna ${now.x + 1}, fila ${now.y + 1}.`,
    );
    // Keep the focus on the piece that moved.
    setTimeout(() => this.itemEl(piece.id)?.querySelector<HTMLElement>('.piece')?.focus());
  }

  private announce(text: string): void {
    this.announcement = text;
  }

  // --- canvas (gridstack) --------------------------------------------------

  private initGrid(el: HTMLElement): void {
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.grid = GridStack.init(
      {
        column: BOARD_COLUMNS,
        cellHeight: this.cellHeight,
        margin: CELL_MARGIN,
        mode: 'float',
        animate: !reduce,
        staticGrid: this.presenting,
        handle: '.piece-head',
        draggable: { handle: '.piece-head', cancel: 'input,textarea,button,select,option' },
        resizable: { handles: 'se,e,s' },
      },
      el,
    );
    this.grid?.on('change', () => this.ngZone.run(() => this.syncLayout()));
  }

  private destroyGrid(): void {
    this.grid?.destroy(false);
    this.grid = null;
  }

  /** Pieces Angular just rendered become canvas widgets. */
  private syncWidgets(): void {
    if (!this.grid || !this.gsItems) {
      return;
    }
    for (const ref of this.gsItems) {
      const el = ref.nativeElement as GridItemHTMLElement;
      if (!el.gridstackNode) {
        this.grid.makeWidget(el);
      }
    }
    this.syncLayout();
  }

  private syncLayout(): void {
    const nodes: GridStackNode[] = this.grid?.engine.nodes ?? [];
    this.store.setLayout(
      nodes
        .filter((n) => typeof n.id === 'string')
        .map((n) => ({ id: String(n.id), x: n.x ?? 0, y: n.y ?? 0, w: n.w ?? 1, h: n.h ?? 1 })),
    );
  }

  private removeWidget(id: string): void {
    const el = this.itemEl(id);
    if (this.grid && el && (el as GridItemHTMLElement).gridstackNode) {
      this.grid.removeWidget(el, false, false);
    }
  }

  private itemEl(id: string): HTMLElement | null {
    return this.gsItems?.find((r) => r.nativeElement.getAttribute('gs-id') === id)?.nativeElement ?? null;
  }

  private setNarrow(narrow: boolean): void {
    this.narrow = narrow;
  }

  // --- export --------------------------------------------------------------

  /**
   * The board as an image, as it is on screen without the editing controls,
   * with its title and active filters (for "Descargar PDF" / "Imagen"). The
   * PDF asks for a JPEG at a lower pixel ratio: a 2x PNG of three pieces
   * made a 7.7 MB file.
   */
  async snapshot(format: 'png' | 'jpeg' = 'png'): Promise<{ dataUrl: string; width: number; height: number }> {
    this.flushEdits();
    this.shownAt = new Date();
    this.capturing = true;
    this.confirmRemove = null;
    this.commentOpen = null;
    this.cdr.detectChanges();
    // Two frames: the capture layout, then the charts resized to it.
    await nextFrame();
    await nextFrame();
    let undoTables = () => {};
    try {
      undoTables = fitTablesForCapture(this.host.nativeElement);
      const el = this.host.nativeElement.querySelector<HTMLElement>('.board-sheet') ?? this.host.nativeElement;
      const background =
        getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() || '#ffffff';
      const options = {
        pixelRatio: format === 'jpeg' ? 1.5 : 2,
        backgroundColor: background,
        filter: (node: Node) =>
          !(
            node instanceof HTMLElement &&
            (node.classList.contains('no-capture') || node.classList.contains('ui-resizable-handle'))
          ),
      };
      const dataUrl =
        format === 'jpeg'
          ? await boardFileLibs.toJpeg(el, { ...options, quality: 0.85 })
          : await boardFileLibs.toPng(el, options);
      return { dataUrl, width: el.scrollWidth, height: el.scrollHeight };
    } finally {
      undoTables();
      this.capturing = false;
      this.cdr.detectChanges();
    }
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

// The cross table's totals row (never left out of a capture).
const TOTAL_ROW_LABEL = 'Total general';
// Room kept at the bottom of a piece for the "+ N filas más" line.
const MORE_ROWS_LINE = 20;

/**
 * Board capture (PDF / image): every table piece shows ALL its columns -
 * scaled down to the piece's width when wider - and the rows that don't
 * fit its height are left out with a "+ N filas más (ver Excel)" line.
 * Returns the function that puts every table back as it was.
 */
export function fitTablesForCapture(root: HTMLElement): () => void {
  const undo: (() => void)[] = [];
  root.querySelectorAll<HTMLElement>('.piece-body').forEach((body) => {
    const table = body.querySelector<HTMLElement>('.piece-table table');
    if (!table) {
      return;
    }
    const style = getComputedStyle(body);
    // The room is the inner width of the box right around the table: the
    // table's wrapper has padding of its own (real capture: 13,6 px a side).
    const innerWidth = (el: HTMLElement) => {
      const s = getComputedStyle(el);
      return el.clientWidth - parseFloat(s.paddingLeft || '0') - parseFloat(s.paddingRight || '0');
    };
    const parent = table.parentElement;
    const room = Math.min(innerWidth(body), parent && parent !== body ? innerWidth(parent) : Infinity);
    const width = table.scrollWidth;
    const previousZoom = table.style.zoom;
    if (room > 0 && width > room) {
      table.style.zoom = String(Math.max(0.4, room / width));
    }
    undo.push(() => (table.style.zoom = previousZoom));

    const bottom = body.getBoundingClientRect().bottom - parseFloat(style.paddingBottom || '0');
    // The "Total general" row always stays; only body rows are left out.
    const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr'));
    const isTotal = (row: HTMLTableRowElement) => row.cells[0]?.textContent?.trim() === TOTAL_ROW_LABEL;
    const totalRows = rows.filter(isTotal);
    const totalHeight = totalRows.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0);
    const hidden = rows.filter(
      (row) => !isTotal(row) && row.getBoundingClientRect().bottom > bottom - MORE_ROWS_LINE - totalHeight,
    );
    if (!hidden.length) {
      return;
    }
    hidden.forEach((row) => (row.style.display = 'none'));
    const note = document.createElement('p');
    note.className = 'capture-more';
    // Inline: the line is added outside Angular, so the component's styles don't reach it.
    note.style.cssText = 'margin:4px 0 0;font-size:12px;color:var(--ink-muted);';
    note.textContent = `+ ${hidden.length} ${hidden.length === 1 ? 'fila más' : 'filas más'} (ver Excel)`;
    body.appendChild(note);
    undo.push(() => {
      hidden.forEach((row) => (row.style.display = ''));
      note.remove();
    });
  });
  return () => undo.forEach((fn) => fn());
}
