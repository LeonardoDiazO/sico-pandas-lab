import { HttpErrorResponse } from '@angular/common/http';
import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { Subscription } from 'rxjs';

import {
  ExplainChangeRequest,
  ExplainChangeResult,
  ExplainDimension,
  ExplainGroup,
} from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';

// Siempre visible encima del resultado: describe los datos, no da causas.
export const EXPLAIN_NOTICE =
  'Esto muestra dónde cambiaron las cifras entre los dos cortes; no dice por qué. ' +
  'Las causas hay que confirmarlas con quien conoce la operación.';
export const NO_CHANGE_TEXT = 'Los dos cortes dan lo mismo en las columnas elegidas; no hay nada que explicar.';
export const BALANCED_TEXT = 'El total casi no cambió: hubo subidas y bajadas que se compensaron.';
export const NOTHING_ANALYSED_TEXT =
  'No se pudo analizar ninguna columna: abajo, en «No se analizaron», está la razón de cada una.';
// Columnas abiertas al llegar el resultado (las más concentradas).
export const OPEN_COLUMNS = 3;

const STATE_TEXT: Record<string, string> = { nuevo: 'nuevo', ya_no_esta: 'ya no está' };

/** "$ 1.234" (pesos) o "1.234,5" (otro número), sin signo. */
export function amountText(value: number, money: boolean): string {
  const abs = Math.abs(value);
  return money
    ? `$ ${Math.round(abs).toLocaleString('es-CO')}`
    : abs.toLocaleString('es-CO', { maximumFractionDigits: 2 });
}

/** Un valor de un corte: "$ 1.234", "-$ 50" o "12 filas" en un conteo. */
export function valueText(value: number | null, money: boolean, count: boolean): string {
  if (value === null) {
    return '—';
  }
  const text = amountText(value, money);
  const sign = value < 0 ? '-' : '';
  if (count) {
    return `${sign}${text} ${Math.abs(value) === 1 ? 'fila' : 'filas'}`;
  }
  return `${sign}${text}`;
}

/** El valor tal como se ve (pesos sin decimales, otros con 2): el signo y
 *  la flecha salen de aquí, así un cambio de 0,3 pesos no dice "+$ 0". */
export function shownValue(value: number, money: boolean): number {
  return money ? Math.round(value) : Math.round(value * 100) / 100;
}

/** Un cambio con su signo: "+$ 1.234", "−$ 50", "+12 filas", "0". */
export function changeText(value: number | null, money: boolean, count: boolean): string {
  if (value === null) {
    return '—';
  }
  const shown = shownValue(value, money);
  const sign = shown > 0 ? '+' : shown < 0 ? '−' : '';
  const text = amountText(value, money);
  if (count) {
    return `${sign}${text} ${Math.abs(value) === 1 ? 'fila' : 'filas'}`;
  }
  return `${sign}${text}`;
}

export function percentText(value: number | null, signed = false): string {
  if (value === null) {
    return 'sin base';
  }
  const sign = signed && value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toLocaleString('es-CO', { maximumFractionDigits: 1 })} %`;
}

/**
 * «Explicar este cambio» (13-5): dónde se movió la cifra de una comparación
 * de dos cortes (13-4), columna por columna. Las columnas llegan ordenadas
 * de la más a la menos concentrada; cada una muestra sus mayores subidas y
 * bajadas, y el resto, que juntos cuadran con el cambio total. Describe los
 * datos y nunca da causas (el aviso fijo lo dice).
 */
@Component({
  selector: 'app-explain-change',
  standalone: false,
  templateUrl: './explain-change.component.html',
  styleUrl: './explain-change.component.scss',
})
export class ExplainChangeComponent implements OnChanges, OnDestroy {
  @Input() request: ExplainChangeRequest | null = null;
  // Qué se explica: "el total" o "Zona = COSTA NORTE".
  @Input() subject = 'el total';
  @Output() closed = new EventEmitter<void>();
  // 409: los datos ya no están en la sesión (Reintentar no lo arregla);
  // lleva el mensaje del servidor.
  @Output() lost = new EventEmitter<string>();

  readonly notice = EXPLAIN_NOTICE;
  readonly noChangeText = NO_CHANGE_TEXT;
  readonly balancedText = BALANCED_TEXT;
  readonly nothingAnalysedText = NOTHING_ANALYSED_TEXT;
  readonly uid = `ex-${Math.random().toString(36).slice(2, 9)}`;

  loading = false;
  error: string | null = null;
  // Falso tras un 409: volver a pedir lo mismo fallaría igual.
  retryable = true;
  result: ExplainChangeResult | null = null;
  showAll = false;

  private sub?: Subscription;

  constructor(private notebook: NotebookService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['request']) {
      this.load();
    }
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  load(): void {
    this.sub?.unsubscribe();
    this.result = null;
    this.error = null;
    this.retryable = true;
    this.showAll = false;
    if (!this.request) {
      this.loading = false;
      return;
    }
    this.loading = true;
    this.sub = this.notebook.explainChange(this.request).subscribe({
      next: (res) => {
        this.loading = false;
        const data = res.data ?? null;
        if (!data || data.error) {
          this.error = 'No se pudo explicar el cambio. Inténtalo otra vez.';
          return;
        }
        this.result = data;
      },
      error: (err: HttpErrorResponse) => {
        this.loading = false;
        const message = (err?.error as { message?: unknown } | null)?.message;
        this.error =
          typeof message === 'string' && message
            ? message
            : 'No se pudo explicar el cambio. Revisa tu conexión e inténtalo otra vez.';
        if (err?.status === 409) {
          this.retryable = false;
          this.lost.emit(this.error);
        }
      },
    });
  }

  retry(): void {
    this.load();
  }

  close(): void {
    this.sub?.unsubscribe();
    this.closed.emit();
  }

  // --- textos ---------------------------------------------------------------

  get count(): boolean {
    return this.request?.agg === 'count';
  }

  get money(): boolean {
    return !!this.result?.money && !this.count;
  }

  get labels(): [string, string] {
    const l = this.result?.labels ?? [];
    return [l[0] ?? this.request?.before.label ?? 'Corte 1', l[1] ?? this.request?.after.label ?? 'Corte 2'];
  }

  /** «Antes («Oct») $ X → Después («Nov») $ Y: cambio −$ Z (−N %)». */
  get headline(): string {
    const r = this.result;
    if (!r) {
      return '';
    }
    const [l1, l2] = this.labels;
    let text =
      `Antes («${l1}») ${this.value(r.before)} → Después («${l2}») ${this.value(r.after)}: ` +
      `cambio ${this.change(r.change)}`;
    if (r.change !== null && r.change !== 0) {
      text += r.changePct === null ? ' (sin base: antes era cero)' : ` (${percentText(r.changePct, true)})`;
    }
    return text;
  }

  get notNumberNotes(): string[] {
    const counts = this.result?.notNumber ?? [];
    const [l1, l2] = this.labels;
    return [l1, l2]
      .map((label, i) => ({ label, n: counts[i] ?? 0 }))
      .filter((x) => x.n > 0)
      .map((x) =>
        x.n === 1
          ? `En «${x.label}», 1 celda del valor no es número: cuenta como vacía.`
          : `En «${x.label}», ${x.n.toLocaleString('es-CO')} celdas del valor no son número: cuentan como vacías.`,
      );
  }

  get visibleDimensions(): ExplainDimension[] {
    const all = this.result?.dimensions ?? [];
    return this.showAll ? all : all.slice(0, OPEN_COLUMNS);
  }

  get hiddenCount(): number {
    return Math.max((this.result?.dimensions.length ?? 0) - OPEN_COLUMNS, 0);
  }

  /** «En Zona, COSTA concentra el 64 % del movimiento». */
  sentence(d: ExplainDimension): string {
    if (d.concentration === null || !d.leader) {
      return `En ${d.column} no hubo movimiento.`;
    }
    return `En ${d.column}, ${d.leader.group} concentra el ${percentText(d.concentration)} del movimiento.`;
  }

  rows(d: ExplainDimension): ExplainGroup[] {
    return [...d.ups, ...d.downs];
  }

  /** Signo del cambio tal como se ve (1, -1 o 0). */
  direction(g: ExplainGroup): number {
    const shown = shownValue(g.change ?? 0, this.money);
    return shown > 0 ? 1 : shown < 0 ? -1 : 0;
  }

  arrow(g: ExplainGroup): string {
    const d = this.direction(g);
    return d > 0 ? '▲' : d < 0 ? '▼' : '=';
  }

  stateText(g: ExplainGroup): string | null {
    return STATE_TEXT[g.state] ?? null;
  }

  restLabel(d: ExplainDimension): string {
    const n = d.rest.groups;
    return n === 1 ? 'El resto (1 valor)' : `El resto (${n.toLocaleString('es-CO')} valores)`;
  }

  value(v: number | null): string {
    return valueText(v, this.money, this.count);
  }

  change(v: number | null): string {
    return changeText(v, this.money, this.count);
  }

  share(v: number | null): string {
    return v === null ? '—' : percentText(v);
  }
}
