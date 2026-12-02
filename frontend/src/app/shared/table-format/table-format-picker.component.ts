import { Component, EventEmitter, Input, Output } from '@angular/core';

import { parseMoneyValue } from '../money-format';
import {
  formatLimit,
  INCOMPLETE_TRAFFIC_MESSAGE,
  isCompleteFormat,
  suggestThresholds,
  TABLE_FORMAT_KINDS,
  TableFormat,
  TableFormatKind,
  tableValues,
} from './table-format';

let nextId = 0;

/**
 * «Resaltar» de una tabla (13-3): Ninguno, Barras, Semáforo o Escala de
 * color; en el semáforo, los dos límites y «Rojo para los valores altos».
 * Emite el formato elegido (null = Ninguno); quien lo usa lo guarda.
 */
@Component({
  selector: 'app-table-format-picker',
  standalone: false,
  templateUrl: './table-format-picker.component.html',
  styleUrl: './table-format-picker.component.scss',
})
export class TableFormatPickerComponent {
  @Input() format: TableFormat | null | undefined = null;
  // La tabla en pantalla: de ahí salen los límites propuestos del semáforo.
  @Input() html: string | null | undefined = null;
  @Input() totalLabel: string | null | undefined = null;
  @Input() crossTable = false;
  @Output() formatChange = new EventEmitter<TableFormat | null>();

  readonly kinds = TABLE_FORMAT_KINDS;
  readonly incompleteMessage = INCOMPLETE_TRAFFIC_MESSAGE;
  readonly id = `tf-${++nextId}`;

  get kind(): TableFormatKind | null {
    return this.format?.kind ?? null;
  }

  get isTraffic(): boolean {
    return this.format?.kind === 'traffic';
  }

  get incomplete(): boolean {
    return this.isTraffic && !isCompleteFormat(this.format);
  }

  get low(): number | null {
    return this.format?.low ?? null;
  }

  get high(): number | null {
    return this.format?.high ?? null;
  }

  get highIsRed(): boolean {
    return this.format?.highIsRed !== false;
  }

  onKind(kind: TableFormatKind | null): void {
    if (!kind) {
      this.formatChange.emit(null);
      return;
    }
    if (kind !== 'traffic') {
      this.formatChange.emit({ kind });
      return;
    }
    // Semáforo sin límites: se proponen a 1/3 y 2/3 entre el mínimo y el
    // máximo visibles (la usuaria los cambia).
    const keep = this.format?.kind === 'traffic' ? this.format : null;
    const suggested = suggestThresholds(
      tableValues(this.html, { totalLabel: this.totalLabel, crossTable: this.crossTable }).values,
    );
    this.formatChange.emit({
      kind: 'traffic',
      low: keep?.low ?? suggested?.low ?? null,
      high: keep?.high ?? suggested?.high ?? null,
      highIsRed: keep?.highIsRed ?? true,
    });
  }

  /** El límite como lo escribe la contadora: "10.000.000", "1.234,5". */
  limitText(which: 'low' | 'high'): string {
    const value = which === 'low' ? this.low : this.high;
    return value === null ? '' : formatLimit(value, false);
  }

  /**
   * Un límite escrito con puntos de miles y coma decimal ("10.000.000",
   * "$ 1.234,5"). Se guarda al salir del campo o con Enter (no en cada
   * tecla: el tablero guarda y vuelve a pintar la tabla con cada cambio).
   */
  onLimit(which: 'low' | 'high', value: number | string | null): void {
    const parsed = typeof value === 'number' ? value : value === null ? NaN : parseMoneyValue(value);
    const limit = Number.isFinite(parsed) ? parsed : null;
    if (limit === (which === 'low' ? this.low : this.high)) {
      return;
    }
    this.formatChange.emit({ ...this.trafficBase(), [which]: limit });
  }

  onHighIsRed(value: boolean): void {
    this.formatChange.emit({ ...this.trafficBase(), highIsRed: value });
  }

  private trafficBase(): TableFormat {
    return {
      kind: 'traffic',
      low: this.low,
      high: this.high,
      highIsRed: this.highIsRed,
    };
  }
}
