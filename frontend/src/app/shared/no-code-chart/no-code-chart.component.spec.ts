import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DomSanitizer } from '@angular/platform-browser';

import { NotebookService } from '../../notebook/services/notebook.service';
import { setMoneyColumns } from '../money-format';
import { NoCodeChartComponent } from './no-code-chart.component';

describe('NoCodeChartComponent with the shared filters', () => {
  let http: HttpTestingController;
  let component: NoCodeChartComponent;

  const ok = {
    success: true,
    status: 200,
    message: 'ok',
    data: { stdout: '', result_html: null, result_text: null, chart_svg: '<svg></svg>', error: null, needsConfirmation: false, cardinalityWarning: null, explanation: null },
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    component = new NoCodeChartComponent(TestBed.inject(NotebookService), TestBed.inject(DomSanitizer));
    component.profile = {
      variable: 'df',
      columns: [
        { name: 'Cliente', type: 'categorica' },
        { name: 'Kilos', type: 'numerica' },
      ],
    };
    component.ngOnChanges({ profile: new SimpleChange(null, component.profile, true) });
    component.toggleColumn('Cliente');
    component.selectedChartType = 'barras';
  });

  afterEach(() => {
    http.verify();
    setMoneyColumns(null);
  });

  it('draws over the filtered rows and sends the money marks', () => {
    setMoneyColumns(['Kilos']);
    component.filters = [{ column: 'Cliente', values: ['A'] }];
    component.generateChart();
    const req = http.expectOne((r) => r.url.endsWith('/generate-chart'));
    expect(req.request.body.filters).toEqual([{ column: 'Cliente', values: ['A'] }]);
    expect(req.request.body.moneyColumns).toEqual(['Kilos']);
    req.flush(ok);
  });

  it('redraws the chart on screen when the filters change, and not before one exists', () => {
    component.ngOnChanges({ filters: new SimpleChange([], [{ column: 'Kilos', min: 1 }], false) });
    http.expectNone((r) => r.url.endsWith('/generate-chart'));

    component.generateChart();
    http.expectOne((r) => r.url.endsWith('/generate-chart')).flush(ok);
    component.filters = [{ column: 'Kilos', min: 1 }];
    component.ngOnChanges({ filters: new SimpleChange([], component.filters, false) });
    const again = http.expectOne((r) => r.url.endsWith('/generate-chart'));
    expect(again.request.body.filters).toEqual([{ column: 'Kilos', min: 1 }]);
    again.flush(ok);
  });

  it('does not ask the backend when the filters leave no rows', () => {
    component.blockedReason = 'Los filtros no dejan ninguna fila';
    expect(component.canGenerate).toBeFalse();
    component.generateChart();
    http.expectNone((r) => r.url.endsWith('/generate-chart'));
  });

  it('a redraw that waited for "no rows" runs when rows come back', () => {
    component.generateChart();
    http.expectOne((r) => r.url.endsWith('/generate-chart')).flush(ok);
    // filters leave 0 rows: blocked arrives together with the filters
    component.blockedReason = 'sin filas';
    component.filters = [{ column: 'Kilos', min: 999 }];
    component.ngOnChanges({
      filters: new SimpleChange([], component.filters, false),
      blockedReason: new SimpleChange(null, 'sin filas', false),
    });
    http.expectNone((r) => r.url.endsWith('/generate-chart'));
    component.blockedReason = null;
    component.filters = [{ column: 'Kilos', min: 1 }];
    component.ngOnChanges({
      filters: new SimpleChange([{ column: 'Kilos', min: 999 }], component.filters, false),
      blockedReason: new SimpleChange('sin filas', null, false),
    });
    http.expectOne((r) => r.url.endsWith('/generate-chart')).flush(ok);
  });

  it('a newer request replaces one still in flight, and changing "Es dinero" redraws', () => {
    component.generateChart();
    const first = http.expectOne((r) => r.url.endsWith('/generate-chart'));
    component.filters = [{ column: 'Kilos', min: 1 }];
    component.ngOnChanges({ filters: new SimpleChange([], component.filters, false) });
    const second = http.expectOne((r) => r.url.endsWith('/generate-chart'));
    expect(first.cancelled).toBeTrue();
    second.flush(ok);
    setMoneyColumns(['Kilos']);
    const third = http.expectOne((r) => r.url.endsWith('/generate-chart'));
    expect(third.request.body.moneyColumns).toEqual(['Kilos']);
    third.flush(ok);
  });
});
