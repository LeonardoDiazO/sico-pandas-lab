import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { setMoneyColumns } from '../money-format';
import { DetailRowsDialogComponent } from './detail-rows-dialog.component';

const FILTERS = [
  { column: 'Zona', values: ['COSTA NORTE'] },
  { column: 'Vendedor', group: 'X' },
];

function okRows(data: object) {
  return {
    success: true,
    status: 200,
    message: 'ok',
    data: { rows: 2, total: 10, sum: 152340000.4, records: [], notes: [], error: null, ...data },
  };
}

describe('DetailRowsDialogComponent', () => {
  let fixture: ComponentFixture<DetailRowsDialogComponent>;
  let c: DetailRowsDialogComponent;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [DetailRowsDialogComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(DetailRowsDialogComponent);
    c = fixture.componentInstance;
    c.variable = 'df';
    fixture.detectChanges();
    http = TestBed.inject(HttpTestingController);
    setMoneyColumns(['Saldo']);
  });

  afterEach(() => {
    c.close();
    http.verify();
    setMoneyColumns(null);
  });

  function dialog(): HTMLDialogElement {
    return fixture.nativeElement.querySelector('dialog');
  }

  it('asks for the rows with every filter and shows count, total to the peso and the rows', () => {
    c.open({ title: 'Vendedor = X', filters: FILTERS, valueColumn: 'Saldo' });
    fixture.detectChanges();
    expect(dialog().open).toBeTrue();
    const req = http.expectOne((r) => r.url.endsWith('/detail-rows'));
    expect(req.request.body).toEqual({ variable: 'df', filters: FILTERS, valueColumn: 'Saldo' });
    req.flush(
      okRows({
        records: [
          { Vendedor: 'X', Saldo: 152340000.4, Fecha: '2026-03-01T00:00:00.000', Kilos: 1234.5 },
          { Vendedor: 'X', Saldo: null, Fecha: null, Kilos: 2 },
        ],
      }),
    );
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(c.rowsText).toBe('2 filas');
    expect(c.totalText).toBe('Total $ 152.340.000');
    expect(text).toContain('Total $ 152.340.000');
    expect(text).toContain('01/03/2026');
    expect(text).toContain('1.234,5');
    expect(c.cutNotice).toBeNull();
    expect(text).toContain('Descargar estas filas en Excel');
  });

  it('says when the list is cut and that the Excel brings them all', () => {
    c.open({ title: 'Zona = A', filters: [], valueColumn: null });
    const records = Array.from({ length: 100 }, (_v, i) => ({ Fila: i }));
    http.expectOne((r) => r.url.endsWith('/detail-rows')).flush(okRows({ rows: 5000, sum: null, records }));
    fixture.detectChanges();
    expect(c.cutNotice).toBe('Se muestran 100 de 5.000; el Excel trae todas.');
    expect(c.totalText).toBeNull();
  });

  it('a slow or failed server keeps the dialog open with "Reintentar"', () => {
    c.open({ title: 'Zona = A', filters: [], valueColumn: 'Saldo' });
    http
      .expectOne((r) => r.url.endsWith('/detail-rows'))
      .flush({ message: 'La sesión no respondió a tiempo.' }, { status: 504, statusText: 'Timeout' });
    fixture.detectChanges();
    expect(dialog().open).toBeTrue();
    expect(c.error).toBe('La sesión no respondió a tiempo.');
    const retry = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(
      (b) => b.textContent?.includes('Reintentar'),
    )!;
    retry.click();
    http.expectOne((r) => r.url.endsWith('/detail-rows')).flush(okRows({}));
    expect(c.error).toBeNull();
    expect(c.result?.rows).toBe(2);
  });

  it('downloads the same filters to Excel (Datos + Filtros)', () => {
    spyOn(URL, 'createObjectURL').and.returnValue('blob:x');
    const click = spyOn(HTMLAnchorElement.prototype, 'click');
    c.open({ title: 'Vendedor = X', filters: FILTERS, valueColumn: 'Saldo' });
    http.expectOne((r) => r.url.endsWith('/detail-rows')).flush(okRows({ records: [{ A: 1 }] }));
    c.downloadExcel();
    const req = http.expectOne((r) => r.url.endsWith('/export-excel'));
    expect(req.request.body).toEqual(jasmine.objectContaining({ variable: 'df', filters: FILTERS }));
    expect(req.request.body.groupColumns).toBeUndefined();
    req.flush(new Blob(['x']));
    expect(c.exporting).toBeFalse();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('closing (Esc, button, backdrop) clears it and remembers when', () => {
    c.open({ title: 'Zona = A', filters: [], valueColumn: null });
    http.expectOne((r) => r.url.endsWith('/detail-rows')).flush(okRows({}));
    expect(c.justUsed()).toBeTrue();
    c.close();
    expect(dialog().open).toBeFalse();
    expect(c.isOpen).toBeFalse();
    expect(c.justUsed()).toBeTrue(); // the same Esc may still be handled elsewhere
    expect(c.justUsed(-1)).toBeFalse();
  });
});
