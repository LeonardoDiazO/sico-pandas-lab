import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

import { DatasetService } from '../../core/dataset.service';
import { ToastService } from '../../core/toast.service';
import { LoadResult } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { setMoneyColumns } from '../../shared/money-format';
import { NoCodeHomeComponent } from './no-code-home.component';

const EXCEL: LoadResult = {
  variable: 'df',
  rows: 3,
  columns: ['a'],
  profile: { verdict: 'usable', headerRowIndex: 0, columns: [{ name: 'a', type: 'categorica' }], detail: '' },
};

const toast = () => new ToastService({ run: (f: () => void) => f() } as never);

// Step-by-step flow + following the shared session data (DatasetService).
describe('NoCodeHomeComponent', () => {
  let dataset: DatasetService;

  function make(preloaded?: (d: DatasetService) => void) {
    dataset = new DatasetService();
    preloaded?.(dataset);
    const notebook = {
      autoAnalysis: () => of({ success: true, status: 200, message: 'ok', data: { bloques: [{}], resumen: {} } }),
    } as unknown as NotebookService;
    return new NoCodeHomeComponent(notebook, toast(), dataset);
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
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset);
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

  it('a server error is shown next to the button, which then offers to retry', async () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset);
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
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset);
    dataset.registerLoad(EXCEL, 'sin-codigo');
    expect(c.exportBlockedReason).toContain('Arma un análisis');
    (c as unknown as { builder: unknown }).builder = { loading: true, exportSelection: null };
    expect(c.exportBlockedReason).toContain('Espera');
    c.downloadExcel();
    http.expectNone((r) => r.url.endsWith('/export-excel'));
  });

  it('a late error of an older download does not come back after a newer one', async () => {
    const dataset = new DatasetService();
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset);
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
    const c = new NoCodeHomeComponent(TestBed.inject(NotebookService), toast(), dataset);
    dataset.registerLoad(EXCEL, 'sin-codigo');
    c.onFilteredRows({ rows: 0, total: 3 });
    expect(c.manualBlockedReason).toBeTruthy();
    c.downloadExcel();
    http.expectNone((r) => r.url.endsWith('/export-excel'));
  });
});
