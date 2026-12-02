import { GroupFilter } from '../../models/api.models';

/**
 * "Ver las filas" of a figure: from what was clicked (a bar, a cell, a
 * category of step 3) to the group filters that repeat the table's own keys
 * (backend: table_builder.normalize_filters, shape "group"). The dialog's
 * request adds them to the active filters.
 */
export interface DetailRequest {
  // Plain words for the dialog's title ("Zona = COSTA NORTE · Subzona = B").
  title: string;
  groups: GroupFilter[];
  // Column whose sum the dialog shows to the peso (null: count only).
  valueColumn: string | null;
}

/** What a table / chart of the builder or the board was armed with. */
export interface DetailContext {
  rows: string;
  columnsBy: string | null;
  valueColumn: string | null;
  agg: string;
  values?: string[] | null;
  dateColumns: string[];
  // A cross table (/pivot-table): its last row is the totals row.
  pivot: boolean;
  totalLabel: string;
  // Row labels on screen, in order (without the totals row).
  rowLabels: string[];
  // Column labels of a cross table ("Columnas por" values on screen).
  columnLabels: string[];
  // Groups the summary left out of its ranking (net <= 0, "(vacío)"):
  // never inside its "Otros".
  outOfRanking: string[];
}

export const PERCENT_COLUMNS = ['% del total', '% acumulado', '80/20'];
const OTHERS = /^Otros \(\d+\)$/;
const BEFORE = /^Antes de /;
const OUT_OF_RANKING_LINE = /^Fuera del ranking: (.*) = .* \(.*\)$/;

/** A label that stands for "everything not shown" ("Otros (k)", "Antes de ..."). */
export function isRestLabel(label: string, month: boolean): boolean {
  return OTHERS.test(label) || (month && BEFORE.test(label));
}

/** Groups listed as "Fuera del ranking: <grupo> = <valor> (<motivo>)" in a summary's stdout. */
export function outOfRankingLabels(stdout: string | null | undefined): string[] {
  return (stdout ?? '')
    .split('\n')
    .map((line) => OUT_OF_RANKING_LINE.exec(line.trim())?.[1] ?? null)
    .filter((label): label is string => label !== null);
}

/**
 * One axis condition: the clicked key, or - for "Otros (k)" / "Antes de ..."
 * - everything that is not one of the keys on screen (nor out of the ranking).
 */
export function axisGroup(
  column: string,
  label: string,
  shown: string[],
  month: boolean,
  outOfRanking: string[] = [],
): GroupFilter {
  const base: GroupFilter = month ? { column, group: label, month: true } : { column, group: label };
  if (!isRestLabel(label, month)) {
    return base;
  }
  const rest = [...shown.filter((l) => l !== label && !isRestLabel(l, month)), ...outOfRanking];
  return { ...base, rest: rest.filter((l, i) => rest.indexOf(l) === i) };
}

/** "Zona = COSTA NORTE · Vendedor: Otros (12)" (same words as the Excel "Filtros" sheet). */
export function describeGroups(groups: GroupFilter[]): string {
  if (!groups.length) {
    return 'Todas las filas filtradas';
  }
  return groups
    .map((g) => {
      const label = g.group.trim() ? g.group : g.month ? '(sin fecha)' : '(vacío)';
      return g.rest || g.month ? `${g.column}: ${label}` : `${g.column} = ${label}`;
    })
    .join(' · ');
}

function sumColumn(ctx: DetailContext, column: string | null): string | null {
  // Only a sum is "the same number" as its rows' total: an average or a
  // count shows the rows without a total.
  if (ctx.agg !== 'sum') {
    return null;
  }
  const values = ctx.values && ctx.values.length > 1 ? ctx.values : null;
  if (values) {
    // Several values: the clicked value's column ("Total general" mixes them).
    return column && values.includes(column) ? column : null;
  }
  return ctx.valueColumn;
}

function request(groups: GroupFilter[], valueColumn: string | null): DetailRequest {
  return { title: describeGroups(groups), groups, valueColumn };
}

/**
 * A cell of the builder's / board's table: its row (none for the cross
 * table's "Total general" row) and, in a cross table, its column (none for
 * the "Total general" column, the % columns and the value columns).
 */
export function cellRequest(ctx: DetailContext, rowLabel: string, column: string | null): DetailRequest {
  const groups: GroupFilter[] = [];
  const rowIsTotal = ctx.pivot && rowLabel === ctx.totalLabel;
  if (!rowIsTotal) {
    groups.push(
      axisGroup(ctx.rows, rowLabel, ctx.rowLabels, ctx.dateColumns.includes(ctx.rows), ctx.pivot ? [] : ctx.outOfRanking),
    );
  }
  const by = ctx.columnsBy;
  if (by && column && column !== ctx.totalLabel && column !== ctx.rows && !PERCENT_COLUMNS.includes(column)) {
    groups.push(axisGroup(by, column, ctx.columnLabels, ctx.dateColumns.includes(by)));
  }
  return request(groups, sumColumn(ctx, column));
}

/** A bar / slice / point of the chart (grouped bars: its series is the column). */
export function chartRequest(
  ctx: DetailContext,
  pick: { label: string; series: string | null; shownLabels?: string[] },
): DetailRequest {
  if (pick.shownLabels) {
    // The donut's own "Otros (k)": every slice but the ones it drew.
    return cellRequest({ ...ctx, rowLabels: pick.shownLabels }, pick.label, null);
  }
  return cellRequest(ctx, pick.label, pick.series);
}

/** A total figure: every filtered row; a group's figure: that group. */
export function kpiRequest(ctx: DetailContext, group: string | null): DetailRequest {
  return group == null ? request([], sumColumn(ctx, null)) : cellRequest(ctx, group, null);
}

/** Step 3: one category of an automatic card ("Otros (k)" opens the rest). */
export function blockRequest(
  dimension: string,
  label: string,
  shown: string[],
  outOfRanking: string[],
  valueColumn: string | null,
): DetailRequest {
  return request([axisGroup(dimension, label, shown, false, outOfRanking)], valueColumn);
}
