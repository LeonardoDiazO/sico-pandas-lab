import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SimpleChange } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ExplainChangeRequest, ExplainChangeResult, ExplainDimension } from '../../models/api.models';
import {
  BALANCED_TEXT,
  changeText,
  EXPLAIN_NOTICE,
  ExplainChangeComponent,
  NO_CHANGE_TEXT,
  NOTHING_ANALYSED_TEXT,
} from './explain-change.component';

const REQUEST: ExplainChangeRequest = {
  before: { variable: 'df', filters: [], label: 'Oct' },
  after: { variable: 'df_corte_2', filters: [], label: 'Nov' },
  valueColumns: ['Saldo'],
  agg: 'sum',
  dimensions: ['Zona', 'Vendedor'],
};

function dim(column: string, concentration: number, extra: Partial<ExplainDimension> = {}): ExplainDimension {
  return {
    column,
    concentration,
    groups: 3,
    movement: 140,
    leader: { group: 'COSTA', change: -90 },
    rest: { groups: 0, change: 0 },
    ups: [{ group: 'SUR', before: 70, after: 90, change: 20, share: -20, pct: 28.6, state: 'ambos' }],
    downs: [
      { group: 'COSTA', before: 150, after: 60, change: -90, share: 90, pct: -60, state: 'ambos' },
      { group: 'NORTE', before: 30, after: 0, change: -30, share: 30, pct: -100, state: 'ya_no_esta' },
    ],
    ...extra,
  };
}

function result(extra: Partial<ExplainChangeResult> = {}): ExplainChangeResult {
  return {
    before: 250,
    after: 150,
    change: -100,
    changePct: -40,
    balanced: false,
    noChange: false,
    labels: ['Oct', 'Nov'],
    money: true,
    notNumber: [0, 2],
    dimensions: [dim('Zona', 64.3)],
    skipped: [],
    notes: [],
    error: null,
    ...extra,
  };
}

function ok(data: object) {
  return { success: true, status: 200, message: 'ok', data };
}

describe('ExplainChangeComponent', () => {
  let fixture: ComponentFixture<ExplainChangeComponent>;
  let c: ExplainChangeComponent;
  let http: HttpTestingController;

  function open(request: ExplainChangeRequest = REQUEST): void {
    c.request = request;
    c.ngOnChanges({ request: new SimpleChange(null, request, true) });
    fixture.detectChanges();
  }

  function answer(data: ExplainChangeResult): void {
    http.expectOne((r) => r.url.endsWith('/explain-change')).flush(ok(data));
    fixture.detectChanges();
  }

  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [ExplainChangeComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(ExplainChangeComponent);
    c = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('keeps the notice visible while loading and over the result', () => {
    open();
    expect(text()).toContain(EXPLAIN_NOTICE);
    expect(text()).toContain('Buscando dónde cambió');
    answer(result());
    expect(text()).toContain(EXPLAIN_NOTICE);
    expect(c.headline).toBe('Antes («Oct») $ 250 → Después («Nov») $ 150: cambio −$ 100 (−40 %)');
    expect(text()).toContain('En Zona, COSTA concentra el 64,3 % del movimiento.');
    expect(text()).toContain('ya no está');
    expect(text()).toContain('% del cambio');
    expect(text()).toContain('En «Nov», 2 celdas del valor no son número');
    // No causal words anywhere.
    expect(text().toLowerCase()).not.toMatch(/porque|debido a/);
  });

  it('a balanced change shows no share of the change and says so', () => {
    open();
    const balanced = dim('Zona', 50, {
      ups: [{ group: 'A', before: 100, after: 110, change: 10, share: null, pct: 10, state: 'ambos' }],
      downs: [{ group: 'B', before: 100, after: 90, change: -10, share: null, pct: -10, state: 'ambos' }],
    });
    answer(result({ change: 0, changePct: 0, balanced: true, dimensions: [balanced] }));
    expect(text()).toContain(BALANCED_TEXT);
    expect(text()).not.toContain('% del cambio');
    expect(text()).toContain('+$ 10');
  });

  it('no change says there is nothing to explain', () => {
    open();
    answer(result({ change: 0, changePct: 0, noChange: true, dimensions: [dim('Zona', 0, { ups: [], downs: [], leader: null })] }));
    expect(text()).toContain(NO_CHANGE_TEXT);
  });

  it('lists the skipped columns with their reason and opens the first three', () => {
    open();
    const dims = ['A', 'B', 'C', 'D', 'E'].map((name, i) => dim(name, 90 - i * 10));
    answer(result({ dimensions: dims, skipped: [{ column: 'Pais', reason: 'tiene un solo valor' }] }));
    expect(c.visibleDimensions.map((d) => d.column)).toEqual(['A', 'B', 'C']);
    expect(text()).toContain('Ver las demás (2)');
    expect(text()).toContain('No se analizaron (1)');
    expect(text()).toContain('Pais: tiene un solo valor');
    c.showAll = true;
    fixture.detectChanges();
    expect(c.visibleDimensions.length).toBe(5);
  });

  it('shows the rest so the column adds up', () => {
    open();
    answer(result({ dimensions: [dim('Zona', 64.3, { rest: { groups: 4, change: -5 } })] }));
    expect(text()).toContain('El resto (4 valores)');
    expect(text()).toContain('−$ 5');
  });

  it('an error keeps the panel and retries', () => {
    open();
    http.expectOne((r) => r.url.endsWith('/explain-change')).flush(
      { success: false, status: 400, message: 'Con promedio no se puede repartir el cambio; usa Suma o Conteo.', data: null },
      { status: 400, statusText: 'Bad Request' },
    );
    fixture.detectChanges();
    expect(c.error).toBe('Con promedio no se puede repartir el cambio; usa Suma o Conteo.');
    expect(text()).toContain(EXPLAIN_NOTICE);
    const retry = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Reintentar',
    )!;
    retry.click();
    answer(result());
    expect(c.error).toBeNull();
    expect(c.result).not.toBeNull();
  });

  it('a worker error is a plain message', () => {
    open();
    answer({ ...result(), error: { type: 'TimeoutError', message: 'x', traceback: '' } });
    expect(c.error).toBe('No se pudo explicar el cambio. Inténtalo otra vez.');
  });

  it('a count speaks in rows', () => {
    open({ ...REQUEST, valueColumns: [], agg: 'count' });
    answer(result({ before: 30, after: 42, change: 12, changePct: 40, money: false, dimensions: [] }));
    expect(c.headline).toBe('Antes («Oct») 30 filas → Después («Nov») 42 filas: cambio +12 filas (+40 %)');
    expect(changeText(1, false, true)).toBe('+1 fila');
  });

  it('a zero base has no percentage', () => {
    open();
    answer(result({ before: 0, after: 10, change: 10, changePct: null }));
    expect(c.headline).toContain('(sin base: antes era cero)');
  });

  it('a 409 cannot be fixed by retrying: no «Reintentar» and the view is told', () => {
    let lost: string | null = null;
    c.lost.subscribe((m: string) => (lost = m));
    open();
    http.expectOne((r) => r.url.endsWith('/explain-change')).flush(
      { success: false, status: 409, message: 'Vuelve a subir el segundo archivo en Comparar cortes.', data: null },
      { status: 409, statusText: 'Conflict' },
    );
    fixture.detectChanges();
    expect(c.error).toBe('Vuelve a subir el segundo archivo en Comparar cortes.');
    expect(lost!).toBe('Vuelve a subir el segundo archivo en Comparar cortes.');
    expect(text()).not.toContain('Reintentar');
  });

  it('says so when no column could be analysed', () => {
    open();
    answer(result({ dimensions: [], skipped: [{ column: 'Pais', reason: 'tiene un solo valor' }] }));
    expect(text()).toContain(NOTHING_ANALYSED_TEXT);
    expect(text()).not.toContain(NO_CHANGE_TEXT);
  });

  it('a change under half a peso shows no sign nor arrow', () => {
    open();
    const tiny = dim('Zona', 50, {
      ups: [{ group: 'A', before: 10, after: 10.3, change: 0.3, share: null, pct: 3, state: 'ambos' }],
      downs: [],
    });
    answer(result({ change: 0.3, changePct: 1, balanced: true, dimensions: [tiny] }));
    expect(changeText(0.3, true, false)).toBe('$ 0');
    expect(c.arrow(tiny.ups[0])).toBe('=');
    expect(changeText(0.3, false, false)).toBe('+0,3');
  });
});
