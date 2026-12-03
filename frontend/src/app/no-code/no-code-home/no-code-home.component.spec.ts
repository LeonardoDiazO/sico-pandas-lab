import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

import { DatasetService } from '../../core/dataset.service';
import { SessionService } from '../../core/session.service';
import { BoardStoreService } from '../../shared/dashboard-board/board-store.service';
import { boardFileLibs } from '../../shared/dashboard-board/dashboard-board.component';
import { ToastService } from '../../core/toast.service';
import { ComputedColumnDef, ExcelProfileColumn, LoadResult } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { getMoneyColumns, setComputedMoney, setMoneyColumns } from '../../shared/money-format';
import {
  blankShare,
  FILTERS_STORAGE_KEY,
  NoCodeHomeComponent,
  profileWithRoles,
  ROLES_STORAGE_KEY,
} from './no-code-home.component';

const EXCEL: LoadResult = {
  variable: 'df',
  rows: 3,
  columns: ['a'],
  profile: { verdict: 'usable', headerRowIndex: 0, columns: [{ name: 'a', type: 'categorica' }], detail: '' },
};

const toast = () => new ToastService({ run: (f: () => void) => f() } as never);
const board = () => new BoardStoreService(new SessionService());
const clearBoard = () => {
  try {
    localStorage.removeItem('sico-pandas-lab-board');
    localStorage.removeItem('sico-pandas-lab-board-filters');
  } catch {
    // storage blocked
  }
};

// Step-by-step flow + following the shared session data (DatasetService).
describe('NoCodeHomeComponent', () => {
  beforeEach(clearBoard);
  let dataset: DatasetService;

  function make(preloaded?: (d: DatasetService) => void) {
    dataset = new DatasetService();
    preloaded?.(dataset);
    const notebook = {
      autoAnalysis: () => of({ success: true, status: 200, message: 'ok', data: { bloques: [{}], resumen: {} } }),
    } as unknown as NotebookService;
    return new NoCodeHomeComponent(notebook, toast(), dataset, board());
  }

  it('starts on step 1 and only opens step 2 once a file is loaded', () => {
    const c = make();
    expect(c.activeStep).toBe(1);
    expect(c.canGoTo(2)).toBeFalse();
    expect(c.nextBlockedReason).toContain('Sube un archivo');

    dataset.registerLoad(EXCEL, 'sin-codigo');
    expect(c.canGoTo(2)).toBeTrue();
    expect(c.canGoTo(3)).toBeFalse();
    c.goTo(2);
    expect(c.activeStep).toBe(2);
  });

  it('generating the dashboard jumps to step 3, and Anterior goes back', () => {
    const c = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.goTo(2);
    c.onClassificationConfirmed([{ name: 'a', role: 'dimension' }]);
    expect(c.activeStep).toBe(3);
    c.goTo(c.prevStep!);
    expect(c.activeStep).toBe(2);
    expect(c.direction).toBe('back');
  });

  it('"Armar mi propio análisis" in step 1 goes straight to the builder', () => {
    const c = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.openBuilder();
    expect(c.activeStep).toBe(4);
  });

  it('picks up an Excel loaded in another screen before this one opened, without a warning', () => {
    const c = make((d) => d.registerLoad(EXCEL, 'notebook'));
    expect(c.canGoTo(2)).toBeTrue();
    expect(c.dataChangedNote).toBeNull();
  });

  it('a new file from another screen resets the dashboard and says why', () => {
    const c = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onClassificationConfirmed([{ name: 'a', role: 'dimension' }]);
    expect(c.bloques.length).toBe(1);

    dataset.registerLoad({ ...EXCEL, rows: 9 }, 'notebook');
    expect(c.bloques.length).toBe(0);
    expect(c.activeStep).toBe(1);
    expect(c.dataChangedNote).toContain('el Notebook');
  });

  it('a session restart from another screen clears everything', () => {
    const c = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    dataset.reset('notebook');
    expect(c.canGoTo(2)).toBeFalse();
    expect(c.dataChangedNote).toContain('reinició');
  });

  it('loading a sico table (its own df_<tabla>) does not touch the Excel analysis', () => {
    const c = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onClassificationConfirmed([{ name: 'a', role: 'dimension' }]);
    dataset.registerLoad({ variable: 'df_item', rows: 5, columns: ['x'] }, 'notebook');
    expect(c.bloques.length).toBe(1);
    expect(c.dataChangedNote).toBeNull();
  });
});

describe('NoCodeHomeComponent "Descargar Excel"', () => {
  beforeEach(clearBoard);
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    setMoneyColumns(null);
  });

  it('sends the filters, the analysis armed in the builder and the money marks', () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, board());
    dataset.registerLoad(EXCEL, 'sin-codigo');
    setMoneyColumns(['Total']);
    c.onManualFilters([{ column: 'a', values: ['x'], exclude: true }]);
    (c as unknown as { builder: unknown }).builder = {
      exportSelection: {
        groupColumns: ['a'],
        columnsBy: 'Zona',
        valueColumn: 'Total',
        agg: 'mean',
        showPercent: false,
        topN: 10,
        dateColumns: ['Fecha'],
      },
    };
    const save = spyOn(c as unknown as { saveBlob: () => void }, 'saveBlob');

    c.downloadExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    expect(req.request.responseType).toBe('blob');
    expect(req.request.body).toEqual({
      variable: 'df',
      filters: [{ column: 'a', values: ['x'], exclude: true }],
      groupColumns: ['a'],
      valueColumn: 'Total',
      agg: 'mean',
      columnsBy: 'Zona',
      showPercent: false,
      topN: 10,
      dateColumns: ['Fecha'],
      moneyColumns: ['Total'],
    });
    req.flush(new Blob(['xlsx']));
    expect(save).toHaveBeenCalled();
  });

  it('sends the «Resaltar» of the table armed in the builder (13-3)', () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, board());
    dataset.registerLoad(EXCEL, 'sin-codigo');
    const format = { kind: 'traffic' as const, low: 1, high: 10, highIsRed: true };
    (c as unknown as { builder: unknown }).builder = {
      exportSelection: { groupColumns: ['a'], columnsBy: null, valueColumn: 'Total', agg: 'sum', format },
    };
    spyOn(c as unknown as { saveBlob: () => void }, 'saveBlob');

    c.downloadExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    expect(req.request.body.format).toEqual(format);
    req.flush(new Blob(['xlsx']));
  });

  it('a server error is shown next to the button, which then offers to retry', async () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, board());
    dataset.registerLoad(EXCEL, 'sin-codigo');
    (c as unknown as { builder: unknown }).builder = { loading: false, exportSelection: { groupColumns: ['a'] } };
    spyOn(c as unknown as { saveBlob: () => void }, 'saveBlob');
    c.downloadExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    req.flush(new Blob([JSON.stringify({ message: 'La sesión se reinició.' })]), {
      status: 409,
      statusText: 'Conflict',
    });
    for (let i = 0; i < 50 && !c.exportError; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(c.exporting).toBeFalse();
    expect(c.exportError).toBe('La sesión se reinició.');
    c.downloadExcel();
    expect(c.exportError).toBeNull();
    http.expectOne((r) => r.url.endsWith('/export-excel')).flush(new Blob(['xlsx']));
  });

  it('is disabled, saying why, before an analysis is armed and while it is recalculated', () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, board());
    dataset.registerLoad(EXCEL, 'sin-codigo');
    expect(c.exportBlockedReason).toContain('Arma un análisis');
    (c as unknown as { builder: unknown }).builder = { loading: true, exportSelection: null };
    expect(c.exportBlockedReason).toContain('Espera');
    c.downloadExcel();
    http.expectNone((r) => r.url.endsWith('/export-excel'));
  });

  it('a late error of an older download does not come back after a newer one', async () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, board());
    dataset.registerLoad(EXCEL, 'sin-codigo');
    (c as unknown as { builder: unknown }).builder = { loading: false, exportSelection: { groupColumns: ['a'] } };
    spyOn(c as unknown as { saveBlob: () => void }, 'saveBlob');
    c.downloadExcel();
    http
      .expectOne((r) => r.url.endsWith('/export-excel'))
      .flush(new Blob([JSON.stringify({ message: 'viejo' })]), { status: 500, statusText: 'x' });
    c.downloadExcel(); // retry starts before the old message was read
    http.expectOne((r) => r.url.endsWith('/export-excel')).flush(new Blob(['xlsx']));
    await new Promise((r) => setTimeout(r, 100)); // the old message has been read by now
    expect(c.exportError).toBeNull();
  });

  it('with no rows left it does not ask the backend', () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, board());
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onFilteredRows({ rows: 0, total: 3 });
    expect(c.manualBlockedReason).toBeTruthy();
    c.downloadExcel();
    http.expectNone((r) => r.url.endsWith('/export-excel'));
  });
});

describe('NoCodeHomeComponent "Mi tablero"', () => {
  let http: HttpTestingController;
  const SELECTION = {
    rows: 'a',
    columnsBy: null,
    valueColumn: null,
    agg: 'count' as const,
    showPercent: true,
    topN: 20,
    dateColumns: [],
    chart: 'pareto' as const,
    scatterX: null,
  };

  beforeEach(() => {
    clearBoard();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    setMoneyColumns(null);
    clearBoard();
  });

  function make(store = board(), dataset = new DatasetService()) {
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, store);
    return { c, dataset, store };
  }

  it('pinning adds a piece and counts it; at 12 pieces the builder is told why it cannot pin', () => {
    const { c, dataset, store } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'chart', title: 'Cantidad de filas por a', selection: SELECTION });
    expect(store.count).toBe(1);
    expect(c.pinBlockedReason).toBeNull();
    for (let i = 0; i < 11; i++) {
      c.onPin({ kind: 'kpi', title: `Cifra ${i}`, selection: { ...SELECTION, group: null } });
    }
    expect(store.count).toBe(12);
    expect(c.pinBlockedReason).toContain('12 piezas');
    c.onPin({ kind: 'table', title: 'Una más', selection: SELECTION });
    expect(store.count).toBe(12);
  });

  it('«Comparar cortes» is the third tab (arrows move to it) and names corte 1 after the main file', () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo', 'cartera octubre.xlsx');
    expect(c.step4Tabs).toEqual(['build', 'board', 'compare']);
    expect(c.mainFileLabel).toBe('cartera octubre');
    c.setStep4Tab('board');
    c.onStep4TabKey(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(c.step4Tab).toBe('compare');
    c.onStep4TabKey(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(c.step4Tab).toBe('build');
    c.onPin({ kind: 'compare', title: 'Cortes', selection: { ...SELECTION, compare: {
      mode: 'file', dimension: 'a', valueColumn: null, agg: 'count', labels: ['x', 'y'], swap: false, dateColumn: null, periods: null,
    } } });
    dataset.registerLoad({ ...EXCEL, rows: 9 }, 'sin-codigo', null);
    expect(c.mainFileLabel).toBeNull();
  });

  it('a new file starts an empty board', () => {
    const { c, dataset, store } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    dataset.registerLoad({ ...EXCEL, rows: 9 }, 'sin-codigo');
    expect(store.count).toBe(0);
    expect(c.step4Tab).toBe('build');
  });

  it('after a reload the saved board comes back on step 4 with its pieces, titles and notes', () => {
    const first = make();
    first.dataset.registerLoad(EXCEL, 'sin-codigo');
    first.c.onPin({ kind: 'table', title: 'Mi tabla', selection: SELECTION });
    first.store.addNote();
    const note = first.store.pieces[1];
    first.store.update(note.id, { text: 'Hola' });
    first.store.setLayout([{ id: note.id, x: 6, y: 3, w: 4, h: 2 }]);

    // Reload: a new store and a new (empty) dataset service.
    const { c, store } = make(board(), new DatasetService());
    expect(c.activeStep).toBe(4);
    expect(c.step4Tab).toBe('board');
    expect(c.excelProfile?.variable).toBe('df');
    expect(store.pieces.map((p) => p.title)).toEqual(['Mi tabla', 'Nota']);
    expect(store.pieces[1]).toEqual(jasmine.objectContaining({ x: 6, y: 3, text: 'Hola' }));
  });

  it('after a reload the filters of step 4 come back for the same file; another file forgets them', () => {
    const first = make();
    first.dataset.registerLoad(EXCEL, 'sin-codigo');
    first.c.onPin({ kind: 'table', title: 'Mi tabla', selection: SELECTION });
    first.c.onManualFilters([{ column: 'a', values: ['x'] }]);
    expect(localStorage.getItem(FILTERS_STORAGE_KEY)).toContain('"a"');

    const { c, dataset } = make(board(), new DatasetService());
    expect(c.filtersToRestore).toEqual([{ column: 'a', values: ['x'] }]);

    dataset.registerLoad({ ...EXCEL, rows: 9 }, 'sin-codigo');
    expect(c.filtersToRestore).toEqual([]);
    expect(localStorage.getItem(FILTERS_STORAGE_KEY)).toBeNull();
  });

  it('damaged saved filters are ignored', () => {
    const first = make();
    first.dataset.registerLoad(EXCEL, 'sin-codigo');
    first.c.onPin({ kind: 'table', title: 'Mi tabla', selection: SELECTION });
    localStorage.setItem(FILTERS_STORAGE_KEY, '{"fileKey": 3, "filters": "x"}');
    expect(make(board(), new DatasetService()).c.filtersToRestore).toEqual([]);
    localStorage.setItem(FILTERS_STORAGE_KEY, 'no es json');
    expect(make(board(), new DatasetService()).c.filtersToRestore).toEqual([]);
  });

  it('the board header counts the filtered rows ("386 de 519 filas")', () => {
    const { c, dataset } = make();
    dataset.registerLoad({ ...EXCEL, rows: 519 }, 'sin-codigo');
    expect(c.boardFileLabel).toBe('519 filas · 1 columnas');
    c.onManualFilters([{ column: 'a', values: ['x'] }]);
    c.onFilteredRows({ rows: 386, total: 519 });
    expect(c.boardFileLabel).toBe('386 de 519 filas · 1 columnas');
  });

  it('a session restart clears the board', () => {
    const { c, dataset, store } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    dataset.reset('notebook');
    expect(store.count).toBe(0);
    expect(store.saved()).toBeNull();
  });

  it('"Descargar Excel" of the board sends every piece in reading order', () => {
    const { c, dataset, store } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'chart', title: 'Arriba', selection: SELECTION });
    c.onPin({ kind: 'kpi', title: 'Total', selection: { ...SELECTION, group: null } });
    store.setLayout([
      { id: store.pieces[0].id, x: 0, y: 5, w: 6, h: 5 },
      { id: store.pieces[1].id, x: 0, y: 0, w: 3, h: 2 },
    ]);
    spyOn(c as unknown as { saveBlob: () => void }, 'saveBlob');
    c.onManualFilters([{ column: 'a', values: ['x'] }]);
    c.downloadBoardExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    expect(req.request.body.pieces.map((p: { title: string }) => p.title)).toEqual(['Total', 'Arriba']);
    expect(req.request.body.pieces[0]).toEqual(
      jasmine.objectContaining({ kind: 'kpi', groupColumns: ['a'], group: null, agg: 'count' }),
    );
    expect(req.request.body.filters).toEqual([{ column: 'a', values: ['x'] }]);
    req.flush(new Blob(['xlsx']));
    expect(c.boardExporting).toBeNull();
  });

  it('"Descargar Excel" of the board shows the error to retry', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    c.downloadBoardExcel();
    http
      .expectOne((r) => r.url.endsWith('/export-excel'))
      .flush(new Blob([JSON.stringify({ message: 'La sesión se reinició, vuelve a subir el archivo.' })]), {
        status: 409,
        statusText: 'x',
      });
    await new Promise((r) => setTimeout(r, 50));
    expect(c.boardExportError).toContain('vuelve a subir');
  });

  it('"Presentar" falls back to an enlarged view when full screen is not available, and Esc leaves it', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    const stage = document.createElement('div');
    (stage as unknown as { requestFullscreen: unknown }).requestFullscreen = () => Promise.reject(new Error('no'));
    (c as unknown as { boardStage: unknown }).boardStage = { nativeElement: stage };
    await c.present();
    expect(c.presenting).toBeTrue();
    expect(c.expanded).toBeTrue();
    c.onEscape();
    expect(c.presenting).toBeFalse();
    expect(c.expanded).toBeFalse();
    expect(c.step4Tab).toBe('build'); // nothing else changed
  });

  it('PDF / imagen wait while pieces are calculating or failed (Excel does not)', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    const snapshot = jasmine.createSpy('snapshot');
    const board = { snapshot, pendingCount: 3, failedCount: 0 };
    (c as unknown as { board: unknown }).board = board;
    expect(c.boardCaptureBlockedReason).toBe('Espera: 3 piezas se están calculando.');
    expect(c.boardExportBlockedReason).toBeNull();
    await c.downloadBoardFile('pdf');
    expect(snapshot).not.toHaveBeenCalled();
    board.pendingCount = 0;
    board.failedCount = 1;
    expect(c.boardCaptureBlockedReason).toContain('1 pieza no se pudo calcular');
  });

  it('PDF / imagen: an error while drawing says so', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    (c as unknown as { board: unknown }).board = { snapshot: () => Promise.reject(new Error('x')) };
    await c.downloadBoardFile('pdf');
    expect(c.boardExportError).toContain('PDF');
    expect(c.boardExporting).toBeNull();
  });

  it('PDF: draws the board and saves it with jsPDF, at the board size', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    let format: unknown;
    (c as unknown as { board: unknown }).board = {
      snapshot: (f: unknown) => {
        format = f;
        return Promise.resolve({ dataUrl: 'data:image/jpeg;base64,xx', width: 800, height: 600 });
      },
    };
    const calls: { options?: unknown; image?: unknown[]; saved?: string } = {};
    class FakePdf {
      constructor(options: unknown) {
        calls.options = options;
      }
      addImage(...args: unknown[]) {
        calls.image = args;
      }
      save(name: string) {
        calls.saved = name;
      }
    }
    const original = boardFileLibs.jsPDF;
    boardFileLibs.jsPDF = (() => Promise.resolve(FakePdf)) as unknown as typeof boardFileLibs.jsPDF;
    try {
      await c.downloadBoardFile('pdf');
    } finally {
      boardFileLibs.jsPDF = original;
    }
    expect(calls.options).toEqual(jasmine.objectContaining({ orientation: 'landscape', format: [800, 600] }));
    // A JPEG, not a PNG: the PDF of three pieces weighed 7.7 MB.
    expect(format).toBe('jpeg');
    expect(calls.image).toEqual(['data:image/jpeg;base64,xx', 'JPEG', 0, 0, 800, 600, undefined, 'FAST']);
    expect(calls.saved).toMatch(/^tablero-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(c.boardExportError).toBeNull();
  });

  it('reopening the screen with the same file loaded keeps its board', () => {
    const dataset = new DatasetService();
    const first = make(board(), dataset);
    dataset.registerLoad(EXCEL, 'sin-codigo');
    first.c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    const again = make(board(), dataset);
    expect(again.store.count).toBe(1);
  });

  it('a board saved in another server session: pieces ask for the file again, nothing is requested or downloaded', () => {
    const first = make();
    first.dataset.registerLoad(EXCEL, 'sin-codigo');
    first.c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    const session = new SessionService();
    spyOnProperty(session, 'token', 'get').and.returnValue('otra-sesion');
    const { c, store } = make(new BoardStoreService(session), new DatasetService());
    expect(store.sessionLost).toBeTrue();
    expect(c.boardExportBlockedReason).toContain('vuelve a subir');
    c.downloadBoardExcel();
    c.downloadBoardFile('pdf');
    http.expectNone(() => true);
    expect(c.boardExporting).toBeNull();
  });

  it('"Presentar" uses the real full screen; leaving it (Esc) brings the board back', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    const stage = document.createElement('div');
    const request = jasmine.createSpy('requestFullscreen').and.returnValue(Promise.resolve());
    (stage as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
    (c as unknown as { boardStage: unknown }).boardStage = { nativeElement: stage };
    await c.present();
    expect(request).toHaveBeenCalled();
    expect(c.presenting).toBeTrue();
    expect(c.expanded).toBeFalse();
    c.onFullscreenChange(); // the browser left full screen (no fullscreenElement)
    expect(c.presenting).toBeFalse();
  });

  it("\"Ver las filas\": one dialog; step 4 adds the groups to the panel's filters, step 3 to the dashboard's", () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    const open = jasmine.createSpy('open');
    (c as unknown as { detailDialog: unknown }).detailDialog = { open, isOpen: false, justUsed: () => false };
    c.manualFilters = [{ column: 'a', values: ['x'] }];
    c.resumen = { filtros: [{ column: 'a', values: ['y'] }] } as never;
    const req = { title: 'a = z', groups: [{ column: 'a', group: 'z' }], valueColumn: 'Saldo' };
    c.openDetail('step4', req);
    c.openDetail('step3', req);
    expect(open.calls.argsFor(0)[0]).toEqual({
      title: 'a = z',
      filters: [{ column: 'a', values: ['x'] }, { column: 'a', group: 'z' }],
      valueColumn: 'Saldo',
    });
    expect(open.calls.argsFor(1)[0].filters).toEqual([{ column: 'a', values: ['y'] }, { column: 'a', group: 'z' }]);
  });

  it('presenting, the Esc that closes the rows dialog does not end the presentation', async () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    const stage = document.createElement('div');
    (stage as unknown as { requestFullscreen: unknown }).requestFullscreen = () => Promise.resolve();
    (c as unknown as { boardStage: unknown }).boardStage = { nativeElement: stage };
    const close = jasmine.createSpy('close');
    (c as unknown as { detailDialog: unknown }).detailDialog = { isOpen: true, justUsed: () => true, close };
    await c.present();
    c.onEscape();
    expect(c.presenting).toBeTrue();
    // Real full screen: the browser leaves it on that Esc - the dialog closes
    // and the presentation goes on, enlarged.
    c.onFullscreenChange();
    expect(close).toHaveBeenCalled();
    expect(c.presenting).toBeTrue();
    expect(c.expanded).toBeTrue();
  });

  it('a new file cancels a board download in flight and its late error', () => {
    const { c, dataset } = make();
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onPin({ kind: 'table', title: 'T', selection: SELECTION });
    c.downloadBoardExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    dataset.registerLoad({ ...EXCEL, rows: 9 }, 'sin-codigo');
    expect(req.cancelled).toBeTrue();
    expect(c.boardExporting).toBeNull();
    expect(c.boardExportError).toBeNull();
  });

  it('the tabs follow the arrow keys', () => {
    const { c } = make();
    const key = (k: string) => c.onStep4TabKey(new KeyboardEvent('keydown', { key: k }));
    key('ArrowRight');
    expect(c.step4Tab).toBe('board');
    key('ArrowRight');
    expect(c.step4Tab).toBe('compare');
    key('ArrowRight');
    expect(c.step4Tab).toBe('build');
    key('End');
    expect(c.step4Tab).toBe('compare');
    key('Home');
    expect(c.step4Tab).toBe('build');
  });
});

describe('NoCodeHomeComponent roles of step 2 in step 4', () => {
  beforeEach(clearBoard);

  const CARTERA: LoadResult = {
    variable: 'df',
    rows: 519,
    columns: ['Documento', 'Saldo', 'Vendedor', 'Fecha', 'Nit', 'Nota', 'Corte'],
    profile: {
      verdict: 'usable',
      headerRowIndex: 0,
      columns: [
        { name: 'Documento', type: 'categorica', sampleValues: ['4349', '4390'] },
        { name: 'Saldo', type: 'numerica', sampleValues: ['353.0', '145635.0'] },
        { name: 'Vendedor', type: 'categorica', sampleValues: ['VEGA', 'ROJAS'] },
        { name: 'Fecha', type: 'fecha', sampleValues: ['2026-05-11 00:00:00'] },
        { name: 'Nit', type: 'numerica', sampleValues: ['1065615309'] },
        { name: 'Nota', type: 'categorica', sampleValues: ['ok'] },
        { name: 'Corte', type: 'categorica', sampleValues: ['2026-05-11 00:00:00', '20260611'] },
      ],
      detail: '',
    },
  };

  afterEach(() => {
    try {
      localStorage.removeItem(ROLES_STORAGE_KEY);
    } catch {
      // storage blocked
    }
    clearBoard();
  });

  function make(store = board(), dataset: DatasetService | null = new DatasetService()) {
    const notebook = {
      autoAnalysis: () => of({ success: true, status: 200, message: 'ok', data: { bloques: [{}], resumen: {} } }),
    } as unknown as NotebookService;
    const c = new NoCodeHomeComponent(notebook, toast(), dataset ?? new DatasetService(), store);
    if (dataset) {
      dataset.registerLoad(CARTERA, 'sin-codigo');
    }
    return c;
  }

  const typeOf = (c: NoCodeHomeComponent, name: string) => c.effectiveProfile!.columns.find((col) => col.name === name)!.type;

  it('before step 2 is confirmed, step 4 uses the profile as it is', () => {
    const c = make();
    expect(c.effectiveProfile).toBe(c.excelProfile);
  });

  it('a confirmed role decides the type: Documento as métrica is a number, Saldo as dimensión a category', () => {
    const c = make();
    c.onClassificationConfirmed([
      { name: 'Documento', role: 'metrica' },
      { name: 'Saldo', role: 'dimension' },
      { name: 'Vendedor', role: 'dimension' },
      { name: 'Fecha', role: 'fecha' },
      { name: 'Nit', role: 'identificador' },
      { name: 'Nota', role: 'descartar' },
    ]);
    expect(typeOf(c, 'Documento')).toBe('numerica');
    expect(typeOf(c, 'Saldo')).toBe('categorica');
    // An identificador filters and groups, but is never a "Valor".
    expect(typeOf(c, 'Nit')).toBe('categorica');
    expect(typeOf(c, 'Nota')).toBe('descartable');
    // The profile itself is untouched.
    expect(c.excelProfile!.columns.find((col) => col.name === 'Saldo')!.type).toBe('numerica');
  });

  it('confirming the same types again keeps the same profile (no reset of step 4)', () => {
    const c = make();
    const roles = [{ name: 'Documento', role: 'metrica' as const }];
    c.onClassificationConfirmed(roles);
    const first = c.effectiveProfile;
    c.onClassificationConfirmed([...roles]);
    expect(c.effectiveProfile).toBe(first);
  });

  it('the confirmed roles go to Comparar cortes (13-5: it explains by the «agrupación» ones)', () => {
    const c = make();
    expect(c.stepRoles).toBeNull();
    const roles = [
      { name: 'Vendedor', role: 'dimension' as const },
      { name: 'Nit', role: 'identificador' as const },
    ];
    c.onClassificationConfirmed(roles);
    expect(c.stepRoles).toEqual(roles);
    // Same types, other roles: the profile stays but the roles are the new ones.
    const other = [{ name: 'Vendedor', role: 'dimension' as const }, { name: 'Nit', role: 'dimension' as const }];
    c.onClassificationConfirmed(other);
    expect(c.stepRoles).toEqual(other);
  });

  it('profileWithRoles returns the profile itself when no role changes a type', () => {
    const profile = { variable: 'df', rows: 1, columns: [{ name: 'a', type: 'categorica' as const }] };
    expect(profileWithRoles(profile, [{ name: 'a', role: 'dimension' }])).toBe(profile);
    expect(profileWithRoles(profile, null)).toBe(profile);
  });

  it('a role the data cannot take keeps the profiler type', () => {
    const c = make();
    c.onClassificationConfirmed([
      { name: 'Vendedor', role: 'metrica' }, // names, not numbers
      { name: 'Nota', role: 'fecha' }, // not dates
      { name: 'Corte', role: 'fecha' }, // dates written as text: taken
    ]);
    expect(typeOf(c, 'Vendedor')).toBe('categorica');
    expect(typeOf(c, 'Nota')).toBe('categorica');
    expect(typeOf(c, 'Corte')).toBe('fecha');
  });

  it('a type change clears the filters kept for step 4 (the panel starts over without saying so)', () => {
    const c = make();
    c.manualFilters = [{ column: 'Vendedor', values: ['VEGA'] }];
    c.filterChips = ['Vendedor: VEGA'];
    c.filteredRows = { rows: 3, total: 519 };
    c.onClassificationConfirmed([{ name: 'Documento', role: 'metrica' }]);
    expect(c.manualFilters).toEqual([]);
    expect(c.filterChips).toEqual([]);
    expect(c.filteredRows).toBeNull();
    // The same roles again change no type: the filters stay.
    c.manualFilters = [{ column: 'Vendedor', values: ['VEGA'] }];
    c.onClassificationConfirmed([{ name: 'Documento', role: 'metrica' }]);
    expect(c.manualFilters.length).toBe(1);
  });

  it('after a reload the board comes back with the roles of step 2', () => {
    const store = board();
    const c = make(store);
    c.onPin({
      kind: 'table',
      title: 'T',
      selection: {
        rows: 'Vendedor',
        columnsBy: null,
        valueColumn: 'Documento',
        agg: 'sum',
        showPercent: true,
        topN: 20,
        dateColumns: [],
        chart: 'pareto',
        scatterX: null,
      },
    });
    c.onClassificationConfirmed([
      { name: 'Documento', role: 'metrica' },
      { name: 'Saldo', role: 'dimension' },
    ]);
    // Reload: new store, empty dataset.
    const again = make(board(), null);
    expect(again.activeStep).toBe(4);
    expect(typeOf(again, 'Documento')).toBe('numerica');
    expect(typeOf(again, 'Saldo')).toBe('categorica');
  });

  it('damaged saved roles are ignored', () => {
    const store = board();
    const c = make(store);
    c.onPin({
      kind: 'table',
      title: 'T',
      selection: { rows: 'Vendedor', columnsBy: null, valueColumn: null, agg: 'count', showPercent: true, topN: 20, dateColumns: [], chart: 'pareto', scatterX: null },
    });
    localStorage.setItem(ROLES_STORAGE_KEY, '{"fileKey": 3, "roles": "x"}');
    const again = make(board(), null);
    expect(again.effectiveProfile).toEqual(again.excelProfile);
  });

  // --- «Tipo de reporte» y «Tablero listo» (13-7) ---------------------------

  const ROLES_GASTOS = [
    { name: 'Documento', role: 'identificador' as const },
    { name: 'Saldo', role: 'metrica' as const, agg: 'sum' as const },
    { name: 'Vendedor', role: 'dimension' as const },
    { name: 'Fecha', role: 'fecha' as const },
  ];

  it('without a report type there is no «Tablero listo» and nothing is saved with the roles', () => {
    const c = make();
    c.onClassificationConfirmed(ROLES_GASTOS);
    expect(c.readyBoardLabel).toBeNull();
    expect(JSON.parse(localStorage.getItem(ROLES_STORAGE_KEY)!).reportType).toBeUndefined();
  });

  it('«Tablero listo» adds the template pieces with the confirmed roles, never replacing a piece', () => {
    const store = board();
    const c = make(store);
    c.onPin({
      kind: 'chart',
      title: 'Mía',
      selection: { rows: 'Vendedor', columnsBy: null, valueColumn: null, agg: 'count', showPercent: true, topN: 20, dateColumns: [], chart: 'pareto', scatterX: null },
    });
    c.onReportTypeChange('ventas');
    c.onClassificationConfirmed(ROLES_GASTOS);
    expect(c.readyBoardLabel).toBe('Tablero listo: Ventas');

    c.addTemplateBoard();

    expect(c.templateMessage).toBeNull();
    expect(store.pieces.map((p) => p.title)).toEqual([
      'Mía',
      'Total de Saldo',
      'Saldo por Vendedor: 10 primeros',
      'Saldo por mes',
    ]);
  });

  it('when they do not all fit nothing is added and it says why', () => {
    const store = board();
    const c = make(store);
    c.onReportTypeChange('gastos');
    c.onClassificationConfirmed(ROLES_GASTOS);
    for (let i = 0; i < 10; i++) {
      c.onPin({
        kind: 'kpi',
        title: `Cifra ${i}`,
        selection: { rows: 'Vendedor', columnsBy: null, valueColumn: null, agg: 'count', showPercent: true, topN: 20, dateColumns: [], chart: 'pareto', scatterX: null, group: null },
      });
    }
    c.addTemplateBoard();
    expect(c.templateMessage).toBe('Caben 2 piezas; la plantilla trae 4. Quita algunas.');
    expect(store.count).toBe(10);
  });

  it('without the columns the template needs it says it cannot be built', () => {
    const store = board();
    const c = make(store);
    c.onReportTypeChange('ventas');
    c.onClassificationConfirmed([{ name: 'Vendedor', role: 'dimension' }]);
    c.addTemplateBoard();
    expect(c.templateMessage).toBe('Con estas columnas no se puede armar la plantilla de Ventas.');
    expect(store.count).toBe(0);
  });

  it('after a reload the report type comes back; another file forgets it; a damaged one is ignored', () => {
    const store = board();
    const c = make(store);
    c.onReportTypeChange('cartera');
    c.onClassificationConfirmed(ROLES_GASTOS);
    c.addTemplateBoard();
    expect(store.count).toBeGreaterThan(0);

    const again = make(board(), null);
    expect(again.reportType).toBe('cartera');
    expect(again.readyBoardLabel).toBe('Tablero listo: Cartera por edades');

    const saved = JSON.parse(localStorage.getItem(ROLES_STORAGE_KEY)!);
    localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify({ ...saved, reportType: 'nomina' }));
    const damaged = make(board(), null);
    expect(damaged.reportType).toBe('ninguno');
    expect(damaged.stepRoles?.length).toBe(ROLES_GASTOS.length);

    const other = make(board());
    other['dataset'].registerLoad({ ...CARTERA, rows: 7 }, 'sin-codigo');
    expect(other.reportType).toBe('ninguno');
  });

  it('a type chosen after confirming needs the roles confirmed again before «Tablero listo»', () => {
    const store = board();
    const c = make(store);
    c.onClassificationConfirmed(ROLES_GASTOS);
    c.onReportTypeChange('ventas');
    expect(c.readyBoardLabel).toBe('Tablero listo: Ventas');

    c.addTemplateBoard();
    expect(c.templateMessage).toBe('Confirma las columnas en el paso 2 (Generar tablero) para usar la plantilla.');
    expect(store.count).toBe(0);
    // Not saved with the old roles until confirmed.
    expect(JSON.parse(localStorage.getItem(ROLES_STORAGE_KEY)!).reportType).toBeUndefined();

    c.onClassificationConfirmed(ROLES_GASTOS);
    expect(JSON.parse(localStorage.getItem(ROLES_STORAGE_KEY)!).reportType).toBe('ventas');
    c.addTemplateBoard();
    expect(store.count).toBe(3);

    // «Ninguno» is saved right away with the confirmed roles.
    c.onReportTypeChange('ninguno');
    expect(JSON.parse(localStorage.getItem(ROLES_STORAGE_KEY)!).reportType).toBeUndefined();
    expect(c.readyBoardLabel).toBeNull();
  });

  it('pressing «Tablero listo» twice does not repeat the pieces; one piece reads in singular', () => {
    const store = board();
    const c = make(store);
    const t = c['toast'] as unknown as { show: (m: string) => void };
    const shown: string[] = [];
    spyOn(t, 'show').and.callFake((m: string) => shown.push(m));
    c.onReportTypeChange('ventas');
    c.onClassificationConfirmed(ROLES_GASTOS);
    c.addTemplateBoard();
    expect(store.count).toBe(3);
    expect(shown.pop()).toBe('Se agregaron 3 piezas de la plantilla de Ventas.');

    c.addTemplateBoard();
    expect(store.count).toBe(3);
    expect(c.templateMessage).toBe('Las piezas de la plantilla de Ventas ya están en el tablero.');

    // One removed (and the rest renamed): only that one comes back.
    store.update(store.pieces[0].id, { title: 'Otro nombre' });
    store.remove(store.pieces[1].id);
    c.addTemplateBoard();
    expect(store.count).toBe(3);
    expect(c.templateMessage).toBeNull();
    expect(shown.pop()).toBe('Se agregó 1 pieza de la plantilla de Ventas.');
  });

  it('the comment of a piece goes in the board download', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const store = board();
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset, store);
    dataset.registerLoad(CARTERA, 'sin-codigo');
    c.onPin({
      kind: 'table',
      title: 'Por vendedor',
      selection: { rows: 'Vendedor', columnsBy: null, valueColumn: 'Saldo', agg: 'sum', showPercent: true, topN: 20, dateColumns: [], chart: 'pareto', scatterX: null },
    });
    store.update(store.pieces[0].id, { comment: { what: 'Subió', why: '  ', next: 'Llamar' } });
    spyOn(c as unknown as { saveBlob: () => void }, 'saveBlob');
    c.downloadBoardExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    expect(req.request.body.pieces[0].comment).toEqual({ what: 'Subió', next: 'Llamar' });
    req.flush(new Blob(['xlsx']));
    http.verify();
  });

  it('a share of empty cells under 1 % reads "<1 %", not "0%"; nearly all reads ">99 %"', () => {
    expect(blankShare(1 / 519)).toBe('<1 %');
    expect(blankShare(0.25)).toBe('25 %');
    expect(blankShare(0.996)).toBe('>99 %');
    expect(blankShare(1)).toBe('100 %');
    const c = make();
    c.quality = {
      columns: [{ name: 'Vd', nullCount: 1, nullRatio: 1 / 519 }],
      duplicateRows: 0,
    } as never;
    expect(c.qualityIssues[0].detail).toBe('Vd (<1 %)');
  });
});

describe('NoCodeHomeComponent columnas calculadas (13-6)', () => {
  let http: HttpTestingController;
  const CXC: LoadResult = {
    variable: 'df',
    rows: 519,
    columns: ['Zona', 'Saldo', 'Valor', 'F.Vencto'],
    profile: {
      verdict: 'usable',
      headerRowIndex: 0,
      columns: [
        { name: 'Zona', type: 'categorica' },
        { name: 'Saldo', type: 'numerica', money: true },
        { name: 'Valor', type: 'numerica', money: true },
        { name: 'F.Vencto', type: 'fecha' },
      ],
      detail: '',
    },
  };
  const NETO: ComputedColumnDef = { name: 'Neto', op: 'subtract', a: 'Saldo', b: 'Valor', role: 'metrica', money: true };
  const NETO_COLUMN = { name: 'Neto', type: 'numerica' as const, money: true, computed: true, formula: 'Saldo − Valor' };
  const SELECTION = {
    rows: 'Zona',
    columnsBy: null,
    valueColumn: 'Neto',
    agg: 'sum' as const,
    showPercent: true,
    topN: 20,
    dateColumns: [],
    chart: 'pareto' as const,
    scatterX: null,
  };
  const ok = (columns: ExcelProfileColumn[] = [NETO_COLUMN], notes: string[] = []) => ({
    success: true,
    status: 200,
    message: 'ok',
    data: { columns, notes, second: null },
  });
  const clearComputed = () => {
    try {
      localStorage.removeItem('sico-pandas-lab-computed-columns');
    } catch {
      // storage blocked
    }
  };

  beforeEach(() => {
    clearBoard();
    clearComputed();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    setMoneyColumns(null);
    setComputedMoney([], []);
    clearBoard();
    clearComputed();
  });

  function make(dataset: DatasetService | null = new DatasetService()) {
    const store = board();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset ?? new DatasetService(), store);
    if (dataset) {
      dataset.registerLoad(CXC, 'sin-codigo');
    }
    return { c, store };
  }

  function create(c: NoCodeHomeComponent, defs: ComputedColumnDef[] = [NETO], columns: ExcelProfileColumn[] = [NETO_COLUMN]) {
    c.onComputedSave(defs);
    const req = http.expectOne((r) => r.url.endsWith('/api/notebook/computed-columns'));
    expect(req.request.body.columns).toEqual(defs);
    expect(req.request.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    req.flush(ok(columns));
  }

  it('crear: la columna entra al perfil del paso 4, se guarda en el navegador y marca dinero', () => {
    const { c } = make();
    create(c);
    expect(c.effectiveProfile!.columns.map((col) => col.name)).toEqual(['Zona', 'Saldo', 'Valor', 'F.Vencto', 'Neto']);
    expect(c.excelProfile!.columns.length).toBe(4); // la llave del archivo no cambia
    expect(c.computedDefs).toEqual([NETO]);
    expect(localStorage.getItem('sico-pandas-lab-computed-columns')).toContain('"Neto"');
    expect(getMoneyColumns()?.sort()).toEqual(['Neto', 'Saldo', 'Valor']);
  });

  it('los filtros vivos pasan a filtersToRestore antes de cambiar el perfil', () => {
    const { c } = make();
    c.onManualFilters([{ column: 'Zona', values: ['NORTE'] }]);
    create(c);
    expect(c.filtersToRestore).toEqual([{ column: 'Zona', values: ['NORTE'] }]);
  });

  it('un error del servidor se muestra y no cambia nada', () => {
    const { c } = make();
    const before = c.effectiveProfile;
    c.onComputedSave([NETO]);
    http
      .expectOne((r) => r.url.endsWith('/api/notebook/computed-columns'))
      .flush({ success: false, message: 'Ya hay una columna llamada «Saldo»: elige otro nombre.' }, { status: 400, statusText: 'Bad' });
    expect(c.computedError).toContain('«Saldo»');
    expect(c.computedDefs).toEqual([]);
    expect(c.effectiveProfile).toBe(before);
  });

  it('en uso: nombra el filtro, la pieza y la otra calculada que la usan', () => {
    const { c } = make();
    const pct: ComputedColumnDef = { name: 'Pct', op: 'percent', a: 'Neto', b: 'Saldo', role: 'metrica', money: false };
    create(c, [NETO, pct], [NETO_COLUMN, { ...NETO_COLUMN, name: 'Pct', money: false }]);
    c.onManualFilters([{ column: 'Neto', min: 0, max: null }]);
    c.onPin({ kind: 'table', title: 'Neto por zona', selection: SELECTION });
    expect(c.computedUsage('Neto')).toEqual(['el filtro «Neto»', 'la pieza «Neto por zona»', 'la columna «Pct»']);
    expect(c.computedUsage('Pct')).toEqual([]);
  });

  it('F5: se reaplican antes de exponer el perfil; filtros y piezas sobre la calculada vuelven', () => {
    const first = make();
    create(first.c);
    first.c.onPin({ kind: 'table', title: 'Neto por zona', selection: SELECTION });
    first.c.onManualFilters([{ column: 'Neto', min: 0, max: null }]);

    const { c, store } = make(null);
    expect(c.computedPending).toBeTrue();
    expect(c.effectiveProfile).toBeNull();
    const req = http.expectOne((r) => r.url.endsWith('/api/notebook/computed-columns'));
    expect(req.request.body.columns).toEqual([NETO]);
    req.flush(ok());
    expect(c.computedPending).toBeFalse();
    expect(c.effectiveProfile!.columns.some((col) => col.name === 'Neto')).toBeTrue();
    expect(c.filtersToRestore).toEqual([{ column: 'Neto', min: 0, max: null }]);
    expect(store.pieces.map((p) => p.title)).toEqual(['Neto por zona']);
  });

  it('F5 con la sesión perdida: aviso y las definiciones se conservan', () => {
    const first = make();
    create(first.c);
    first.c.onPin({ kind: 'table', title: 'Neto por zona', selection: SELECTION });
    const { c } = make(null);
    http
      .expectOne((r) => r.url.endsWith('/api/notebook/computed-columns'))
      .flush({ success: false, message: 'La sesión se reinició, vuelve a subir el archivo.' }, { status: 409, statusText: 'Conflict' });
    expect(c.computedPending).toBeFalse();
    expect(c.computedError).toContain('reinició');
    expect(c.computedRestoreFailed).toBeFalse(); // reintentar no sirve: el aviso de siempre
    expect(c.computedDefs).toEqual([NETO]);
    expect(c.effectiveProfile!.columns.some((col) => col.name === 'Neto')).toBeFalse();
    expect(localStorage.getItem('sico-pandas-lab-computed-columns')).toContain('"Neto"');
  });

  it('en uso: también «Armar análisis» y la comparación de «Comparar cortes»', () => {
    const { c } = make();
    create(c);
    const priv = c as unknown as { builder: { usesColumn: (n: string) => boolean }; compareCuts: { usesColumn: (n: string) => boolean } };
    priv.builder = { usesColumn: (n) => n === 'Neto' };
    priv.compareCuts = { usesColumn: (n) => n === 'Neto' };
    expect(c.computedUsage('Neto')).toEqual(['el análisis de «Armar análisis»', 'la comparación de «Comparar cortes»']);
    expect(c.computedUsage('Saldo neto')).toEqual([]);
  });

  it('con segundo corte cargado, lo creado allí llega a «Comparar cortes»', () => {
    const { c } = make();
    const computedApplied = jasmine.createSpy('computedApplied');
    (c as unknown as { compareCuts: object }).compareCuts = { computedApplied, usesColumn: () => false };
    c.onComputedSave([NETO]);
    http
      .expectOne((r) => r.url.endsWith('/api/notebook/computed-columns'))
      .flush({ ...ok(), data: { columns: [NETO_COLUMN], notes: [], second: { created: ['Neto'], notes: ['aviso'] } } });
    expect(computedApplied).toHaveBeenCalledWith(['Neto'], ['aviso']);
  });

  it('guardar otra fórmula con el mismo nombre y tipo da un perfil nuevo (todo se recalcula)', () => {
    const { c } = make();
    create(c);
    const before = c.effectiveProfile;
    create(c, [{ ...NETO, op: 'add' }]);
    expect(c.effectiveProfile).not.toBe(before);
    expect(c.effectiveProfile!.columns.map((col) => col.name)).toEqual(before!.columns.map((col) => col.name));
  });

  it('F5 sin conexión: «Reintentar» vuelve a preparar las calculadas y sus filtros', () => {
    const first = make();
    create(first.c);
    first.c.onPin({ kind: 'table', title: 'Neto por zona', selection: SELECTION });
    first.c.onManualFilters([{ column: 'Neto', min: 0, max: null }]);
    const { c } = make(null);
    http
      .expectOne((r) => r.url.endsWith('/api/notebook/computed-columns'))
      .flush({ success: false, message: 'Error' }, { status: 500, statusText: 'Error' });
    expect(c.computedRestoreFailed).toBeTrue();
    expect(c.filtersToRestore).toEqual([]);
    c.retryComputedRestore();
    expect(c.computedPending).toBeTrue();
    http.expectOne((r) => r.url.endsWith('/api/notebook/computed-columns')).flush(ok());
    expect(c.computedRestoreFailed).toBeFalse();
    expect(c.effectiveProfile!.columns.some((col) => col.name === 'Neto')).toBeTrue();
    expect(c.filtersToRestore).toEqual([{ column: 'Neto', min: 0, max: null }]);
  });

  it('otro archivo (o volver a subirlo) empieza sin calculadas', () => {
    const dataset = new DatasetService();
    const { c } = make(dataset);
    create(c);
    dataset.registerLoad(CXC, 'sin-codigo');
    expect(c.computedDefs).toEqual([]);
    expect(c.effectiveProfile!.columns.some((col) => col.name === 'Neto')).toBeFalse();
    expect(localStorage.getItem('sico-pandas-lab-computed-columns')).toBeNull();
    expect(getMoneyColumns()).toBeNull();
  });
});
