import { TableResult } from '../../models/api.models';
import { ChartView } from '../chart-canvas/chart-canvas.component';
import { looksLikeMoney } from '../money-format';
import { toNumber } from '../pareto-data';
import { PieceSelection } from './board.models';

// Same reading of a builder result as the builder itself (manual-builder):
// a piece shows exactly what "Armar análisis" showed for its selection.
const PERCENT_KEYS = ['% del total', '% acumulado', '80/20'];
const COUNT_LABEL = 'Cantidad de filas';
const SVG_CHARTS = ['histograma', 'heatmap', 'dispersion'];

export const SESSION_LOST_MESSAGE = 'La sesión se reinició: vuelve a subir el archivo.';
export const NO_ROWS_MESSAGE = 'Sin datos con estos filtros';

/** Several values side by side (one column each), or null. */
export function multiValues(s: { values?: string[] | null }): string[] | null {
  return s.values && s.values.length > 1 ? s.values : null;
}

/** Cross table (/pivot-table): with "Columnas por", rows by month or several values. */
export function isPivotSelection(s: PieceSelection): boolean {
  return !!s.columnsBy || s.dateColumns.includes(s.rows) || !!multiValues(s);
}

/** A total figure is read from the cross table's "Total general". */
export function usesPivot(kind: string, s: PieceSelection): boolean {
  return kind === 'kpi' ? s.group == null : isPivotSelection(s);
}

export function isSvgChart(chart: string): boolean {
  return SVG_CHARTS.includes(chart);
}

export function canvasView(s: PieceSelection): ChartView | null {
  return isSvgChart(s.chart) ? null : (s.chart as ChartView);
}

function totalLabel(result: TableResult): string {
  return result.totalLabel ?? 'Total general';
}

export function valueKey(s: PieceSelection, result: TableResult): string {
  return result.valueColumn ?? s.valueColumn ?? '';
}

/** Rows without the cross table's totals row (only ever its LAST record). */
export function bodyRecords(kind: string, s: PieceSelection, result: TableResult): Record<string, unknown>[] {
  const records = result.result_records ?? [];
  const last = records[records.length - 1];
  if (usesPivot(kind, s) && last && String(last[s.rows]) === totalLabel(result)) {
    return records.slice(0, -1);
  }
  return records;
}

export function seriesKeys(s: PieceSelection, result: TableResult): string[] {
  const first = bodyRecords('chart', s, result)[0];
  const values = multiValues(s);
  if (first && values) {
    // One series per value, in the order chosen (the record's keys come
    // sorted from the server).
    return values.filter((v) => v in first);
  }
  if (!first || !s.columnsBy) {
    return [];
  }
  const total = totalLabel(result);
  return Object.keys(first).filter((k) => k !== s.rows && k !== total && !PERCENT_KEYS.includes(k));
}

/** A count is never pesos: it uses "Cantidad de filas" even over a money column. */
export function chartValueKey(s: PieceSelection, result: TableResult): string {
  if (s.agg === 'count') {
    return COUNT_LABEL;
  }
  // Several values: the axis is in pesos only when every value is money.
  const values = multiValues(s);
  if (values) {
    return values.find((v) => !looksLikeMoney(v)) ?? values[0];
  }
  return valueKey(s, result);
}

export function chartRecords(s: PieceSelection, result: TableResult): Record<string, unknown>[] {
  const body = bodyRecords('chart', s, result);
  if (s.columnsBy || multiValues(s)) {
    return body;
  }
  const key = chartValueKey(s, result);
  const source = isPivotSelection(s) ? totalLabel(result) : valueKey(s, result);
  if (source === key) {
    return body;
  }
  return body.map((r) => {
    const out: Record<string, unknown> = { ...r, [key]: r[source] };
    delete out[source];
    return out;
  });
}

export function valueIsMoney(s: PieceSelection, result: TableResult | null): boolean {
  const values = multiValues(s);
  if (values) {
    return s.agg !== 'count' && values.every((v) => looksLikeMoney(v));
  }
  const key = result ? valueKey(s, result) : (s.valueColumn ?? '');
  return s.agg !== 'count' && !!s.valueColumn && looksLikeMoney(key);
}

/** The figure of a "cifra" piece (NaN when it isn't there with these filters). */
export function kpiValue(s: PieceSelection, result: TableResult): number {
  const records = result.result_records ?? [];
  if (s.group == null) {
    const last = records[records.length - 1];
    const total = totalLabel(result);
    return last && String(last[s.rows]) === total ? toNumber(last[total]) : NaN;
  }
  const row = records.find((r) => String(r[s.rows]) === s.group);
  return row ? toNumber(row[valueKey(s, result)]) : NaN;
}

/** Plain words for a failed piece; a lost session asks for the file again. */
export function pieceErrorMessage(error: { type?: string; message?: string } | null | undefined): string {
  const message = error?.message ?? '';
  if (error?.type === 'NameError' || /is not defined/.test(message)) {
    return SESSION_LOST_MESSAGE;
  }
  return message || 'No se pudo calcular esta pieza. Inténtalo otra vez.';
}
