import { Component, ElementRef, EventEmitter, Output, ViewChild } from '@angular/core';

import { BoardFileRead, BoardPlan, planSummary, savedOnText } from '../dashboard-board/board-file';

/**
 * «Abrir tablero guardado» (13-8): el resumen antes de abrir. Dice si el
 * Excel coincide con el tablero o qué cambia (columnas que faltan o sobran,
 * tipos, filas, lo que se omite), avisa si se reemplaza el tablero actual y
 * ofrece «Abrir» y «Cancelar». Un archivo que no sirve muestra solo el error.
 * <dialog> nativo modal: Esc o un clic en el fondo cierran sin cambiar nada.
 */
@Component({
  selector: 'app-board-file-dialog',
  standalone: false,
  templateUrl: './board-file-dialog.component.html',
  styleUrl: './board-file-dialog.component.scss',
})
export class BoardFileDialogComponent {
  @Output() accept = new EventEmitter<BoardPlan>();
  @Output() cancel = new EventEmitter<void>();

  @ViewChild('dialogEl') private dialogEl?: ElementRef<HTMLDialogElement>;

  error: string | null = null;
  plan: BoardPlan | null = null;
  summary: string[] = [];
  // «Guardado el 3 de diciembre de 2026.»: qué mes se va a abrir.
  savedOn: string | null = null;
  // Piezas del tablero que hay ahora (se reemplazan al abrir).
  replacing = 0;
  isOpen = false;
  readonly uid = `bfd-${Math.random().toString(36).slice(2, 9)}`;

  open(read: BoardFileRead, currentPieces: number): void {
    this.error = read.ok ? null : read.error;
    this.plan = read.ok ? read.plan : null;
    this.summary = read.ok ? planSummary(read.plan) : [];
    this.savedOn = read.ok ? savedOnText(read.plan) : null;
    this.replacing = currentPieces;
    this.isOpen = true;
    const dialog = this.dialogEl?.nativeElement;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    // El foco va a la acción («Abrir», o «Cancelar»/«Cerrar» si no se puede),
    // no a la X: el contenido se pinta después de abrir el diálogo.
    setTimeout(() => this.focusAction());
  }

  private focusAction(): void {
    const dialog = this.dialogEl?.nativeElement;
    if (!dialog?.open) {
      return;
    }
    const target =
      dialog.querySelector<HTMLButtonElement>('.dlg-foot .btn-primary:not([disabled])') ??
      dialog.querySelector<HTMLButtonElement>('.dlg-foot .btn-secondary');
    target?.focus();
  }

  get replaceText(): string | null {
    if (!this.plan || !this.replacing) {
      return null;
    }
    return this.replacing === 1
      ? 'Se reemplazará la pieza de tu tablero actual.'
      : `Se reemplazarán las ${this.replacing} piezas de tu tablero actual.`;
  }

  get piecesText(): string | null {
    const n = this.plan?.piezas.length ?? 0;
    if (!this.plan || this.plan.bloqueado) {
      return null;
    }
    return n === 1 ? 'Se abrirá 1 pieza.' : `Se abrirán ${n} piezas.`;
  }

  get canOpen(): boolean {
    return !!this.plan && !this.plan.bloqueado;
  }

  onAccept(): void {
    const plan = this.plan;
    if (!plan || plan.bloqueado) {
      return;
    }
    this.close(false);
    this.accept.emit(plan);
  }

  /** «Cancelar», la X, Esc o el fondo: nada cambia. */
  close(notify = true): void {
    const wasOpen = this.isOpen;
    this.isOpen = false;
    this.plan = null;
    this.error = null;
    this.summary = [];
    this.savedOn = null;
    const dialog = this.dialogEl?.nativeElement;
    if (dialog?.open) {
      dialog.close();
    }
    if (notify && wasOpen) {
      this.cancel.emit();
    }
  }

  /** El <dialog> se cerró solo (Esc). */
  onClosed(): void {
    if (this.isOpen) {
      this.close();
    }
  }

  // Dónde empezó el clic: una selección de texto que termina en el fondo no cierra.
  private pressedOnBackdrop = false;

  onDialogPointerDown(event: MouseEvent): void {
    this.pressedOnBackdrop = event.target === this.dialogEl?.nativeElement;
  }

  onDialogClick(event: MouseEvent): void {
    const onBackdrop = event.target === this.dialogEl?.nativeElement;
    const pressed = this.pressedOnBackdrop;
    this.pressedOnBackdrop = false;
    if (onBackdrop && pressed) {
      this.close();
    }
  }
}
