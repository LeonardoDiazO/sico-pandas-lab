import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NotebookService } from '../../notebook/services/notebook.service';
import { NoCodeTableComponent } from './no-code-table.component';

// Decisión #2: nothing reaches the external assistant until the user confirms
// a dialog that states what is sent - and what is sent is exactly that.
describe('NoCodeTableComponent narrative consent', () => {
  let http: HttpTestingController;
  let component: NoCodeTableComponent;

  const stats = {
    valueColumnRow: 'Neto',
    rowStats: { total: 2, cruce_80: 1, pct_base: 50 },
    rowRecords: [
      { Cliente: 'Ana', Neto: 100 },
      { Cliente: 'Luis', Neto: 50 },
    ],
    groupColumnsLabel: 'Cliente',
    valueColumnGroup: 'Neto',
    groupStats: { total: 2, cruce_80: 1, pct_base: 50 },
    groupRecords: [{ Cliente: 'Ana', Neto: 100 }],
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    component = new NoCodeTableComponent(TestBed.inject(NotebookService));
    spyOn(component as unknown as { buildNarrativeStats: () => unknown }, 'buildNarrativeStats').and.returnValue(stats);
  });

  afterEach(() => http.verify());

  it('asking shows what will be sent and sends nothing yet', () => {
    component.askNarrativeConsent();
    expect(component.consentPreview).toEqual({ rows: 2, groups: 1, columns: ['Cliente', 'Neto'] });
    http.expectNone((r) => r.url.endsWith('/pareto-narrative'));
  });

  it('cancel sends nothing', () => {
    component.askNarrativeConsent();
    component.cancelNarrativeConsent();
    component.generateNarrative();
    http.expectNone((r) => r.url.endsWith('/pareto-narrative'));
    expect(component.consentPreview).toBeNull();
  });

  it('confirming sends exactly the approved rows, with consent', () => {
    component.askNarrativeConsent();
    component.generateNarrative();
    const req = http.expectOne((r) => r.url.endsWith('/pareto-narrative'));
    expect(req.request.body.consent).toBeTrue();
    expect(req.request.body.rowRecords).toEqual(stats.rowRecords);
    expect(req.request.body.groupRecords).toEqual(stats.groupRecords);
    req.flush({ success: true, status: 200, message: 'ok', data: { narrative: 'texto' } });
    expect(component.narrativeText).toBe('texto');
  });
});

describe('NoCodeTableComponent with the shared filters', () => {
  let http: HttpTestingController;
  let component: NoCodeTableComponent;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    component = new NoCodeTableComponent(TestBed.inject(NotebookService));
    component.profile = {
      variable: 'df',
      columns: [
        { name: 'Cliente', type: 'categorica' },
        { name: 'Total', type: 'numerica' },
      ],
    };
    component.ngOnChanges({ profile: new SimpleChange(null, component.profile, true) });
  });

  afterEach(() => http.verify());

  const ok = { success: true, status: 200, message: 'ok', data: { stdout: '', result_html: '<table></table>', result_text: null, chart_svg: null, error: null, explanation: null } };

  it('sends the filters and the chosen form of summarizing', () => {
    component.filters = [{ column: 'Total', min: 10 }];
    component.selectedGroupColumns = ['Cliente'];
    component.agg = 'mean';
    component.summarizeTable();
    const req = http.expectOne((r) => r.url.endsWith('/summary-table'));
    expect(req.request.body.filters).toEqual([{ column: 'Total', min: 10 }]);
    expect(req.request.body.agg).toBe('mean');
    req.flush(ok);
  });

  it('recalculates what was generated when the filters change', () => {
    component.sortTable();
    http.expectOne((r) => r.url.endsWith('/sort-table')).flush(ok);
    component.filters = [{ column: 'Cliente', values: ['A'] }];
    component.ngOnChanges({ filters: new SimpleChange([], component.filters, false) });
    const again = http.expectOne((r) => r.url.endsWith('/sort-table'));
    expect(again.request.body.filters).toEqual([{ column: 'Cliente', values: ['A'] }]);
    again.flush(ok);
    http.expectNone((r) => r.url.endsWith('/summary-table'));
  });

  it('the summary cards read the Spanish numbers of the table ("1.234,5", "46,3 %")', () => {
    component.selectedGroupColumns = ['Cliente'];
    component.summarizeTable();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush({
      ...ok,
      data: {
        ...ok.data,
        result_records: [
          { Cliente: 'Ana', Total: '1.234,5', '% del total': '46,3 %', '% acumulado': '46,3 %', '80/20': '✓' },
        ],
      },
    });
    expect(component.summaryCards[0]).toEqual(
      jasmine.objectContaining({ label: 'Ana', value: 1234.5, pctTotal: 46.3, pctAcum: 46.3 }),
    );
  });

  it('with no rows left it does not call the backend', () => {
    component.blockedReason = 'Los filtros no dejan ninguna fila';
    component.sortTable();
    http.expectNone((r) => r.url.endsWith('/sort-table'));
    expect(component.canSort).toBeFalse();
  });

  it('exports the params the shown tables were generated with, not the current dropdowns', () => {
    component.selectedGroupColumns = ['Cliente'];
    component.agg = 'mean';
    component.summarizeTable();
    http.expectOne((r) => r.url.endsWith('/summary-table')).flush(ok);
    component.ascending = true;
    component.sortTable();
    http.expectOne((r) => r.url.endsWith('/sort-table')).flush(ok);
    component.agg = 'count';
    component.selectedGroupColumns = [];
    component.ascending = false;
    expect(component.exportSelection).toEqual({
      groupColumns: ['Cliente'],
      valueColumn: 'Total',
      agg: 'mean',
      sortColumn: 'Total',
      ascending: true,
    });
  });

  it('recalculates after the "no rows" block ends', () => {
    component.sortTable();
    http.expectOne((r) => r.url.endsWith('/sort-table')).flush(ok);
    component.blockedReason = 'sin filas';
    component.ngOnChanges({
      filters: new SimpleChange([], [{ column: 'Total', min: 999 }], false),
      blockedReason: new SimpleChange(null, 'sin filas', false),
    });
    http.expectNone((r) => r.url.endsWith('/sort-table'));
    component.blockedReason = null;
    component.ngOnChanges({ blockedReason: new SimpleChange('sin filas', null, false) });
    http.expectOne((r) => r.url.endsWith('/sort-table')).flush(ok);
  });
});
