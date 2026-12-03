"""Builds a Python code string for the no-code table flow (Story 8.1;
grouped summary + Pareto highlight added in Story 8.2/8.3).

Same security/execution principles as chart_builder.py: a closed set of
columns already validated by excel_profiler (Epic 4), embedded via repr(),
never free-form text - executed via the same WorkerManager.execute() path,
so CELL_TIMEOUT_SECONDS and the existing DataFrame -> HTML capture
(execution.py::_capture_value(), already used by the free notebook's
df.head()) come for free. No new execution or rendering mechanism needed.
"""
import json
import re

from app.notebook.chart_builder import (
    HIGH_CARDINALITY_THRESHOLD,
    _grouping_expr,
    _looks_like_money,
    current_money_columns,
    PCT_TEXT_LINE,
    es_number_code,
    format_es_number,
    money_label_code,
    pct_label_code,
)

# How each group is summarized (no-code dashboard, auditoría 2026-11-18: a
# price/rate column summed across rows is meaningless - it must be averaged).
AGGREGATIONS = ("sum", "mean", "count")
AGG_LABELS = {"sum": "Suma", "mean": "Promedio", "count": "Conteo"}

# Label of the bucket a grouping null becomes (chart_builder._grouping_expr).
EMPTY_GROUP_LABEL = "(vacío)"
OUT_OF_RANKING_PREFIX = "Fuera del ranking:"
# Plain-language notices of the manual builder ("Hay 312 valores de ...;
# muestro los 20 ..."): printed with this prefix, taken out of stdout by the
# route and returned as `notices`.
NOTICE_PREFIX = "AVISO: "

# Manual builder (paso 4) - cross table limits: rows/columns past these go
# to one "Otros (k)" row/column, with a notice.
PIVOT_MAX_ROWS = 100
PIVOT_MAX_COLS = 12
# Name of the totals row/column of the cross table (Excel's own wording).
MARGIN_LABEL = "Total general"
# Value column used when the user counts rows without choosing a value.
COUNT_COLUMN = "Cantidad de filas"
NO_DATE_LABEL = "(sin fecha)"

# One normalized text form per cell value, shared by the filter-values
# listing and the filter itself. A numeric column with blanks is float in
# pandas, so `astype(str)` gave "3.0" while the dashboard (JSON -> JS) shows
# and sends back "3" - a click on that category matched nothing (auditoría
# pass 1, #17). Integral floats lose their ".0"; nulls become "(vacío)".
_NORMALIZER_LINE = (
    "_norm = lambda v: '(vacío)' if pd.isna(v) else "
    "(str(int(v)) if isinstance(v, float) and float(v).is_integer() else str(v))"
)
_INTEGRAL_FLOAT_TEXT = re.compile(r"^-?\d+\.0+$")


def _normalize_filter_value(value):
    if isinstance(value, str) and _INTEGRAL_FLOAT_TEXT.match(value):
        return value.split(".")[0]
    return value


def agg_title(metric, dimension_label, agg="sum"):
    """'Neto por Vendedor', 'Promedio de Precio por Vendedor', ..."""
    if agg == "mean":
        return f"Promedio de {metric} por {dimension_label}"
    if agg == "count":
        return f"Conteo de {metric} por {dimension_label}"
    return f"{metric} por {dimension_label}"

# Excel-style filter dropdown ("choose which values to include"), Story 8.4.
# A high-cardinality column (e.g. an invoice number - virtually every row
# unique) would flood a checkbox list uselessly, so this caps how many
# distinct values build_column_values_code() ever returns for one.
MAX_FILTER_VALUES = 500


def build_column_values_code(variable, column, search=None):
    """Distinct values of a column, as strings, for the "Filtrar por
    columna" checkbox list (Excel-style: "choose which values to include").

    Reuses execution.py's existing DataFrame -> result_records capture
    (the same one the KPI cards already use): the result is a one-column
    DataFrame, so result_records comes back as [{column: value}, ...].

    Values are normalized with the same _norm the filter itself applies, so
    what the user picks matches what _filter_lines() compares against,
    regardless of the column's real dtype.

    `search` (optional): only values containing that text (case-insensitive)
    - the server-side search for columns with more than MAX_FILTER_VALUES
    distinct values. The number of matching distinct values is printed as
    "TOTAL_VALORES=<n>" so the caller can say "mostrando 500 de N".
    """
    lines = [
        _NORMALIZER_LINE,
        f"_valores = sorted({variable}[{column!r}].dropna().map(_norm).unique().tolist())",
    ]
    if search:
        lines.append(f"_buscar = {str(search).lower()!r}")
        lines.append("_valores = [_v for _v in _valores if _buscar in _v.lower()]")
    lines += [
        "print(f'TOTAL_VALORES={len(_valores)}')",
        f"pd.DataFrame({{{column!r}: _valores[:{MAX_FILTER_VALUES}]}})",
    ]
    return "\n".join(lines)


# Parses a date column the same tolerant way the monthly trend does: real
# dates, YYYYMMDD numbers, Excel serial numbers and day-first text. Emitted
# once into the generated code whenever a date filter or date range needs it.
_DATE_PARSER_LINES = [
    # tz-aware dates are made naive, so comparing with a plain date works.
    "_sin_tz = lambda _s: _s.dt.tz_localize(None) if getattr(_s.dt, 'tz', None) is not None else _s",
    "def _a_fecha(_crudo):",
    "    return _sin_tz(_a_fecha_crudo(_crudo))",
    "def _a_fecha_crudo(_crudo):",
    "    if pd.api.types.is_datetime64_any_dtype(_crudo):",
    "        return _crudo",
    "    _num = pd.to_numeric(_crudo, errors='coerce')",
    "    _llenas = _crudo.notna().sum()",
    "    if _num.notna().sum() > 0 and _num.notna().sum() >= 0.5 * _llenas:",
    "        _v = _num.dropna()",
    "        if ((_v >= 19000101) & (_v <= 21001231)).mean() >= 0.9:",
    "            return pd.to_datetime(_num.round().astype('Int64').astype(str), format='%Y%m%d', errors='coerce')",
    "        return pd.to_datetime(_num.where((_num > 0) & (_num < 2958466)), unit='D', origin='1899-12-30', errors='coerce')",
    "    _iso = _crudo.astype(str).str.strip().str.match(r'^\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}').mean() >= 0.5",
    "    _r = pd.to_datetime(_crudo.where(_num.isna()), errors='coerce', dayfirst=not _iso, utc=_crudo.map(lambda _x: getattr(_x, 'tzinfo', None) is not None).any())",
    "    return _r",
]


def filter_kind(f):
    """'group' | 'values' | 'range' | 'date' for a filter dict."""
    if "group" in f:
        return "group"
    if "values" in f:
        return "values"
    if "from" in f or "to" in f:
        return "date"
    return "range"


def normalize_filters(filters):
    """Validates and canonicalizes the three filter shapes:

    - {"column", "values": [str], "exclude"?: bool} - category: keep (or,
      with exclude=True, drop) the listed values. exclude is what the
      frontend sends when the listing was truncated, so values it never
      listed are not lost.
    - {"column", "min"?: number, "max"?: number} - numeric range, inclusive;
      one limit is enough, min > max is swapped. Nulls are left out.
    - {"column", "from"?: "YYYY-MM-DD", "to"?: "YYYY-MM-DD"} - date range,
      inclusive of the whole "to" day; unparseable dates are left out.
    - {"column", "group": str, "month"?: bool, "rest"?: [str]} - the rows
      behind one figure of a table or chart ("Ver las filas"): the row's
      key is built like the cross table builds it (_clave(_norm(v)), or the
      month "YYYY-MM" / "(sin fecha)" when `month`). Without `rest` the key
      must be `group` (a blank group is "(vacío)"); with `rest` ("Otros
      (12)", "Antes de ...") the key must NOT be any of `rest` - the keys
      the table showed - and `group` is only the label it describes.

    Returns the canonical list, or raises ValueError. None -> [].
    """
    import datetime

    if filters is None:
        return []
    if not isinstance(filters, list):
        raise ValueError("filters must be a list")
    result = []
    for f in filters:
        if not isinstance(f, dict):
            raise ValueError("filter must be an object")
        column = f.get("column")
        if not isinstance(column, str) or not column.strip():
            raise ValueError("filter column missing")
        if "group" in f:
            group = f.get("group")
            if not isinstance(group, str):
                raise ValueError("group must be a string")
            month = f.get("month", False)
            if not isinstance(month, bool):
                raise ValueError("month must be a boolean")
            canonical = {"column": column, "group": group, "month": month}
            if f.get("rest") is not None:
                rest = f.get("rest")
                if not isinstance(rest, list) or not all(isinstance(v, str) for v in rest):
                    raise ValueError("rest must be a list of strings")
                canonical["rest"] = list(rest)
            result.append(canonical)
        elif "values" in f:
            values = f.get("values")
            if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
                raise ValueError("values must be a list of strings")
            exclude = f.get("exclude", False)
            if not isinstance(exclude, bool):
                raise ValueError("exclude must be a boolean")
            result.append({"column": column, "values": list(values), "exclude": exclude})
        elif "from" in f or "to" in f:
            bounds = {}
            for key in ("from", "to"):
                value = f.get(key)
                if value is None or value == "":
                    continue
                if not isinstance(value, str):
                    raise ValueError("date bound must be a string")
                try:
                    bounds[key] = datetime.date.fromisoformat(value[:10])
                except ValueError as exc:
                    raise ValueError("invalid date bound") from exc
            if not bounds:
                raise ValueError("date filter needs from or to")
            if "from" in bounds and "to" in bounds and bounds["from"] > bounds["to"]:
                bounds["from"], bounds["to"] = bounds["to"], bounds["from"]
            result.append({"column": column, **{k: v.isoformat() for k, v in bounds.items()}})
        elif "min" in f or "max" in f:
            bounds = {}
            for key in ("min", "max"):
                value = f.get(key)
                if value is None:
                    continue
                if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                    raise ValueError("range bound must be a number")
                bounds[key] = float(value)
            if not bounds:
                raise ValueError("range filter needs min or max")
            if "min" in bounds and "max" in bounds and bounds["min"] > bounds["max"]:
                bounds["min"], bounds["max"] = bounds["max"], bounds["min"]
            result.append({"column": column, **bounds})
        else:
            raise ValueError("unknown filter shape")
    return result


def describe_filter(f):
    """One plain-language line per filter (code header, Excel "Filtros" sheet)."""
    kind = filter_kind(f)
    if kind == "group":
        label = f["group"] if f["group"].strip() else (NO_DATE_LABEL if f.get("month") else EMPTY_GROUP_LABEL)
        if "rest" in f or f.get("month"):
            return f"{f['column']}: {label}"
        return f"{f['column']} = {label}"
    if kind == "values":
        verb = "excepto" if f.get("exclude") else "="
        shown = ", ".join(str(v) for v in f["values"][:20])
        more = f" (y {len(f['values']) - 20} más)" if len(f["values"]) > 20 else ""
        if not f["values"]:
            return f"{f['column']}: ningún valor" if not f.get("exclude") else f"{f['column']}: todos"
        return f"{f['column']} {verb} {shown}{more}"
    lo_key, hi_key = ("from", "to") if kind == "date" else ("min", "max")
    lo, hi = f.get(lo_key), f.get(hi_key)

    def fmt(v):
        if kind == "date":
            return v
        return format_es_number(v, 2, trim=True)

    if lo is not None and hi is not None:
        return f"{f['column']} entre {fmt(lo)} y {fmt(hi)}"
    if lo is not None:
        return f"{f['column']} desde {fmt(lo)}"
    return f"{f['column']} hasta {fmt(hi)}"


def _group_keys(label, month=False):
    """The keys a (non-blank) table label stands for: the label itself, its
    integral-float form ("3.0" -> "3", how the tables print numbers) and,
    for a label the cross table renamed with DATA_SUFFIX ("Total general
    (dato)"), the real value it renamed."""
    keys = [label]
    normalized = _normalize_filter_value(label)
    if normalized != label:
        keys.append(normalized)
    if not month and label.endswith(DATA_SUFFIX) and len(label) > len(DATA_SUFFIX):
        keys.append(label[: -len(DATA_SUFFIX)])
    return keys


def _group_condition(label, month):
    """Boolean expression (over _g_clave / _g_blanco) for the rows of one
    label. Keys are each cell's _norm text, so a summary (raw values) and a
    cross table (_clave) both find their rows: a blank label is the cells
    with only spaces (the summary's own group; "(sin fecha)" on a month
    axis), and "(vacío)" is the nulls plus those blank cells (the cross
    table folds them together)."""
    if month:
        keys = [NO_DATE_LABEL] if not label.strip() else _group_keys(label, True)
        return f"_g_clave.isin({keys!r})"
    if not label.strip():
        return "_g_blanco"
    cond = f"_g_clave.isin({_group_keys(label)!r})"
    if label == EMPTY_GROUP_LABEL:
        cond = f"({cond} | _g_blanco)"
    return cond


def _group_lines(groups):
    """Code lines that keep, in `_filtrado`, the rows behind one figure
    (group filters, see normalize_filters). Every key is computed over the
    same rows (after the other filters, like the table itself): the date
    parser reads a column as a whole, so a subset could read it otherwise."""
    lines = ["_g_ok = pd.Series(True, index=_filtrado.index)"]
    for f in groups:
        column = f["column"]
        month = bool(f.get("month"))
        if month:
            lines.append(
                f"_g_clave = _a_fecha(_filtrado[{column!r}]).dt.strftime('%Y-%m').fillna({NO_DATE_LABEL!r})"
            )
        else:
            lines += [
                f"_g_clave = _filtrado[{column!r}].map(_norm)",
                "_g_blanco = _g_clave.str.strip().eq('')",
            ]
        if "rest" in f:
            labels = list(dict.fromkeys(f["rest"]))
            if labels:
                shown = " | ".join(_group_condition(label, month) for label in labels)
                lines.append(f"_g_ok = _g_ok & ~({shown})")
        else:
            lines.append(f"_g_ok = _g_ok & {_group_condition(f['group'], month)}")
    lines.append("_filtrado = _filtrado[_g_ok]")
    return lines


def _filter_lines(variable, filters):
    """Code lines that narrow `variable` down per filter (AND across
    filters, Excel-style), one step per filter so each is independently
    readable/debuggable. Returns (lines, source_name): source_name is
    `variable` itself when there are no filters (skips a redundant copy), or
    `_filtrado` once at least one filter has narrowed it - callers use
    source_name everywhere they'd otherwise reference `variable`, so every
    computation downstream (sums, percentages, sorting, charts) reflects the
    filtered subset, not the whole file (matching Excel's own "% of what's
    visible" behavior when you filter).

    Three filter shapes - see normalize_filters(); the pre-existing
    {"column", "values"} shape still works as-is. Category values are
    compared through the same _norm the values listing uses
    (build_column_values_code), regardless of the column's real dtype.
    """
    if not filters:
        return [], variable
    filters = normalize_filters(filters)
    groups = [f for f in filters if filter_kind(f) == "group"]
    lines = [_NORMALIZER_LINE]
    if any(filter_kind(f) == "date" for f in filters) or any(f.get("month") for f in groups):
        lines += _DATE_PARSER_LINES
    lines.append(f"_filtrado = {variable}")
    for f in filters:
        column = f["column"]
        kind = filter_kind(f)
        if kind == "group":
            continue
        if kind == "values":
            values = [_normalize_filter_value(v) for v in f["values"]]
            negate = "~" if f.get("exclude") else ""
            lines.append(f"_filtrado = _filtrado[{negate}_filtrado[{column!r}].map(_norm).isin({values!r})]")
        elif kind == "range":
            conds = ["_f_num.notna()"]
            if "min" in f:
                conds.append(f"(_f_num >= {f['min']!r})")
            if "max" in f:
                conds.append(f"(_f_num <= {f['max']!r})")
            lines.append(f"_f_num = pd.to_numeric(_filtrado[{column!r}], errors='coerce')")
            lines.append(f"_filtrado = _filtrado[{' & '.join(conds)}]")
        else:
            conds = ["_f_fecha.notna()"]
            if "from" in f:
                conds.append(f"(_f_fecha >= pd.Timestamp({f['from']!r}))")
            if "to" in f:
                conds.append(f"(_f_fecha.dt.normalize() <= pd.Timestamp({f['to']!r}))")
            lines += [
                f"_f_fecha = _a_fecha(_filtrado[{column!r}])",
                f"_sin_fecha = int((_f_fecha.isna() & _filtrado[{column!r}].notna()).sum())",
                f"_filtrado = _filtrado[{' & '.join(conds)}]",
                "if _sin_fecha:",
                f"    print(str(_sin_fecha) + ' filas con fecha no reconocible en ' + {column!r} + ' quedaron fuera del filtro.')",
            ]
    # The figure's own groups go last, over the rows the table used.
    if groups:
        lines += _group_lines(groups)
    return lines, "_filtrado"


def build_filtered_count_code(variable, filters):
    """How many rows survive the filters, out of how many: prints
    "FILAS=<filtradas>/<total>" (plus any date-filter notes)."""
    filter_lines, source = _filter_lines(variable, filters or [])
    return "\n".join(filter_lines + [f"print('FILAS=' + str(len({source})) + '/' + str(len({variable})))"])


# "Ver las filas": how many rows the dialog lists (the Excel brings them all).
DETAIL_MAX_ROWS = 100


def build_detail_rows_code(variable, filters, value_column=None):
    """The rows behind one figure ("Ver las filas"): the filters (with the
    figure's group filters) applied, then "FILAS=<rows>/<total>", the sum
    of `value_column` as "SUMA=<float>" (only when that column holds
    numbers - never for a text column), and the first DETAIL_MAX_ROWS rows
    as the cell's value. Nothing is left in the session."""
    filter_lines, source = _filter_lines(variable, filters or [])
    lines = filter_lines + [
        f"print('FILAS=' + str(len({source})) + '/' + str(len({variable})))",
    ]
    if value_column:
        lines += [
            f"if {value_column!r} in {source}.columns:",
            f"    _det_num = {source}[{value_column!r}]",
            "    if pd.api.types.is_numeric_dtype(_det_num) and not pd.api.types.is_bool_dtype(_det_num):",
            "        print('SUMA=' + repr(float(_det_num.sum())))",
        ]
    lines += [
        f"_detalle = {source}.head({DETAIL_MAX_ROWS}).reset_index(drop=True)",
        scratch_cleanup_line(PIVOT_SCRATCH + ("_det_num",)),
        "globals().pop('_detalle')",
    ]
    return "\n".join(lines)


def build_column_range_code(variable, column, kind):
    """Min/max of a numeric (`kind='numero'`) or date (`kind='fecha'`)
    column, for the range filter's hints. Prints
    "RANGO=<min>|<max>|<invalidas>" (empty min/max when there is no valid
    value; `invalidas` = non-empty cells that aren't a number/date)."""
    if kind == "fecha":
        lines = _DATE_PARSER_LINES + [
            f"_serie = _a_fecha({variable}[{column!r}])",
            "_validas = _serie.dropna()",
            "_mn = _validas.min().strftime('%Y-%m-%d') if len(_validas) else ''",
            "_mx = _validas.max().strftime('%Y-%m-%d') if len(_validas) else ''",
        ]
    else:
        lines = [
            f"_serie = pd.to_numeric({variable}[{column!r}], errors='coerce')",
            # +/-inf would produce invalid JSON downstream.
            "_validas = _serie[np.isfinite(_serie)]",
            "_mn = repr(float(_validas.min())) if len(_validas) else ''",
            "_mx = repr(float(_validas.max())) if len(_validas) else ''",
        ]
    lines += [
        f"_invalidas = int((_serie.isna() & {variable}[{column!r}].notna()).sum())",
        "print('RANGO=' + _mn + '|' + _mx + '|' + str(_invalidas))",
    ]
    return "\n".join(lines)


def _money_format_expr(series_expr):
    """Wraps a pandas Series expression so it displays as Colombian pesos
    ("$ 1.234.567") - same "$ " prefix + :,.0f + .replace(',', '.') trick
    chart_builder.py already uses for chart legends/axes, applied here to a
    table's own value column instead. Only ever used at DISPLAY time, after
    every numeric computation that needs the real float (sum, %, sort order)
    has already happened - a formatted string can't be summed or divided.
    pd.notna() guard: a missing value must stay missing, not become the
    literal string "$ nan". A text cell in a numeric column is shown as-is
    instead of raising."""
    return (
        f"{series_expr}.apply(lambda v: {money_label_code('v')} "
        "if isinstance(v, (int, float, np.number)) and not isinstance(v, bool) and pd.notna(v) else v)"
    )


# Display helpers of a table's numbers (Spanish: "1.234.567", "1.234,5",
# "46,3 %"), defined inside the generated cell. Applied only to the final
# display copy, after every sum/percentage/sort used the real numbers; text
# and missing cells are left as they are. The Excel export never goes
# through them (it writes numbers with a number format).
_IS_NUMBER = "isinstance(v, (int, float, np.number)) and not isinstance(v, bool) and pd.notna(v)"
DISPLAY_HELPER_LINES = [
    # A blank number (NaN) is shown empty, never "NaN".
    "_vacia = lambda v: isinstance(v, (float, np.floating)) and pd.isna(v)",
    "_num_es = lambda v: ("
    f"({es_number_code('v')} if float(v).is_integer() else {es_number_code('v', 2, trim=True)}) "
    f"if {_IS_NUMBER} else ('' if _vacia(v) else v))",
    f"_pct_es = lambda v: {pct_label_code('v')} if {_IS_NUMBER} else ('' if _vacia(v) else v)",
]
DISPLAY_SCRATCH = ("_num_es", "_pct_es", "_pct_txt", "_vacia")


def _other_money_columns(exclude):
    """Explicit money columns of this request (current_money_columns()),
    minus `exclude` - formatted in the row-level views alongside the value
    column. Without an explicit list only the value column is formatted (the
    historic behavior)."""
    explicit = current_money_columns()
    if not explicit:
        return []
    return sorted(c for c in explicit if c not in exclude)


def _format_money_columns_lines(frame, columns):
    """Display formatting (in place) of every listed column present in `frame`."""
    if not columns:
        return []
    return [
        f"for _c in {columns!r}:",
        f"    if _c in {frame}.columns:",
        f"        {frame}[_c] = {_money_format_expr(f'{frame}[_c]')}",
    ]


def build_sort_code(variable, value_column, ascending, filters=None):
    """Sort every row (all columns kept, not a projection down to just
    value_column - the user asked to see the whole record ordered by a
    column, not a narrowed view) by a single value column, and add the same
    '% del total'/'% acumulado' columns the grouped summary (build_summary_code)
    already has - computed per row instead of per group (user feedback: a
    "detailed" view where grouping isn't required, with the same percentage
    columns explained the same way). The row-count cap already applied by
    execution.py's DataFrame capture (the same one df.head() already
    respects) covers truncation - nothing extra here.

    User feedback (real file: "detallado comfenalco"): when value_column
    looks like money (_looks_like_money, same heuristic chart_builder.py
    uses for chart legends/axes), its displayed values get a "$ " prefix and
    Colombian "." thousands separator - computed here, at display time,
    AFTER _pct/_acum already used the real numeric column above, since a
    formatted string can't be divided or summed.

    filters (Story 8.4, user feedback: "colocar los filtros para ordenar
    también en ordenar tabla") - optional list of {"column", "values"}
    Excel-style filters, applied via _filter_lines() BEFORE sorting, so
    '% del total'/'% acumulado' reflect the filtered rows, not the whole file.

    User feedback ("tengo entendido que [el 80/20] deberia hacerse no con el
    acumulado por representante legal sino por el detallado"): when
    ascending=False (the default, "mayor a menor"), this now also computes
    the same 80/20 marker column and draws the same Pareto chart as
    build_summary_code - but over individual ROWS instead of a grouped
    category (see _pareto_marker_lines' grouping=None branch). _t is built
    from `source.sort_values(value_column, ascending=False)` - the EXACT
    same expression as _ordenado itself in this branch, so _pct/_acum/_marca
    already share _ordenado's row order with no reindex needed (pandas'
    .assign() still aligns by index either way). Ascending order ("menor a
    mayor") has no natural "80/20 from the top" reading, so it keeps the
    simpler %/cumulative-only view instead (pre-existing behavior,
    unchanged).
    """
    filter_lines, source = _filter_lines(variable, filters or [])
    is_money = _looks_like_money(value_column)
    value_expr = _money_format_expr(f"_ordenado[{value_column!r}]") if is_money else None

    lines = filter_lines + [
        f"_ordenado = {source}.sort_values({value_column!r}, ascending={bool(ascending)!r})",
    ]
    if ascending:
        lines += [
            f"_total = {source}[{value_column!r}].sum()",
            # Same zero-total guard as build_summary_code (Epic 8 code
            # review) - a signed value_column whose rows cancel out to
            # exactly zero would otherwise leak "inf"/"nan" text into the
            # table.
            f"_pct = (_ordenado[{value_column!r}] / _total * 100)"
            ".round(1).replace([float('inf'), float('-inf')], 0).fillna(0)",
            # Raw running total, not a cumsum of rounded _pct (drifted past 100).
            f"_acum = (_ordenado[{value_column!r}].cumsum() / _total * 100)"
            ".round(1).replace([float('inf'), float('-inf')], 0).fillna(0)",
        ]
        assign_kwargs = "'% del total': _pct, '% acumulado': _acum"
    else:
        lines += _pareto_marker_lines(source, None, value_column, "fila concentra", "filas concentran")
        lines += _pareto_chart_lines(value_column)
        assign_kwargs = "'% del total': _pct, '% acumulado': _acum, '80/20': _marca"
    if value_expr:
        assign_kwargs = f"{value_column!r}: {value_expr}, {assign_kwargs}"
    # Every other column marked as money (explicit "Es dinero" list) is shown
    # in pesos too, not only the one the table is ordered by.
    others = _other_money_columns({value_column})
    if others:
        lines.append(f"_vista = _ordenado.assign(**{{{assign_kwargs}}})")
        lines += _format_money_columns_lines("_vista", others)
        lines.append("_vista")
        return "\n".join(lines)
    # Bare expression, not assigned to a variable - execution.py only
    # captures the LAST expression statement of a cell as the result.
    lines.append(f"_ordenado.assign(**{{{assign_kwargs}}})")
    return "\n".join(lines)


def _pareto_marker_lines(
    variable,
    grouping,
    value_column,
    noun_singular="categoría concentra",
    noun_plural="categorías concentran",
    agg="sum",
    negatives=None,
):
    """Code lines that compute _t (sorted descending), '% del total'
    (_pct), '% acumulado' (_acum), and the 80/20 marker column (_marca) -
    shared by build_summary_code and build_summary_detail_code so the
    crossing-row-counting logic (and its code-review-caught off-by-one fix,
    see the comment below) can't quietly diverge between them.

    `grouping` is None for the ungrouped/row-level case (build_sort_code,
    user feedback: "esta grafica la tenemos que sacar... por el detallado" -
    the same 80/20 marker/chart, but over individual rows instead of
    categories) - _t becomes each row's own value, sorted descending,
    instead of a groupby sum. `noun_singular`/`noun_plural` let the printed
    sentence say "fila(s) concentra(n)" instead of "categoría(s)
    concentra(n)" for that case.

    `agg` ('sum' | 'mean' | 'count', grouped case only): how each group is
    summarized - the Pareto is computed over that per-group value.

    `negatives='separate'` (auditoría 2026-11-18): the Pareto runs on NET
    group totals; groups whose net is <= 0 and the "(vacío)" group (exact
    match of the key) leave the ranking - they would push "% del total" past
    100% and move the 80% point - and are printed AFTER the 80/20 sentence as
    "Fuera del ranking: <grupo> = <valor> (<motivo>; <n> filas)" lines, so nothing is
    hidden. `None` keeps the historic behavior (everything ranked).
    """
    if grouping is None:
        t_expr = f"{variable}[{value_column!r}].sort_values(ascending=False)"
    else:
        agg_expr = "count()" if agg == "count" else ("mean()" if agg == "mean" else "sum()")
        t_expr = f"{variable}.groupby({grouping})[{value_column!r}].{agg_expr}.sort_values(ascending=False)"
    separate = negatives == "separate" and grouping is not None
    lines = [f"_t = {t_expr}"]
    if separate:
        lines += [
            # Rows behind each group: the card says how many rows leave the ranking.
            f"_filas_g = {variable}.groupby({grouping}).size()",
            f"_es_vacio = pd.Series([str(_k) == {EMPTY_GROUP_LABEL!r} for _k in _t.index], index=_t.index)",
            "_fuera = _t[_es_vacio | (_t <= 0)]",
            "_fuera_vacio = _es_vacio[_fuera.index]",
            "_t = _t[~(_es_vacio | (_t <= 0))]",
        ]
    lines += [
        # A signed value_column can make group totals cancel out to exactly
        # zero (e.g. a "saldo" column with equal and opposite balances) -
        # dividing by a zero total produces +/-inf, and cumsum() of that
        # produces NaN, which would otherwise leak as literal "inf"/"nan"
        # text into the table and the printed sentence below. Replace/fillna
        # degrades this degenerate case to a plain 0% instead.
        # A share above 0 that rounds to 0 keeps its value: it shows "<0,1 %".
        "_pct = (_t / _t.sum() * 100).replace([float('inf'), float('-inf')], 0).fillna(0)"
        ".pipe(lambda _s: _s.round(1).mask((_s > 0) & (_s < 0.05), _s))",
        # Cumulative share from the raw running total, not a cumsum of the
        # already-rounded _pct: summing rounded percentages drifted past 100
        # (real file: last row showed "100,1%") and could move the 80% row.
        "_acum = (_t.cumsum() / _t.sum() * 100).round(1).replace([float('inf'), float('-inf')], 0).fillna(0)",
        "_marca = pd.Series([''] * len(_acum), index=_acum.index)",
        "_cruce = _acum[_acum >= 80]",
        "if len(_cruce) > 0:",
        # Code review fix: _cruce is every row FROM the crossing point
        # onward (the tail, since _acum keeps climbing to 100% after
        # crossing 80%) - len(_cruce) is NOT "how many top categories are
        # needed to reach 80%". The rank of the crossing row (categories
        # counted from the top down to and including it) is instead the
        # count of rows that HADN'T yet reached 80%, plus the crossing row
        # itself.
        "    _n_cruce = int((_acum < 80).sum()) + 1",
        # User feedback: a single arrow on one row, buried dozens of rows
        # deep in a real table with 80+ categories, was easy to miss or
        # misread out of context. Every row from the top through the
        # crossing row now gets a checkmark too, so "these together are the
        # 80%" reads as one visually obvious block - the crossing row itself
        # keeps a distinct label so the exact threshold is still called out.
        "    _marca.iloc[:_n_cruce] = '✓'",
        "    _marca.iloc[_n_cruce - 1] = '✓ ← 80% aquí'",
        "    _pct_cruce = _cruce.iloc[0]",
        "    _n_total = len(_acum)",
        f"    _palabra = {noun_singular!r} if _n_cruce == 1 else {noun_plural!r}",
        "    print(f'{_n_cruce} de {_n_total} {_palabra} el {_pct_cruce:.0f}% del total.')",
    ]
    if separate:
        money = _looks_like_money(value_column) and agg != "count"
        fmt = money_label_code("_v") if money else es_number_code("_v", 2, trim=True)
        motivo_valor = "promedio ≤ 0" if agg == "mean" else "neto ≤ 0"
        lines += [
            f"_fmt_fuera = lambda _v: {fmt}",
            "_etq_fuera = lambda _k: str(int(_k)) if isinstance(_k, float) and float(_k).is_integer() else str(_k)",
            "for _k, _v in _fuera.items():",
            f"    _motivo = 'sin valor en la columna' if _fuera_vacio[_k] else {motivo_valor!r}",
            "    _n_filas = int(_filas_g.get(_k, 0))",
            "    _motivo += '; ' + str(_n_filas) + (' fila' if _n_filas == 1 else ' filas')",
            f"    print(f'{OUT_OF_RANKING_PREFIX} {{_etq_fuera(_k)}} = {{_fmt_fuera(_v)}} ({{_motivo}})')",
        ]
    return lines


# --- Cuadre al peso (historia 13-2) -----------------------------------------

# "CUADRE=<json>": how the rows and the value of one table add up to the
# total of the (filtered) file. Taken out of stdout by the routes/catalog.
CUADRE_PREFIX = "CUADRE="
# Order of the parts in the line ("Mostrados + Fuera del ranking + Otros +
# Sin ...").
CUADRE_PART_ORDER = ("mostrados", "neto", "otros", "vacio")
# Helpers the cuadre leaves in the session (removed by every builder).
CUADRE_SCRATCH = (
    "_cuadre", "_cu_armar", "_cu_json", "_cu_math", "_cu_clave", "_cu_clase", "_cu_num", "_cu_sin",
    "_cu_otros", "_cu_vacio", "_cu_neto", "_cu_otro", "_cu_otro_n", "_cu_etq", "_cu_p",
)
# _cu_armar(clase, clave, num, etiquetas, grupos, dinero, decimales, sin, meta):
# one part per class with rows (in CUADRE_PART_ORDER), its rows and exact
# value; the value is rounded ONCE (total) and the parts are adjusted by
# largest remainder so they add up exactly to the rounded total. A value
# that is not finite becomes None (never NaN/inf in the JSON). `num` None
# (an average) only adds up rows.
_CUADRE_HELPER_LINES = [
    "import json as _cu_json",
    "import math as _cu_math",
    "def _cu_armar(_clase, _clave, _num, _etq, _grupos, _dinero, _dec, _sin, _meta):",
    "    _partes = []",
    f"    for _tipo in {CUADRE_PART_ORDER!r}:",
    "        _m = (_clase == _tipo).to_numpy()",
    "        _n = int(_m.sum())",
    "        if _n == 0:",
    "            continue",
    "        _g = _grupos.get(_tipo)",
    "        _g = len(pd.unique(_clave[_m])) if _g is None else int(_g)",
    "        _v = float(_num[_m].sum()) if _num is not None else None",
    "        _partes.append({'tipo': _tipo, 'etiqueta': _etq[_tipo], 'grupos': _g, 'filas': _n, 'valor': _v})",
    "    _total = float(_num.sum()) if _num is not None else None",
    "    _finitos = _total is not None and _cu_math.isfinite(_total) and all(_cu_math.isfinite(_p['valor']) for _p in _partes)",
    "    if _finitos:",
    "        _esc = 10 ** int(_dec)",
    # Half up (2,5 -> 3), never Python's half-to-even round().
    "        _unid = int(_cu_math.floor(round(_total * _esc, 6) + 0.5))",
    "        _base = [_cu_math.floor(round(_p['valor'] * _esc, 6)) for _p in _partes]",
    "        _resto = [round(_p['valor'] * _esc, 6) - _b for _p, _b in zip(_partes, _base)]",
    "        _falta = _unid - sum(_base)",
    "        _rango = sorted(range(len(_partes)), key=lambda _i: -_resto[_i])",
    "        if _partes and _falta < 0:",
    "            _rango = _rango[::-1]",
    "        for _j in range(abs(_falta) if _partes else 0):",
    "            _base[_rango[_j % len(_partes)]] += 1 if _falta > 0 else -1",
    "        for _p, _b in zip(_partes, _base):",
    "            _p['valor'] = _b / _esc if _dec else int(_b)",
    "        _total = _unid / _esc if _dec else int(_unid)",
    "    else:",
    "        _total = None",
    "        for _p in _partes:",
    "            _p['valor'] = None",
    "    return {**_meta, 'total': _total, 'filas': int(len(_clase)), 'dinero': bool(_dinero),",
    "            'decimales': int(_dec), 'sinNumero': int(_sin), 'partes': _partes}",
]


def _cuadre_values_lines(source, value_column, agg):
    """`_cu_num` (the value each row adds: the number for a sum, 1 per filled
    cell for a count, None for an average) and `_cu_sin` (rows whose value
    is not a number). Same expression as analysis_catalog.filtered_totals."""
    if agg == "mean":
        return ["_cu_num = None", "_cu_sin = 0"]
    if agg == "count":
        return [f"_cu_num = {source}[{value_column!r}].notna().astype(float)", "_cu_sin = 0"]
    return [
        f"_cu_num = pd.to_numeric({source}[{value_column!r}], errors='coerce')",
        "_cu_sin = int(_cu_num.isna().sum())",
    ]


def _cuadre_meta(value_column, agg, dimension, filtered):
    return {"metrica": value_column, "agg": agg, "dimension": dimension, "filtrado": bool(filtered)}


def _cuadre_summary_lines(source, grouping, value_column, agg, top_n, dimension, filtered, money):
    """Lines that leave `_cuadre` for the grouped summary - right after
    _pareto_marker_lines(negatives='separate') and BEFORE _top_n_lines:
    every row of `source` goes to exactly one part - "mostrados" (groups of
    the table), "neto" (groups out of the ranking for a net/average <= 0),
    "otros" (groups past `top_n`) or "vacio" (the "(vacío)" group). Values
    come from the rows (pd.to_numeric), never from the rounded table."""
    decimals = 0 if (money or agg == "count") else 2
    motivo = "promedio ≤ 0" if agg == "mean" else "neto ≤ 0"
    top = int(top_n) if top_n else None
    lines = list(_CUADRE_HELPER_LINES) + _cuadre_values_lines(source, value_column, agg) + [
        f"_cu_clave = {grouping}",
        f"_cu_otros = list(_t.index[{top}:])" if top else "_cu_otros = []",
        "_cu_vacio = list(_fuera.index[_fuera_vacio.to_numpy(dtype=bool)])",
        "_cu_neto = list(_fuera.index[~_fuera_vacio.to_numpy(dtype=bool)])",
        "_cu_clase = pd.Series('mostrados', index=_cu_clave.index)",
        "_cu_clase = _cu_clase.mask(_cu_clave.isin(_cu_neto).to_numpy(), 'neto')",
        "_cu_clase = _cu_clase.mask(_cu_clave.isin(_cu_otros).to_numpy(), 'otros')",
        "_cu_clase = _cu_clase.mask(_cu_clave.isin(_cu_vacio).to_numpy(), 'vacio')",
        "_cu_etq = {'mostrados': 'Mostrados', "
        f"'neto': 'Fuera del ranking ({motivo}) (' + str(len(_cu_neto)) + ')', "
        "'otros': 'Otros (' + str(len(_cu_otros)) + ')', "
        f"'vacio': {('Sin ' + dimension)!r}}}",
        "_cuadre = _cu_armar(_cu_clase, _cu_clave, _cu_num, _cu_etq, {'vacio': 1}, "
        f"{bool(money)!r}, {decimals}, _cu_sin, {_cuadre_meta(value_column, agg, dimension, filtered)!r})",
    ]
    return lines


def _cuadre_pivot_lines(source, value, agg, rows_are_dates, show_percent, row_label, filtered, money):
    """Lines that leave `_cuadre` for the cross table, over "Filas por"
    (`_pv_f`, already folded): "otros" is the folded key ("Otros (k)" /
    "Antes de ... (n meses)", captured in `_cu_otro`), "vacio" the blank key
    ("(vacío)" / "(sin fecha)"), "neto" the rows left out of the
    percentages (only when the table computed them), "mostrados" the rest.
    Values from `_pv_val` (the same numbers the table summed)."""
    empty = NO_DATE_LABEL if rows_are_dates else EMPTY_GROUP_LABEL
    decimals = 0 if (money or agg == "count") else 2
    metric = value if value is not None else COUNT_COLUMN
    lines = list(_CUADRE_HELPER_LINES)
    if agg == "mean":
        lines += ["_cu_num = None", "_cu_sin = 0"]
    elif agg == "count":
        lines += ["_cu_num = _pv_val.notna().astype(float)", "_cu_sin = 0"]
    else:
        lines += ["_cu_num = _pv_val", "_cu_sin = int(_cu_num.isna().sum())"]
    if show_percent:
        lines.append(
            # The folded key ("Otros (k)" / "Antes de ...") is its own part even
            # when its total is <= 0: it never counts as a group out of the ranking.
            f"_cu_neto = [_k for _k in _fuera_f if _k != {empty!r} and _k != _cu_otro] "
            "if '% del total' in _pv.columns else []"
        )
    else:
        lines.append("_cu_neto = []")
    motivo = "neto ≤ 0"
    lines += [
        "_cu_clase = pd.Series('mostrados', index=_pv_f.index)",
        "_cu_clase = _cu_clase.mask(_pv_f.isin(_cu_neto).to_numpy(), 'neto')",
        "if _cu_otro is not None:",
        "    _cu_clase = _cu_clase.mask((_pv_f == _cu_otro).to_numpy(), 'otros')",
        f"_cu_clase = _cu_clase.mask((_pv_f == {empty!r}).to_numpy(), 'vacio')",
        "_cu_etq = {'mostrados': 'Mostrados', "
        f"'neto': 'Fuera del ranking ({motivo}) (' + str(len(_cu_neto)) + ')', "
        "'otros': str(_cu_otro), "
        f"'vacio': {('Sin ' + row_label)!r}}}",
        "_cuadre = _cu_armar(_cu_clase, _pv_f, _cu_num, _cu_etq, {'otros': _cu_otro_n, 'vacio': 1}, "
        f"{bool(money)!r}, {decimals}, _cu_sin, {_cuadre_meta(metric, agg, row_label, filtered)!r})",
    ]
    return lines


def pop_cuadre_line(stdout):
    """(cuadre dict or None, stdout without any CUADRE_PREFIX line). Every
    CUADRE line is removed - even one that is not valid JSON or comes with
    an error - so the raw marker never reaches the screen."""
    cuadre, rest = None, []
    for line in (stdout or "").splitlines():
        if line.strip().startswith(CUADRE_PREFIX):
            if cuadre is None:
                try:
                    cuadre = json.loads(line.strip()[len(CUADRE_PREFIX):])
                except ValueError:
                    cuadre = None
            continue
        rest.append(line)
    return (cuadre if isinstance(cuadre, dict) else None), "\n".join(rest)


def cuadre_hidden_rest_lines():
    """With «Juntar el resto en Otros» off there is no "Otros" row: the
    cuadre's "otros" part is renamed «Sin mostrar (k)»."""
    return [
        "for _cu_p in _cuadre.get('partes', []):",
        "    if _cu_p.get('tipo') == 'otros':",
        "        _cu_p['etiqueta'] = 'Sin mostrar (' + str(_cu_p.get('grupos')) + ')'",
    ]


def cuadre_print_line():
    """Prints `_cuadre` as one CUADRE_PREFIX line (JSON, no NaN)."""
    return f"print({CUADRE_PREFIX!r} + _cu_json.dumps(_cuadre, ensure_ascii=False))"


def _top_n_lines(top_n, agg="sum", announce=None, rest_row=True):
    """Folds every group past the first `top_n` into one "Otros (k)" row -
    AFTER _pareto_marker_lines computed '% del total'/'% acumulado' and the
    80/20 sentence over ALL groups, so those numbers never change; only the
    displayed table/chart gets shorter (auditoría: a dimension with 88 values
    used to be dropped from the dashboard instead).

    `announce` (a dimension label, optional): also prints the plain-language
    NOTICE_PREFIX line saying how many groups there were and that the rest
    went to "Otros" - the manual builder shows it; the automatic catalog
    leaves it off (its stdout feeds the block's insight).

    rest_row=False (paso 4, «Juntar el resto en Otros» unchecked): the groups
    past `top_n` are left out instead of folded - no "Otros" row; the notice
    says how many are not shown (the cuadre line still carries their total)."""
    if not top_n:
        return []
    n = int(top_n)
    if not rest_row:
        notice = []
        if announce:
            most = "filas" if agg == "count" else "valor"
            notice = [
                f"    print({NOTICE_PREFIX!r} + 'Hay ' + str(len(_t)) + ' valores de ' + {str(announce)!r} + "
                f"'; muestro los {n} con más {most}. Los otros ' + str(len(_t) - {n}) + "
                "' no salen en la tabla ni en la gráfica (sí en el cuadre y en la hoja Datos del Excel).')",
            ]
        return [
            f"if len(_t) > {n}:",
            *notice,
            "    _nombre_eje = _t.index.name",
            f"    _t, _pct, _acum, _marca = _t.iloc[:{n}], _pct.iloc[:{n}], _acum.iloc[:{n}], _marca.iloc[:{n}]",
            "    for _serie in (_t, _pct, _acum, _marca):",
            "        _serie.index.name = _nombre_eje",
        ]
    rest = "mean()" if agg == "mean" else "sum()"
    notice = []
    if announce:
        most = "filas" if agg == "count" else "valor"
        notice = [
            f"    print({NOTICE_PREFIX!r} + 'Hay ' + str(len(_t)) + ' valores de ' + {str(announce)!r} + "
            f"'; muestro los {int(top_n)} con más {most} y el resto en «Otros».')",
        ]
    return [
        f"if len(_t) > {int(top_n)}:",
        *notice,
        f"    _resto = len(_t) - {int(top_n)}",
        "    _etiqueta = f'Otros ({_resto})'",
        "    _nombre_eje = _t.index.name",
        f"    _marca_otros = '✓ ← 80% aquí (dentro de Otros)' if (_marca.iloc[{int(top_n)}:] != '').any() else ''",
        f"    _t = pd.concat([_t.iloc[:{int(top_n)}], pd.Series({{_etiqueta: _t.iloc[{int(top_n)}:].{rest}}})])",
        f"    _pct = pd.concat([_pct.iloc[:{int(top_n)}], pd.Series({{_etiqueta: round(float(_pct.iloc[{int(top_n)}:].sum()), 1)}})])",
        f"    _acum = pd.concat([_acum.iloc[:{int(top_n)}], pd.Series({{_etiqueta: float(_acum.iloc[-1])}})])",
        f"    _marca = pd.concat([_marca.iloc[:{int(top_n)}], pd.Series({{_etiqueta: _marca_otros}})])",
        "    for _serie in (_t, _pct, _acum, _marca):",
        "        _serie.index.name = _nombre_eje",
    ]


def _pareto_chart_lines(value_column, money=None):
    """The classic Pareto diagram: each group's own bar (left axis, real
    values) plus the cumulative-% line (right axis, 0-100 - this is the
    actual "80/20" part) over the exact same _t/_acum _pareto_marker_lines()
    already computed - no new calculation, just a second way to look at the
    same numbers.

    User feedback: "esta grafica la tenemos que sacar al instante en que
    hacemos el Resumen... con sus ejes en porcentaje" - drawn automatically
    every time build_summary_code runs (not a separate chart type the user
    has to go pick manually in no-code-chart), placed immediately before the
    table's own final DataFrame expression. Both end up in the same
    response for free: execution.py's _capture_figure() runs after every
    cell regardless of what its final expression was (which stays the
    DataFrame, untouched) - no new capture mechanism needed here, and
    app-cell-result.component.html already renders result_html and
    chart_svg side by side whenever both are present.

    x-axis tick labels are hidden past HIGH_CARDINALITY_THRESHOLD groups -
    same threshold chart_builder.py already uses for its own cardinality
    warning. A real file had 79 clients: individual labels there would only
    overlap into unreadable clutter, and the table right next to this chart
    already has every real category name - the chart's job is the shape of
    the curve and where it crosses 80%, not re-reading every label. User
    feedback: "sería bueno tener un tooltip... para diferenciar[los] cuando
    no caben todos los representantes" - each bar gets a hover tooltip with
    its full name, value, and cumulative % (same set_gid()/native <title>
    mechanism as chart_builder.py's torta/barras - see
    execution.py's _inject_svg_tooltips), so the exact identity a hidden
    x-axis label would have shown is still one hover away.
    """
    is_money = _looks_like_money(value_column) if money is None else money
    return [
        "import urllib.parse as _urlp",
        "_fmt_valor = lambda v: " + (money_label_code("v") if is_money else es_number_code("v")),
        "_fig, _ax1 = plt.subplots(figsize=(11, 6))",
        "_barras_pareto = _ax1.bar(range(len(_t)), _t.values, color=plt.get_cmap('tab20').colors[0])",
        f"_ax1.set_ylabel({value_column!r})",
        "_ax1.yaxis.set_major_formatter(plt.FuncFormatter(lambda y, _pos: _fmt_valor(y)))",
        "_ax2 = _ax1.twinx()",
        "_ax2.plot(range(len(_t)), _acum.values, color='#d62728', marker='o', markersize=3, linewidth=1.5)",
        "_ax2.set_ylim(0, 105)",
        "_ax2.set_ylabel('% acumulado')",
        "_ax2.yaxis.set_major_formatter(plt.FuncFormatter(lambda y, _pos: f'{y:.0f}%'))",
        "_ax2.axhline(80, color='#888888', linestyle='--', linewidth=1)",
        PCT_TEXT_LINE,
        "for _bp, _i, _v, _a in zip(_barras_pareto, _t.index, _t.values, _acum.values): "
        "_bp.set_gid('tt-' + _urlp.quote(f'{_i}: {_fmt_valor(_v)} ({_pct_txt(_a)} acum)'))",
        f"if len(_t) <= {HIGH_CARDINALITY_THRESHOLD}:",
        "    _ax1.set_xticks(range(len(_t)))",
        "    _ax1.set_xticklabels([str(_i)[:20] for _i in _t.index], rotation=45, ha='right')",
        "else:",
        "    _ax1.set_xticks([])",
        "plt.title('Pareto (80/20)', fontsize=13, fontweight='bold')",
        "plt.tight_layout()",
    ]


def build_summary_code(
    variable,
    columns,
    value_column,
    filters=None,
    agg="sum",
    top_n=None,
    negatives="separate",
    show_percent=True,
    announce_top_n=False,
    rest_row=True,
):
    """Group by column(s), sum a value column, and compute each group's
    share of the total plus a running cumulative share (sorted descending)
    - answers "who concentrates the value" (Story 8.2) directly, and marks
    the exact row where the cumulative share first reaches 80% (Story 8.3,
    Pareto) with a plain-text column instead of a pandas Styler background
    color - a Styler isn't a DataFrame/Series, so execution.py's existing
    _capture_value() wouldn't know how to render it without being extended;
    a text column needs zero changes there.

    Reuses chart_builder._grouping_expr() rather than duplicating the
    single-vs-multiple-column / composite-key-join / fillna('(vacío)')
    logic it already established and tested - so the two modules can't
    quietly diverge on how a composite key is built.

    Simplification (documented, not handled): assumes value_column sums are
    non-negative, so the cumulative share is monotonically increasing (the
    typical case - invoice/client totals). A heavily mixed-sign value_column
    could make "where it crosses 80%" less intuitive - out of scope here,
    same risk tolerance as the rest of this epic.

    User feedback (real file: "detallado comfenalco"): when value_column
    looks like money, the displayed group totals get the same "$ "/"." pesos
    treatment as build_sort_code - only in this FINAL DataFrame, after _t has
    already done its numeric duty in _pareto_marker_lines above (percentages,
    the 80% crossing) - a formatted string can't be summed or divided.

    filters (Story 8.4, user feedback: "también en Resumen y porcentaje por
    columna") - same Excel-style {"column", "values"} filters as
    build_sort_code, applied before grouping so every total/percentage/the
    80% crossing reflects the filtered rows, not the whole file.

    Also draws the classic Pareto diagram (bars + cumulative-% line, see
    _pareto_chart_lines) automatically - user feedback: "esta grafica la
    tenemos que sacar al instante en que hacemos el Resumen... con sus ejes
    en porcentaje" - not a separate chart type to go pick manually.

    show_percent=False (manual builder, "Mostrar"): the table carries only
    the value column - the 80/20 sentence and the chart are still computed.
    announce_top_n: print the "Hay N valores..." notice when top_n folds
    groups into "Otros" (see _top_n_lines).
    """
    filter_lines, source = _filter_lines(variable, filters or [])
    grouping = _grouping_expr(source, columns)
    is_money = _looks_like_money(value_column) and agg != "count"
    value_expr = _money_format_expr("_t") if is_money else "_t.map(_num_es)"
    announce = " - ".join(columns) if announce_top_n else None
    if show_percent:
        frame = (
            f"pd.DataFrame({{{value_column!r}: {value_expr}, '% del total': _pct.map(_pct_es), "
            "'% acumulado': _acum.map(_pct_es), '80/20': _marca})"
        )
    else:
        frame = f"pd.DataFrame({{{value_column!r}: {value_expr}}})"
    composite = " - ".join(columns)
    # Cuadre al peso (13-2): every row of the (filtered) file in one part,
    # computed before "Otros" folds the table.
    cuadre = []
    if negatives == "separate":
        cuadre = _cuadre_summary_lines(
            source, grouping, value_column, agg, top_n, composite, bool(filters), is_money
        ) + ([] if rest_row else cuadre_hidden_rest_lines()) + [cuadre_print_line()]
    lines = (
        filter_lines
        + _pareto_marker_lines(source, grouping, value_column, agg=agg, negatives=negatives)
        + cuadre
        + _top_n_lines(top_n, agg, announce=announce, rest_row=rest_row)
        + _pareto_chart_lines(value_column, money=is_money)
        + DISPLAY_HELPER_LINES
        + [
            f"_vista = {frame}",
            # A composite key (2+ columns) has no name of its own: it is named
            # after its columns, so its header and record key say what it is.
            "if _vista.index.nlevels == 1 and _vista.index.name is None:",
            f"    _vista.index.name = {composite!r}",
            # One header row: the group name goes in the header's first cell
            # (the columns' name) instead of a second header row of its own
            # (the index name) - execution.py keys the records by that name.
            # Only for a one-level index: a MultiIndex keeps its level names.
            "if _vista.index.nlevels == 1:",
            "    _vista = _vista.rename_axis(index=None, columns=_vista.index.name)",
            scratch_cleanup_line(DISPLAY_SCRATCH + CUADRE_SCRATCH),
            # Bare expression: execution.py captures the cell's LAST
            # expression; popping _vista leaves no copy in the session.
            "globals().pop('_vista')",
        ]
    )
    return "\n".join(lines)


def build_summary_detail_code(
    variable, columns, value_column, filters=None, agg="sum", top_n=None, negatives="separate"
):
    """User feedback on the grouped summary (build_summary_code): "faltaria
    un resumen detallado, en el que por ejemplo salga LATIN LOGISTICS
    COLOMBIA S.A.S. las n veces" - the aggregate total per group isn't
    enough, they also want every individual row that makes up that total.

    Shape: one subtotal ("... — TOTAL") row per group, immediately followed
    by that group's own rows sorted by value_column descending, with a
    '% de su grupo' column (each row's share of ITS OWN group's total, not
    the grand total - build_summary_code already covers "share of the grand
    total"). Groups themselves are ordered by group total descending, same
    as build_summary_code, so the biggest group's block appears first - the
    "como un Excel con subtotales" shape the user asked for.

    Reuses chart_builder._grouping_expr() for the same reason build_summary_code
    does - single source of truth for the single-vs-multi-column / composite-key
    / fillna('(vacío)') logic. Also reuses _pareto_marker_lines() (bug report:
    checking "Mostrar detalle" was silently dropping the 80/20 analysis the
    aggregate summary already had) - the marker/'% del total'/'% acumulado'
    are GROUP-level metrics, so they're attached to each group's "— TOTAL"
    row only, never to the individual rows underneath it (which carry their
    own row-level '% de su grupo' instead).

    User feedback (real file: "detallado comfenalco"): when value_column
    looks like money, its displayed values (both the "— TOTAL" subtotal rows
    AND the individual rows underneath) get the same "$ "/"." pesos
    treatment as build_sort_code/build_summary_code - applied once to the
    already-concatenated _final column at the very end, after every numeric
    use of value_column (the group sort, the per-row sort, the % de su
    grupo math) is done - a formatted string can't be summed, divided, or
    sorted numerically.

    filters - same Excel-style {"column", "values"} filters as
    build_summary_code, applied before grouping (see _filter_lines).

    agg/negatives - same meaning as build_summary_code (the "— TOTAL" rows
    carry the per-group aggregate; groups out of the ranking are listed in
    stdout, not in the table). top_n - only the first top_n groups get their
    detail rows (a line in stdout says how many were left out).
    """
    filter_lines, source = _filter_lines(variable, filters or [])
    grouping = _grouping_expr(source, columns)
    lines = filter_lines + _pareto_marker_lines(source, grouping, value_column, agg=agg, negatives=negatives)
    if top_n:
        lines += [
            f"if len(_t) > {int(top_n)}:",
            f"    print(f'Detalle de los {int(top_n)} grupos principales de {{len(_t)}}.')",
            f"    _t, _pct, _acum, _marca = (_s.iloc[:{int(top_n)}] for _s in (_t, _pct, _acum, _marca))",
        ]
    lines += [
        f"_grupo = {grouping}",
        f"_total_grupo = {source}.groupby(_grupo)[{value_column!r}].transform('sum')",
        # Same zero-total guard as build_summary_code/build_sort_code - a
        # group whose rows cancel out to exactly zero (e.g. a 'saldo'
        # column) would otherwise leak inf/nan into '% de su grupo'.
        f"_pct_grupo = ({source}[{value_column!r}] / _total_grupo * 100)"
        ".round(1).replace([float('inf'), float('-inf')], 0).fillna(0)",
        f"_detalle = {source}.assign(**{{'Grupo': _grupo, '% de su grupo': _pct_grupo}})",
        # Rows of groups outside the ranking (net <= 0, "(vacío)", past top_n)
        # are not detailed - those groups are listed in stdout instead.
        "_detalle = _detalle[_detalle['Grupo'].isin(_t.index)]",
        # Categorical (not plain sort_values on the string column) so groups
        # stay ordered by TOTAL descending (same order _t already has), not
        # alphabetically - matches build_summary_code's ordering.
        "_detalle['Grupo'] = pd.Categorical(_detalle['Grupo'], categories=_t.index, ordered=True)",
        f"_detalle = _detalle.sort_values(['Grupo', {value_column!r}], ascending=[True, False])",
        f"_filas_subtot = pd.DataFrame({{"
        f"'Grupo': [f'{{g}} — TOTAL' for g in _t.index], {value_column!r}: _t.values, "
        "'% del total': _pct.values, '% acumulado': _acum.values, '80/20': _marca.values})",
        "_filas_subtot['__orden__'] = range(len(_t))",
        "_filas_subtot['__es_total__'] = True",
        "_detalle['__orden__'] = _detalle['Grupo'].map({g: i for i, g in enumerate(_t.index)})",
        "_detalle['__es_total__'] = False",
        "_final = pd.concat([_filas_subtot, _detalle], ignore_index=True)",
        "_final = _final.sort_values(['__orden__', '__es_total__'], ascending=[True, False])"
        ".drop(columns=['__orden__', '__es_total__'])",
    ]
    # The individual rows keep every original column: other explicit money
    # columns are shown in pesos too.
    lines += _format_money_columns_lines("_final", _other_money_columns({value_column}))
    # Bare expression, not assigned to a variable - execution.py only
    # captures the LAST expression statement of a cell as the result.
    if _looks_like_money(value_column) and agg != "count":
        lines.append(
            f"_final.assign(**{{{value_column!r}: {_money_format_expr(f'_final[{value_column!r}]')}}})"
        )
    else:
        lines.append("_final")
    return "\n".join(lines)


# --- Manual builder (Sin código, paso 4): cross table ----------------------

_AGG_FUNC = {"sum": "sum", "mean": "mean", "count": "count"}
PIVOT_PERCENT_COLUMNS = ("% del total", "% acumulado")
# Suffix of a real key that would clash with a label the table adds itself
# ("Total general", the "Filas por" name, the % columns).
DATA_SUFFIX = " (dato)"
# Helpers the cross table leaves in the session namespace: removed at the
# end of the generated code (the session must not keep copies of the data).
PIVOT_SCRATCH = (
    "_pv", "_pv_val", "_pv_f", "_pv_c", "_orden_f", "_orden_c", "_reales", "_sin", "_viejos",
    "_etq", "_otros", "_gran", "_cuerpo", "_vista", "_c", "_clave", "_norm", "_sin_tz",
    "_a_fecha", "_a_fecha_crudo", "_filtrado", "_f_num", "_f_fecha", "_sin_fecha",
    "_tot_f", "_fuera_f", "_base", "_ok", "_neg", "_g_ok", "_g_clave", "_g_blanco", "_pv_otro",
) + CUADRE_SCRATCH
# Blank keys become "(vacío)" (like the summary); a key equal to one of
# `_res` gets DATA_SUFFIX so it never collides with the table's own labels.
_KEY_LINE = (
    "_clave = lambda _s, _res: " + repr(EMPTY_GROUP_LABEL) + " if not str(_s).strip() else "
    "(str(_s) + " + repr(DATA_SUFFIX) + " if str(_s) in _res else str(_s))"
)


def scratch_cleanup_line(names=PIVOT_SCRATCH):
    """One statement that removes `names` from the session namespace."""
    return f"[globals().pop(_n, None) for _n in {tuple(names)!r}]"


def _axis_lines(target, source, columns, is_date, top, agg, order_name, reserved=(MARGIN_LABEL,), count_name=None):
    """Key + order of one axis of the cross table.

    Leaves `target` (a Series of text keys aligned with `source`, already
    folded) and `order_name` (the list of keys in display order). Categories
    are ranked by the aggregated value (largest first) and everything past
    `top` becomes one "Otros (k)" key; a date axis is grouped by month, in
    time order, and the oldest months past `top` are folded into one
    "Antes de ..." key. Either way a NOTICE_PREFIX line says so."""
    label = " - ".join(columns)
    func = _AGG_FUNC[agg]
    most = "filas" if agg == "count" else "valor"
    top = int(top)
    if is_date:
        return [
            f"{target} = _a_fecha({source}[{columns[0]!r}]).dt.strftime('%Y-%m').fillna({NO_DATE_LABEL!r})",
            f"_reales = sorted(_k for _k in {target}.unique() if _k != {NO_DATE_LABEL!r})",
            f"_sin = [{NO_DATE_LABEL!r}] if ({target} == {NO_DATE_LABEL!r}).any() else []",
            f"{order_name} = _reales + _sin",
            f"if len(_reales) > {top}:",
            f"    _viejos = _reales[:-{top}]",
            f"    _etq = 'Antes de ' + _reales[-{top}] + ' (' + str(len(_viejos)) + ' meses)'",
            f"    {target} = {target}.where(~{target}.isin(_viejos), _etq)",
            f"    {order_name} = [_etq] + _reales[-{top}:] + _sin",
            f"    print({NOTICE_PREFIX!r} + 'Hay ' + str(len(_reales)) + ' meses en ' + {label!r} + "
            f"'; muestro los {top} más recientes y los anteriores juntos en ' + _etq + '.')",
        ]
    if len(columns) == 1:
        key = f"{source}[{columns[0]!r}].map(_norm)"
    else:
        key = f"{source}[{list(columns)!r}].apply(lambda _col: _col.map(_norm)).agg(' - '.join, axis=1)"
    return [
        f"{target} = {key}.map(lambda _s: _clave(_s, {tuple(reserved)!r}))",
        f"{order_name} = list(_pv_val.groupby({target}).agg({func!r})"
        ".sort_values(ascending=False, kind='stable').index)",
        f"if len({order_name}) > {top}:",
        f"    _otros = 'Otros (' + str(len({order_name}) - {top}) + ')'",
        f"    print({NOTICE_PREFIX!r} + 'Hay ' + str(len({order_name})) + ' valores de ' + {label!r} + "
        f"'; muestro los {top} con más {most} y el resto en «Otros».')",
        *([f"    {count_name} = len({order_name}) - {top}"] if count_name else []),
        f"    {target} = {target}.where({target}.isin({order_name}[:{top}]), _otros)",
        f"    {order_name} = {order_name}[:{top}] + [_otros]",
    ]


def _pivot_percent_lines(row_label, value, rows_are_dates):
    """'% del total' and (for ranked rows) '% acumulado' of the cross table,
    with the summary's rule for negatives (negatives='separate'): the
    percentages are taken over the rows whose total is > 0; rows with a
    total <= 0 and the blank key ("(vacío)" / "(sin fecha)") are moved to the
    end without a percentage and a plain notice says why. The "Total general"
    row never carries a '% acumulado' (and only carries 100 % in '% del
    total' when no row was left out). A grand total <= 0 shows no
    percentage at all (as before)."""
    empty = NO_DATE_LABEL if rows_are_dates else EMPTY_GROUP_LABEL
    what = value if value is not None else "filas"
    m = MARGIN_LABEL
    lines = [
        f"_gran = _pv.loc[{m!r}, {m!r}]",
        f"_tot_f = _pv[{m!r}].drop({m!r})",
        f"_fuera_f = [_k for _k in _tot_f.index if _k == {empty!r} or not (_tot_f[_k] > 0)]",
        "_base = _tot_f.drop(_fuera_f).sum()",
        "if _gran > 0 and _base > 0:",
    ]
    if not rows_are_dates:
        # Rows out of the percentages go last (before "Total general").
        lines.append(
            f"    _pv = _pv.reindex([_k for _k in _tot_f.index if _k not in _fuera_f] + _fuera_f + [{m!r}])"
        )
    lines += [
        f"    _ok = pd.Series([_k != {m!r} and _k not in _fuera_f for _k in _pv.index], index=_pv.index)",
        f"    _pv['% del total'] = (_pv[{m!r}] / _base * 100).where(_ok)",
        f"    _pv.loc[{m!r}, '% del total'] = float('nan') if _fuera_f else 100.0",
    ]
    if not rows_are_dates:
        lines.append(f"    _pv['% acumulado'] = (_pv[{m!r}].where(_ok).cumsum() / _base * 100).where(_ok)")
    lines += [
        f"    _neg = [_k for _k in _fuera_f if _k != {empty!r}]",
        "    if _neg:",
        f"        print({NOTICE_PREFIX!r} + str(len(_neg)) + (' valor' if len(_neg) == 1 else ' valores') + "
        f"{' de ' + row_label + ' con ' + what + ' neto ≤ 0 (notas crédito, devoluciones): '!r} + "
        "('no entra' if len(_neg) == 1 else 'no entran') + ' en los %.')",
        f"    if {empty!r} in _fuera_f:",
        f"        print({NOTICE_PREFIX + 'Las filas sin ' + row_label + ' ' + empty + ' no entran en los %.'!r})",
        "else:",
        f"    print({NOTICE_PREFIX!r} + 'El total general es cero o negativo, así que no muestro "
        "porcentajes: no se pueden leer como parte del total.')",
    ]
    return lines


def _multi_value_lines(source, values, agg, m=MARGIN_LABEL):
    """Several values side by side ("Valores": Corriente, 1 - 30, ...): one
    column per value, the "Total general" row, and a "Total general" column
    per row only when every value is money and they add up (sum). No
    percentages. Leaves `_pv` (the rows key `_pv_f` / `_orden_f` exist)."""
    func = _AGG_FUNC[agg]
    names = [(v + DATA_SUFFIX if v == m else v) for v in values]
    lines = [
        "_pv = pd.DataFrame({_n: pd.to_numeric(" + source + "[_v], errors='coerce').groupby(_pv_f).agg("
        + repr(func) + ") for _v, _n in zip(" + repr(list(values)) + ", " + repr(names) + ")}).reindex(index=_orden_f)",
        "_pv.loc[" + repr(m) + "] = [pd.to_numeric(" + source + "[_v], errors='coerce').agg(" + repr(func)
        + ") for _v in " + repr(list(values)) + "]",
    ]
    if agg == "sum" and all(_looks_like_money(v) for v in values):
        lines.append(f"_pv[{m!r}] = _pv[{names!r}].sum(axis=1)")
    return lines


def pivot_lines(
    source,
    rows,
    columns=None,
    value=None,
    agg="sum",
    top_rows=PIVOT_MAX_ROWS,
    top_cols=PIVOT_MAX_COLS,
    show_percent=True,
    date_columns=(),
    values=None,
    rest_row=True,
):
    """Lines that leave `_pv`, the NUMERIC cross table of the (already
    filtered) `source`: one row per `rows` key, one column per `columns` key
    (or only the MARGIN_LABEL column when there is no `columns`), a
    MARGIN_LABEL totals row and column, and - when `show_percent` and the
    values add up (sum/count, not mean) - '% del total' of each row's total
    and, for ranked (non-date) rows, '% acumulado'. Values stay numbers;
    formatting is the caller's (build_pivot_code for the screen; the Excel
    export writes numbers with a number format).

    `value` None counts rows (agg is then 'count'). Totals come from the raw
    rows (pivot_table margins), so the total of a "mean" is the mean of
    every row, not the mean of the cells.

    `values` (2 or more columns, never with `columns`): one column per value
    instead - see _multi_value_lines. Rows are ranked by the sum of all the
    values; no percentages.

    `rest_row` False: the folded row ("Otros (k)" / "Antes de ...") is
    dropped at the end, after the totals, percentages and cuadre - so
    "Total general" stays the total of every filtered row.
    """
    values = list(values or [])
    multi = len(values) > 1
    if multi:
        columns = None
        value = values[0]
    if value is None:
        agg = "count"
    func = _AGG_FUNC[agg]
    rows = list(rows)
    date_columns = set(date_columns or ())
    rows_are_dates = len(rows) == 1 and rows[0] in date_columns
    cols_are_dates = bool(columns) and columns in date_columns
    row_label = " - ".join(rows)
    lines = [_NORMALIZER_LINE, _KEY_LINE]
    if rows_are_dates or cols_are_dates:
        lines += _DATE_PARSER_LINES
    if value is None:
        lines.append(f"_pv_val = pd.Series(1.0, index={source}.index)")
    elif multi and agg == "sum" and all(_looks_like_money(v) for v in values):
        # Pesos that add up (aging buckets): rows ranked by the whole debt.
        lines.append(f"_pv_val = {source}[{values!r}].apply(pd.to_numeric, errors='coerce').sum(axis=1)")
    elif multi:
        # Mixed units (pesos + días) or an average: ranked by the first value.
        lines.append(f"_pv_val = pd.to_numeric({source}[{values[0]!r}], errors='coerce')")
    else:
        lines.append(f"_pv_val = pd.to_numeric({source}[{value!r}], errors='coerce')")
    lines += _axis_lines(
        "_pv_f", source, rows, rows_are_dates, top_rows, agg, "_orden_f", count_name=None if multi else "_cu_otro_n"
    )
    # The folded row key, captured before "Columnas por" reuses the helper
    # names (dropped at the end when rest_row is False).
    if rows_are_dates:
        lines.append(f"_pv_otro = _orden_f[0] if len(_reales) > {int(top_rows)} else None")
    else:
        lines.append(f"_pv_otro = _orden_f[-1] if len(_orden_f) > {int(top_rows)} else None")
    if not multi:
        # The folded key of "Filas por" (before "Columnas por" reuses the
        # same helper names): the cuadre's "otros" part.
        if rows_are_dates:
            lines += [
                f"_cu_otro = _etq if len(_reales) > {int(top_rows)} else None",
                f"_cu_otro_n = len(_reales) - {int(top_rows)} if _cu_otro is not None else 0",
            ]
        else:
            lines += [
                f"_cu_otro = _orden_f[-1] if len(_orden_f) > {int(top_rows)} else None",
                "_cu_otro_n = _cu_otro_n if _cu_otro is not None else 0",
            ]
    if multi:
        lines += _multi_value_lines(source, values, agg)
    elif columns:
        reserved = (MARGIN_LABEL, row_label) + PIVOT_PERCENT_COLUMNS
        lines += _axis_lines("_pv_c", source, [columns], cols_are_dates, top_cols, agg, "_orden_c", reserved)
        lines += [
            "_pv = pd.DataFrame({'_f': _pv_f, '_c': _pv_c, '_v': _pv_val}).pivot_table("
            f"index='_f', columns='_c', values='_v', aggfunc={func!r}, margins=True, "
            f"margins_name={MARGIN_LABEL!r})",
            f"_pv = _pv.reindex(index=_orden_f + [{MARGIN_LABEL!r}], columns=_orden_c + [{MARGIN_LABEL!r}])",
        ]
    else:
        lines += [
            f"_pv = _pv_val.groupby(_pv_f).agg({func!r}).to_frame({MARGIN_LABEL!r}).reindex(index=_orden_f)",
            f"_pv.loc[{MARGIN_LABEL!r}] = _pv_val.agg({func!r})",
        ]
    if agg == "count":
        lines.append("_pv = _pv.fillna(0).astype('int64')")
    elif agg == "sum":
        lines.append("_pv = _pv.fillna(0)")
    lines += [
        f"_pv.index.name = {row_label!r}",
        f"_pv.columns.name = {columns!r}",
    ]
    percent = show_percent and agg != "mean" and not multi
    if percent:
        lines += _pivot_percent_lines(row_label, value, rows_are_dates)
    if not multi:
        money = value is not None and agg != "count" and _looks_like_money(value)
        # _filter_lines names the narrowed rows "_filtrado" (only with filters).
        filtered = source == "_filtrado"
        lines += _cuadre_pivot_lines(source, value, agg, rows_are_dates, percent, row_label, filtered, money)
        if not rest_row:
            lines += cuadre_hidden_rest_lines()
    if not rest_row:
        what = "meses" if rows_are_dates else "valores"
        lines += [
            "if _pv_otro is not None and _pv_otro in _pv.index:",
            "    _pv = _pv.drop(index=_pv_otro)",
            f"    print({NOTICE_PREFIX!r} + 'La fila ' + str(_pv_otro) + ' no se muestra (Juntar el resto en "
            f"«Otros» está desmarcado): esos {what} no salen en la tabla, pero sí cuentan en Total general.')",
        ]
    return lines


def build_pivot_code(
    variable,
    rows,
    columns=None,
    value=None,
    agg="sum",
    filters=None,
    top_rows=PIVOT_MAX_ROWS,
    top_cols=PIVOT_MAX_COLS,
    show_percent=True,
    date_columns=(),
    values=None,
    rest_row=True,
):
    """Manual builder cross table ("Filas por" x "Columnas por"), run in the
    worker like every other no-code table: filters first, then pivot_lines()
    over the filtered rows, then a display copy - every value cell in pesos
    when the value is money (and not a count). Rows past `top_rows` and
    columns past `top_cols` go to "Otros (k)"; a date axis is grouped by
    month. Notices are printed with NOTICE_PREFIX. `values` (2 or more):
    one column per value, each in pesos when it is money. Blank cells (a
    percentage left out, an average without rows) show empty, never "NaN"."""
    filter_lines, source = _filter_lines(variable, filters or [])
    values = list(values or [])
    multi = len(values) > 1
    lines = filter_lines + pivot_lines(
        source, rows, columns, value, agg, top_rows, top_cols, show_percent, date_columns, values=values,
        rest_row=rest_row,
    )
    if not multi:
        lines.append(cuadre_print_line())
    if multi:
        money_cols = [] if agg == "count" else [v for v in values if _looks_like_money(v)]
        if money_cols and len(money_cols) == len(values) and agg == "sum":
            money_cols.append(MARGIN_LABEL)
        money = bool(money_cols)
    else:
        money = value is not None and agg != "count" and _looks_like_money(value)
        money_cols = None
    lines += DISPLAY_HELPER_LINES + ["_vista = _pv.copy()"]
    if agg == "mean" and not money:
        lines.append("_vista = _vista.round(2)")
    money_cell = _money_format_expr("_vista[_c]")
    plain_cell = "_vista[_c].map(_num_es)"
    if money_cols is not None:
        cell = f"({money_cell} if _c in {money_cols!r} else {plain_cell})"
    else:
        cell = money_cell if money else plain_cell
    lines += [
        "for _c in _vista.columns:",
        f"    _vista[_c] = _vista[_c].map(_pct_es) if _c in {PIVOT_PERCENT_COLUMNS!r} else {cell}",
        # A blank cell (a row left out of the %, a mean without rows) is
        # shown empty - never "NaN".
        "_vista = _vista.astype(object).where(_vista.notna(), '')",
        # One header row (see build_summary_code): the "Filas por" name goes
        # in the header's first cell; the "Columnas por" name is not repeated
        # as a header row of its own.
        "_vista.columns.name = _vista.index.name",
        "_vista.index.name = None",
    ]
    # Bare expression: execution.py captures the cell's LAST expression. The
    # helpers are removed first and _vista is popped by that last expression,
    # so nothing of this table stays in the session.
    lines.append(scratch_cleanup_line(tuple(n for n in PIVOT_SCRATCH if n != "_vista") + DISPLAY_SCRATCH))
    lines.append("globals().pop('_vista')")
    return "\n".join(lines)
