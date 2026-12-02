import { Component, Input } from '@angular/core';

import { Cuadre, CuadreParte } from '../../models/api.models';

/** A cuadre figure as the backend rounded it: "$ 1.234" / "10.206,57". */
export function formatCuadreValue(value: number, dinero: boolean, decimales: number): string {
  const decimals = Math.max(0, Math.min(decimales ?? 0, 4));
  // Fixed decimals (10.206,50, never 10.206,5): the same as the Excel block.
  const text = value.toLocaleString('es-CO', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return dinero ? `$ ${text}` : text;
}

export function rowsText(rows: number): string {
  return `${rows.toLocaleString('es-CO')} ${rows === 1 ? 'fila' : 'filas'}`;
}

/**
 * Cuadre al peso (13-2): one plain line under a table, chart or card that
 * shows how its figures add up to the total of the (filtered) file -
 * "Total del archivo $ X · N filas = Mostrados $ A · a filas + Otros (k) ...".
 * Every number comes already rounded and adjusted from the backend (the
 * parts add up exactly to the total): this component only writes them, it
 * never sums anything.
 */
@Component({
  selector: 'app-cuadre-line',
  standalone: false,
  templateUrl: './cuadre-line.component.html',
  styleUrl: './cuadre-line.component.scss',
})
export class CuadreLineComponent {
  @Input() cuadre: Cuadre | null | undefined = null;
  // The table's dimension and value column: only used when the cuadre does
  // not name them itself (older payloads).
  @Input() dimension: string | null = null;
  @Input() valueKey: string | null = null;

  get visible(): boolean {
    return !!this.cuadre && Array.isArray(this.cuadre.partes) && this.cuadre.partes.length > 0;
  }

  get totalLabel(): string {
    return this.cuadre?.filtrado ? 'Total del archivo (con los filtros)' : 'Total del archivo';
  }

  get totalText(): string {
    const c = this.cuadre!;
    return this.piece(this.totalLabel, c.total, c.filas);
  }

  get partTexts(): string[] {
    return (this.cuadre?.partes ?? []).filter((p) => p.filas > 0).map((p) => this.piece(this.label(p), p.valor, p.filas));
  }

  // "12 filas sin número en Saldo (cuentan $ 0)" - only for a sum.
  get missingNote(): string | null {
    const c = this.cuadre;
    const agg = c?.agg ?? 'sum';
    if (!c || agg !== 'sum' || !c.sinNumero) {
      return null;
    }
    const metric = c.metrica ?? this.valueKey ?? 'la columna de valor';
    return `${rowsText(c.sinNumero)} sin número en ${metric} (cuentan ${c.dinero ? '$ 0' : '0'})`;
  }

  private label(part: CuadreParte): string {
    if (part.etiqueta) {
      return part.etiqueta;
    }
    const dimension = this.cuadre?.dimension ?? this.dimension ?? '';
    return part.tipo === 'vacio' ? `Sin ${dimension}`.trim() : part.tipo === 'mostrados' ? 'Mostrados' : part.tipo;
  }

  private piece(label: string, value: number | null, rows: number): string {
    const shown = this.value(value, rows);
    return shown ? `${label} ${shown} · ${rowsText(rows)}` : `${label} · ${rowsText(rows)}`;
  }

  // An average adds up rows only (value null); a count shows its number
  // without "$" (and not at all when it is just the rows again).
  private value(value: number | null, rows: number): string | null {
    const c = this.cuadre!;
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return null;
    }
    if ((c.agg ?? 'sum') === 'count' && value === rows) {
      return null;
    }
    return formatCuadreValue(value, c.dinero, c.decimales);
  }
}
