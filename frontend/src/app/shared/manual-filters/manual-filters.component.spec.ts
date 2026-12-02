import { HttpErrorResponse } from '@angular/common/http';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { of, throwError } from 'rxjs';

import { ManualFilter } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import {
  FilterState,
  filterChip,
  filterPayload,
  ManualFiltersComponent,
  SHORT_SCREEN_QUERY,
  validSavedFilters,
} from './manual-filters.component';

function state(partial: Partial<FilterState>): FilterState {
  return {
    column: 'Ciudad',
    kind: 'values',
    open: true,
    loading: false,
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
    ...partial,
  };
}

describe('manual filter payloads', () => {
  it('a category with everything checked filters nothing; unchecking keeps the rest', () => {
    const all = state({ available: ['Cali', 'Bogotá', 'Pasto'], selected: new Set(['Cali', 'Bogotá', 'Pasto']) });
    expect(filterPayload(all)).toBeNull();
    const some = { ...all, selected: new Set(['Cali']) };
    expect(filterPayload(some)).toEqual({ column: 'Ciudad', values: ['Cali'] });
    expect(filterChip(some)).toBe('Ciudad: Cali');
  });

  it('a truncated listing is sent as "exclude these", so unlisted values stay in', () => {
    const f = state({ truncated: true, available: ['A'], totalValues: 900, excluded: new Set(['A', 'B']) });
    expect(filterPayload(f)).toEqual({ column: 'Ciudad', values: ['A', 'B'], exclude: true });
    expect(filterChip(f)).toBe('Ciudad: sin 2 valores');
  });

  it('unchecking everything on a truncated listing includes nothing (not only the 500 listed)', () => {
    const f = state({ truncated: true, mode: 'include', available: ['A'], totalValues: 900 });
    expect(filterPayload(f)).toEqual({ column: 'Ciudad', values: [] });
    expect(filterChip(f)).toBe('Ciudad: ningún valor');
  });

  it('a range needs only one limit; an empty range filters nothing', () => {
    expect(filterPayload(state({ kind: 'range', column: 'Total' }))).toBeNull();
    expect(filterPayload(state({ kind: 'range', column: 'Total', min: 1000 }))).toEqual({ column: 'Total', min: 1000 });
    expect(filterChip(state({ kind: 'range', column: 'Kilos', min: 9, max: 2 }))).toBe('Kilos: 2 – 9');
  });

  it('a date range sends ISO dates and shows them day-first', () => {
    const f = state({ kind: 'date', column: 'Fecha', from: '2026-01-31' });
    expect(filterPayload(f)).toEqual({ column: 'Fecha', from: '2026-01-31' });
    expect(filterChip(f)).toBe('Fecha: desde 31/01/2026');
  });
});

describe('ManualFiltersComponent', () => {
  function make(rows: number) {
    const notebook = {
      columnValues: () =>
        of({ success: true, status: 200, message: '', data: { result_records: [{ Ciudad: 'Cali' }, { Ciudad: 'Pasto' }], totalValues: 2, truncated: false } }),
      columnRange: () => of({ success: true, status: 200, message: '', data: { min: 1, max: 9, invalid: 0, error: null } }),
      filteredCount: jasmine
        .createSpy('filteredCount')
        .and.returnValue(of({ success: true, status: 200, message: '', data: { rows, total: 10, notes: [], error: null } })),
    };
    const c = new ManualFiltersComponent(notebook as unknown as NotebookService, { run: (f: () => void) => f() } as never);
    c.profile = {
      variable: 'df',
      rows: 10,
      columns: [
        { name: 'Ciudad', type: 'categorica' },
        { name: 'Total', type: 'numerica' },
        { name: 'Fecha', type: 'fecha' },
        { name: 'Vacía', type: 'descartable' },
      ],
    };
    c.ngOnChanges({ profile: { currentValue: c.profile, previousValue: null, firstChange: true, isFirstChange: () => true } });
    return { c, notebook };
  }

  it('offers every filterable column with the right kind of filter', () => {
    const { c } = make(10);
    expect(c.addableColumns.map((col) => col.name)).toEqual(['Ciudad', 'Total', 'Fecha']);
    c.columnToAdd = 'Total';
    c.addFilter();
    expect(c.filters[0].kind).toBe('range');
    expect(c.filters[0].hintMax).toBe(9);
  });

  it('emits the filters and the row count once the user stops changing them', fakeAsync(() => {
    const { c, notebook } = make(1);
    let emitted: ManualFilter[] | null = null;
    let rows: unknown = null;
    c.filtersChange.subscribe((f) => (emitted = f));
    c.rowsChange.subscribe((r) => (rows = r));
    c.columnToAdd = 'Ciudad';
    c.addFilter();
    c.toggleValue(c.filters[0], 'Pasto');
    tick(400);
    expect(emitted!).toEqual([{ column: 'Ciudad', values: ['Cali'] }]);
    expect(rows).toEqual({ rows: 1, total: 10 });
    expect(notebook.filteredCount).toHaveBeenCalledTimes(1);
    expect(c.chips).toEqual([{ column: 'Ciudad', text: 'Ciudad: Cali' }]);
  }));

  it('removing every filter goes back to all rows without asking the backend', fakeAsync(() => {
    const { c, notebook } = make(0);
    c.columnToAdd = 'Ciudad';
    c.addFilter();
    c.setVisible(c.filters[0], false);
    tick(400);
    expect(c.rows).toBe(0);
    c.clearAll();
    tick(400);
    expect(c.rows).toBe(10);
    expect(notebook.filteredCount).toHaveBeenCalledTimes(1);
  }));

  it('announces the row count before the filters, so children see the block first', fakeAsync(() => {
    const { c } = make(0);
    const order: string[] = [];
    c.rowsChange.subscribe(() => order.push('rows'));
    c.filtersChange.subscribe(() => order.push('filters'));
    c.columnToAdd = 'Total';
    c.addFilter();
    c.filters[0].min = 100;
    c.onRangeChange();
    tick(400);
    expect(order).toEqual(['rows', 'filters']);
  }));

  it('"Desmarcar todos" on a truncated listing leaves no value, "Marcar todos" every value', fakeAsync(() => {
    const { c } = make(0);
    c.columnToAdd = 'Ciudad';
    c.addFilter();
    const f = c.filters[0];
    f.truncated = true;
    c.setVisible(f, false);
    expect(c.payload).toEqual([{ column: 'Ciudad', values: [] }]);
    expect(c.isChecked(f, 'Cali')).toBeFalse();
    c.setVisible(f, true);
    expect(c.payload).toEqual([]);
    tick(400);
  }));

  it('after a failed count, applying the same filters asks again', fakeAsync(() => {
    const { c, notebook } = make(1);
    notebook.filteredCount.and.returnValues(
      throwError(() => new Error('red')),
      of({ success: true, status: 200, message: '', data: { rows: 1, total: 10, notes: [], error: null } }),
    );
    c.columnToAdd = 'Total';
    c.addFilter();
    c.filters[0].min = 5;
    c.onRangeChange();
    tick(400);
    expect(c.countError).toBeTruthy();
    c.onRangeChange();
    tick(400);
    expect(notebook.filteredCount).toHaveBeenCalledTimes(2);
    expect(c.rows).toBe(1);
  }));

  it('active filters show as chips with ✕, and "Limpiar todo" clears them all at once', fakeAsync(() => {
    const { c } = make(1);
    let emitted: ManualFilter[] | null = null;
    c.filtersChange.subscribe((f) => (emitted = f));
    c.columnToAdd = 'Ciudad';
    c.addFilter();
    c.toggleValue(c.filters[0], 'Pasto');
    c.columnToAdd = 'Total';
    c.addFilter();
    c.filters[1].min = 5;
    c.onRangeChange();
    tick(400);
    expect(c.chips.map((x) => x.column)).toEqual(['Ciudad', 'Total']);
    c.removeFilter('Total');
    tick(400);
    expect(c.chips.map((x) => x.column)).toEqual(['Ciudad']);
    c.clearAll();
    tick(400);
    expect(c.chips).toEqual([]);
    expect(emitted!).toEqual([]);
  }));

});

describe('ManualFiltersComponent restoring saved filters', () => {
  const PROFILE = {
    variable: 'df',
    rows: 10,
    columns: [
      { name: 'Zona', type: 'categorica' as const },
      { name: 'Total', type: 'numerica' as const },
      { name: 'Fecha', type: 'fecha' as const },
    ],
  };

  function make(saved: unknown, valuesFail = false) {
    const notebook = {
      columnValues: () =>
        valuesFail
          ? throwError(() => new HttpErrorResponse({ status: 500, error: { message: 'La ejecución superó el límite de tiempo permitido.' } }))
          : of({
          success: true,
          status: 200,
          message: '',
          data: { result_records: [{ Zona: 'COSTA NORTE' }, { Zona: 'CENTRO' }], totalValues: 2, truncated: false },
        }),
      columnRange: () => of({ success: true, status: 200, message: '', data: { min: 1, max: 9, invalid: 0, error: null } }),
      filteredCount: jasmine
        .createSpy('filteredCount')
        .and.returnValue(of({ success: true, status: 200, message: '', data: { rows: 386, total: 519, notes: [], error: null } })),
    };
    const c = new ManualFiltersComponent(notebook as unknown as NotebookService, { run: (f: () => void) => f() } as never);
    const emitted: ManualFilter[][] = [];
    const rows: unknown[] = [];
    c.filtersChange.subscribe((f) => emitted.push(f));
    c.rowsChange.subscribe((r) => rows.push(r));
    c.profile = PROFILE;
    c.savedFilters = saved as ManualFilter[];
    c.ngOnChanges({ profile: { currentValue: c.profile, previousValue: null, firstChange: true, isFirstChange: () => true } });
    return { c, notebook, emitted, rows };
  }

  it('brings back the saved filters and their chips, announced once', () => {
    const { c, notebook, emitted, rows } = make([
      { column: 'Zona', values: ['COSTA NORTE'] },
      { column: 'Total', min: 2 },
    ]);
    expect(c.chips.map((x) => x.text)).toEqual(['Zona: COSTA NORTE', 'Total: desde $ 2']);
    expect(emitted).toEqual([[{ column: 'Zona', values: ['COSTA NORTE'] }, { column: 'Total', min: 2 }]]);
    expect(rows).toEqual([{ rows: 386, total: 519 }]);
    expect(notebook.filteredCount).toHaveBeenCalledTimes(1);
  });

  it('a saved filter keeps filtering when its list of values cannot be loaded (slow server)', () => {
    const { c, emitted } = make([{ column: 'Zona', values: ['COSTA NORTE'] }], true);
    expect(emitted).toEqual([[{ column: 'Zona', values: ['COSTA NORTE'] }]]);
    expect(c.chips.map((x) => x.text)).toEqual(['Zona: COSTA NORTE']);
    expect(c.filters[0].error).toBeNull();
  });

  it('a damaged or foreign saved list gives no filters', () => {
    expect(make('basura').c.filters).toEqual([]);
    expect(make([{ column: 'NoExiste', values: ['x'] }]).c.filters).toEqual([]);
    expect(make([{ column: 'Total', values: ['x'] }]).c.filters).toEqual([]);
    expect(make([{ column: 'Fecha', from: '31/01/2026' }]).c.filters).toEqual([]);
  });

  it('validSavedFilters keeps only shapes that fit their column', () => {
    expect(
      validSavedFilters(
        [
          { column: 'Zona', values: ['A'], exclude: true },
          { column: 'Zona', values: ['B'] },
          { column: 'Fecha', to: '2026-02-01' },
          { column: 'Total' },
        ],
        PROFILE,
      ),
    ).toEqual([
      { column: 'Zona', values: ['A'], exclude: true },
      { column: 'Fecha', to: '2026-02-01' },
    ]);
  });
});

describe('ManualFiltersComponent sticky host', () => {
  it('gets the is-sticky class when pinned at the top of the step', () => {
    TestBed.configureTestingModule({
      declarations: [ManualFiltersComponent],
      imports: [FormsModule],
      providers: [{ provide: NotebookService, useValue: {} }],
    });
    const fixture = TestBed.createComponent(ManualFiltersComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('is-sticky')).toBeFalse();
    fixture.componentRef.setInput('sticky', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('is-sticky')).toBeTrue();
  });
});

describe('ManualFiltersComponent on a short screen', () => {
  let matches = true;
  let listener: ((e: MediaQueryListEvent) => void) | null = null;

  beforeEach(() => {
    matches = true;
    listener = null;
    spyOn(window, 'matchMedia').and.callFake(
      (query: string) =>
        ({
          matches: query === SHORT_SCREEN_QUERY ? matches : false,
          media: query,
          addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => (listener = l),
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    TestBed.configureTestingModule({
      declarations: [ManualFiltersComponent],
      imports: [FormsModule],
      providers: [{ provide: NotebookService, useValue: {} }],
    });
  });

  function make(sticky = true) {
    const fixture = TestBed.createComponent(ManualFiltersComponent);
    fixture.componentRef.setInput('sticky', sticky);
    fixture.componentRef.setInput('profile', { variable: 'df', rows: 519, columns: [{ name: 'Zona', type: 'categorica' }] });
    fixture.detectChanges();
    return fixture;
  }

  const panel = (el: HTMLElement) => el.querySelector<HTMLElement>('.manual-filters')!;

  it('the pinned part is one line with the active filters and "Editar filtros"; the panel stays closed', () => {
    const fixture = make();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.classList.contains('is-compact')).toBeTrue();
    expect(el.querySelector('.mf-bar')).not.toBeNull();
    expect(el.querySelector('.mf-bar')!.textContent).toContain('519 de 519 filas');
    expect(el.querySelector('.mf-bar')!.textContent).toContain('Sin filtros');
    expect(panel(el).hidden).toBeTrue();
    expect(el.querySelector('.btn-edit')!.textContent).toContain('Editar filtros');
    // A single live region announces the count.
    expect(el.querySelectorAll('[aria-live]').length).toBe(1);
  });

  it('Esc does nothing while the compact panel is closed', () => {
    const fixture = make();
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBeFalse();
    fixture.destroy();
  });

  it('"Editar filtros" opens the whole panel; Esc closes it and gives the focus back', fakeAsync(() => {
    const fixture = make();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('.btn-edit')!.click();
    fixture.detectChanges();
    tick();
    expect(panel(el).hidden).toBeFalse();
    expect(el.querySelector('.btn-edit')!.getAttribute('aria-expanded')).toBe('true');
    // The focus moved into the panel.
    expect(panel(el).contains(document.activeElement)).toBeTrue();
    // An Esc someone else already handled (a dialog) leaves the panel open.
    const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handled.preventDefault();
    document.dispatchEvent(handled);
    fixture.detectChanges();
    expect(panel(el).hidden).toBeFalse();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    tick();
    expect(panel(el).hidden).toBeTrue();
    expect(document.activeElement).toBe(el.querySelector('.btn-edit'));
  }));

  it('a tall screen keeps the full pinned panel; not pinned, no compact bar', () => {
    matches = false;
    let fixture = make();
    expect(fixture.nativeElement.querySelector('.mf-bar')).toBeNull();
    expect(panel(fixture.nativeElement).hidden).toBeFalse();
    matches = true;
    fixture = make(false);
    expect(fixture.nativeElement.querySelector('.mf-bar')).toBeNull();
  });

  it('growing the window back closes the compact mode', () => {
    const fixture = make();
    listener!({ matches: false } as MediaQueryListEvent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mf-bar')).toBeNull();
  });
});
