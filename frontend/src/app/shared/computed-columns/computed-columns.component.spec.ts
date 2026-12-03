import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SimpleChange } from '@angular/core';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';

import { ComputedColumnDef } from '../../models/api.models';
import { setMoneyColumns } from '../money-format';
import { ComputedColumnsComponent, joinUsers, PREVIEW_DELAY_MS } from './computed-columns.component';

const PROFILE = {
  variable: 'df',
  columns: [
    { name: 'Zona', type: 'categorica' as const },
    { name: 'Saldo', type: 'numerica' as const },
    { name: 'Valor', type: 'numerica' as const },
    { name: 'F.Vencto', type: 'fecha' as const },
  ],
};
const NETO: ComputedColumnDef = { name: 'Neto', op: 'subtract', a: 'Saldo', b: 'Valor', role: 'metrica', money: true };

const preview = (records: object[], notes: string[] = []) => ({
  success: true,
  status: 200,
  message: 'ok',
  data: { records, notes, error: null },
});

describe('ComputedColumnsComponent (13-6)', () => {
  let fixture: ComponentFixture<ComputedColumnsComponent>;
  let c: ComputedColumnsComponent;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [ComputedColumnsComponent],
      imports: [FormsModule],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(ComputedColumnsComponent);
    c = fixture.componentInstance;
    c.profile = PROFILE;
    fixture.detectChanges();
    http = TestBed.inject(HttpTestingController);
    setMoneyColumns(['Saldo', 'Valor']);
  });

  afterEach(() => {
    c.close();
    http.verify();
    setMoneyColumns(null);
  });

  const previewReq = () => http.expectOne((r) => r.url.endsWith('/computed-columns/preview'));

  it('agregar: valores por defecto, vista previa tras la espera y nada se crea hasta «Crear columna»', fakeAsync(() => {
    const saved: ComputedColumnDef[][] = [];
    c.save.subscribe((list) => saved.push(list));
    c.openNew();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog').open).toBeTrue();
    expect([c.op, c.a, c.b, c.name, c.money]).toEqual(['subtract', 'Saldo', 'Valor', 'Saldo − Valor', true]);
    tick(0);
    const first = previewReq();
    expect(first.request.body).toEqual(jasmine.objectContaining({ variable: 'df', index: 0 }));
    first.flush(preview([{ a: '353', b: '145635', resultado: -145282 }]));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('$ -145.282');

    // Cambiar la fórmula: espera 300 ms y solo vale la última petición.
    c.setOp('percent');
    tick(PREVIEW_DELAY_MS - 1);
    http.expectNone((r) => r.url.endsWith('/computed-columns/preview'));
    c.setOp('divide');
    tick(PREVIEW_DELAY_MS);
    const last = previewReq();
    expect(last.request.body.columns[0]).toEqual(jasmine.objectContaining({ op: 'divide', name: 'Saldo ÷ Valor' }));
    last.flush(preview([{ a: '1', b: '0', resultado: null }], ['1 fila queda vacía porque Valor es 0']));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('(vacía)');
    expect(fixture.nativeElement.textContent).toContain('1 fila queda vacía porque Valor es 0');
    expect(saved).toEqual([]);
    http.expectNone((r) => r.url.endsWith('/computed-columns'));

    c.submit();
    expect(saved.length).toBe(1);
    expect(saved[0][0]).toEqual(jasmine.objectContaining({ name: 'Saldo ÷ Valor', op: 'divide', money: false }));
  }));

  it('se cierra cuando la pantalla termina sin error; con error sigue abierto y lo muestra', fakeAsync(() => {
    c.openNew();
    tick(0);
    previewReq().flush(preview([]));
    c.submit();
    c.saving = true;
    c.ngOnChanges({ saving: new SimpleChange(false, true, false) });
    c.saving = false;
    c.saveError = 'Ya hay una columna llamada «Saldo − Valor»: elige otro nombre.';
    c.ngOnChanges({ saving: new SimpleChange(true, false, false) });
    fixture.detectChanges();
    expect(c.editing).toBe(-1);
    expect(fixture.nativeElement.textContent).toContain('elige otro nombre');
    c.saveError = null;
    c.submit();
    c.saving = true;
    c.ngOnChanges({ saving: new SimpleChange(false, true, false) });
    c.saving = false;
    c.ngOnChanges({ saving: new SimpleChange(true, false, false) });
    expect(c.editing).toBeNull();
  }));

  it('nombre inválido: no guarda y lo dice junto al campo', fakeAsync(() => {
    const saved: ComputedColumnDef[][] = [];
    c.save.subscribe((list) => saved.push(list));
    c.openNew();
    tick(0);
    previewReq().flush(preview([]));
    for (const [name, text] of [
      ['', 'Escribe un nombre'],
      ['saldo', 'Ya hay una columna llamada «Saldo»'],
      ['Total General', '«Total general» es un nombre'],
    ]) {
      c.setName(name);
      expect(c.saveBlockedReason).toContain(text);
      c.submit();
    }
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-invalid="true"]')).not.toBeNull();
    expect(saved).toEqual([]);
    c.setName("x'); import os #");
    expect(c.saveBlockedReason).toBeNull();
  }));

  it('sin columnas de fecha, «Días entre fechas» está deshabilitada con el motivo', () => {
    c.profile = { variable: 'df', columns: PROFILE.columns.filter((col) => col.type !== 'fecha') };
    expect(c.opBlockedReason('days')).toBe('Tu archivo no tiene columnas de fecha.');
    c.openNew();
    c.setOp('days');
    expect(c.op).toBe('subtract');
    c.close();
  });

  it('días: «Hoy» preseleccionada, nombre sugerido y nunca dinero', fakeAsync(() => {
    c.openNew();
    c.setOp('days');
    expect([c.a, c.untilKind, c.name, c.money]).toEqual(['F.Vencto', 'today', 'Días desde F.Vencto hasta hoy', false]);
    c.setUntilKind('date');
    c.setUntilDate('2026-10-31');
    expect(c.name).toBe('Días desde F.Vencto hasta el 31/10/2026');
    tick(PREVIEW_DELAY_MS);
    const req = previewReq();
    expect(req.request.body.columns[0].until).toEqual({ kind: 'date', date: '2026-10-31' });
    req.flush(preview([]));
  }));

  it('error de la vista previa con Reintentar', fakeAsync(() => {
    c.openNew();
    tick(0);
    previewReq().flush({ success: false, message: 'La sesión se reinició, vuelve a subir el archivo.' }, { status: 409, statusText: 'x' });
    fixture.detectChanges();
    expect(c.previewError).toContain('reinició');
    const retry = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) => b.textContent?.includes('Reintentar'));
    retry.click();
    tick(0);
    previewReq().flush(preview([]));
    expect(c.previewError).toBeNull();
  }));

  it('en uso: borrar se bloquea nombrando a quién la usa; renombrar también, editar la fórmula no', fakeAsync(() => {
    const saved: ComputedColumnDef[][] = [];
    c.save.subscribe((list) => saved.push(list));
    c.columns = [NETO];
    c.usage = (name) => (name === 'Neto' ? ['el filtro «Neto»', 'la pieza «Neto por zona»'] : []);
    c.remove(0);
    fixture.detectChanges();
    expect(saved).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('No se puede borrar «Neto»: la usa el filtro «Neto» y la pieza «Neto por zona»');

    c.openEdit(0);
    tick(0);
    previewReq().flush(preview([]));
    c.setName('Neto 2');
    expect(c.saveBlockedReason).toContain('No se puede cambiar el nombre');
    c.setName('Neto');
    c.setOp('add');
    tick(PREVIEW_DELAY_MS);
    previewReq().flush(preview([]));
    c.submit();
    expect(saved[0]).toEqual([{ ...NETO, op: 'add' }]);

    c.usage = () => [];
    c.remove(0);
    expect(saved[1]).toEqual([]);
  }));

  it('en uso: cambiar «Uso» (número ↔ grupo) se bloquea diciendo quién la usa', fakeAsync(() => {
    c.columns = [NETO];
    c.usage = (name) => (name === 'Neto' ? ['el filtro «Neto»'] : []);
    c.openEdit(0);
    tick(0);
    previewReq().flush(preview([]));
    c.role = 'dimension';
    expect(c.saveBlockedReason).toBe('No se puede cambiar el uso: la usa el filtro «Neto».');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No se puede cambiar el uso');
    c.role = 'metrica';
    expect(c.saveBlockedReason).toBeNull();
    c.usage = () => [];
    c.role = 'dimension';
    expect(c.saveBlockedReason).toBeNull();
  }));

  it('la vista previa muestra el resultado como las tablas; el nombre admite hasta 60 caracteres', fakeAsync(() => {
    c.openNew();
    tick(0);
    previewReq().flush(preview([]));
    c.setOp('percent');
    c.money = false;
    expect(c.resultText(25)).toBe('25');
    c.money = true;
    expect(c.resultText(1234.4)).toBe('$ 1.234');
    expect(c.resultText(null)).toBe('(vacía)');
    tick(PREVIEW_DELAY_MS);
    previewReq().flush(preview([]));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog input[type="text"]').getAttribute('maxlength')).toBe('60');
  }));

  it('una calculada solo puede usar las anteriores', () => {
    c.profile = { ...PROFILE, columns: [...PROFILE.columns, { name: 'Neto', type: 'numerica', computed: true }] };
    c.columns = [NETO];
    c.openEdit(0);
    expect(c.numberColumns).toEqual(['Saldo', 'Valor']);
    c.close();
    c.openNew();
    expect(c.numberColumns).toEqual(['Saldo', 'Valor', 'Neto']);
    c.close();
    http.match(() => true);
  });

  it('joinUsers une con comas y «y»', () => {
    expect(joinUsers(['a'])).toBe('a');
    expect(joinUsers(['a', 'b', 'c'])).toBe('a, b y c');
  });
});
