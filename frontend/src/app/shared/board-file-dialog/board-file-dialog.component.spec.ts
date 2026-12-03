import { fakeAsync, TestBed, tick } from '@angular/core/testing';

import { BoardPlan } from '../dashboard-board/board-file';
import { SharedModule } from '../shared-module';
import { BoardFileDialogComponent } from './board-file-dialog.component';

function plan(extra: Partial<BoardPlan> = {}): BoardPlan {
  return {
    calculadas: [],
    roles: [],
    dinero: [],
    conocidas: [],
    tipoReporte: null,
    filtros: [],
    piezas: [{ id: 'a', kind: 'note', title: 'Nota', text: '', x: 0, y: 0, w: 4, h: 2 }],
    diferencias: { faltan: [], sobran: [], tipo: [], filas: null },
    omitidas: [],
    descartadas: 0,
    coincide: true,
    guardado: null,
    bloqueado: null,
    ...extra,
  };
}

describe('BoardFileDialogComponent', () => {
  function create() {
    TestBed.configureTestingModule({ imports: [SharedModule] });
    const fixture = TestBed.createComponent(BoardFileDialogComponent);
    fixture.detectChanges();
    return { fixture, c: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  afterEach(() => {
    document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close());
  });

  it('says the Excel matches, warns about the replaced pieces and opens on «Abrir»', () => {
    const { fixture, c, el } = create();
    let accepted: BoardPlan | null = null;
    c.accept.subscribe((p) => (accepted = p));
    const p = plan();
    c.open({ ok: true, plan: p }, 5);
    fixture.detectChanges();
    expect(el.textContent).toContain('El Excel coincide con el tablero.');
    expect(el.textContent).toContain('Se reemplazarán las 5 piezas de tu tablero actual.');
    const open = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Abrir')!;
    expect(open.disabled).toBeFalse();
    open.click();
    expect(accepted!).toBe(p);
    expect(c.isOpen).toBeFalse();
  });

  it('lists the differences and blocks «Abrir» when no piece is left', () => {
    const { fixture, c, el } = create();
    c.open(
      {
        ok: true,
        plan: plan({
          coincide: false,
          piezas: [],
          bloqueado: 'Este Excel no tiene las columnas que usa el tablero.',
          diferencias: { faltan: ['Zona'], sobran: [], tipo: [], filas: { guardado: 519, actual: 530 } },
        }),
      },
      0,
    );
    fixture.detectChanges();
    expect(el.textContent).toContain('Este Excel no tiene las columnas que usa el tablero.');
    expect(el.textContent).toContain('«Zona»');
    expect(el.textContent).toContain('el tablero se guardó con 519 filas y este archivo tiene 530');
    const open = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Abrir')!;
    expect(open.disabled).toBeTrue();
  });

  it('a damaged file shows only its error', () => {
    const { fixture, c, el } = create();
    c.open({ ok: false, error: 'Este archivo no es un tablero guardado.' }, 2);
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Este archivo no es un tablero guardado.');
    expect([...el.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Abrir')).toBeFalse();
  });

  it('«Cancelar» and Esc close without opening', () => {
    const { fixture, c, el } = create();
    let accepted = false;
    let cancelled = 0;
    c.accept.subscribe(() => (accepted = true));
    c.cancel.subscribe(() => cancelled++);
    c.open({ ok: true, plan: plan() }, 0);
    fixture.detectChanges();
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancelar')!.click();
    expect(c.isOpen).toBeFalse();
    c.open({ ok: true, plan: plan() }, 0);
    fixture.detectChanges();
    // Esc: the native <dialog> closes and fires «close».
    el.querySelector('dialog')!.dispatchEvent(new Event('close'));
    expect(c.isOpen).toBeFalse();
    expect(cancelled).toBe(2);
    expect(accepted).toBeFalse();
  });

  it('shows when the board was saved and focuses «Abrir», not the X', fakeAsync(() => {
    const { fixture, c, el } = create();
    c.open({ ok: true, plan: plan({ guardado: '2026-12-03T10:00:00.000Z' }) }, 0);
    fixture.detectChanges();
    tick();
    expect(el.textContent).toContain('Guardado el');
    expect(el.textContent).toContain('2026');
    expect(document.activeElement?.textContent?.trim()).toBe('Abrir');
  }));

  it('a selection that ends on the backdrop does not close; a click on the backdrop does', () => {
    const { fixture, c, el } = create();
    c.open({ ok: true, plan: plan() }, 0);
    fixture.detectChanges();
    const dialog = el.querySelector('dialog')!;
    const inside = el.querySelector('.dlg-body')!;
    inside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.isOpen).toBeTrue();
    dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(c.isOpen).toBeFalse();
  });
});
