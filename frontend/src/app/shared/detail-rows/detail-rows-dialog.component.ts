import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, Input, OnDestroy, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';

import { DetailRowsResult, ManualFilter } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { looksLikeMoney } from '../money-format';
import { formatValue } from '../pareto-data';
import { localDate, readBlobMessage, saveBlob } from '../save-blob';

/** What the dialog opens on: the title, every filter (active + groups) and the column it adds up. */
export interface DetailOpen {
  title: string;
  filters: ManualFilter[];
  valueColumn: string | null;
}

// A date the backend sends as ISO text ("2026-03-01T00:00:00.000").
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0+)?Z?$/;

/**
 * "Ver las filas" of a figure: the rows of the file behind one bar, cell or
 * category, with the active filters - how many they are, their total to the
 * peso (the same number that was clicked), the first 100 rows and a button
 * that downloads them all to Excel (sheets "Datos" and "Filtros"). A native
 * modal <dialog>: Esc or a click on the backdrop closes it; an error stays
 * inside it with "Reintentar". One instance, owned by the screen.
 */
@Component({
  selector: 'app-detail-rows-dialog',
  standalone: false,
  templateUrl: './detail-rows-dialog.component.html',
  styleUrl: './detail-rows-dialog.component.scss',
})
export class DetailRowsDialogComponent implements OnDestroy {
  @Input() variable: string | null = null;

  @ViewChild('dialogEl') private dialogEl?: ElementRef<HTMLDialogElement>;

  current: DetailOpen | null = null;
  loading = false;
  error: string | null = null;
  result: DetailRowsResult | null = null;
  exporting = false;
  exportError: string | null = null;
  readonly uid = `det-${Math.random().toString(36).slice(2, 9)}`;
  // When it last closed (ms): an Esc in full screen may close it and leave
  // full screen in the same press - the screen keeps presenting then.
  lastClosedAt = 0;

  private sub?: Subscription;
  private exportSub?: Subscription;
  private exportAttempt = 0;

  constructor(private notebook: NotebookService) {}

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.exportSub?.unsubscribe();
  }

  get isOpen(): boolean {
    return !!this.current;
  }

  /** Open now, or closed by the Esc that is still being handled. */
  justUsed(windowMs = 600): boolean {
    return this.isOpen || Date.now() - this.lastClosedAt < windowMs;
  }

  open(request: DetailOpen): void {
    this.current = request;
    this.exportSub?.unsubscribe();
    this.exporting = false;
    this.exportError = null;
    const dialog = this.dialogEl?.nativeElement;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    this.load();
  }

  close(): void {
    const dialog = this.dialogEl?.nativeElement;
    if (dialog?.open) {
      dialog.close();
    }
    // Right away (the native close event comes a task later; cleaning up twice is harmless).
    this.onClosed();
  }

  /** The <dialog> closed (Esc, the button or the backdrop). */
  onClosed(): void {
    if (this.current) {
      this.lastClosedAt = Date.now();
    }
    this.sub?.unsubscribe();
    this.exportSub?.unsubscribe();
    this.exportAttempt++; // a late Excel error belongs to the closed dialog
    this.current = null;
    this.result = null;
    this.loading = false;
    this.error = null;
    this.exporting = false;
    this.exportError = null;
  }

  onDialogClick(event: MouseEvent): void {
    // A click on the backdrop lands on the <dialog> element itself.
    if (event.target === this.dialogEl?.nativeElement) {
      this.close();
    }
  }

  retry(): void {
    this.load();
  }

  private load(): void {
    const req = this.current;
    this.sub?.unsubscribe();
    this.result = null;
    this.error = null;
    if (!req || !this.variable) {
      this.error = 'La sesión se reinició: vuelve a subir el archivo.';
      return;
    }
    this.loading = true;
    this.sub = this.notebook.detailRows(this.variable, req.filters, req.valueColumn).subscribe({
      next: (res) => {
        this.loading = false;
        const data = res.data ?? null;
        if (!data || data.error || data.rows === null) {
          this.error = data?.error?.message
            ? `No se pudieron traer las filas: ${data.error.message}`
            : 'No se pudieron traer las filas. Inténtalo otra vez.';
          return;
        }
        this.result = data;
      },
      error: (err: HttpErrorResponse) => {
        this.loading = false;
        this.error =
          (typeof err.error?.message === 'string' ? err.error.message : null) ??
          'No se pudieron traer las filas. Revisa tu conexión e inténtalo otra vez.';
      },
    });
  }

  // --- what the dialog shows -------------------------------------------------

  get records(): Record<string, unknown>[] {
    return this.result?.records ?? [];
  }

  get columns(): string[] {
    const keys: string[] = [];
    for (const record of this.records) {
      for (const key of Object.keys(record)) {
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
    }
    return keys;
  }

  get rowCount(): number {
    return this.result?.rows ?? 0;
  }

  get rowsText(): string {
    const n = this.rowCount;
    return `${n.toLocaleString('es-CO')} ${n === 1 ? 'fila' : 'filas'}`;
  }

  /** "Total $ 152.340.000" / "Suma de Kilos: 1.234", or null without a sum. */
  get totalText(): string | null {
    const sum = this.result?.sum;
    const column = this.current?.valueColumn ?? null;
    if (sum === null || sum === undefined || !column) {
      return null;
    }
    const value = formatValue(sum, column);
    return looksLikeMoney(column) ? `Total ${value}` : `Suma de ${column}: ${value}`;
  }

  /** "Se muestran 100 de 5.000; el Excel trae todas", only when cut. */
  get cutNotice(): string | null {
    const shown = this.records.length;
    const all = this.rowCount;
    if (!this.result || shown >= all) {
      return null;
    }
    return `Se muestran ${shown.toLocaleString('es-CO')} de ${all.toLocaleString('es-CO')}; el Excel trae todas.`;
  }

  isNumber(value: unknown): boolean {
    return typeof value === 'number' && Number.isFinite(value);
  }

  /** A cell for the eye: pesos in money columns, Spanish numbers, plain dates. */
  formatCell(value: unknown, column: string): string {
    if (value === null || value === undefined) {
      return '';
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        return '';
      }
      return looksLikeMoney(column)
        ? formatValue(value, column)
        : value.toLocaleString('es-CO', { maximumFractionDigits: 2 });
    }
    const text = String(value);
    const date = ISO_DATE.exec(text);
    return date ? `${date[3]}/${date[2]}/${date[1]}` : text;
  }

  // --- Excel -------------------------------------------------------------------

  downloadExcel(): void {
    const req = this.current;
    if (!req || !this.variable || this.exporting || !this.rowCount) {
      return;
    }
    this.exporting = true;
    this.exportError = null;
    const attempt = ++this.exportAttempt;
    this.exportSub?.unsubscribe();
    // Only filters: the download is the rows ("Datos") and the filters with
    // the group ("Filtros").
    this.exportSub = this.notebook.exportExcel({ variable: this.variable, filters: req.filters }).subscribe({
      next: (blob) => {
        this.exporting = false;
        saveBlob(blob, `filas-${localDate()}.xlsx`);
      },
      error: (err: { error?: unknown }) => {
        this.exporting = false;
        readBlobMessage(err?.error).then((message) => {
          if (attempt === this.exportAttempt) {
            this.exportError = message ?? 'No se pudo generar el Excel. Inténtalo otra vez.';
          }
        });
      },
    });
  }
}
