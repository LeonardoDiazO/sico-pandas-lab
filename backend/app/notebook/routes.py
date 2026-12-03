"""HTTP surface for the free-practice notebook.

All responses go through api_response() so the envelope matches the shared
SICO ApiResponse contract. The worker lifecycle is delegated entirely to the
WorkerManager stored on the Flask app.
"""
import datetime
import json
import io
import math

from flask import Blueprint, current_app, request, send_file

from app.data_access.excel_profiler import (
    TYPE_NUMERICA,
    VERDICT_NO_USABLE,
    profile_workbook,
    sheet_summary,
    stack_sheets,
)
from app.data_access.excel_style import capture_styles, money_columns_from_style
from app.notebook.analysis_catalog import MAX_AUTO_BLOCKS, build_catalog, filtered_totals
from app.notebook.chart_builder import (
    CHART_TYPES,
    HIGH_CARDINALITY_THRESHOLD,
    build_cardinality_check_code,
    _grouping_expr,
    build_chart_code,
    _looks_like_money,
    looks_like_aging_bucket,
    looks_like_money_by_name,
    money_columns,
    needs_cardinality_check,
)
from app.notebook import change_explainer, compare_builder, computed_columns
from app.notebook.excel_export import (
    MAX_DATA_ROWS,
    build_board_workbook,
    build_compare_workbook,
    build_export_workbook,
    traffic_legend,
)
from app.notebook.chart_explanation import build_chart_explanation
from app.notebook.nl_chart_interpreter import InterpreterUnavailableError, interpret_chart_request
from app.notebook.semantic_classifier import ROLES as CLASSIFICATION_ROLES, classify_columns
from app.notebook.pareto_narrative import build_stats_payload, generate_pareto_narrative
from app.notebook.table_builder import (
    AGG_LABELS,
    AGGREGATIONS,
    COUNT_COLUMN,
    pop_cuadre_line,
    DETAIL_MAX_ROWS,
    MARGIN_LABEL,
    MAX_FILTER_VALUES,
    NOTICE_PREFIX,
    PIVOT_MAX_COLS,
    PIVOT_MAX_ROWS,
    PIVOT_SCRATCH,
    _cuadre_summary_lines,
    _filter_lines,
    _pareto_marker_lines,
    _top_n_lines,
    cuadre_hidden_rest_lines,
    build_column_range_code,
    build_column_values_code,
    build_detail_rows_code,
    build_filtered_count_code,
    build_pivot_code,
    build_sort_code,
    build_summary_code,
    build_summary_detail_code,
    describe_filter,
    normalize_filters,
    pivot_lines,
    scratch_cleanup_line,
)
from app.notebook.table_explanation import (
    build_sort_explanation,
    build_summary_detail_explanation,
    build_pivot_explanation,
    build_summary_explanation,
)
from app.utils.api_response import api_response
from app.utils.session import current_session_id

notebook_bp = Blueprint("notebook", __name__, url_prefix="/api/notebook")



_session_id = current_session_id


def _manager():
    return current_app.config["WORKER_MANAGER"]


def _serialize_profile(profile):
    """snake_case internals -> camelCase at the API edge (ApiResponse contract)."""
    return {
        "verdict": profile["verdict"],
        "headerRowIndex": profile["header_row_index"],
        "columns": profile["columns"],
        "detail": profile["detail"],
        # Data-quality panel (blanks, duplicates, negatives, removed total
        # rows) - see excel_profiler.build_quality().
        "quality": profile.get("quality"),
    }


def _mark_money(profile):
    """Suggests the "Es dinero" mark on every numeric column: its name looks
    like money (chart_builder heuristic) or its cells are formatted with a
    currency sign in the uploaded file. The user can correct it in step 2;
    from then on the explicit list (`moneyColumns`) is what counts."""
    by_format = money_columns_from_style(profile.get("style"))
    numeric = [c for c in profile.get("columns") or [] if c.get("type") == TYPE_NUMERICA]
    for column in profile.get("columns") or []:
        name = column.get("name")
        column["money"] = bool(
            column.get("type") == TYPE_NUMERICA and (looks_like_money_by_name(name) or name in by_format)
        )
    # Aging buckets ("Corriente", "1 - 30", "Más de 90") are pesos when the
    # file already has a money column (a receivables report).
    if any(c["money"] for c in numeric):
        for column in numeric:
            if looks_like_aging_bucket(column.get("name")):
                column["money"] = True
    return profile


def _capture_upload_styles(file, sheets):
    """Attaches the visual format of each usable sheet (excel_style) to its
    profile under "style" - internal only, never serialized. Best-effort."""
    try:
        file.seek(0)
        data = file.read()
    except Exception:  # noqa: BLE001
        return
    targets = {
        name: [c["name"] for c in profile.get("columns") or []]
        for name, profile in sheets
        if profile.get("dataframe") is not None
    }
    styles = capture_styles(data, targets)
    for name, profile in sheets:
        profile["style"] = styles.get(name)


def _bind_or_stage(var_name, profile, extra=None):
    """Shared tail of /upload-excel and /select-sheets: bind a clean table
    right away, stage one that needs cleanup confirmation, or do nothing for
    an unusable one. Returns the ApiResponse."""
    df = profile["dataframe"]
    verdict = profile["verdict"]
    bound = False
    _mark_money(profile)
    if verdict == "usable":
        _manager().bind(_session_id(), var_name, df)
        _manager().remember_profile(_session_id(), var_name, profile["columns"], rows=int(df.shape[0]))
        _manager().remember_style(_session_id(), var_name, profile.get("style"))
        bound = True
    elif verdict == "usable_con_limpieza":
        _manager().stage_pending_upload(_session_id(), var_name, df, profile)

    rows = int(df.shape[0]) if df is not None else 0
    columns = list(map(str, df.columns)) if df is not None else []
    data = {
        "variable": var_name,
        "rows": rows,
        "columns": columns,
        "profile": _serialize_profile(profile),
        "bound": bound,
        "needsSheetSelection": False,
        **(extra or {}),
    }
    message = f"Excel cargado como '{var_name}' ({rows} filas)." if bound else profile["detail"]
    if data.get("warning"):
        message = f"{message} {data['warning']}"
    return api_response(data=data, message=message)


@notebook_bp.post("/execute")
def execute_cell():
    payload = request.get_json(silent=True) or {}
    code = payload.get("code", "")
    if not isinstance(code, str) or not code.strip():
        return api_response(
            message="No hay código para ejecutar.", success=False, status=400
        )
    result = _manager().execute(_session_id(), code)
    return api_response(data=result, message="ejecutado")


@notebook_bp.post("/restart")
def restart_session():
    _manager().restart(_session_id())
    return api_response(message="Sesión reiniciada. Empiezas con un notebook limpio.")


@notebook_bp.post("/upload-excel")
def upload_excel():
    if "file" not in request.files:
        return api_response(
            message="No se recibió ningún archivo.", success=False, status=400
        )
    file = request.files["file"]
    var_name = (request.form.get("variable") or "df").strip() or "df"
    try:
        sheets = profile_workbook(file)
    except ValueError as exc:
        return api_response(message=str(exc), success=False, status=400)
    if not sheets:
        return api_response(message="El archivo no tiene hojas.", success=False, status=400)
    _capture_upload_styles(file, sheets)

    # A new upload always supersedes whatever this session had pending before,
    # regardless of this upload's own verdict -- otherwise a stale staged
    # DataFrame from an earlier "usable_con_limpieza" attempt could still be
    # bound later by a delayed/duplicate confirm-excel-cleanup call.
    _manager().discard_pending_upload(_session_id())
    _manager().discard_pending_workbook(_session_id())
    _forget_second_file()

    usable = [(name, profile) for name, profile in sheets if profile["verdict"] != VERDICT_NO_USABLE]
    if len(usable) >= 2:
        # Several usable sheets: let the user choose which ones to stack
        # (POST /select-sheets). Nothing is bound yet.
        _manager().stage_pending_workbook(_session_id(), var_name, sheets)
        return api_response(
            data={
                "variable": var_name,
                "rows": 0,
                "columns": [],
                "profile": None,
                "bound": False,
                "needsSheetSelection": True,
                "sheets": [sheet_summary(name, profile) for name, profile in sheets],
            },
            message=f"El archivo tiene {len(usable)} hojas con datos. Elige cuáles incluir.",
        )

    name, profile = usable[0] if usable else sheets[0]
    extra = {"sheetsUsed": [name]} if len(sheets) > 1 else None
    return _bind_or_stage(var_name, profile, extra)


@notebook_bp.post("/select-sheets")
def select_sheets():
    """Stacks the sheets the user picked from a multi-sheet upload into one
    DataFrame (column `Hoja`), then continues exactly like /upload-excel."""
    payload = request.get_json(silent=True) or {}
    requested = payload.get("sheets")
    if not isinstance(requested, list) or not requested or not all(isinstance(n, str) and n for n in requested):
        return api_response(message="Elige al menos una hoja.", success=False, status=400)

    pending = _manager().get_pending_workbook(_session_id())
    if pending is None:
        return api_response(
            message="No hay un libro pendiente de elegir hojas. Vuelve a subir el archivo.", success=False, status=400
        )
    var_name, sheets = pending
    by_name = dict(sheets)
    chosen = list(dict.fromkeys(requested))  # dedupe, keep order
    unknown = [n for n in chosen if n not in by_name]
    if unknown:
        return api_response(message=f"La hoja '{unknown[0]}' no existe en el archivo.", success=False, status=400)
    not_usable = [n for n in chosen if by_name[n]["verdict"] == VERDICT_NO_USABLE]
    if not_usable:
        return api_response(
            message=f"La hoja '{not_usable[0]}' no tiene una tabla de datos utilizable.", success=False, status=400
        )

    _manager().discard_pending_upload(_session_id())
    if len(chosen) == 1:
        return _bind_or_stage(var_name, by_name[chosen[0]], {"sheetsUsed": chosen, "warning": None})
    try:
        stacked = stack_sheets([(n, by_name[n]) for n in chosen])
    except ValueError as exc:
        return api_response(message=str(exc), success=False, status=400)
    # Stacked sheets: the format of the first sheet used ("Hoja" gets the
    # header style like every other header).
    stacked["style"] = by_name[chosen[0]].get("style")
    return _bind_or_stage(
        var_name, stacked, {"sheetsUsed": stacked["sheets_used"], "warning": stacked["warning"]}
    )


def _valid_exclude_columns(exclude_columns):
    """Optional list of column names the user deselected on the cleanup
    preview screen - never required, `None`/absent means "keep everything"
    (pre-existing behavior, unchanged)."""
    if exclude_columns is None:
        return True
    return isinstance(exclude_columns, list) and all(isinstance(c, str) for c in exclude_columns)


@notebook_bp.post("/confirm-excel-cleanup")
def confirm_excel_cleanup():
    payload = request.get_json(silent=True) or {}
    exclude_columns = payload.get("excludeColumns")
    if not _valid_exclude_columns(exclude_columns):
        return api_response(
            message="La lista de columnas a excluir no es válida.", success=False, status=400
        )

    pending = _manager().pop_pending_upload(_session_id())
    if pending is None:
        return api_response(
            message="No hay ninguna limpieza pendiente por confirmar.", success=False, status=400
        )
    variable, df, profile = pending

    valid_exclude = [c for c in (exclude_columns or []) if c in df.columns]
    if valid_exclude:
        if len(valid_exclude) >= len(df.columns):
            # Restage so a bad selection doesn't lose the pending upload -
            # same reasoning as the TimeoutError branch just below: the user
            # must be able to retry without re-uploading from scratch.
            _manager().stage_pending_upload(_session_id(), variable, df, profile)
            return api_response(
                message="No puedes excluir todas las columnas — debe quedar al menos una.",
                success=False,
                status=400,
            )
        df = df.drop(columns=valid_exclude)
        profile = {**profile, "columns": [c for c in profile["columns"] if c["name"] not in valid_exclude]}
        if profile.get("quality"):
            quality = profile["quality"]
            profile["quality"] = {
                **quality,
                "columns": [c for c in quality["columns"] if c["name"] not in valid_exclude],
            }

    try:
        _manager().bind(_session_id(), variable, df)
    except TimeoutError:
        # Don't lose the cleaned DataFrame just because the worker was briefly
        # unresponsive -- restage it so the user can retry confirm without
        # re-uploading and redoing the cleanup from scratch.
        _manager().stage_pending_upload(_session_id(), variable, df, profile)
        return api_response(
            message="La sesión no respondió a tiempo. Intenta confirmar de nuevo.",
            success=False,
            status=504,
        )
    _mark_money(profile)
    _manager().remember_profile(_session_id(), variable, profile["columns"], rows=int(df.shape[0]))
    _manager().remember_style(_session_id(), variable, profile.get("style"))
    return api_response(
        data={
            "variable": variable,
            "rows": int(df.shape[0]),
            "columns": list(map(str, df.columns)),
            # Epic 5 needs the column-type profile to populate its selectors
            # for any Excel that went through this confirm-cleanup path, not
            # just the immediate-bind "usable" path upload-excel handles.
            "profile": _serialize_profile(profile),
            "bound": True,
        },
        message=f"Excel limpio cargado como '{variable}' ({df.shape[0]} filas).",
    )


@notebook_bp.post("/cancel-excel-cleanup")
def cancel_excel_cleanup():
    _manager().discard_pending_upload(_session_id())
    return api_response(message="Carga cancelada. Puedes subir otro archivo.")


def _empty_cell_result():
    """A CellResult with nothing in it - used when a cardinality warning
    blocks generation before any chart code ran."""
    return {"stdout": "", "result_html": None, "result_text": None, "chart_svg": None, "error": None}


def _chart_response_data(result, needs_confirmation=False, cardinality_warning=None, explanation=None):
    """Every /generate-chart response carries the same shape (CellResult plus
    these fields), whether or not a cardinality warning fired -- one
    stable shape, a boolean discriminant, same pattern as `bound` on the
    upload-excel response (Story 4.2). `explanation` (Story 7.3) is only
    ever set by the success path below - null on cardinality-warning and
    error responses, since there's no real chart to explain yet."""
    return {
        **result,
        "needsConfirmation": needs_confirmation,
        "cardinalityWarning": cardinality_warning,
        "explanation": explanation,
    }


def _valid_columns_list(columns):
    """`columns` must be a list of non-empty strings (possibly empty overall
    for chart types that ignore it, e.g. histograma) - never a bare string
    (that was the pre-7.2 shape; a caller sending the old `column: "x"`
    payload should get a clear 400, not silently iterate its characters)."""
    if not isinstance(columns, list):
        return False
    return all(isinstance(c, str) and c for c in columns)


def _valid_filters_list(filters):
    """`filters` must be a list of filters in one of the shapes
    table_builder.normalize_filters() accepts: {"column", "values",
    "exclude"?} (category, Story 8.4), {"column", "min"?, "max"?} (numeric
    range), {"column", "from"?, "to"?} (date range) or {"column", "group",
    "month"?, "rest"?} (the rows behind one figure, "Ver las filas" - sent
    by /detail-rows and its Excel; harmless anywhere else). An empty `values`
    list is valid (means "nothing matches this filter", same as unchecking
    every box in Excel's own filter dropdown) - only the SHAPES are
    validated here, not that the column actually exists in the DataFrame
    (that's discovered at execution time)."""
    try:
        normalize_filters(filters)
    except ValueError:
        return False
    return True


def _money_list(payload):
    """(ok, list|None): optional `moneyColumns` - the explicit "Es dinero"
    list from step 2. Absent -> None, which keeps the name heuristic."""
    value = payload.get("moneyColumns")
    if value is None:
        return True, None
    if not isinstance(value, list) or not all(isinstance(c, str) for c in value):
        return False, None
    return True, value


_INVALID_MONEY_MESSAGE = "La lista de columnas de dinero no es válida."


@notebook_bp.post("/generate-chart")
def generate_chart():
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    # histograma ignores grouping columns entirely (Story 5.2/5.3), so a
    # caller may omit `columns` altogether for it (pre-Story-7.2 shape) -
    # treat a missing/None value the same as an explicit empty list rather
    # than failing the isinstance(list) check below for every chart type.
    columns = payload.get("columns")
    if columns is None:
        columns = []
    value_column = payload.get("valueColumn")
    chart_type = payload.get("chartType")
    force = payload.get("force") is True
    # Optional - same {name: type} shape /interpret-chart-request already
    # receives (Story 6.1). Code review fix: nothing previously validated
    # that a línea column was actually "fecha" or a torta/barras column was
    # "categorica" - a categórica column selected for línea hung the worker
    # for CELL_TIMEOUT_SECONDS (pd.to_datetime's dateutil fallback on
    # non-date text) and surfaced a raw TimeoutError to the user. Optional
    # (not required) so an older caller that doesn't send it keeps the
    # pre-existing behavior instead of a hard 400.
    column_types = payload.get("columnTypes")
    # Filters of the "Análisis a mano" panel (optional): the chart is drawn
    # over the filtered rows only.
    filters = payload.get("filters")
    if filters is None:
        filters = []
    money_ok, money = _money_list(payload)

    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)
    if chart_type not in CHART_TYPES:
        return api_response(message="Tipo de gráfica no reconocido.", success=False, status=400)
    if not _valid_columns_list(columns):
        return api_response(message="La lista de columnas para agrupar no es válida.", success=False, status=400)
    if chart_type != "histograma" and not columns:
        return api_response(message="Falta elegir al menos una columna para agrupar.", success=False, status=400)
    if chart_type in ("linea", "area", "boxplot") and len(columns) != 1:
        label = "línea" if chart_type == "linea" else ("área" if chart_type == "area" else "caja y bigotes")
        return api_response(
            message=f"La gráfica de {label} necesita exactamente una columna.", success=False, status=400
        )
    if chart_type in ("heatmap", "dispersion") and len(columns) != 2:
        label = "mapa de calor" if chart_type == "heatmap" else "dispersión"
        return api_response(
            message=f"La gráfica de {label} necesita exactamente dos columnas.", success=False, status=400
        )
    if chart_type in ("histograma", "area", "boxplot", "heatmap") and not value_column:
        label = {
            "histograma": "el histograma",
            "area": "la gráfica de área",
            "boxplot": "la gráfica de caja y bigotes",
            "heatmap": "el mapa de calor",
        }[chart_type]
        return api_response(
            message=f"Falta elegir una columna de valor para {label}.", success=False, status=400
        )
    if isinstance(column_types, dict):
        if chart_type in ("torta", "barras", "heatmap"):
            incompatible = [c for c in columns if column_types.get(c) not in (None, "categorica")]
            if incompatible:
                label = "torta y barras necesitan" if chart_type in ("torta", "barras") else "el mapa de calor necesita"
                return api_response(
                    message=f"'{incompatible[0]}' no es una columna de categoría — {label} columnas de categoría.",
                    success=False,
                    status=400,
                )
        elif chart_type in ("linea", "area") and columns and column_types.get(columns[0]) not in (None, "fecha"):
            label = "línea" if chart_type == "linea" else "área"
            return api_response(
                message=f"'{columns[0]}' no es una columna de fecha — {label} necesita una columna de fecha.",
                success=False,
                status=400,
            )
        elif chart_type == "boxplot" and columns and column_types.get(columns[0]) not in (None, "categorica"):
            return api_response(
                message=f"'{columns[0]}' no es una columna de categoría — "
                "caja y bigotes necesita una columna de categoría.",
                success=False,
                status=400,
            )
        elif chart_type == "dispersion":
            incompatible = [c for c in columns if column_types.get(c) not in (None, "numerica")]
            if incompatible:
                return api_response(
                    message=f"'{incompatible[0]}' no es una columna numérica — "
                    "dispersión necesita dos columnas numéricas.",
                    success=False,
                    status=400,
                )

    filter_lines, source = _filter_lines(variable, filters)
    filter_prefix = "\n".join(filter_lines) + "\n" if filter_lines else ""

    if needs_cardinality_check(chart_type) and not force:
        check_result = _manager().execute(
            _session_id(), filter_prefix + build_cardinality_check_code(source, columns)
        )
        if check_result.get("error"):
            return api_response(
                data=_chart_response_data(check_result), message="No se pudo generar la gráfica."
            )
        try:
            unique_count = int(check_result["result_text"])
        except (TypeError, ValueError):
            # nunique()/drop_duplicates().shape[0] always return a plain int,
            # so this should be unreachable - but result_text is a
            # display-string channel (execution.py's repr()), not a typed
            # contract, so guard it rather than let a surprise shape 500 the
            # request.
            return api_response(
                message="No se pudo calcular la cardinalidad de la columna.", success=False, status=502
            )
        if unique_count > HIGH_CARDINALITY_THRESHOLD:
            empty_result = _empty_cell_result()
            warning = {
                "columns": columns,
                "uniqueCount": unique_count,
                "threshold": HIGH_CARDINALITY_THRESHOLD,
                "suggestion": (
                    'Agrupa esta columna en "top N + otros" antes de graficar, '
                    "o elige otra columna con menos valores distintos."
                ),
            }
            columns_label = " + ".join(columns)
            return api_response(
                data=_chart_response_data(empty_result, needs_confirmation=True, cardinality_warning=warning),
                message=f"'{columns_label}' tiene {unique_count} valores distintos — la gráfica podría no verse bien.",
            )

    with money_columns(money):
        code = filter_prefix + build_chart_code(chart_type, source, columns, value_column)
    result = _manager().execute(_session_id(), code)
    explanation = None if result.get("error") else build_chart_explanation(chart_type, columns, value_column)
    return api_response(
        data=_chart_response_data(result, explanation=explanation),
        message="Gráfica generada." if not result.get("error") else "No se pudo generar la gráfica.",
    )


def _table_response_data(result, explanation=None):
    """Every table-flow response carries a CellResult plus `explanation` -
    same pattern as `_chart_response_data`. `explanation` is only ever set
    on the success path (never on an execution error - there's nothing real
    to explain yet)."""
    return {**result, "explanation": explanation}


@notebook_bp.post("/sort-table")
def sort_table():
    """Story 8.1 - the simplest of the "no-code table" flows: sort every raw
    row (all columns, not a projection) by a single value column. No
    cardinality check needed here (unlike /generate-chart) - a sorted table
    is legible at any row count, since execution.py's existing DataFrame
    capture already caps and notes truncation (MAX_RESULT_ROWS), same as
    df.head() in the free notebook."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    value_column = payload.get("valueColumn")
    ascending = payload.get("ascending") is True
    # Story 8.4 (user feedback: "colocar los filtros para ordenar también en
    # ordenar tabla") - optional Excel-style column filters, applied before
    # sorting. Missing/None treated as "no filters" for callers predating
    # this feature.
    filters = payload.get("filters")
    if filters is None:
        filters = []

    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not isinstance(value_column, str) or not value_column.strip():
        return api_response(message="Falta elegir una columna para ordenar.", success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    money_ok, money = _money_list(payload)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)

    with money_columns(money):
        code = build_sort_code(variable, value_column, ascending, filters=filters)
    result = _manager().execute(_session_id(), code)
    explanation = None if result.get("error") else build_sort_explanation(value_column)
    return api_response(
        data=_table_response_data(result, explanation=explanation),
        message="Tabla ordenada." if not result.get("error") else "No se pudo ordenar la tabla.",
    )


@notebook_bp.post("/summary-table")
def summary_table():
    """Story 8.2 - group by column(s), sum a value column, and show each
    group's share of the total plus a running cumulative share. Unlike
    /generate-chart, no cardinality-warning gate here: a table with 200
    groups is legible with scroll (the existing MAX_RESULT_ROWS cap on
    execution.py's DataFrame capture already applies), unlike a chart with
    200 slices/bars - so no "top N + Otros" analog is needed for tables
    (decision recorded in the Sprint Change Proposal, not re-derived here).
    """
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    columns = payload.get("columns")
    value_column = payload.get("valueColumn")
    # User feedback: the grouped total alone wasn't enough - "faltaria un
    # resumen detallado, en el que por ejemplo salga LATIN LOGISTICS ... las
    # n veces". `detail` toggles between the aggregate-only view
    # (build_summary_code) and the drill-down view with every individual
    # row under its group's subtotal (build_summary_detail_code) - same
    # `columns`/`valueColumn` inputs either way, no separate route needed.
    detail = payload.get("detail") is True
    # Story 8.4 (user feedback: "también en Resumen y porcentaje por
    # columna") - same Excel-style filters as /sort-table, applied before
    # grouping.
    filters = payload.get("filters")
    if filters is None:
        filters = []
    # How each group is summarized: 'sum' (default, pre-existing behavior),
    # 'mean' (prices, rates, percentages) or 'count'.
    agg = payload.get("agg") or "sum"
    # Manual builder (paso 4): "Top N + Otros" and whether the % columns show.
    top_ok, top_n = _top_n_value(payload)
    rest_ok, rest_row = _rest_row_value(payload)
    show_percent = payload.get("showPercent") is not False
    # Several values side by side (`values`): the same table as /pivot-table.
    values_problem, values = _values_list(payload)
    if values:
        value_column = values[0]

    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if values_problem:
        return api_response(message=values_problem, success=False, status=400)
    if agg not in AGGREGATIONS:
        return api_response(message="La forma de resumir no es válida.", success=False, status=400)
    if not _valid_columns_list(columns) or not columns:
        return api_response(message="Falta elegir al menos una columna para agrupar.", success=False, status=400)
    # Counting rows needs no value column ("cuántas filas por zona").
    count_rows = agg == "count" and value_column in (None, "")
    if not count_rows and (not isinstance(value_column, str) or not value_column.strip()):
        return api_response(message="Falta elegir una columna de valor para resumir.", success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    if not top_ok:
        return api_response(message="El número de grupos a mostrar no es válido.", success=False, status=400)
    if not rest_ok:
        return api_response(message=_INVALID_REST_ROW_MESSAGE, success=False, status=400)
    money_ok, money = _money_list(payload)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)

    if values:
        problem = _values_problem(variable, columns, values)
        if problem:
            return api_response(message=problem, success=False, status=400)
        with money_columns(money):
            code = build_pivot_code(
                variable,
                columns,
                None,
                values[0],
                agg,
                filters=filters,
                top_rows=min(top_n or PIVOT_MAX_ROWS, PIVOT_MAX_ROWS),
                show_percent=False,
                values=values,
                rest_row=rest_row,
            )
            result = _manager().execute(_session_id(), code)
            notices = _pop_notices(result)
            explanation = None if result.get("error") else _values_explanation(columns, values, agg)
        data = _table_response_data(result, explanation=explanation)
        data["notices"] = notices
        data["valueColumn"] = values[0]
        data["values"] = values
        data["totalLabel"] = MARGIN_LABEL
        return api_response(
            data=data,
            message="Resumen generado." if not result.get("error") else "No se pudo generar el resumen.",
        )

    prefix, source = "", variable
    if count_rows:
        prefix, source, value_column = _count_rows_source(variable)
    with money_columns(money):
        if detail:
            code = build_summary_detail_code(source, columns, value_column, filters=filters, agg=agg)
        else:
            code = build_summary_code(
                source,
                columns,
                value_column,
                filters=filters,
                agg=agg,
                top_n=top_n,
                show_percent=show_percent,
                announce_top_n=True,
                rest_row=rest_row,
            )
    result = _manager().execute(_session_id(), prefix + code)
    notices = _pop_notices(result)
    if result.get("error"):
        explanation = None
    elif detail:
        explanation = build_summary_detail_explanation(columns, value_column)
    else:
        explanation = build_summary_explanation(
            columns, value_column, agg=agg, show_percent=show_percent, top_n=top_n
        )
    cuadre = _pop_cuadre(result)
    data = _table_response_data(result, explanation=explanation)
    data["notices"] = notices
    data["valueColumn"] = value_column
    if cuadre is not None and not detail:
        data["cuadre"] = cuadre
    return api_response(
        data=data,
        message="Resumen generado." if not result.get("error") else "No se pudo generar el resumen.",
    )


_MAX_TOP_N = 500


def _top_n_value(payload):
    """(ok, int|None): optional `topN` - how many groups to show before the
    rest goes to "Otros"."""
    value = payload.get("topN")
    if value is None:
        return True, None
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= _MAX_TOP_N:
        return False, None
    return True, value


def _rest_row_value(payload):
    """(ok, bool): optional `restRow` - False leaves the groups past `topN`
    out instead of folding them into "Otros" (default True)."""
    value = payload.get("restRow", True)
    if not isinstance(value, bool):
        return False, True
    return True, value


_INVALID_REST_ROW_MESSAGE = "La opción «Juntar el resto en Otros» no es válida."


TABLE_FORMAT_KINDS = ("bars", "traffic", "scale")
_INVALID_FORMAT_MESSAGE = "El formato de la tabla no es válido."


def _finite_number(value):
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        # A JSON integer too big for a float (hundreds of digits).
        return False


def _table_format(raw):
    """(ok, dict|None): the optional "Resaltar" of a table (historia 13-3).
    None = sin resaltar. Kinds: bars, scale, traffic; a traffic light needs
    both limits as finite numbers (low <= high: swapped when they come the
    other way round) and an optional boolean `highIsRed` (default True)."""
    if raw is None:
        return True, None
    if not isinstance(raw, dict) or raw.get("kind") not in TABLE_FORMAT_KINDS:
        return False, None
    if raw["kind"] != "traffic":
        # Bars and the color scale have no limits: whatever else comes along
        # is ignored (like the screen does).
        return True, {"kind": raw["kind"]}
    low, high = raw.get("low"), raw.get("high")
    high_is_red = raw.get("highIsRed", True)
    if not _finite_number(low) or not _finite_number(high) or not isinstance(high_is_red, bool):
        return False, None
    low, high = float(min(low, high)), float(max(low, high))
    return True, {"kind": "traffic", "low": low, "high": high, "highIsRed": high_is_red}


def _count_rows_source(variable):
    """Counting rows without a value column: the frame with a COUNT_COLUMN of
    ones, as an inline expression (never a copy left in the session), so the
    regular summary counts it. Returns (code prefix, source expression,
    value column)."""
    return "", f"{variable}.assign(**{{{COUNT_COLUMN!r}: 1}})", COUNT_COLUMN


def _pop_notices(result):
    """Takes the NOTICE_PREFIX lines ("Hay 312 valores de ...") out of a
    result's stdout and returns them as plain sentences."""
    notices, rest = [], []
    for line in (result.get("stdout") or "").splitlines():
        if line.startswith(NOTICE_PREFIX):
            notices.append(line[len(NOTICE_PREFIX):].strip())
        else:
            rest.append(line)
    if notices:
        result["stdout"] = "\n".join(rest).strip("\n")
    return notices


def _date_columns(payload, variable):
    """(ok, list): the columns to group by month. `dateColumns` when sent
    (the frontend knows the profile's types), else the "fecha" columns of
    the profile bound under `variable`."""
    value = payload.get("dateColumns")
    if value is not None:
        if not isinstance(value, list) or not all(isinstance(c, str) for c in value):
            return False, []
        return True, value
    profile = _manager().get_known_profile(_session_id())
    if not profile or profile.get("variable") != variable:
        return True, []
    return True, [c["name"] for c in profile.get("columns") or [] if c.get("type") == "fecha"]


def _builder_columns_problem(variable, rows, columns_by, value_column):
    """Plain-language reason why the builder's columns can't be used (they
    are not in the file, or the value is not a number), or None. Checked
    against the profile of the file bound under `variable`; without one
    (e.g. a table loaded elsewhere) nothing is checked here."""
    profile = _manager().get_known_profile(_session_id())
    if not profile or profile.get("variable") != variable:
        return None
    types = {c.get("name"): c.get("type") for c in profile.get("columns") or []}
    for name in list(rows or []) + ([columns_by] if columns_by else []) + ([value_column] if value_column else []):
        if name not in types:
            return f"La columna «{name}» no está en el archivo. Vuelve a elegirla."
    if value_column and types.get(value_column) != TYPE_NUMERICA:
        return f"«{value_column}» no es una columna de números: elige otro valor o usa «Contar filas»."
    return None


def _values_explanation(rows, values, agg):
    """Plain words for a table with several values side by side."""
    how = AGG_LABELS[agg].lower()
    row_label = " - ".join(rows)
    with_total = agg == "sum" and all(_looks_like_money(v) for v in values)
    text = (
        f"Cada fila es un valor de {row_label}; cada columna, la {how} de "
        f"{', '.join(values[:-1])} y {values[-1]} en esas filas. La última fila, «{MARGIN_LABEL}», "
        "es la de todas las filas."
    )
    if with_total:
        text += f" La columna «{MARGIN_LABEL}» suma los valores de cada fila."
    return text


def _cap_notice(top_n):
    """The cross table shows at most PIVOT_MAX_ROWS rows: say so when more
    were asked for."""
    if top_n and top_n > PIVOT_MAX_ROWS:
        return (
            f"La tabla cruzada muestra como máximo {PIVOT_MAX_ROWS} filas; pediste {top_n}, "
            "así que el resto va a «Otros»."
        )
    return None


MAX_VALUES = 6


def _values_list(payload, columns_by=None):
    """(None, list|None): the optional `values` - 2 to MAX_VALUES distinct
    columns shown side by side (aging buckets: Corriente, 1 - 30, ...) - or
    (message, None) when they are not valid. One value is the same as
    `valueColumn`. Never together with "Columnas por"."""
    values = payload.get("values")
    if values is None:
        return None, None
    if not isinstance(values, list) or not all(isinstance(v, str) and v.strip() for v in values):
        return "La lista de valores no es válida.", None
    if len(set(values)) != len(values):
        return "Un mismo valor está repetido en la lista.", None
    if len(values) > MAX_VALUES:
        return f"Puedes mostrar como máximo {MAX_VALUES} valores a la vez.", None
    if len(values) < 2:
        return None, None
    if columns_by:
        return "Varios valores no se pueden combinar con «Columnas por»: quita una de las dos cosas.", None
    return None, values


def _values_problem(variable, rows, values):
    for value in values or []:
        problem = _builder_columns_problem(variable, rows, None, value)
        if problem:
            return problem
    return None


@notebook_bp.post("/pivot-table")
def pivot_table_route():
    """Manual builder (Sin código, paso 4) - "Filas por" x "Columnas por"
    cross table, with totals per row and column, run in the worker like
    every other table. Also used without `columnsBy` when the rows are a
    date (grouped by month, in time order). At most PIVOT_MAX_ROWS rows and
    PIVOT_MAX_COLS columns are shown; the rest go to "Otros" and `notices`
    says so in plain words."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    rows = payload.get("rows")
    columns_by = payload.get("columnsBy") or None
    value_column = payload.get("valueColumn") or None
    agg = payload.get("agg") or "sum"
    filters = payload.get("filters")
    if filters is None:
        filters = []
    show_percent = payload.get("showPercent") is not False
    top_ok, top_n = _top_n_value(payload)
    rest_ok, rest_row = _rest_row_value(payload)
    values_problem, values = _values_list(payload, columns_by)
    if values:
        value_column = values[0]

    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if values_problem:
        return api_response(message=values_problem, success=False, status=400)
    if not _valid_columns_list(rows) or not rows:
        return api_response(message="Falta elegir la columna de «Filas por».", success=False, status=400)
    if columns_by is not None and not isinstance(columns_by, str):
        return api_response(message="La columna de «Columnas por» no es válida.", success=False, status=400)
    if columns_by is not None and columns_by in rows:
        return api_response(
            message="«Filas por» y «Columnas por» deben ser columnas distintas.", success=False, status=400
        )
    if agg not in AGGREGATIONS:
        return api_response(message="La forma de resumir no es válida.", success=False, status=400)
    if value_column is not None and not isinstance(value_column, str):
        return api_response(message="La columna de valor no es válida.", success=False, status=400)
    if value_column is None and agg != "count":
        return api_response(message="Falta elegir una columna de valor para resumir.", success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    if not top_ok:
        return api_response(message="El número de filas a mostrar no es válido.", success=False, status=400)
    if not rest_ok:
        return api_response(message=_INVALID_REST_ROW_MESSAGE, success=False, status=400)
    money_ok, money = _money_list(payload)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)
    dates_ok, date_columns = _date_columns(payload, variable)
    if not dates_ok:
        return api_response(message="La lista de columnas de fecha no es válida.", success=False, status=400)
    problem = _builder_columns_problem(variable, rows, columns_by, value_column) or _values_problem(
        variable, rows, values
    )
    if problem:
        return api_response(message=problem, success=False, status=400)

    with money_columns(money):
        code = build_pivot_code(
            variable,
            rows,
            columns_by,
            value_column,
            agg,
            filters=filters,
            top_rows=min(top_n or PIVOT_MAX_ROWS, PIVOT_MAX_ROWS),
            top_cols=PIVOT_MAX_COLS,
            show_percent=show_percent,
            date_columns=date_columns,
            values=values,
            rest_row=rest_row,
        )
    result = _manager().execute(_session_id(), code)
    cuadre = _pop_cuadre(result)
    notices = _pop_notices(result)
    cap = _cap_notice(top_n)
    if cap and not result.get("error"):
        notices.insert(0, cap)
    explanation = None
    if not result.get("error"):
        by_month = len(rows) == 1 and rows[0] in set(date_columns)
        if values:
            with money_columns(money):
                explanation = _values_explanation(rows, values, agg)
        else:
            explanation = build_pivot_explanation(
                rows, columns_by, value_column, agg=agg, show_percent=show_percent, by_month=by_month
            )
    data = _table_response_data(result, explanation=explanation)
    data["notices"] = notices
    data["valueColumn"] = value_column or COUNT_COLUMN
    data["values"] = values
    data["totalLabel"] = MARGIN_LABEL
    if cuadre is not None and not values:
        data["cuadre"] = cuadre
    return api_response(
        data=data,
        message="Tabla armada." if not result.get("error") else "No se pudo armar la tabla.",
    )


@notebook_bp.post("/column-values")
def column_values():
    """Story 8.4 - distinct values of one column, for the "Filtrar por
    columna" checkbox list (Excel-style: "choose which values to include").
    Reuses the same CellResult shape as every other table route (result_html
    + result_records) even though only result_records is actually consumed
    by the frontend here - one response shape, no special-cased envelope."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    column = payload.get("column")

    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not isinstance(column, str) or not column.strip():
        return api_response(message="Falta la columna.", success=False, status=400)
    # Optional server-side search (columns with more than MAX_FILTER_VALUES
    # distinct values).
    search = payload.get("search")
    if search is not None and not isinstance(search, str):
        return api_response(message="La búsqueda no es válida.", success=False, status=400)

    code = build_column_values_code(variable, column, search=(search or "").strip() or None)
    result = _manager().execute(_session_id(), code)
    total, _notes = _pop_marker(result, "TOTAL_VALORES=")
    data = _table_response_data(result)
    if not result.get("error"):
        shown = len(result.get("result_records") or [])
        data["totalValues"] = int(total) if total and total.isdigit() else shown
        data["truncated"] = data["totalValues"] > shown
        data["maxValues"] = MAX_FILTER_VALUES
    return api_response(
        data=data,
        message="Valores obtenidos." if not result.get("error") else "No se pudieron obtener los valores.",
    )


def _pop_cuadre(result):
    """Takes the CUADRE_PREFIX line (how the table adds up to the total of
    the filtered file, see table_builder._cuadre_summary_lines) out of a
    result's stdout - always, even with an error, so the raw marker never
    shows - and returns it as a dict, or None (an error, a table without
    cuadre)."""
    cuadre, rest = pop_cuadre_line(result.get("stdout"))
    if result.get("stdout") is not None:
        result["stdout"] = rest
    return None if result.get("error") else cuadre


def _pop_marker(result, prefix):
    """Takes the "<prefix><value>" line out of a result's stdout. Returns
    (value or None, the remaining non-empty lines); the result's stdout is
    rewritten without the marker line."""
    value = None
    rest = []
    for line in (result.get("stdout") or "").splitlines():
        stripped = line.strip()
        if value is None and stripped.startswith(prefix):
            value = stripped[len(prefix):]
        elif stripped:
            rest.append(stripped)
    result["stdout"] = "\n".join(rest)
    return value, rest


@notebook_bp.post("/filtered-count")
def filtered_count():
    """How many rows the "Análisis a mano" filters leave, out of the total -
    the panel's "X de N filas" counter. `notes` carries the date-filter
    warnings ("N filas con fecha no reconocible ... quedaron fuera")."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    filters = payload.get("filters")
    if filters is None:
        filters = []
    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)

    result = _manager().execute(_session_id(), build_filtered_count_code(variable, filters))
    if result.get("error"):
        return api_response(
            data={"rows": None, "total": None, "notes": [], "error": result["error"]},
            message="No se pudieron contar las filas.",
        )
    marker, notes = _pop_marker(result, "FILAS=")
    try:
        rows, total = (int(x) for x in (marker or "").split("/"))
    except ValueError:
        return api_response(message="No se pudieron contar las filas.", success=False, status=502)
    return api_response(
        data={"rows": rows, "total": total, "notes": notes, "error": None}, message="Filas contadas."
    )


@notebook_bp.post("/detail-rows")
def detail_rows():
    """The "Ver las filas" dialog of a figure: the rows of the file behind one bar,
    cell or category - the active filters plus the figure's group filters
    ({"column", "group", "month"?, "rest"?}) - how many they are, the sum
    of `valueColumn` to the peso (only when it holds numbers) and the first
    DETAIL_MAX_ROWS rows. The Excel of the same filters brings them all."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    filters = payload.get("filters")
    if filters is None:
        filters = []
    value_column = payload.get("valueColumn") or None
    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    if value_column is not None and not isinstance(value_column, str):
        return api_response(message="La columna de valor no es válida.", success=False, status=400)

    result = _manager().execute(_session_id(), build_detail_rows_code(variable, filters, value_column))
    if result.get("error"):
        return api_response(
            data={"rows": None, "total": None, "sum": None, "records": [], "notes": [], "error": result["error"]},
            message="No se pudieron traer las filas.",
        )
    marker, _rest = _pop_marker(result, "FILAS=")
    total_sum, notes = _pop_marker(result, "SUMA=")
    try:
        rows, total = (int(x) for x in (marker or "").split("/"))
        value_sum = float(total_sum) if total_sum is not None else None
    except ValueError:
        return api_response(message="No se pudieron traer las filas.", success=False, status=502)
    if value_sum is not None and not math.isfinite(value_sum):  # NaN/inf never reach JSON
        value_sum = None
    records = result.get("result_records") or []
    return api_response(
        data={
            "rows": rows,
            "total": total,
            "sum": value_sum,
            "valueColumn": value_column,
            "records": records,
            "shown": len(records),
            "maxRows": DETAIL_MAX_ROWS,
            "notes": notes,
            "error": None,
        },
        message="Filas listas.",
    )


@notebook_bp.post("/explain-change")
def explain_change():
    """«Explicar este cambio» (13-5): dónde se movió la cifra entre los dos
    cortes de una comparación. Recibe {before: {variable, filters, label},
    after: {...}, valueColumns: [str], agg: "sum"|"count", dimensions:
    [str]} y devuelve {before, after, change, changePct, balanced,
    noChange, labels, money, dimensions: [{column, concentration, groups,
    movement, leader, rest, ups, downs}], skipped: [{column, reason}],
    notes, error}. 400 con mensaje llano si la petición no sirve (promedio,
    filtros inválidos, una columna que falta en un corte); 409 si los datos
    ya no están en la sesión."""
    payload = request.get_json(silent=True) or {}
    try:
        explain_request = change_explainer.validate_explain(payload)
    except change_explainer.ExplainChangeError as exc:
        return api_response(message=str(exc), success=False, status=400)
    money_ok, money = _money_list(payload)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)
    with money_columns(money):
        is_money = explain_request["agg"] == "sum" and all(_looks_like_money(v) for v in explain_request["values"])
    code = change_explainer.build_code_for(explain_request)
    result = _manager().execute(_session_id(), code)
    summary_raw, _rest = _pop_marker(result, change_explainer.RESULT_PREFIX)
    problem_raw, notes = _pop_marker(result, change_explainer.PROBLEM_PREFIX)
    if problem_raw is not None and not result.get("error"):
        status, message = change_explainer.problem_message(
            _json_marker(problem_raw), compare_builder.SECOND_VARIABLE
        )
        return api_response(message=message, success=False, status=status)
    if result.get("session_restarted"):
        return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
    summary = _json_marker(summary_raw)
    if result.get("error") or summary is None:
        return api_response(
            data={"dimensions": [], "skipped": [], "notes": [], "error": result.get("error") or {
                "type": "SinResultado", "message": "No se pudo explicar el cambio.", "traceback": ""}},
            message="No se pudo explicar el cambio.",
        )
    data = change_explainer.assemble(summary, result.get("result_records") or [], explain_request["skipped"])
    data.update({"money": is_money, "notes": list(dict.fromkeys(notes)), "error": None})
    return api_response(data=data, message="Explicación lista.")


@notebook_bp.post("/column-range")
def column_range():
    """Min/max of a numeric (`kind: 'numero'`) or date (`kind: 'fecha'`)
    column, shown as hints in the range filter. `invalid` = non-empty cells
    that aren't a number/date."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    column = payload.get("column")
    kind = payload.get("kind") or "numero"
    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not isinstance(column, str) or not column.strip():
        return api_response(message="Falta la columna.", success=False, status=400)
    if kind not in ("numero", "fecha"):
        return api_response(message="El tipo de rango no es válido.", success=False, status=400)

    result = _manager().execute(_session_id(), build_column_range_code(variable, column, kind))
    if result.get("error"):
        return api_response(
            data={"min": None, "max": None, "invalid": 0, "error": result["error"]},
            message="No se pudo calcular el rango.",
        )
    marker, _notes = _pop_marker(result, "RANGO=")
    parts = (marker or "||0").split("|")
    if len(parts) != 3:
        return api_response(message="No se pudo calcular el rango.", success=False, status=502)
    low, high, invalid = parts
    if kind == "numero":
        low = float(low) if low else None
        high = float(high) if high else None
    else:
        low = low or None
        high = high or None
    return api_response(
        data={"min": low, "max": high, "invalid": int(invalid or 0), "error": None},
        message="Rango calculado.",
    )


@notebook_bp.post("/classify-columns")
def classify_columns_route():
    """Capa semántica: suggests a role (dimension/metrica/fecha/
    identificador/descartar) for every column of whatever Excel this session
    already bound, so the no-code screen can propose a starting point
    instead of requiring the user to already know their own data's shape.
    Always succeeds with a role for every column, even with no LLM
    available (see semantic_classifier.py's fallback) - classification is a
    required step of the no-code flow, not an optional assistant question,
    so this never 503s the way /interpret-chart-request does."""
    profile = _manager().get_known_profile(_session_id())
    if profile is None:
        return api_response(
            message="Sube un Excel antes de clasificar sus columnas.", success=False, status=400
        )

    manager = _manager()
    used_slot = manager.check_and_increment_assistant_usage(_session_id())
    # Las columnas calculadas (13-6) no salen en el paso 2.
    result = classify_columns([c for c in profile["columns"] if not c.get("computed")])
    # Only a real LLM call should count against the session's assistant
    # budget - refund immediately if classify_columns() ended up on its
    # deterministic fallback (no API key, provider error, etc.), same
    # "don't burn the budget on our own unavailability" reasoning
    # /interpret-chart-request already applies.
    if used_slot and not result["usedAssistant"]:
        manager.release_assistant_usage(_session_id())

    return api_response(data=result, message="Columnas clasificadas.")


def _valid_classifications_payload(classifications, known_column_names):
    if not isinstance(classifications, list) or not classifications:
        return False
    for entry in classifications:
        if not isinstance(entry, dict):
            return False
        if entry.get("name") not in known_column_names:
            return False
        if entry.get("role") not in CLASSIFICATION_ROLES:
            return False
        if entry.get("agg") is not None and entry.get("agg") not in AGGREGATIONS:
            return False
    return True


@notebook_bp.post("/auto-analysis")
def auto_analysis_route():
    """Capa de orquestación (puro pandas, sin IA): runs a Pareto per
    dimension x metrica combination the CONFIRMED classification enables -
    see analysis_catalog.py. The user's own edits to the suggested
    classification (from /classify-columns) are what's sent here, never
    re-derived - confirming/correcting it is the one-click step that
    replaces having to already know which column is "the dimension"."""
    profile = _manager().get_known_profile(_session_id())
    if profile is None:
        return api_response(
            message="Sube un Excel antes de generar el análisis automático.", success=False, status=400
        )

    payload = request.get_json(silent=True) or {}
    classifications = payload.get("classifications")
    # Ni en el paso 3: el tablero automático trabaja con las del archivo.
    known_names = {c["name"] for c in profile["columns"] if not c.get("computed")}
    if not _valid_classifications_payload(classifications, known_names):
        return api_response(
            message="La clasificación de columnas no es válida.", success=False, status=400
        )
    # Dashboard cross-filter: [{"column", "values"}] - every card is
    # recalculated over the filtered rows.
    filters = payload.get("filters") or []
    if not _valid_filters_list(filters) or any(f["column"] not in known_names for f in filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    # {metric name: 'sum' | 'mean' | 'count'} - optional, 'sum' by default.
    aggregations = payload.get("aggregations") or {}
    if not isinstance(aggregations, dict) or any(
        not isinstance(k, str) or v not in AGGREGATIONS for k, v in aggregations.items()
    ):
        return api_response(message="Las formas de resumir no son válidas.", success=False, status=400)

    money_ok, money = _money_list(payload)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)

    report = {}
    with money_columns(money):
        blocks = build_catalog(
            _session_id(),
            _manager(),
            profile["variable"],
            classifications,
            report,
            filters=filters,
            aggregations=aggregations,
        )
    # KPIs of the dashboard: rows and net total of every summed metric, over
    # the FILTERED rows (the cards' own totals leave out what is outside
    # their ranking).
    summed = [
        c["name"]
        for c in classifications
        if c["role"] == "metrica" and ((aggregations or {}).get(c["name"]) or c.get("agg") or "sum") == "sum"
    ]
    archivo = {}
    filtered_rows, totals = filtered_totals(
        _session_id(), _manager(), profile["variable"], summed, filters, archivo=archivo
    )
    # Executive-summary panel (Story: "contextualizaciones amplias") - the
    # counts a user would want before diving into individual blocks. `rows`
    # can be None for a session profiled before this field existed (a
    # pre-existing in-memory session that never re-uploaded) - the frontend
    # already treats a missing/null rows as "not shown", not an error.
    file_rows = profile.get("rows")
    resumen = {
        # The worker couldn't count: with filters the rows are unknown (never
        # the whole file's under "con los filtros"), and no totals (the
        # screen falls back to a card's total).
        "filas": filtered_rows if filtered_rows is not None else (None if filters else file_rows),
        "filasArchivo": file_rows,
        "totales": totals if filtered_rows is not None else None,
        "dimensiones": sum(1 for c in classifications if c["role"] == "dimension"),
        "metricas": sum(1 for c in classifications if c["role"] == "metrica"),
        "bloques": len(blocks),
        "omitidas": report.get("omitidas", []),
        "repetidas": report.get("repetidas", []),
        "textoLibre": report.get("textoLibre", []),
        "limiteAlcanzado": report.get("limite_alcanzado", False),
        "maxBloques": MAX_AUTO_BLOCKS,
        "filtros": filters,
    }
    if filtered_rows is not None and "filasArchivo" in archivo:
        with money_columns(money):
            resumen["cuadre"] = _summary_cuadre(filtered_rows, totals, archivo, bool(filters), summed)
    if not blocks:
        return api_response(
            data={"bloques": [], "resumen": resumen},
            message="No hay suficientes columnas de dimensión y métrica confirmadas para generar un análisis automático.",
        )
    return api_response(data={"bloques": blocks, "resumen": resumen}, message=f"{len(blocks)} análisis generados.")


def _round_once(value, decimals):
    """The cuadre's single rounding (same formula as the worker's
    table_builder._cu_armar): None for a value that is not finite."""
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
        return None
    scale = 10 ** decimals
    units = int(math.floor(round(value * scale, 6) + 0.5))
    return units / scale if decimals else units


def _summary_cuadre(filtered_rows, totals, archivo, filtered, metrics):
    """The summary's cuadre: "Total del archivo = con los filtros + quitado
    por los filtros", per summed metric, rounded once (pesos without
    decimals, other numbers with 2) - "quitado" is the difference of the
    rounded figures, so the line adds up exactly."""
    file_rows = archivo["filasArchivo"]
    file_totals = archivo.get("totalesArchivo") or {}
    lines = []
    for metric in metrics:
        money = _looks_like_money(metric)
        decimals = 0 if money else 2
        whole = _round_once(file_totals.get(metric), decimals)
        kept = _round_once((totals or {}).get(metric), decimals)
        removed = None
        if whole is not None and kept is not None:
            removed = _round_once(whole - kept, decimals)
        lines.append({
            "metrica": metric,
            "dinero": money,
            "decimales": decimals,
            "archivo": whole,
            "filtrado": kept,
            "quitado": removed,
        })
    return {
        "filasArchivo": file_rows,
        "filas": filtered_rows,
        "filasQuitadas": file_rows - filtered_rows,
        "conFiltros": filtered,
        "metricas": lines,
    }


def _valid_columns_payload(columns):
    """`columns` must be a non-empty list of {"name": str, "type": str} dicts -
    the same shape excel_profiler.profile_excel() produces and the frontend
    already holds in ExcelProfile.columns (Story 4.1). No DataFrame ever
    passes through here (NFR11) - only this metadata list travels."""
    if not isinstance(columns, list) or not columns:
        return False
    return all(
        isinstance(c, dict) and isinstance(c.get("name"), str) and isinstance(c.get("type"), str)
        for c in columns
    )


@notebook_bp.post("/interpret-chart-request")
def interpret_chart_request_route():
    """Story 6.1 - translation only, never executes anything (NFR10). The
    LLM's answer is constrained by a per-request JSON Schema (column/chart-type
    enums built from `columns`) and re-validated in application code before
    this route ever sees it - see nl_chart_interpreter.py."""
    payload = request.get_json(silent=True) or {}
    question = payload.get("question")
    columns = payload.get("columns")

    if not isinstance(question, str) or not question.strip():
        return api_response(message="Falta la pregunta para el asistente.", success=False, status=400)
    if not _valid_columns_payload(columns):
        return api_response(
            message="Falta la lista de columnas disponibles.", success=False, status=400
        )

    manager = _manager()
    if not manager.check_and_increment_assistant_usage(_session_id()):
        return api_response(
            message=(
                f"Alcanzaste el límite de {manager.assistant_max_requests} preguntas al "
                "asistente en esta sesión. Usa los selectores manuales de la sección de "
                "arriba para seguir graficando."
            ),
            success=False,
            status=429,
        )

    try:
        interpretation = interpret_chart_request(question, columns)
    except InterpreterUnavailableError as exc:
        # This request never reached the LLM (our own unavailability, not
        # the user's fault) - refund the slot it reserved above so a
        # misconfiguration or provider outage doesn't burn through the
        # session's whole assistant budget with zero successful answers.
        manager.release_assistant_usage(_session_id())
        return api_response(message=str(exc), success=False, status=503)

    return api_response(data=interpretation, message="Interpretado.")


@notebook_bp.post("/pareto-narrative")
def pareto_narrative_route():
    """Story 8.x (user feedback: replaces a removed deterministic/hardcoded
    text with a real assistant call) - generates a short narrative comparing
    the row-level and grouped 80/20 views, once the frontend has both.

    User feedback (data-minimization reversal): the frontend originally sent
    only the top-1 row/group; the user explicitly asked "por qué no manda
    todo" and chose "Todo (los 88 grupos y las 171 filas completos)" - so
    rowRecords/groupRecords now carry the COMPLETE result_records lists from
    both "Ordenar tabla" and "Resumen y porcentaje por columna" (each already
    capped server-side at MAX_RESULT_ROWS), not just a single top entity. See
    pareto_narrative.py's own security notes for the updated data-exposure
    rationale. Same per-session assistant usage budget as
    /interpret-chart-request - one shared limit across every LLM-backed
    feature in this app, not a separate budget per feature."""
    payload = request.get_json(silent=True) or {}
    value_column_row = payload.get("valueColumnRow")
    row_stats = payload.get("rowStats")
    row_records = payload.get("rowRecords")
    group_columns_label = payload.get("groupColumnsLabel")
    value_column_group = payload.get("valueColumnGroup")
    group_stats = payload.get("groupStats")
    group_records = payload.get("groupRecords")
    # Decision #2 (2026-11-18): rows/groups only leave for the LLM after the
    # user confirmed, in a dialog that says how many rows/groups and which
    # columns are sent, for THIS action.
    consent = payload.get("consent") is True

    if not consent:
        return api_response(
            message="Confirma el envío de los datos al asistente antes de generar el análisis.",
            success=False,
            status=400,
        )
    if not isinstance(value_column_row, str) or not value_column_row.strip():
        return api_response(message="Falta la columna de valor de la fila.", success=False, status=400)
    if not isinstance(row_stats, dict) or not row_stats:
        return api_response(message="Faltan las estadísticas por fila.", success=False, status=400)
    if not isinstance(row_records, list) or not row_records:
        return api_response(message="Faltan las filas de \"Ordenar tabla\".", success=False, status=400)
    if not isinstance(group_columns_label, str) or not group_columns_label.strip():
        return api_response(message="Falta la columna de agrupación.", success=False, status=400)
    if not isinstance(value_column_group, str) or not value_column_group.strip():
        return api_response(message="Falta la columna de valor del grupo.", success=False, status=400)
    if not isinstance(group_stats, dict) or not group_stats:
        return api_response(message="Faltan las estadísticas por grupo.", success=False, status=400)
    if not isinstance(group_records, list) or not group_records:
        return api_response(
            message="Faltan los grupos de \"Resumen y porcentaje por columna\".", success=False, status=400
        )

    manager = _manager()
    if not manager.check_and_increment_assistant_usage(_session_id()):
        return api_response(
            message=(
                f"Alcanzaste el límite de {manager.assistant_max_requests} preguntas al "
                "asistente en esta sesión."
            ),
            success=False,
            status=429,
        )

    stats = build_stats_payload(
        row_stats,
        row_records,
        group_stats,
        group_records,
        value_column_row,
        value_column_group,
        group_columns_label,
    )
    try:
        narrative = generate_pareto_narrative(stats)
    except InterpreterUnavailableError as exc:
        manager.release_assistant_usage(_session_id())
        return api_response(message=str(exc), success=False, status=503)

    return api_response(data={"narrative": narrative}, message="Análisis generado.")


def _export_code(
    variable,
    filters,
    group_columns,
    value_column,
    agg,
    sort_column,
    ascending,
    columns_by=None,
    show_percent=True,
    top_n=None,
    date_columns=(),
    count_rows=False,
    values=None,
    rest_row=True,
):
    """Worker code that leaves the export's numeric DataFrames in the
    namespace (the _EXPORT_OBJECTS names) - read back and deleted with
    WorkerManager.run_and_collect(). Filters first, so every sum, % and
    80/20 is over the filtered rows. The summary ranks exactly like the
    on-screen one (negatives="separate"): groups with a net <= 0 and
    "(vacío)" leave the ranking and go to _xl_fuera; _xl_overall is the sum
    of the ranked groups (the average of them for "mean").

    Manual builder (paso 4): with `columns_by` (or rows that are a date)
    the export carries the same cross table the screen showed (_xl_pivot,
    pivot_lines - same "Otros" folding and totals); `top_n` folds the
    summary exactly like the screen; `count_rows` (no value column, agg
    count) counts rows - `value_column` is then only the COUNT_COLUMN
    header, never a column read from the data. Every helper is removed
    from the session at the end."""
    filter_lines, source = _filter_lines(variable, filters)
    lines = filter_lines + [
        f"_xl_total = len({source})",
        f"_xl_datos = {source}.head({MAX_DATA_ROWS})",
        "_xl_resumen = None",
        "_xl_fuera = None",
        "_xl_detalle = None",
        "_xl_overall = None",
        "_xl_pivot = None",
        "_xl_cuadre = None",
    ]
    if group_columns and value_column and (values or _is_pivot(group_columns, columns_by, date_columns)):
        lines += pivot_lines(
            source,
            group_columns,
            columns_by,
            None if count_rows else value_column,
            agg,
            top_rows=min(top_n or PIVOT_MAX_ROWS, PIVOT_MAX_ROWS),
            top_cols=PIVOT_MAX_COLS,
            show_percent=show_percent,
            date_columns=date_columns,
            values=values,
            rest_row=rest_row,
        )
        lines += ["_xl_pivot = _pv.reset_index()"]
        if not values:
            lines += ["_xl_cuadre = _cuadre"]
    elif group_columns and value_column:
        lines += _summary_export_lines(source, group_columns, value_column, agg, top_n, count_rows, rest_row=rest_row)
    if sort_column:
        # Same numeric basis as the on-screen sort: text cells become NaN
        # and go last instead of breaking the sort/sum.
        lines += [
            f"_xl_num = pd.to_numeric({source}[{sort_column!r}], errors='coerce')",
            f"_xl_orden = _xl_num.reset_index(drop=True).sort_values(ascending={bool(ascending)!r}, "
            "na_position='last', kind='stable').index",
            f"_xl_detalle = {source}.iloc[_xl_orden]",
            "_xl_num = _xl_num.iloc[_xl_orden]",
            "_xl_suma = _xl_num.sum()",
            "_xl_detalle = _xl_detalle.assign(**{'% del total': (_xl_num / _xl_suma * 100)"
            ".replace([float('inf'), float('-inf')], 0).fillna(0), "
            "'% acumulado': (_xl_num.cumsum() / _xl_suma * 100)"
            ".replace([float('inf'), float('-inf')], 0).fillna(0)})",
            f"_xl_detalle = _xl_detalle.head({MAX_DATA_ROWS})",
        ]
    # Nothing of the export stays in the session but the _xl_ objects
    # run_and_collect reads (and deletes).
    lines.append(scratch_cleanup_line(PIVOT_SCRATCH))
    lines.append("_xl_total")
    return "\n".join(lines)


def _summary_export_lines(source, group_columns, value_column, agg, top_n, count_rows, announce=True, rest_row=True):
    """Lines that leave `_xl_resumen` (label, value, '% del total',
    '% acumulado', '80/20' - percentages 0-100), `_xl_overall` and
    `_xl_fuera`: the grouped summary ranked exactly like the on-screen one
    (negatives="separate") and folded with the same "Top N + Otros"."""
    label = " - ".join(group_columns)
    if label == value_column:
        label = f"{label} (grupo)"
    # Counting rows: an inline frame with a column of ones (no copy kept).
    summary_source = f"{source}.assign(**{{{value_column!r}: 1}})" if count_rows else source
    grouping = _grouping_expr(summary_source, group_columns)
    motivo = "promedio ≤ 0" if agg == "mean" else "neto ≤ 0"
    lines = _pareto_marker_lines(summary_source, grouping, value_column, agg=agg, negatives="separate")
    # The same cuadre as the screen (before "Otros" folds the table).
    lines += _cuadre_summary_lines(
        summary_source,
        grouping,
        value_column,
        agg,
        top_n,
        " - ".join(group_columns),
        source == "_filtrado",
        _looks_like_money(value_column) and agg != "count",
    )
    if not rest_row:
        lines += cuadre_hidden_rest_lines()
    lines += ["_xl_cuadre = _cuadre"]
    lines += [
        f"_xl_overall = float(_t.mean()) if {agg == 'mean'!r} and len(_t) else float(_t.sum())",
        "_xl_fuera = pd.DataFrame({"
        f"{label!r}: [str(_k) for _k in _fuera.index], {value_column!r}: list(_fuera.values), "
        f"'Motivo': ['sin valor en la columna' if _fuera_vacio[_k] else {motivo!r} for _k in _fuera.index]}})",
    ]
    # Same "Top N + Otros" folding as the screen, after the totals.
    lines += _top_n_lines(top_n, agg, announce=" - ".join(group_columns) if announce else None, rest_row=rest_row)
    lines += [
        f"_xl_resumen = pd.DataFrame({{{value_column!r}: _t, '% del total': _pct, "
        "'% acumulado': _acum, '80/20': _marca})",
        f"_xl_resumen.index.name = {label!r}",
        "_xl_resumen = _xl_resumen.reset_index()",
    ]
    return lines


# --- Mi tablero (paso 4): the pinned pieces in one "Tablero" sheet --------

MAX_BOARD_PIECES = 12
BOARD_PIECE_KINDS = ("chart", "table", "kpi", "note", "compare")
_MAX_PIECE_TITLE = 200
_MAX_NOTE_TEXT = 4000
# Comentario guiado de una pieza (13-7): «Qué pasó», «Por qué», «Qué se hará».
_MAX_COMMENT_TEXT = 500
_COMMENT_FIELDS = ("what", "why", "next")
# Charts a piece may carry (the builder's list). The last three are drawn by
# the server on screen and have no native Excel equivalent.
BOARD_CHARTS = (
    "pareto", "ranking", "dona", "tendencia", "agrupadas", "apiladas", "histograma", "heatmap", "dispersion",
)
# A total figure on screen comes from /pivot-table with these parameters
# (dashboard-board KPI_TOP, no %): the Excel asks exactly the same.
BOARD_KPI_TOP = 20
# Helpers the summary lines leave in the session (removed after the board).
_SUMMARY_SCRATCH = (
    "_t", "_pct", "_acum", "_marca", "_cruce", "_n_cruce", "_pct_cruce", "_n_total", "_palabra",
    "_es_vacio", "_fuera", "_fuera_vacio", "_filas_g", "_n_filas", "_fmt_fuera", "_etq_fuera", "_k", "_v", "_motivo",
    "_resto", "_etiqueta", "_nombre_eje", "_marca_otros", "_serie",
    "_xl_resumen", "_xl_fuera", "_xl_overall", "_xl_cuadre",
)


def _board_piece_frame(i):
    return f"_xl_p{i}"


def _board_piece_cuadre(i):
    return f"_xl_c{i}"


def _piece_comment(value):
    """(ok, comment): the comment of a piece with only its fields that have
    text, without spaces on the edges, each cut to _MAX_COMMENT_TEXT (None when nothing is left). Not a
    dict, or a field that is not text -> (False, None). Never goes into the
    pandas code: only into the Excel, as text."""
    if value is None:
        return True, None
    if not isinstance(value, dict):
        return False, None
    clean = {}
    for key in _COMMENT_FIELDS:
        text = value.get(key)
        if text is None:
            continue
        if not isinstance(text, str):
            return False, None
        # Half an emoji (a lone surrogate) would break the Excel file: dropped.
        text = text.encode("utf-16", "surrogatepass").decode("utf-16", "ignore").strip()
        if text:
            clean[key] = text[:_MAX_COMMENT_TEXT].strip()
    return True, (clean or None)


def _valid_board_pieces(pieces, variable):
    """(pieces, None) with every piece normalized, or (None, message in
    plain Spanish). At most MAX_BOARD_PIECES; each analysis piece carries
    the builder's selection that produced it (never the numbers), checked
    against the columns of the file bound under `variable`."""
    if not isinstance(pieces, list) or not pieces:
        return None, "El tablero no tiene piezas para descargar."
    if len(pieces) > MAX_BOARD_PIECES:
        return None, f"El tablero admite como máximo {MAX_BOARD_PIECES} piezas; quita alguna para descargarlo."
    clean = []
    for number, piece in enumerate(pieces, start=1):
        if not isinstance(piece, dict) or piece.get("kind") not in BOARD_PIECE_KINDS:
            return None, f"La pieza {number} del tablero no es válida."
        title = piece.get("title")
        title = title.strip()[:_MAX_PIECE_TITLE] if isinstance(title, str) else ""
        # Las notas no llevan comentario: si llega uno, se ignora.
        comment = None
        if piece["kind"] != "note":
            comment_ok, comment = _piece_comment(piece.get("comment"))
            if not comment_ok:
                return None, f"El comentario de la pieza {number} no es válido."
        if piece["kind"] == "note":
            text = piece.get("text")
            if text is not None and not isinstance(text, str):
                return None, f"La nota {number} del tablero no es válida."
            clean.append({"kind": "note", "title": title, "text": (text or "")[:_MAX_NOTE_TEXT]})
            continue
        if piece["kind"] == "compare":
            # «Comparar cortes» (13-4): its own selection, recalculated too.
            selection, problem = compare_builder.validate_compare(piece.get("compare"))
            piece_dates = piece.get("dateColumns")
            if not problem and piece_dates is not None and (
                not isinstance(piece_dates, list) or not all(isinstance(c, str) for c in piece_dates)
            ):
                problem = "las columnas de fecha no son válidas."
            problem = problem or _compare_columns_problem(variable, selection)
            if problem:
                return None, f"Pieza «{title or number}»: {problem}"
            clean.append({"kind": "compare", "title": title, "compare": selection, "date_columns": piece_dates,
                          "comment": comment})
            continue
        rows = piece.get("groupColumns")
        if not _valid_columns_list(rows) or len(rows or []) != 1:
            return None, f"A la pieza {number} del tablero le falta «Filas por»."
        columns_by = piece.get("columnsBy") or None
        value_column = piece.get("valueColumn") or None
        agg = piece.get("agg") or "sum"
        values_problem, values = _values_list(piece, columns_by)
        if values_problem:
            return None, f"Pieza {number}: {values_problem}"
        if values:
            value_column = values[0]
        if columns_by is not None and (not isinstance(columns_by, str) or columns_by in rows):
            return None, f"La columna de «Columnas por» de la pieza {number} no es válida."
        if value_column is not None and not isinstance(value_column, str):
            return None, f"La columna de valor de la pieza {number} no es válida."
        if agg not in AGGREGATIONS or (value_column is None and agg != "count"):
            return None, f"La forma de resumir de la pieza {number} no es válida."
        top_ok, top_n = _top_n_value(piece)
        if not top_ok:
            return None, f"El número de filas a mostrar de la pieza {number} no es válido."
        rest_ok, rest_row = _rest_row_value(piece)
        if not rest_ok:
            return None, f"La opción «Juntar el resto en Otros» de la pieza {number} no es válida."
        format_ok, table_format = _table_format(piece.get("format"))
        if not format_ok:
            return None, f"El formato de la tabla de la pieza {number} no es válido."
        group = piece.get("group")
        if group is not None and not isinstance(group, str):
            return None, f"La cifra de la pieza {number} no es válida."
        chart = piece.get("chart")
        if chart is not None and chart not in BOARD_CHARTS:
            return None, f"La gráfica de la pieza {number} no es válida."
        piece_dates = piece.get("dateColumns")
        if piece_dates is not None and (
            not isinstance(piece_dates, list) or not all(isinstance(c, str) for c in piece_dates)
        ):
            return None, f"Las columnas de fecha de la pieza {number} no son válidas."
        problem = _builder_columns_problem(variable, rows, columns_by, value_column) or _values_problem(
            variable, rows, values
        )
        if problem:
            return None, f"Pieza «{title or number}»: {problem}"
        clean.append({
            "kind": piece["kind"],
            "title": title,
            "rows": rows[0],
            "columns_by": columns_by if piece["kind"] != "kpi" else None,
            "value_column": value_column,
            "agg": agg,
            "show_percent": piece.get("showPercent") is not False,
            # A group figure looks its group up among ALL groups (never
            # folded into "Otros"), like the screen does.
            "top_n": None if piece["kind"] == "kpi" and group is not None else top_n,
            "rest_row": rest_row or piece["kind"] == "kpi",
            "chart": chart,
            "group": group,
            # The dates the screen used for this piece (None: the request's).
            "date_columns": piece_dates,
            # Several values side by side (None: one value).
            "values": values if piece["kind"] != "kpi" else None,
            # "Resaltar": only a table piece carries it.
            "format": table_format if piece["kind"] == "table" else None,
            "comment": comment,
        })
    return clean, None


def _piece_dates(piece, date_columns):
    """The date columns of one piece: its own (what the screen used), else
    the request's."""
    return piece["date_columns"] if piece.get("date_columns") is not None else date_columns


def _board_uses_pivot(piece, date_columns):
    """Which builder route produced the piece on screen: the cross table
    (with "Columnas por", rows by month, or a total figure), or the ranked
    summary."""
    if piece["kind"] == "kpi":
        return piece["group"] is None
    if piece.get("values"):
        return True
    return _is_pivot([piece["rows"]], piece["columns_by"], _piece_dates(piece, date_columns))


def _board_code(variable, filters, pieces, date_columns):
    """Worker code for "Mi tablero": the filtered rows (`_xl_datos`,
    `_xl_total`) and one numeric frame per analysis piece (`_xl_p<i>`),
    each recalculated from its selection with the same builders the screen
    uses. Every helper is removed from the session whatever happens; when a
    piece fails, the _xl_ objects go too (nothing is collected then)."""
    filter_lines, source = _filter_lines(variable, filters)
    body = filter_lines + [
        f"_xl_total = len({source})",
        f"_xl_datos = {source}.head({MAX_DATA_ROWS})",
    ]
    collected = ["_xl_total", "_xl_datos"]
    for i, piece in enumerate(pieces):
        if piece["kind"] == "note":
            continue
        if piece["kind"] == "compare":
            # Keeps `_filtrado` (the next pieces' source) as it was.
            body += compare_builder.board_compare_lines(
                variable, filters, piece["compare"], _board_piece_frame(i), _board_piece_cuadre(i),
                _piece_dates(piece, date_columns),
            )
            collected += [_board_piece_frame(i), _board_piece_cuadre(i)]
            continue
        count_rows = piece["value_column"] is None
        dates = _piece_dates(piece, date_columns)
        total_figure = piece["kind"] == "kpi"
        if _board_uses_pivot(piece, date_columns):
            body += pivot_lines(
                source,
                [piece["rows"]],
                piece["columns_by"],
                piece["value_column"],
                "count" if count_rows else piece["agg"],
                top_rows=BOARD_KPI_TOP if total_figure else min(piece["top_n"] or PIVOT_MAX_ROWS, PIVOT_MAX_ROWS),
                top_cols=PIVOT_MAX_COLS,
                show_percent=False if total_figure else piece["show_percent"],
                date_columns=dates,
                values=piece.get("values"),
                rest_row=True if total_figure else piece.get("rest_row", True),
            )
            body.append(f"{_board_piece_frame(i)} = _pv.reset_index()")
            body.append(f"{_board_piece_cuadre(i)} = None if {total_figure or bool(piece.get('values'))!r} else _cuadre")
        else:
            value_column = COUNT_COLUMN if count_rows else piece["value_column"]
            body += _summary_export_lines(
                source, [piece["rows"]], value_column, piece["agg"], piece["top_n"], count_rows, announce=False,
                rest_row=piece.get("rest_row", True),
            )
            body.append(f"{_board_piece_frame(i)} = _xl_resumen")
            body.append(f"{_board_piece_cuadre(i)} = None if {total_figure!r} else _xl_cuadre")
        collected += [_board_piece_frame(i), _board_piece_cuadre(i)]
    lines = ["try:"] + ["    " + line for line in body]
    lines += [
        "except BaseException:",
        f"    {scratch_cleanup_line(tuple(collected))}",
        "    raise",
        "finally:",
        f"    {scratch_cleanup_line(PIVOT_SCRATCH + _SUMMARY_SCRATCH + compare_builder.COMPARE_SCRATCH)}",
        "_xl_total",
    ]
    return "\n".join(lines)


def _board_piece_blocks(pieces, frames, date_columns, money):
    """Each piece as a block of the "Tablero" sheet (see
    excel_export.build_board_workbook), in the order received (the
    canvas's reading order)."""
    blocks = []
    for i, piece in enumerate(pieces):
        if piece["kind"] == "note":
            blocks.append({"kind": "note", "title": piece["title"] or "Nota", "text": piece["text"]})
            continue
        if piece["kind"] == "compare":
            block = _board_compare_block(piece, frames.get(_board_piece_frame(i)),
                                         frames.get(_board_piece_cuadre(i)), money)
            block["comment"] = piece.get("comment")
            blocks.append(block)
            continue
        frame = frames.get(_board_piece_frame(i))
        agg = "count" if piece["value_column"] is None else piece["agg"]
        value_label = piece["value_column"] or COUNT_COLUMN
        is_money = agg != "count" and value_label in money
        block = {
            "kind": piece["kind"],
            "title": piece["title"] or value_label,
            "chart": piece["chart"],
            "agg": agg,
            "value_column": value_label,
            "money": is_money,
            "pivot": _board_uses_pivot(piece, date_columns),
            "columns_by": piece["columns_by"],
            "total_label": MARGIN_LABEL,
            "frame": frame,
            "cuadre": frames.get(_board_piece_cuadre(i)) if piece["kind"] != "kpi" else None,
            "format": piece.get("format"),
            "comment": piece.get("comment"),
        }
        if piece.get("values"):
            block.update(_values_money_meta(piece["values"], agg, money))
        if piece["kind"] == "kpi":
            block["value"] = _board_kpi_value(piece, frame, value_label)
            block["frame"] = None
        elif frame is not None and not piece["show_percent"]:
            block["frame"] = frame.drop(columns=["% del total", "% acumulado", "80/20"], errors="ignore")
        blocks.append(block)
    return blocks


def _board_compare_block(piece, frame, problem, money):
    """A «Comparar cortes» piece as a table block of the "Tablero" sheet:
    every group, "Total general" last, pesos (money) and "% variación" as a
    percentage; the plain reason instead when it can't be calculated (e.g.
    the second file is no longer in the session)."""
    selection = piece["compare"]
    l1, l2 = selection["labels"]
    agg = selection["agg"]
    value_label = selection["value"] or COUNT_COLUMN
    is_money = agg == "sum" and selection["value"] is not None and selection["value"] in money
    message = compare_builder.problem_message(problem)[1] if problem is not None else None
    # Only the "Total general" row: no rows with these filters.
    empty = frame is None or len(frame) <= 1
    return {
        "kind": "table",
        "title": piece["title"] or f"Comparar cortes: {selection['dimension']}",
        "chart": None,
        "agg": agg,
        "value_column": value_label,
        "money": is_money,
        "money_columns": [l1, l2, compare_builder.DIFF_LABEL] if is_money else [],
        "percent_columns": [compare_builder.PCT_LABEL],
        # "—" where there is no base, like the screen and the comparison's Excel.
        "blank_text": {compare_builder.PCT_LABEL: compare_builder.NO_BASE},
        "pivot": True,
        "columns_by": None,
        "total_label": MARGIN_LABEL,
        "frame": None if message or empty else frame,
        "message": message,
        "cuadre": None,
        "format": None,
    }


def _board_kpi_value(piece, frame, value_label):
    """The figure of a "cifra" piece, read from its frame exactly like the
    screen does: the "Total general" of the cross table, or the group's row
    of the summary. None when it isn't there with these filters."""
    if frame is None or not len(frame):
        return None
    label_column = frame.columns[0]
    if piece["group"] is None:
        last = frame.iloc[-1]
        if str(last[label_column]) != MARGIN_LABEL or MARGIN_LABEL not in frame.columns:
            return None
        return last[MARGIN_LABEL]
    match = frame[frame[label_column].astype(str) == piece["group"]]
    if not len(match) or value_label not in frame.columns:
        return None
    return match.iloc[0][value_label]


def _export_board(variable, filters, pieces, money, explicit_money, date_columns):
    """The "Mi tablero" download: sheets Tablero, Datos and Filtros."""
    canonical_filters = normalize_filters(filters)
    # The same "Es dinero" marks as the screen: a table of several values
    # gets its "Total general" column only when every value is money.
    with money_columns(money if explicit_money else None):
        code = _board_code(variable, canonical_filters, pieces, date_columns)
    names = ("_xl_total", "_xl_datos") + tuple(
        name
        for i, p in enumerate(pieces)
        if p["kind"] != "note"
        for name in (_board_piece_frame(i), _board_piece_cuadre(i))
    )
    try:
        result, frames = _manager().run_and_collect(_session_id(), code, names)
    except TimeoutError:
        return api_response(message="La sesión no respondió a tiempo. Intenta de nuevo.", success=False, status=504)
    except Exception:  # noqa: BLE001 - a broken worker must not become a 500
        return api_response(
            message="No se pudo preparar el Excel: la sesión de análisis falló. Intenta de nuevo.",
            success=False,
            status=502,
        )
    if result.get("error"):
        if result.get("session_restarted") or result["error"].get("type") == "NameError":
            return api_response(
                message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409
            )
        if result["error"].get("type") == "TimeoutError":
            return api_response(
                message="El tablero tardó demasiado en calcularse. Intenta de nuevo o quita alguna pieza.",
                success=False,
                status=504,
            )
        return api_response(
            message=f"No se pudo preparar el Excel: {result['error'].get('message', '')}".strip(),
            success=False,
            status=422,
        )
    if any(name not in frames for name in names):
        return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
    datos = frames["_xl_datos"]
    total_rows = int(frames["_xl_total"] or 0)
    has_data_piece = any(p["kind"] != "note" for p in pieces)
    if datos is None or (total_rows == 0 and has_data_piece):
        return api_response(message="Los filtros no dejan ninguna fila para descargar.", success=False, status=400)
    if money is None:
        names_in_data = [str(c) for c in datos.columns]
        money = [c for c in names_in_data if looks_like_money_by_name(c)]
    profile = _manager().get_known_profile(_session_id()) or {}
    style = _manager().get_style(_session_id(), variable)
    blocks = _board_piece_blocks(pieces, frames, date_columns, set(money))
    info = [
        f"Filas después de los filtros: {total_rows:,}".replace(",", "."),
        f"Filas del archivo: {int(profile['rows']):,}".replace(",", ".") if profile.get("rows") else None,
        f"Tablero con {len(pieces)} {'pieza' if len(pieces) == 1 else 'piezas'}, en el orden de lectura de la pantalla.",
        *_computed_info_lines(variable),
        "Formato copiado de tu archivo." if (style or {}).get("has_format") else "Formato propio (tu archivo no traía encabezado con formato).",
        f"Generado el {datetime.datetime.now():%d/%m/%Y %H:%M}.",
    ]
    content = build_board_workbook(
        datos,
        blocks,
        filters_text=[describe_filter(f) for f in canonical_filters],
        info_lines=[line for line in info if line],
        style=style,
        money_columns=money,
        datos_total_rows=total_rows,
        explicit_money=explicit_money,
    )
    return send_file(
        io.BytesIO(content),
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        as_attachment=True,
        download_name=f"tablero-{datetime.date.today():%Y-%m-%d}.xlsx",
    )


def _values_money_meta(values, agg, money):
    """Excel meta of a table with several values: which columns are pesos
    (and "Total general" when every value is money and they add up)."""
    money_cols = [] if agg == "count" else [v for v in values if v in money]
    all_money = bool(money_cols) and len(money_cols) == len(values)
    if all_money and agg == "sum":
        money_cols.append(MARGIN_LABEL)
    return {"values": list(values), "money_columns": money_cols, "money": all_money}


def _is_pivot(group_columns, columns_by, date_columns):
    """The manual builder shows a cross table (not the Pareto summary) when
    there is a "Columnas por" or the rows are a date (grouped by month)."""
    return bool(columns_by) or (len(group_columns) == 1 and group_columns[0] in set(date_columns or ()))


_EXPORT_OBJECTS = (
    "_xl_datos", "_xl_resumen", "_xl_fuera", "_xl_detalle", "_xl_total", "_xl_overall", "_xl_pivot",
    "_xl_cuadre",
)
# Helpers of _export_code: read back only to be deleted from the namespace.
_EXPORT_SCRATCH = ("_xl_num", "_xl_orden", "_xl_suma")


@notebook_bp.post("/export-excel")
def export_excel():
    """Sin código -> paso 4 "Descargar Excel": a native .xlsx with what the
    user is looking at - the filtered rows, the grouped summary (with a
    totals row and a native Pareto chart) and the ordered detail - in the
    format of the file they uploaded (fallback style otherwise). Pesos are
    numbers with a "$" number format; percentages are percentages. Built in
    this process from the numeric DataFrames the worker hands back; nothing
    leaves the server."""
    payload = request.get_json(silent=True) or {}
    variable = payload.get("variable")
    filters = payload.get("filters")
    if filters is None:
        filters = []
    group_columns = payload.get("groupColumns") or []
    value_column = payload.get("valueColumn") or None
    agg = payload.get("agg") or "sum"
    sort_column = payload.get("sortColumn") or None
    ascending = payload.get("ascending") is True
    # Manual builder (paso 4): the cross table, "Mostrar %" and "Top N".
    columns_by = payload.get("columnsBy") or None
    show_percent = payload.get("showPercent") is not False
    top_ok, top_n = _top_n_value(payload)
    rest_ok, rest_row = _rest_row_value(payload)
    values_problem, values = _values_list(payload, columns_by)
    if values:
        value_column = values[0]
    format_ok, table_format = _table_format(payload.get("format"))

    if not isinstance(variable, str) or not variable.strip():
        return api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if values_problem:
        return api_response(message=values_problem, success=False, status=400)
    if not format_ok:
        return api_response(message=_INVALID_FORMAT_MESSAGE, success=False, status=400)
    if not _valid_filters_list(filters):
        return api_response(message="Los filtros no son válidos.", success=False, status=400)
    if not _valid_columns_list(group_columns):
        return api_response(message="La lista de columnas para agrupar no es válida.", success=False, status=400)
    if value_column is not None and not isinstance(value_column, str):
        return api_response(message="La columna de valor no es válida.", success=False, status=400)
    if sort_column is not None and not isinstance(sort_column, str):
        return api_response(message="La columna para ordenar no es válida.", success=False, status=400)
    if columns_by is not None and (not isinstance(columns_by, str) or columns_by in group_columns):
        return api_response(message="La columna de «Columnas por» no es válida.", success=False, status=400)
    if agg not in AGGREGATIONS:
        return api_response(message="La forma de resumir no es válida.", success=False, status=400)
    if not top_ok:
        return api_response(message="El número de grupos a mostrar no es válido.", success=False, status=400)
    if not rest_ok:
        return api_response(message=_INVALID_REST_ROW_MESSAGE, success=False, status=400)
    money_ok, money = _money_list(payload)
    if not money_ok:
        return api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)
    dates_ok, date_columns = _date_columns(payload, variable)
    if not dates_ok:
        return api_response(message="La lista de columnas de fecha no es válida.", success=False, status=400)
    if payload.get("pieces") is not None:
        # "Mi tablero": every pinned piece, recalculated with these filters.
        pieces, problem = _valid_board_pieces(payload.get("pieces"), variable)
        if problem:
            return api_response(message=problem, success=False, status=400)
        return _export_board(variable, filters, pieces, money, money is not None, date_columns)
    if columns_by and not group_columns:
        return api_response(
            message="Para usar «Columnas por» falta elegir «Filas por».", success=False, status=400
        )
    if group_columns:
        problem = _builder_columns_problem(variable, group_columns, columns_by, value_column) or _values_problem(
            variable, group_columns, values
        )
        if problem:
            return api_response(message=problem, success=False, status=400)
    # Counting rows needs no value column (an explicit flag: a real column
    # named like COUNT_COLUMN is never touched).
    count_rows = bool(group_columns) and value_column is None and agg == "count"
    if count_rows:
        value_column = COUNT_COLUMN

    canonical_filters = normalize_filters(filters)
    with money_columns(money):
        code = _export_code(
            variable,
            canonical_filters,
            group_columns,
            value_column,
            agg,
            sort_column,
            ascending,
            columns_by=columns_by,
            show_percent=show_percent,
            top_n=top_n,
            date_columns=date_columns,
            count_rows=count_rows,
            values=values,
            rest_row=rest_row,
        )
    try:
        result, frames = _manager().run_and_collect(_session_id(), code, _EXPORT_OBJECTS + _EXPORT_SCRATCH)
    except TimeoutError:
        return api_response(message="La sesión no respondió a tiempo. Intenta de nuevo.", success=False, status=504)
    except Exception:  # noqa: BLE001 - a broken worker must not become a 500
        return api_response(
            message="No se pudo preparar el Excel: la sesión de análisis falló. Intenta de nuevo.",
            success=False,
            status=502,
        )
    if result.get("error"):
        return api_response(
            message=f"No se pudo preparar el Excel: {result['error'].get('message', '')}".strip(),
            success=False,
            status=422,
        )
    if any(name not in frames for name in _EXPORT_OBJECTS):
        return api_response(
            message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409
        )
    datos = frames["_xl_datos"]
    total_rows = int(frames["_xl_total"] or 0)
    if datos is None or total_rows == 0:
        return api_response(message="Los filtros no dejan ninguna fila para descargar.", success=False, status=400)

    # Money: the explicit list when sent, else the name heuristic over the
    # columns actually present (the same rule the tables use).
    explicit_money = money is not None
    if money is None:
        names = [str(c) for c in datos.columns] + ([value_column] if value_column else [])
        money = [c for c in names if looks_like_money_by_name(c)]

    profile = _manager().get_known_profile(_session_id()) or {}
    style = _manager().get_style(_session_id(), variable)
    notices = _pop_notices(result)
    resumen = frames["_xl_resumen"]
    resumen_meta = None
    if resumen is not None:
        if not show_percent:
            resumen = resumen.drop(columns=["% del total", "% acumulado", "80/20"], errors="ignore")
        resumen_meta = {
            "label_column": str(resumen.columns[0]),
            "value_column": value_column,
            "agg": agg,
            "overall": frames["_xl_overall"],
            "fuera": frames["_xl_fuera"],
            "cuadre": frames["_xl_cuadre"],
            "format": table_format,
        }
    pivot_frame = frames["_xl_pivot"]
    pivot_meta = None
    if pivot_frame is not None:
        pivot_agg = "count" if count_rows else agg
        pivot_meta = {
            "columns_by": columns_by,
            "value_column": value_column,
            "agg": pivot_agg,
            "money": pivot_agg != "count" and value_column in set(money),
            "total_label": MARGIN_LABEL,
            "cuadre": None if values else frames["_xl_cuadre"],
            "format": table_format,
        }
        if values:
            pivot_meta.update(_values_money_meta(values, pivot_agg, set(money)))
    info = [
        f"Filas después de los filtros: {total_rows:,}".replace(",", "."),
        f"Filas del archivo: {int(profile['rows']):,}".replace(",", ".") if profile.get("rows") else None,
        *_computed_info_lines(variable),
    ]
    if pivot_meta:
        by = f" y {columns_by}" if columns_by else ""
        shown = ", ".join(values) if values else value_column
        what = "cantidad de filas" if pivot_meta["agg"] == "count" else f"{AGG_LABELS[agg].lower()} de {shown}"
        info.append(f"Tabla: {what} por {', '.join(group_columns)}{by}.")
    elif value_column and resumen_meta:
        info.append(f"Resumen: {AGG_LABELS[agg].lower()} de {value_column} por {', '.join(group_columns)}.")
    cap = _cap_notice(top_n) if pivot_meta else None
    info += ([cap] if cap else []) + notices
    if table_format and table_format["kind"] == "traffic" and (pivot_meta or resumen_meta):
        if pivot_meta:
            legend_money = bool(pivot_meta.get("money"))
        else:
            legend_money = agg != "count" and value_column in set(money)
        info.append(f"Semáforo de la tabla: {traffic_legend(table_format, legend_money)}.")
    if sort_column:
        info.append(f"Detalle ordenado por {sort_column} ({'menor a mayor' if ascending else 'mayor a menor'}).")
    info.append(
        "Formato copiado de tu archivo." if (style or {}).get("has_format") else "Formato propio (tu archivo no traía encabezado con formato)."
    )
    info.append(f"Generado el {datetime.datetime.now():%d/%m/%Y %H:%M}.")

    content = build_export_workbook(
        datos,
        resumen=resumen,
        resumen_meta=resumen_meta,
        pivot=pivot_frame,
        pivot_meta=pivot_meta,
        detalle=frames["_xl_detalle"],
        filters_text=[describe_filter(f) for f in canonical_filters],
        info_lines=[line for line in info if line],
        style=style,
        money_columns=money,
        datos_total_rows=total_rows,
        explicit_money=explicit_money,
    )
    return send_file(
        io.BytesIO(content),
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        as_attachment=True,
        download_name=f"analisis-{datetime.date.today():%Y-%m-%d}.xlsx",
    )


# --- Columnas calculadas (historia 13-6) ---------------------------------------


def _computed_entries(profile):
    """Las columnas calculadas que recuerda el perfil de la sesión."""
    return [c for c in (profile or {}).get("columns") or [] if c.get("computed")]


def _computed_info_lines(variable):
    """Las líneas de la hoja Información del Excel: «Columna calculada «X» =
    Saldo − Valor», una por calculada del archivo bajo `variable`."""
    profile = _manager().get_known_profile(_session_id()) or {}
    if profile.get("variable") != variable:
        return []
    return [f"Columna calculada «{c['name']}» = {c.get('formula', '')}" for c in _computed_entries(profile)]


def _computed_today(payload):
    """(ok, 'AAAA-MM-DD'): la fecha de «hoy» del navegador, o la del servidor."""
    today = payload.get("today")
    if today is None:
        return True, datetime.date.today().isoformat()
    if not computed_columns._valid_iso(today):
        return False, None
    return True, today


def _computed_request(payload):
    """(context, None) o (None, respuesta de error) para las dos rutas."""
    variable = payload.get("variable")
    if not isinstance(variable, str) or not variable.strip():
        return None, api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    profile = _manager().get_known_profile(_session_id())
    if not profile or profile.get("variable") != variable:
        return None, api_response(
            message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409
        )
    ok, today = _computed_today(payload)
    if not ok:
        return None, api_response(message="La fecha de hoy no es válida.", success=False, status=400)
    base = [c for c in profile.get("columns") or [] if not c.get("computed")]
    return {"variable": variable, "profile": profile, "base": base, "today": today}, None


def _session_lost(result, variable):
    """La sesión perdió la tabla (se reinició): el NameError es por la
    variable del archivo, no por otra cosa del código."""
    error = result.get("error") or {}
    return bool(result.get("session_restarted")) or (
        error.get("type") == "NameError" and f"'{variable}'" in str(error.get("message") or "")
    )


@notebook_bp.post("/computed-columns/preview")
def computed_columns_preview():
    """La vista previa del diálogo «Agregar columna calculada»: {variable,
    columns: [definiciones], index?: la que se edita (por defecto la última),
    today?}. Devuelve las primeras 10 filas ({a, b?, resultado}) y las notas
    de celdas vacías de esa columna. No cambia nada en la sesión."""
    payload = request.get_json(silent=True) or {}
    context, problem = _computed_request(payload)
    if problem:
        return problem
    raw = payload.get("columns")
    if not isinstance(raw, list) or not raw:
        return api_response(message="Falta la columna calculada.", success=False, status=400)
    index = payload.get("index", len(raw) - 1)
    if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(raw):
        return api_response(message="La columna calculada no es válida.", success=False, status=400)
    # Las calculadas posteriores no cuentan (pueden usar el nombre que se
    # está cambiando) y la vista previa no las necesita.
    raw = list(raw)[: index + 1]
    # El nombre aún se está escribiendo: la vista previa no depende de él.
    if isinstance(raw[index], dict):
        taken = [c["name"] for c in context["base"]] + [
            d.get("name") for i, d in enumerate(raw) if i != index and isinstance(d, dict)
        ]
        placeholder = "Vista previa"
        n = 1
        while computed_columns.name_problem(placeholder, [t for t in taken if isinstance(t, str)]):
            n += 1
            placeholder = f"Vista previa {n}"
        raw[index] = {**raw[index], "name": placeholder}
    try:
        defs = computed_columns.normalize_definitions(raw, [c["name"] for c in context["base"]], context["today"])
    except ValueError as exc:
        return api_response(message=str(exc), success=False, status=400)
    code = computed_columns.build_preview_code(context["variable"], defs, index, context["today"])
    result = _manager().execute(_session_id(), code)
    notes, _second, _created, _rest = computed_columns.split_markers(result.get("stdout"))
    if result.get("error"):
        if _session_lost(result, context["variable"]):
            return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
        # El error de pandas no es para la pantalla (texto llano).
        message = "No se pudo calcular la vista previa con estas columnas. Elige otras o inténtalo de nuevo."
        return api_response(data={"records": [], "notes": [], "error": {"message": message}}, message=message)
    return api_response(
        data={
            "records": result.get("result_records") or [],
            "notes": computed_columns.preview_note_lines(notes, defs[index]["name"]),
            "formula": computed_columns.describe_definition(defs[index], context["today"]),
            "error": None,
        },
        message="Vista previa lista.",
    )


@notebook_bp.post("/computed-columns")
def computed_columns_apply():
    """Deja en la tabla de la sesión exactamente las calculadas enviadas
    ({variable, columns: [definiciones], today?}): todo o nada e idempotente
    (se envía siempre la lista completa; una lista vacía las quita todas).
    Tras el éxito el perfil recordado es el del archivo + las calculadas, así
    que sirven en filtros, tablas, tablero, «Ver las filas» y Excel. Si hay
    segundo corte (13-4) se crean allí también, con aviso de las que no."""
    payload = request.get_json(silent=True) or {}
    context, problem = _computed_request(payload)
    if problem:
        return problem
    try:
        defs = computed_columns.normalize_definitions(
            payload.get("columns"), [c["name"] for c in context["base"]], context["today"]
        )
    except ValueError as exc:
        return api_response(message=str(exc), success=False, status=400)
    previous = [c["name"] for c in _computed_entries(context["profile"])]
    code = computed_columns.build_apply_code(context["variable"], defs, previous, context["today"])
    result = _manager().execute(_session_id(), code)
    notes, second_notes, second_created, _rest = computed_columns.split_markers(result.get("stdout"))
    if result.get("error"):
        if _session_lost(result, context["variable"]):
            return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
        return api_response(
            message="No se pudieron crear las columnas calculadas (no cambió nada). Revisa las fórmulas e inténtalo de nuevo.",
            success=False,
            status=422,
        )
    entries = [computed_columns.profile_entry(d, context["today"]) for d in defs]
    for entry in entries:
        entry["today"] = context["today"]
    _manager().remember_profile(
        _session_id(), context["variable"], context["base"] + entries, rows=context["profile"].get("rows")
    )
    return api_response(
        data={
            "columns": [{k: v for k, v in e.items() if k not in ("definition", "today")} for e in entries],
            "notes": notes,
            "second": None if second_created is None else {"created": second_created, "notes": second_notes},
        },
        message="Columnas calculadas listas." if defs else "Sin columnas calculadas.",
    )


def _apply_computed_to_second(profile):
    """El segundo archivo recién cargado recibe las calculadas del principal.
    Devuelve (creadas, avisos). Best-effort: nunca bloquea la carga."""
    entries = _computed_entries(profile)
    if not entries:
        return [], []
    defs = [e["definition"] for e in entries if e.get("definition")]
    today = next((e.get("today") for e in entries if e.get("today")), datetime.date.today().isoformat())
    code = computed_columns.build_second_code(defs, today)
    try:
        result = _manager().execute(_session_id(), code)
    except Exception:  # noqa: BLE001
        return [], []
    _notes, second_notes, created, _rest = computed_columns.split_markers(result.get("stdout"))
    if result.get("error"):
        return [], ["No se pudieron crear las columnas calculadas en el segundo archivo."]
    return created or [], second_notes


# --- Comparar cortes (historia 13-4) -----------------------------------------


def _forget_second_file():
    """A new main file: the second file of «Comparar cortes» (matched and
    renamed against the old one) is dropped from the session. Best-effort."""
    second = compare_builder.SECOND_VARIABLE
    try:
        _manager().execute(_session_id(), f"globals().pop({second!r}, None)\nNone")
    except Exception:  # noqa: BLE001 - never blocks the upload
        pass


@notebook_bp.post("/comparison-file")
def comparison_file():
    """The second file of «Comparar cortes»: profiled like any upload (the
    proposed cleanup is applied without asking), the sheet whose columns
    match the main file best is taken (a tie: the first), its columns are
    renamed to the main file's names (exact name, else the normalized one)
    and it is bound as compare_builder.SECOND_VARIABLE. The main file, its
    profile and its format are never touched (no remember_*)."""
    if "file" not in request.files:
        return api_response(message="No se recibió ningún archivo.", success=False, status=400)
    profile = _manager().get_known_profile(_session_id())
    # Las calculadas (13-6) no están en el segundo archivo: se emparejan las
    # del archivo y luego se calculan allí.
    main_columns = [c.get("name") for c in (profile or {}).get("columns") or [] if not c.get("computed")]
    if not main_columns:
        return api_response(
            message="Primero sube el archivo principal en el paso 1.", success=False, status=400
        )
    file = request.files["file"]
    try:
        sheets = profile_workbook(file)
    except ValueError as exc:
        return api_response(message=str(exc), success=False, status=400)
    if not sheets:
        return api_response(message="El archivo no tiene hojas.", success=False, status=400)
    usable = [
        (name, p) for name, p in sheets
        if p["verdict"] != VERDICT_NO_USABLE and p.get("dataframe") is not None and len(p["dataframe"].columns)
    ]
    if not usable:
        return api_response(
            message=sheets[0][1].get("detail") or "El archivo no tiene una tabla de datos.", success=False, status=400
        )
    best = None
    for name, p in usable:
        matching = compare_builder.match_columns(main_columns, [str(c) for c in p["dataframe"].columns])
        if best is None or len(matching["emparejadas"]) > len(best[2]["emparejadas"]):
            best = (name, p, matching)
    sheet, chosen, matching = best
    df = chosen["dataframe"].copy()
    df.columns = [str(c) for c in df.columns]
    df = df.rename(columns=matching["renombres"])
    file_name = file.filename or ""
    label = file_name.replace("\\", "/").rsplit("/", 1)[-1]
    label = (label.rsplit(".", 1)[0] if "." in label else label).strip()[: compare_builder.MAX_LABEL]
    sheet_name = sheet if len(sheets) > 1 else None
    # The "Columnas" sheet of the comparison's Excel reads it back.
    df.attrs["sico_columnas"] = {
        "emparejadas": matching["emparejadas"],
        "solo1": matching["solo_1"],
        "solo2": matching["solo_2"],
        "pocas": matching["pocas"],
        "hoja": sheet_name,
        "archivo": file_name,
    }
    try:
        _manager().bind(_session_id(), compare_builder.SECOND_VARIABLE, df)
    except TimeoutError:
        return api_response(message="La sesión no respondió a tiempo. Intenta de nuevo.", success=False, status=504)
    created, computed_notes = _apply_computed_to_second(profile)
    warning = (
        "Parece otro reporte: menos de la mitad de las columnas del primer archivo están en el segundo. "
        "Puedes comparar igual si están la columna y el valor que necesitas."
        if matching["pocas"]
        else None
    )
    data = {
        "rows": int(df.shape[0]),
        "columns": list(df.columns) + [c for c in created if c not in df.columns],
        "computedNotes": computed_notes,
        "computedCreated": created,
        "sheet": sheet_name,
        "usableSheets": len(usable),
        "emparejadas": matching["emparejadas"],
        "solo1": matching["solo_1"],
        "solo2": matching["solo_2"],
        "pocas": matching["pocas"],
        "warning": warning,
        "label": label or "Segundo archivo",
        "fileName": file_name,
    }
    rows_text = f"{int(df.shape[0]):,}".replace(",", ".")
    message = f"Segundo archivo listo ({rows_text} filas)."
    if sheet_name and len(usable) > 1:
        message += f" Se usó la hoja «{sheet_name}», la que más columnas comparte con el principal."
    return api_response(data=data, message=message)


def _compare_columns_problem(variable, selection):
    """The comparison's columns against the main file (see
    _builder_columns_problem): the dimension, the value and the period's
    date column. The second file's columns are checked in the worker."""
    rows = [selection["dimension"]] + ([selection["date_column"]] if selection["date_column"] else [])
    return _builder_columns_problem(variable, rows, None, selection["value"])


def _compare_request(payload):
    """(context, None) or (None, error response) for /compare-cuts and
    /export-comparison."""
    variable = payload.get("variable")
    filters = payload.get("filters")
    if filters is None:
        filters = []
    if not isinstance(variable, str) or not variable.strip():
        return None, api_response(message="Falta la variable del DataFrame.", success=False, status=400)
    if not _valid_filters_list(filters):
        return None, api_response(message="Los filtros no son válidos.", success=False, status=400)
    money_ok, money = _money_list(payload)
    if not money_ok:
        return None, api_response(message=_INVALID_MONEY_MESSAGE, success=False, status=400)
    dates_ok, date_columns = _date_columns(payload, variable)
    if not dates_ok:
        return None, api_response(message="La lista de columnas de fecha no es válida.", success=False, status=400)
    selection, problem = compare_builder.validate_compare(payload.get("compare"))
    if problem:
        return None, api_response(message=problem, success=False, status=400)
    problem = _compare_columns_problem(variable, selection)
    if problem:
        return None, api_response(message=problem, success=False, status=400)
    return {
        "variable": variable,
        "filters": normalize_filters(filters),
        "selection": selection,
        "date_columns": date_columns,
        "money": money,
    }, None


def _json_marker(raw):
    try:
        return json.loads(raw) if raw is not None else None
    except ValueError:
        return None


@notebook_bp.post("/compare-cuts")
def compare_cuts():
    """«Comparar cortes»: the same table shape as /pivot-table (a CellResult
    whose last row is "Total general") plus `notices`, `labels` and
    `resumen` (new / gone / in both, totals). 400 when the dimension, the
    value or a filter's column is not in the second file; 409 when the
    second file is no longer in the session."""
    payload = request.get_json(silent=True) or {}
    ctx, error = _compare_request(payload)
    if error:
        return error
    selection = ctx["selection"]
    with money_columns(ctx["money"]):
        code = compare_builder.build_compare_code(ctx["variable"], ctx["filters"], selection, ctx["date_columns"])
        money = compare_builder.is_money(selection)
    result = _manager().execute(_session_id(), code)
    summary_raw, _rest = _pop_marker(result, compare_builder.SUMMARY_PREFIX)
    problem_raw, _rest = _pop_marker(result, compare_builder.PROBLEM_PREFIX)
    notices = _pop_notices(result)
    if problem_raw is not None and not result.get("error"):
        status, message = compare_builder.problem_message(_json_marker(problem_raw))
        return api_response(message=message, success=False, status=status)
    error = result.get("error") or {}
    if result.get("session_restarted") or error.get("type") == "NameError":
        # The main file is no longer in the session (never a raw Python error).
        return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
    data = _table_response_data(
        result, explanation=None if result.get("error") else compare_builder.explain(selection)
    )
    data.update({
        "notices": notices,
        "valueColumn": selection["value"] or COUNT_COLUMN,
        "totalLabel": MARGIN_LABEL,
        "labels": selection["labels"],
        "dimensionLabel": selection["dim_label"],
        "money": money,
        "resumen": None if result.get("error") else _json_marker(summary_raw),
    })
    return api_response(
        data=data,
        message="Comparación lista." if not result.get("error") else "No se pudo comparar.",
    )


def _compare_info_lines(selection, total_groups, notices):
    """Plain lines of the comparison's "Filtros" sheet."""
    l1, l2 = selection["labels"]
    what = "cantidad de filas" if selection["value"] is None else f"suma de {selection['value']}"
    lines = [f"Comparación: {what} por {selection['dimension']} ({total_groups} valores)."]
    if selection["mode"] == "dates":
        for label, (start, end) in zip((l1, l2), selection["periods"]):
            a, b = datetime.date.fromisoformat(start), datetime.date.fromisoformat(end)
            lines.append(f"«{label}»: {selection['date_column']} del {a:%d/%m/%Y} al {b:%d/%m/%Y}.")
    elif selection["swap"]:
        lines.append(f"«{l1}» es el segundo archivo; «{l2}» es el archivo principal.")
    else:
        lines.append(f"«{l1}» es el archivo principal; «{l2}» es el segundo archivo.")
    lines.append(f"«{compare_builder.DIFF_LABEL}» = «{l2}» menos «{l1}».")
    return lines + list(notices)


@notebook_bp.post("/export-comparison")
def export_comparison():
    """«Comparar cortes» -> "Descargar Excel": sheets "Comparación" (every
    group, numbers with pesos and % formats, "Total general" last),
    "Columnas" (how the second file's columns were matched; file mode) and
    "Filtros"."""
    payload = request.get_json(silent=True) or {}
    ctx, error = _compare_request(payload)
    if error:
        return error
    selection = ctx["selection"]
    with money_columns(ctx["money"]):
        code = compare_builder.build_compare_export_code(
            ctx["variable"], ctx["filters"], selection, ctx["date_columns"]
        )
        money = compare_builder.is_money(selection)
    try:
        result, frames = _manager().run_and_collect(_session_id(), code, compare_builder.EXPORT_OBJECTS)
    except TimeoutError:
        return api_response(message="La sesión no respondió a tiempo. Intenta de nuevo.", success=False, status=504)
    except Exception:  # noqa: BLE001 - a broken worker must not become a 500
        return api_response(
            message="No se pudo preparar el Excel: la sesión de análisis falló. Intenta de nuevo.",
            success=False,
            status=502,
        )
    if result.get("error"):
        if result.get("session_restarted") or result["error"].get("type") == "NameError":
            return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
        if result["error"].get("type") == "TimeoutError":
            return api_response(message="La comparación tardó demasiado. Intenta de nuevo.", success=False, status=504)
        return api_response(
            message=f"No se pudo preparar el Excel: {result['error'].get('message', '')}".strip(),
            success=False,
            status=422,
        )
    if any(name not in frames for name in compare_builder.EXPORT_OBJECTS):
        return api_response(message="La sesión se reinició, vuelve a subir el archivo.", success=False, status=409)
    if frames["_xl_cmp_problema"] is not None:
        status, message = compare_builder.problem_message(frames["_xl_cmp_problema"])
        return api_response(message=message, success=False, status=status)
    frame = frames["_xl_cmp"]
    if frame is None:
        return api_response(message="No se pudo preparar el Excel.", success=False, status=422)
    notices = _pop_notices(result)
    style = _manager().get_style(_session_id(), ctx["variable"])
    info = _compare_info_lines(selection, max(len(frame) - 1, 0), notices)
    info.append(
        "Formato copiado de tu archivo." if (style or {}).get("has_format")
        else "Formato propio (tu archivo no traía encabezado con formato)."
    )
    info.append(f"Generado el {datetime.datetime.now():%d/%m/%Y %H:%M}.")
    content = build_compare_workbook(
        frame,
        labels=selection["labels"],
        money=money,
        columns_report=frames["_xl_cmp_columnas"] if selection["mode"] == "file" else None,
        filters_text=[describe_filter(f) for f in ctx["filters"]],
        info_lines=info,
        style=style,
    )
    return send_file(
        io.BytesIO(content),
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        as_attachment=True,
        download_name=f"comparacion-{datetime.date.today():%Y-%m-%d}.xlsx",
    )
