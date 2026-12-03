"""Builds the native .xlsx the "Descargar Excel" button of Sin código ->
paso 4 downloads: what the user is looking at (after the filters), with the
format copied from the file they uploaded (app.data_access.excel_style).

Runs in the Flask process with DataFrames the worker hands back through the
"get" message (numeric, never the display-formatted strings): pesos are real
numbers with the `"$ "#,##0` number format, so they can be summed in Excel;
percentages are fractions with a percent format.

Sheets, in order (each only when there is something to put in it):
- "Tabla cruzada" (or "Resumen" for rows by month): the manual builder's
  cross table with its totals row/column and a native clustered-bar chart.
- "Resumen": the grouped summary (value, % del total, % acumulado, 80/20)
  plus a totals row.
- "Detalle": every filtered row ordered by the chosen column, with its
  % del total / % acumulado.
- "Datos": the filtered rows as they are (first MAX_DATA_ROWS, with a note).
- "Gráfica": a native, editable Excel chart - bars per group plus the
  % acumulado line on a secondary axis (the Pareto).
- "Filtros": which filters produced this file, and the row counts.

"Mi tablero" (build_board_workbook) instead writes one "Tablero" sheet with
every pinned piece stacked in the canvas's reading order (title, table with
the file's format, native chart beside it), then "Datos" and "Filtros".

openpyxl write-only mode keeps memory flat on large files.
"""
import datetime
import io
import math
import re

import numpy as np
import pandas as pd
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.chart import BarChart, DoughnutChart, LineChart, Reference
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.data_access.excel_style import is_currency_format
from app.notebook.compare_builder import DIFF_LABEL as COMPARE_DIFF_COLUMN
from app.notebook.compare_builder import NO_BASE as COMPARE_NO_BASE
from app.notebook.compare_builder import PCT_LABEL as COMPARE_PERCENT_COLUMN

MAX_DATA_ROWS = 200_000
# Copying the data font/border to every cell costs one styled cell object
# per value - only done up to this many rows (the header style always is).
MAX_STYLED_DATA_ROWS = 20_000
# Groups drawn in the chart (the rest still are in "Resumen").
MAX_CHART_GROUPS = 30
# Series (columns) of the cross table's chart.
MAX_PIVOT_SERIES = 12

MONEY_FORMAT = '"$ "#,##0'
PERCENT_FORMAT = "0.0%"
DATE_FORMAT = "dd/mm/yyyy"
DECIMAL_FORMAT = "#,##0.00"
PERCENT_COLUMNS = ("% del total", "% acumulado", "% de su grupo")

_FALLBACK_HEADER_FILL = "1F4E78"
_FALLBACK_HEADER_FONT = "FFFFFF"
_INVALID_SHEET_CHARS = re.compile(r"[\[\]:*?/\\]")
_THIN = Side(style="thin", color="BFBFBF")


def safe_sheet_name(name, used=None):
    """Excel sheet names: no []:*?/\\, at most 31 characters, not empty,
    unique within the book (case-insensitive)."""
    clean = _INVALID_SHEET_CHARS.sub("_", str(name or "")).strip().strip("'") or "Hoja"
    clean = clean[:31]
    if used is not None:
        base, n = clean, 2
        while clean.lower() in used:
            suffix = f" ({n})"
            clean = base[: 31 - len(suffix)] + suffix
            n += 1
        used.add(clean.lower())
    return clean


def _font(spec, fallback=None):
    spec = spec or {}
    if not spec and fallback is None:
        return None
    base = fallback or {}
    color = spec.get("color") or base.get("color")
    return Font(
        name=spec.get("name") or base.get("name"),
        size=spec.get("size") or base.get("size"),
        bold=spec.get("bold", base.get("bold", False)),
        italic=spec.get("italic", base.get("italic", False)),
        color=color,
    )


def _border(spec):
    if not spec:
        return None
    sides = {}
    for side in ("left", "right", "top", "bottom"):
        if spec.get(side):
            try:
                sides[side] = Side(style=spec[side], color="000000")
            except ValueError:
                sides[side] = Side(style="thin", color="000000")
    return Border(**sides) if sides else None


class _Styles:
    """Resolved openpyxl style objects, shared by every cell."""

    def __init__(self, style):
        style = style or {}
        header = style.get("header") or {}
        self.from_file = bool(style.get("has_format"))
        if self.from_file:
            self.header_font = _font(header.get("font"), {"bold": True})
            fill = header.get("fill")
            self.header_fill = PatternFill("solid", fgColor=fill) if fill else None
            self.header_border = _border(header.get("border"))
            align = header.get("alignment") or {}
            self.header_alignment = Alignment(
                horizontal=align.get("horizontal"), vertical=align.get("vertical") or "center",
                wrap_text=True if align.get("wrap") is None else bool(align.get("wrap")),
            )
            data = style.get("data") or {}
            self.data_font = _font(data.get("font"))
            self.data_border = _border(data.get("border"))
        else:
            self.header_font = Font(bold=True, color=_FALLBACK_HEADER_FONT)
            self.header_fill = PatternFill("solid", fgColor=_FALLBACK_HEADER_FILL)
            self.header_border = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)
            self.header_alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            self.data_font = None
            self.data_border = None
        self.widths = style.get("widths") or {}
        self.number_formats = style.get("number_formats") or {}
        self.total_font = Font(bold=True)
        self.note_font = Font(italic=True, color="595959")
        self.title_font = Font(bold=True, size=13)


# --- "Resaltar" (historia 13-3) ------------------------------------------
# The same cells and colors as the screen (frontend/src/app/shared/
# table-format/table-format.ts) - keep both in sync.
BAR_COLOR = "5B9BD5"
SCALE_MIN_COLOR = "F7FBFF"
SCALE_MAX_COLOR = "6BAED6"
TRAFFIC_COLORS = {
    "red": ("FFC7CE", "9C0006"),
    "yellow": ("FFEB9C", "9C5700"),
    "green": ("C6EFCE", "006100"),
}
_NOT_HIGHLIGHTED = PERCENT_COLUMNS + ("80/20",)
_OTHERS_LABEL = re.compile(r"^Otros \(\d+\)$")
_BEFORE_LABEL = re.compile(r"^Antes de ")


def _folded(label):
    """"Otros (k)" and "Antes de ..." gather many groups: never highlighted
    and never part of the min/max (they would flatten the scale)."""
    text = str(label)
    return bool(_OTHERS_LABEL.match(text) or _BEFORE_LABEL.match(text))


def format_limit(value, money):
    """"10.000.000" / "1.234,5"; in pesos "$ 10.000.000" (like the tables)."""
    value = float(value)
    # Half-up, like the screen's Math.round (round() is half-even: 0.125
    # would read "0,12" here and "0,13" on screen).
    # (From 1e15 on there are no decimals to round and x100 would lose precision.)
    rounded = abs(value) if abs(value) >= 1e15 else math.floor(abs(value) * 100 + 0.5) / 100
    if rounded.is_integer():
        text = f"{int(rounded):,}".replace(",", ".")
    else:
        integer, decimals = f"{rounded:,.2f}".split(".")
        text = integer.replace(",", ".") + "," + decimals.rstrip("0")
    text = ("-" if value < 0 and rounded else "") + text
    return f"$ {text}" if money else text


def traffic_legend(fmt, money):
    """The line under a traffic light (the color never goes alone)."""
    high = format_limit(fmt["high"], money)
    low = format_limit(fmt["low"], money)
    if fmt.get("highIsRed", True):
        return f"Rojo desde {high} · verde por debajo de {low} · amarillo entre ambos"
    return f"Verde desde {high} · rojo por debajo de {low} · amarillo entre ambos"


def _legend_row(ws, fmt, money, styles):
    """The traffic light's limits right under the table (the color never
    goes alone, even when only this sheet is opened or forwarded)."""
    if not fmt or fmt.get("kind") != "traffic":
        return
    cell = _text_cell(ws, f"Semáforo: {traffic_legend(fmt, money)}")
    cell.font = styles.note_font
    ws.append([cell])


def _ranges(column, rows):
    """["B2:B5", "B7"] - the contiguous runs of `rows` in one column."""
    letter = get_column_letter(column)
    runs = []
    for row in sorted(rows):
        if runs and row == runs[-1][1] + 1:
            runs[-1][1] = row
        else:
            runs.append([row, row])
    return [f"{letter}{a}" if a == b else f"{letter}{a}:{letter}{b}" for a, b in runs]


def _highlight_cells(frame, total_label):
    """{column position (0-based): [body row positions]} of the cells the
    screen highlights: numeric values only - never the row label, the
    percentages / 80/20, "Otros (k)" / "Antes de ..." rows and columns, nor
    the "Total general" column (unless it is the only value: rows by month)."""
    names = [str(c) for c in frame.columns]
    value_columns = [i for i, n in enumerate(names) if i > 0 and n not in _NOT_HIGHLIGHTED and not _folded(n)]
    if [names[i] for i in value_columns] != [total_label]:
        value_columns = [i for i in value_columns if names[i] != total_label]
    labels = [frame.iloc[r, 0] for r in range(len(frame))] if names else []
    cells = {}
    for column in value_columns:
        rows = []
        for r, label in enumerate(labels):
            if _folded(label):
                continue
            value = _plain(frame.iloc[r, column])
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                rows.append(r)
        if rows:
            cells[column] = rows
    return cells


def _conditional_format(ws, fmt, header_row, frame, total_label, whole_body):
    """Native conditional formatting over the table body written right
    under `header_row` (`frame` = the body only, no totals row). One rule
    for the whole body of a cross table with "Columnas por" (like selecting
    the range in Excel); one per column otherwise (different measures).
    Returns how many ranges got rules."""
    if not fmt or frame is None or not len(frame):
        return 0
    cells = _highlight_cells(frame, total_label)
    if not cells:
        return 0

    def positive(items):
        return any(_plain(frame.iloc[r, c]) > 0 for c, rows in items for r in rows)

    # A bar runs from 0 to the maximum: a range without a positive value
    # has no bar at all on screen, so it gets no rule (Excel would draw one
    # whose end is below its start).
    bars = fmt.get("kind") == "bars"
    if bars and whole_body and not positive(cells.items()):
        return 0
    groups = []
    for column, rows in cells.items():
        if bars and not whole_body and not positive([(column, rows)]):
            continue
        ranges = _ranges(column + 1, [header_row + 1 + r for r in rows])
        if whole_body and groups:
            groups[0].extend(ranges)
        else:
            groups.append(list(ranges))
    if not groups:
        return 0
    for ranges in groups:
        sqref = " ".join(ranges)
        for rule in _format_rules(fmt):
            ws.conditional_formatting.add(sqref, rule)
    return len(groups)


def _fill(color):
    return PatternFill(start_color=color, end_color=color, fill_type="solid")


def _format_rules(fmt):
    kind = fmt.get("kind")
    if kind == "bars":
        # From 0 to the maximum: a value <= 0 gets no bar (minLength 0, like
        # the screen: the bar is value / max of the cell's width).
        return [DataBarRule(start_type="num", start_value=0, end_type="max", color=BAR_COLOR, minLength=0, maxLength=100)]
    if kind == "scale":
        return [ColorScaleRule(start_type="min", start_color=SCALE_MIN_COLOR, end_type="max", end_color=SCALE_MAX_COLOR)]
    if kind != "traffic":
        return []
    low, high = fmt["low"], fmt["high"]
    high_color, low_color = ("red", "green") if fmt.get("highIsRed", True) else ("green", "red")

    def rule(color, operator, formula, stop):
        fill, text = TRAFFIC_COLORS[color]
        return CellIsRule(operator=operator, formula=formula, fill=_fill(fill), font=Font(color=text), stopIfTrue=stop)

    return [
        rule(high_color, "greaterThanOrEqual", [repr(float(high))], True),
        rule(low_color, "lessThan", [repr(float(low))], True),
        rule("yellow", "between", [repr(float(low)), repr(float(high))], False),
    ]


def _plain(value):
    """A DataFrame cell -> something openpyxl writes (None for blanks)."""
    if value is None:
        return None
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        value = float(value)
        return None if math.isnan(value) or math.isinf(value) else value
    if isinstance(value, pd.Timestamp):
        if pd.isna(value):
            return None
        return value.tz_localize(None).to_pydatetime() if value.tzinfo else value.to_pydatetime()
    if value is pd.NaT:
        return None
    if isinstance(value, (datetime.datetime, datetime.date, int)):
        return value
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    text = ILLEGAL_CHARACTERS_RE.sub("", str(value))
    return text


def _text_cell(ws, text):
    """A string cell that is never read as a formula ("=SUMA(...)" typed in
    the source data stays text)."""
    cell = WriteOnlyCell(ws, value=text)
    if isinstance(text, str) and text.startswith("="):
        cell.data_type = "s"
    return cell


def _column_formats(df, styles, money_columns, computed=True, explicit_money=False):
    """number_format per column position (None = General). `computed`: the
    frame's '% ...' columns are the export's own percentages (not a user
    column that happens to share the name). `explicit_money`: the user's
    "Es dinero" list rules, so a "$" format from the source file is not
    copied onto a column they unmarked."""
    formats = []
    for name in df.columns:
        series = df[name] if not isinstance(df[name], pd.DataFrame) else df[name].iloc[:, 0]
        key = str(name)
        source_format = styles.number_formats.get(key)
        if explicit_money and is_currency_format(source_format):
            source_format = None
        if key in money_columns:
            formats.append(MONEY_FORMAT)
        elif computed and key in PERCENT_COLUMNS:
            formats.append(PERCENT_FORMAT)
        elif source_format:
            formats.append(source_format)
        elif pd.api.types.is_datetime64_any_dtype(series):
            formats.append(DATE_FORMAT)
        elif pd.api.types.is_float_dtype(series):
            values = series.dropna()
            integral = len(values) == 0 or bool(((values % 1) == 0).all())
            formats.append("#,##0" if integral else DECIMAL_FORMAT)
        else:
            formats.append(None)
    return formats


def _estimate_width(df, position, name):
    sample = df.iloc[:200, position]
    longest = max([len(str(name))] + [len(str(v)) for v in sample if v is not None and not (isinstance(v, float) and math.isnan(v))])
    return float(min(max(longest + 2, 8), 60))


def _set_widths(ws, df, styles):
    for position, name in enumerate(df.columns):
        width = styles.widths.get(str(name)) or _estimate_width(df, position, name)
        ws.column_dimensions[get_column_letter(position + 1)].width = width


def _header_row(ws, names, styles):
    row = []
    for name in names:
        cell = _text_cell(ws, _plain(name))
        cell.font = styles.header_font
        if styles.header_fill is not None:
            cell.fill = styles.header_fill
        if styles.header_border is not None:
            cell.border = styles.header_border
        cell.alignment = styles.header_alignment
        row.append(cell)
    return row


def _write_frame(ws, df, styles, money_columns, note=None, computed=True, explicit_money=False):
    """Header + rows. In a frame the export computed (`computed`), percent
    columns arrive as 0-100 and are written as fractions; the user's own
    rows ("Datos") are never rescaled. Returns the header's row number."""
    # Write-only sheets take widths and panes only before the first row.
    header_row = 2 if note else 1
    _set_widths(ws, df, styles)
    ws.freeze_panes = f"A{header_row + 1}"
    if note:
        cell = WriteOnlyCell(ws, value=note)
        cell.font = styles.note_font
        ws.append([cell])
    ws.append(_header_row(ws, list(df.columns), styles))
    formats = _column_formats(df, styles, money_columns, computed, explicit_money)
    percent_positions = {i for i, n in enumerate(df.columns) if str(n) in PERCENT_COLUMNS} if computed else set()
    styled_rows = len(df) <= MAX_STYLED_DATA_ROWS and (styles.data_font is not None or styles.data_border is not None)
    for values in df.itertuples(index=False, name=None):
        row = []
        for i, raw in enumerate(values):
            value = _plain(raw)
            if i in percent_positions and isinstance(value, (int, float)) and not isinstance(value, bool):
                value = value / 100
            fmt = formats[i]
            if isinstance(value, str) and fmt in (MONEY_FORMAT, PERCENT_FORMAT):
                fmt = None  # text in a numeric column stays text
            if fmt is None and not styled_rows and not (isinstance(value, str) and value.startswith("=")):
                row.append(value)
                continue
            cell = _text_cell(ws, value) if isinstance(value, str) else WriteOnlyCell(ws, value=value)
            if fmt and value is not None:
                cell.number_format = fmt
            if styled_rows:
                if styles.data_font is not None:
                    cell.font = styles.data_font
                if styles.data_border is not None:
                    cell.border = styles.data_border
            row.append(cell)
        ws.append(row)
    return header_row


def _totals_row(ws, resumen, value_column, overall, agg, styles, money_columns):
    row = []
    for name in resumen.columns:
        key = str(name)
        if key == value_column:
            cell = WriteOnlyCell(ws, value=_plain(overall))
            cell.number_format = MONEY_FORMAT if key in money_columns else ("#,##0" if agg == "count" else DECIMAL_FORMAT)
        elif key == "% del total":
            cell = WriteOnlyCell(ws, value=1.0)
            cell.number_format = PERCENT_FORMAT
        elif not row:
            cell = WriteOnlyCell(ws, value="Promedio de los grupos" if agg == "mean" else "Total")
        else:
            cell = WriteOnlyCell(ws, value=None)
        cell.font = styles.total_font
        cell.border = Border(top=Side(style="thin", color="000000"))
        row.append(cell)
    ws.append(row)


def _out_of_ranking_rows(ws, fuera, value_column, styles, money):
    """Groups left out of the ranking (net <= 0, "(vacío)") - same rule as
    the on-screen summary - listed under the totals row, so nothing is
    hidden but the totals stay the sum of the ranked groups."""
    ws.append([])
    title = WriteOnlyCell(ws, value="Fuera del ranking")
    title.font = styles.total_font
    ws.append([title])
    for label, value, reason in fuera.itertuples(index=False, name=None):
        v = WriteOnlyCell(ws, value=_plain(value))
        v.number_format = MONEY_FORMAT if money else DECIMAL_FORMAT
        label = _plain(label)
        ws.append([_text_cell(ws, label) if isinstance(label, str) else label, v, _plain(reason)])


def cuadre_total_label(cuadre):
    """"Total del archivo" - "(con los filtros)" when filters narrowed it."""
    return "Total del archivo (con los filtros)" if cuadre.get("filtrado") else "Total del archivo"


def cuadre_table_rows(cuadre):
    """[(Concepto, Filas, Valor)] of a cuadre (table_builder._cu_armar): the
    total first, then every part with rows - the values already adjusted in
    the worker, never summed here. Valor is None for an average."""
    rows = [(cuadre_total_label(cuadre), cuadre.get("filas"), cuadre.get("total"))]
    for part in cuadre.get("partes") or []:
        if part.get("filas"):
            rows.append((part.get("etiqueta"), part.get("filas"), part.get("valor")))
    return rows


def _cuadre_rows(ws, cuadre, styles, money):
    """The "Cuadre" block under a table: Concepto, Filas, Valor - the same
    line the screen shows below the table, plus the note on rows whose value
    is not a number. Returns how many rows were written (0 without a
    cuadre)."""
    if not isinstance(cuadre, dict) or not cuadre.get("partes"):
        return 0
    # The worker's own flag wins: its values were rounded for it (pesos
    # without decimals, other numbers with 2).
    if "dinero" in cuadre:
        money = bool(cuadre.get("dinero"))
    number_format = MONEY_FORMAT if money else ("#,##0" if cuadre.get("decimales") == 0 else DECIMAL_FORMAT)
    ws.append([])
    title = WriteOnlyCell(ws, value="Cuadre")
    title.font = styles.total_font
    ws.append([title])
    ws.append(_header_row(ws, ["Concepto", "Filas", "Valor"], styles))
    written = 3
    for position, (label, rows, value) in enumerate(cuadre_table_rows(cuadre)):
        concept = _text_cell(ws, _plain(label))
        count = WriteOnlyCell(ws, value=_plain(rows))
        count.number_format = "#,##0"
        amount = WriteOnlyCell(ws, value=_plain(value))
        if amount.value is not None:
            amount.number_format = number_format
        if position == 0:
            for cell in (concept, count, amount):
                cell.font = styles.total_font
        ws.append([concept, count, amount])
        written += 1
    missing = cuadre.get("sinNumero") or 0
    if missing and cuadre.get("agg") == "sum":
        what = "fila" if missing == 1 else "filas"
        note = _text_cell(ws, f"{missing} {what} sin número en {cuadre.get('metrica')} (cuentan {'$ 0' if money else '0'}).")
        note.font = styles.note_font
        ws.append([note])
        written += 1
    return written


def _chart_sheet(wb, resumen, label_column, value_column, money, styles, used):
    ws = wb.create_sheet(safe_sheet_name("Gráfica", used))
    top = resumen.head(MAX_CHART_GROUPS)
    ws.column_dimensions["A"].width = 32
    ws.column_dimensions["B"].width = 18
    ws.column_dimensions["C"].width = 14
    # "Mostrar %" off: bars only, no cumulative line.
    with_cum = "% acumulado" in top.columns
    names = [label_column, value_column] + (["% acumulado"] if with_cum else [])
    ws.append(_header_row(ws, names, styles))
    cums = top["% acumulado"] if with_cum else [None] * len(top)
    for label, value, cum in zip(top[label_column], top[value_column], cums):
        v = WriteOnlyCell(ws, value=_plain(value))
        v.number_format = MONEY_FORMAT if money else DECIMAL_FORMAT
        row = [_text_cell(ws, _plain(label)) if isinstance(_plain(label), str) else _plain(label), v]
        if with_cum:
            c = WriteOnlyCell(ws, value=None if _plain(cum) is None else _plain(cum) / 100)
            c.number_format = PERCENT_FORMAT
            row.append(c)
        ws.append(row)
    n = len(top)
    if n == 0:
        return
    bars = BarChart()
    bars.type = "col"
    bars.title = f"{value_column} por {label_column} (Pareto)"
    bars.y_axis.title = value_column
    bars.y_axis.numFmt = MONEY_FORMAT if money else "#,##0"
    bars.y_axis.majorGridlines = None
    data = Reference(ws, min_col=2, min_row=1, max_row=n + 1)
    categories = Reference(ws, min_col=1, min_row=2, max_row=n + 1)
    bars.add_data(data, titles_from_data=True)
    bars.set_categories(categories)
    if not with_cum:
        for axis in (bars.x_axis, bars.y_axis):
            axis.delete = False
        bars.height = 11
        bars.width = 24
        ws.add_chart(bars, "E2")
        return

    line = LineChart()
    line.add_data(Reference(ws, min_col=3, min_row=1, max_row=n + 1), titles_from_data=True)
    line.y_axis.axId = 200
    line.y_axis.title = "% acumulado"
    line.y_axis.numFmt = "0%"
    line.y_axis.scaling.min = 0
    line.y_axis.scaling.max = 1
    line.y_axis.crosses = "max"
    # openpyxl 3.1 writes axes as deleted unless told otherwise (they vanish in Excel).
    for axis in (bars.x_axis, bars.y_axis, line.y_axis):
        axis.delete = False
    bars += line
    bars.height = 11
    bars.width = 24
    ws.add_chart(bars, "E2")


def _pivot_sheet(wb, pivot, meta, styles, used):
    """The manual builder's cross table, as it was on screen: rows, one
    column per "Columnas por" value (or only the total when there is none),
    the "Total general" column, the optional '% del total' / '% acumulado',
    and a bold "Total general" row last. Values are numbers - pesos with the
    money format - and a native chart sits beside the table: clustered bars,
    one series per column (at most MAX_PIVOT_SERIES), or a line over the
    months when the rows are dates and there are no columns."""
    total_label = meta.get("total_label", "Total general")
    columns_by = meta.get("columns_by")
    ws = wb.create_sheet(safe_sheet_name("Tabla cruzada" if columns_by else "Resumen", used))
    label_column = pivot.columns[0]
    # The totals row is always the last one (a real value that reads
    # "Total general" was already renamed by the builder).
    has_total = len(pivot) > 0 and str(pivot[label_column].iloc[-1]) == total_label
    body = pivot.iloc[:-1] if has_total else pivot
    totals = pivot.iloc[-1:] if has_total else pivot.iloc[0:0]
    value_names = [str(c) for c in pivot.columns[1:] if str(c) not in PERCENT_COLUMNS]
    several = [str(v) for v in meta.get("values") or [] if str(v) in value_names]
    if meta.get("money_columns") is not None:
        # Several values: each column in pesos only when it is money.
        money = {str(c) for c in meta["money_columns"]} & set(value_names)
    else:
        money = set(value_names) if meta.get("money") else set()
    header_row = _write_frame(ws, body, styles, money)
    _conditional_format(ws, meta.get("format"), header_row, body, total_label, bool(columns_by))
    if len(totals):
        row = []
        for name, raw in zip(pivot.columns, totals.iloc[0]):
            key = str(name)
            value = _plain(raw)
            if key in PERCENT_COLUMNS:
                value = None if key == "% acumulado" or value is None else value / 100
            cell = WriteOnlyCell(ws, value=value)
            if key in PERCENT_COLUMNS and value is not None:
                cell.number_format = PERCENT_FORMAT
            elif key in money and value is not None:
                cell.number_format = MONEY_FORMAT
            elif isinstance(value, float):
                cell.number_format = "#,##0" if float(value).is_integer() else DECIMAL_FORMAT
            cell.font = styles.total_font
            cell.border = Border(top=Side(style="thin", color="000000"))
            row.append(cell)
        ws.append(row)
    _legend_row(ws, meta.get("format"), bool(meta.get("money")), styles)
    _cuadre_rows(ws, meta.get("cuadre"), styles, bool(meta.get("money")))

    n = len(body)
    if several:
        series = several
    elif columns_by:
        series = [c for c in value_names if c != total_label]
    else:
        series = [total_label]
    if len(series) > MAX_PIVOT_SERIES:
        # Keep "Otros (k)" (the screen draws it) within the cap.
        others = [c for c in series if c.startswith("Otros (")]
        series = [c for c in series if c not in others][: MAX_PIVOT_SERIES - len(others[:1])] + others[:1]
    if n == 0 or not series:
        return
    positions = [list(map(str, pivot.columns)).index(c) + 1 for c in series]
    chart = BarChart() if columns_by or several else LineChart()
    if several:
        chart.type = "col"
        chart.grouping = "clustered"
        chart.title = f"{', '.join(several)} por {label_column}"
    elif columns_by:
        chart.type = "col"
        chart.grouping = "clustered"
        chart.title = f"{meta.get('value_column')} por {label_column} y {columns_by}"
    else:
        chart.title = f"{meta.get('value_column')} por {label_column}"
    chart.y_axis.title = None if several else meta.get("value_column")
    chart.y_axis.numFmt = MONEY_FORMAT if (meta.get("money") or (several and set(several) <= money)) else "#,##0"
    for col in positions:
        chart.add_data(Reference(ws, min_col=col, min_row=1, max_row=n + 1), titles_from_data=True)
    chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=n + 1))
    for axis in (chart.x_axis, chart.y_axis):
        axis.delete = False
    chart.height = 11
    chart.width = 26
    ws.add_chart(chart, f"{get_column_letter(len(pivot.columns) + 2)}2")


def build_export_workbook(
    datos,
    *,
    resumen=None,
    resumen_meta=None,
    pivot=None,
    pivot_meta=None,
    detalle=None,
    filters_text=(),
    info_lines=(),
    style=None,
    money_columns=(),
    datos_total_rows=None,
    explicit_money=False,
):
    """Returns the .xlsx bytes.

    datos: filtered rows (already capped at MAX_DATA_ROWS by the caller);
      `datos_total_rows` is how many there were before the cap.
    resumen: grouped DataFrame [label, value, '% del total', '% acumulado',
      '80/20'] with percentages 0-100; resumen_meta = {"label_column",
      "value_column", "agg", "overall", "fuera"?} - `fuera` is a DataFrame
      [label, value, motivo] of the groups out of the ranking.
    pivot: the manual builder's numeric cross table [row label, column
      values..., "Total general", '% del total'?, '% acumulado'?], its
      "Total general" row last; pivot_meta = {"columns_by", "value_column",
      "agg", "money", "total_label"}.
    detalle: ordered rows with '% del total' / '% acumulado' (0-100).
    filters_text / info_lines: plain lines for the "Filtros" sheet.
    style: excel_style dict of the uploaded file (or None -> fallback).
    money_columns: column names written with the pesos number format.
    explicit_money: money_columns is the user's own list (a "$" format of
      the source file is then not copied onto other columns).
    """
    styles = _Styles(style)
    money = {str(c) for c in (money_columns or ())}
    wb = Workbook(write_only=True)
    used = set()

    if pivot is not None and pivot_meta:
        _pivot_sheet(wb, pivot, pivot_meta, styles, used)

    if resumen is not None and resumen_meta:
        value_column = resumen_meta["value_column"]
        agg = resumen_meta.get("agg", "sum")
        resumen_money = money if agg != "count" else money - {value_column}
        ws = wb.create_sheet(safe_sheet_name("Resumen", used))
        header_row = _write_frame(ws, resumen, styles, resumen_money, explicit_money=explicit_money)
        _conditional_format(ws, resumen_meta.get("format"), header_row, resumen, "Total general", False)
        _totals_row(ws, resumen, value_column, resumen_meta.get("overall"), agg, styles, resumen_money)
        fuera = resumen_meta.get("fuera")
        if fuera is not None and len(fuera):
            _out_of_ranking_rows(ws, fuera, value_column, styles, value_column in resumen_money)
        _legend_row(ws, resumen_meta.get("format"), value_column in resumen_money, styles)
        _cuadre_rows(ws, resumen_meta.get("cuadre"), styles, value_column in resumen_money)

    if detalle is not None:
        ws = wb.create_sheet(safe_sheet_name("Detalle", used))
        note = None
        if datos_total_rows is not None and datos_total_rows > len(detalle):
            note = f"Se muestran las primeras {len(detalle):,} de {datos_total_rows:,} filas.".replace(",", ".")
        _write_frame(ws, detalle, styles, money, note=note, explicit_money=explicit_money)

    ws = wb.create_sheet(safe_sheet_name("Datos", used))
    note = None
    if datos_total_rows is not None and datos_total_rows > len(datos):
        note = (
            f"Se muestran las primeras {len(datos):,} de {datos_total_rows:,} filas filtradas "
            "(límite de esta descarga)."
        ).replace(",", ".")
    _write_frame(ws, datos, styles, money, note=note, computed=False, explicit_money=explicit_money)

    if resumen is not None and resumen_meta and len(resumen):
        value_column = resumen_meta["value_column"]
        agg = resumen_meta.get("agg", "sum")
        _chart_sheet(
            wb, resumen, resumen_meta["label_column"], value_column,
            value_column in money and agg != "count", styles, used,
        )

    ws = wb.create_sheet(safe_sheet_name("Filtros", used))
    ws.column_dimensions["A"].width = 90
    title = WriteOnlyCell(ws, value="Filtros aplicados")
    title.font = styles.title_font
    ws.append([title])
    if filters_text:
        for line in filters_text:
            ws.append([_text_cell(ws, _plain(line))])
    else:
        ws.append(["Sin filtros: se usaron todas las filas."])
    ws.append([])
    for line in info_lines:
        ws.append([_text_cell(ws, _plain(line))])

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


# --- Mi tablero -------------------------------------------------------------

# Rows a native chart covers on the "Tablero" sheet (the next block starts
# below it, never under it).
BOARD_CHART_ROWS = 16
BOARD_KPI_FONT = 20


class _RowCounter:
    """Write-only sheets can't be read back: keep the current row number to
    anchor charts and references."""

    def __init__(self, ws):
        self.ws = ws
        self.row = 0

    def append(self, cells):
        self.ws.append(cells)
        self.row += 1
        return self.row


# Charts drawn by the server on screen (no native Excel equivalent): the
# sheet carries their table and says so.
SVG_ONLY_CHARTS = ("histograma", "heatmap", "dispersion")
SVG_ONLY_NOTE = "Esta gráfica se ve en el tablero; aquí va su tabla."


def _value_format(money, agg, values):
    """One number format for a whole column (or a figure): pesos, else
    decimals for an average or when any value has decimals, else integers -
    never "2" and "2,50" mixed in one column."""
    if money:
        return MONEY_FORMAT
    if agg == "mean":
        return DECIMAL_FORMAT
    for value in values:
        if isinstance(value, float) and not math.isnan(value) and not float(value).is_integer():
            return DECIMAL_FORMAT
    return "#,##0"


def _block_percent_columns(block):
    """The block's percentage columns (0-100): the tables' own, plus a
    comparison's "% variación"."""
    return set(PERCENT_COLUMNS) | {str(c) for c in block.get("percent_columns") or ()}


def _column_number_formats(frame, block):
    formats = {}
    percents = _block_percent_columns(block)
    for index, name in enumerate(frame.columns):
        if index == 0 or str(name) in percents:
            continue
        values = [_plain(v) for v in frame.iloc[:, index]]
        money = block.get("money")
        if block.get("money_columns") is not None:
            money = str(name) in {str(c) for c in block["money_columns"]}
        formats[index] = _value_format(money, block.get("agg"), values)
    return formats


def _board_table(out, frame, block, styles):
    """Header + rows of one piece's table (percentages as fractions, values
    with their number format, the cross table's "Total general" row bold).
    Returns (header_row, body_rows) for the chart references."""
    ws = out.ws
    header = out.append(_header_row(ws, [str(c) for c in frame.columns], styles))
    total_label = block.get("total_label", "Total general")
    has_total = bool(block.get("pivot")) and len(frame) > 0 and str(frame.iloc[-1, 0]) == total_label
    body_rows = len(frame) - (1 if has_total else 0)
    formats = _column_number_formats(frame, block)
    percents = _block_percent_columns(block)
    # Text for a blank cell of a column (e.g. «—» in a comparison's % with no base).
    blank_text = {str(k): str(v) for k, v in (block.get("blank_text") or {}).items()}
    for position, values in enumerate(frame.itertuples(index=False, name=None)):
        is_total = has_total and position == len(frame) - 1
        row = []
        for index, (name, raw) in enumerate(zip(frame.columns, values)):
            key = str(name)
            value = _plain(raw)
            numeric = isinstance(value, (int, float)) and not isinstance(value, bool)
            if key in percents and numeric:
                value = None if (is_total and key == "% acumulado") else value / 100
            if value is None and key in blank_text:
                value = blank_text[key]
            if isinstance(value, str):
                cell = _text_cell(ws, value)
            else:
                cell = WriteOnlyCell(ws, value=value)
                if value is not None and key in percents:
                    cell.number_format = PERCENT_FORMAT
                elif value is not None and numeric and index in formats:
                    cell.number_format = formats[index]
            if is_total:
                cell.font = styles.total_font
                cell.border = Border(top=Side(style="thin", color="000000"))
            else:
                if styles.data_font is not None:
                    cell.font = styles.data_font
                if styles.data_border is not None:
                    cell.border = styles.data_border
            row.append(cell)
        out.append(row)
    return header, body_rows


def _board_cuadre(out, block, styles):
    """The piece's "Cuadre" block under its table (see _cuadre_rows), keeping
    the row counter in step."""
    cuadre = block.get("cuadre")
    if not isinstance(cuadre, dict):
        return
    out.row += _cuadre_rows(out.ws, cuadre, styles, bool(block.get("money")))


def _board_chart(ws, frame, block, header_row, body_rows):
    """A native chart for one piece, drawn from its table on the same sheet:
    clustered/stacked bars for a cross table, a line over the months, a
    doughnut for "dona", horizontal bars for "ranking", and bars (+ the
    % acumulado line) for the Pareto. None when there is nothing to draw."""
    if body_rows <= 0 or block.get("chart") in SVG_ONLY_CHARTS:
        return None
    names = [str(c) for c in frame.columns]
    total_label = block.get("total_label", "Total general")
    value_names = [n for n in names[1:] if n not in PERCENT_COLUMNS and n != "80/20"]
    chart_kind = block.get("chart")
    last = header_row + body_rows
    several = [n for n in (str(v) for v in block.get("values") or []) if n in value_names]
    if several:
        # Several values side by side: grouped bars, one series per value.
        series = several
        chart = BarChart()
        chart.type = "col"
        chart.grouping = "stacked" if chart_kind == "apiladas" else "clustered"
        if chart_kind == "apiladas":
            chart.overlap = 100
    elif block.get("pivot") and block.get("columns_by"):
        series = [n for n in value_names if n != total_label]
        if len(series) > MAX_PIVOT_SERIES:
            others = [c for c in series if c.startswith("Otros (")]
            series = [c for c in series if c not in others][: MAX_PIVOT_SERIES - len(others[:1])] + others[:1]
        chart = BarChart()
        chart.type = "col"
        if chart_kind == "apiladas":
            chart.grouping = "stacked"
            chart.overlap = 100
        else:
            chart.grouping = "clustered"
    else:
        value_name = total_label if block.get("pivot") else block.get("value_column")
        if value_name not in names:
            return None
        series = [value_name]
        if block.get("pivot") and chart_kind in (None, "tendencia"):
            chart = LineChart()
        elif chart_kind == "dona" and all(
            isinstance(_plain(v), (int, float)) and _plain(v) > 0 for v in frame[frame.columns[names.index(value_name)]].iloc[:body_rows]
        ):
            # A doughnut can't show a value <= 0: bars instead.
            chart = DoughnutChart()
        else:
            chart = BarChart()
            chart.type = "bar" if chart_kind == "ranking" else "col"
    if not series:
        return None
    for name in series:
        col = names.index(name) + 1
        chart.add_data(Reference(ws, min_col=col, min_row=header_row, max_row=last), titles_from_data=True)
    chart.set_categories(Reference(ws, min_col=1, min_row=header_row + 1, max_row=last))
    chart.title = block.get("title")
    if not isinstance(chart, DoughnutChart):
        chart.y_axis.numFmt = MONEY_FORMAT if block.get("money") else "#,##0"
        # Several values: no single value names the axis (the legend does).
        chart.y_axis.title = None if several else block.get("value_column")
        for axis in (chart.x_axis, chart.y_axis):
            axis.delete = False
        if chart_kind == "pareto" and "% acumulado" in names:
            line = LineChart()
            col = names.index("% acumulado") + 1
            line.add_data(Reference(ws, min_col=col, min_row=header_row, max_row=last), titles_from_data=True)
            line.y_axis.axId = 200
            line.y_axis.title = "% acumulado"
            line.y_axis.numFmt = "0%"
            line.y_axis.scaling.min = 0
            line.y_axis.scaling.max = 1
            line.y_axis.crosses = "max"
            line.y_axis.delete = False
            chart += line
    chart.height = 7.5
    chart.width = 16
    return chart


# Comentario guiado de una pieza (13-7), en este orden.
BOARD_COMMENT_LABELS = (("what", "Qué pasó"), ("why", "Por qué"), ("next", "Qué se hará"))


def _board_comment(out, ws, comment):
    """The lines «Qué pasó: …», «Por qué: …», «Qué se hará: …» under a
    block, only those with text, always as text (never a formula)."""
    if not isinstance(comment, dict):
        return
    for key, label in BOARD_COMMENT_LABELS:
        text = comment.get(key)
        if isinstance(text, str) and text.strip():
            cell = _text_cell(ws, _plain(f"{label}: {text}"))
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            out.append([cell])


def build_board_workbook(
    datos,
    blocks,
    *,
    filters_text=(),
    info_lines=(),
    style=None,
    money_columns=(),
    datos_total_rows=None,
    explicit_money=False,
):
    """Returns the .xlsx bytes of "Mi tablero".

    blocks: one dict per piece, in the canvas's reading order -
      {"kind": "note", "title", "text"}, or for an analysis piece
      {"kind": "chart"|"table"|"kpi", "title", "frame" (numeric DataFrame,
      percentages 0-100; None for a kpi), "value" (kpi), "chart", "agg",
      "value_column", "money", "pivot", "columns_by", "total_label"}; any
      analysis block may carry "comment" ({"what", "why", "next"}), written
      as text lines under it.
    Sheets: "Tablero" (title, active filters, then every block stacked:
    title, table and a native chart beside it), "Datos", "Filtros".
    """
    styles = _Styles(style)
    money = {str(c) for c in (money_columns or ())}
    wb = Workbook(write_only=True)
    used = set()

    ws = wb.create_sheet(safe_sheet_name("Tablero", used))
    ws.column_dimensions["A"].width = 34
    for col in range(2, 16):
        ws.column_dimensions[get_column_letter(col)].width = 16
    out = _RowCounter(ws)
    title = WriteOnlyCell(ws, value="Mi tablero")
    title.font = Font(bold=True, size=16)
    out.append([title])
    if filters_text:
        filters_line = "Filtros: " + "; ".join(str(f) for f in filters_text)
    else:
        filters_line = "Sin filtros: se usaron todas las filas."
    note = _text_cell(ws, _plain(filters_line))
    note.font = styles.note_font
    out.append([note])
    out.append([])

    for block in blocks:
        heading = _text_cell(ws, _plain(block.get("title")) or "")
        heading.font = styles.title_font
        out.append([heading])
        start = out.row
        if block["kind"] == "note":
            for line in (block.get("text") or "").splitlines() or [""]:
                cell = _text_cell(ws, _plain(line))
                cell.alignment = Alignment(wrap_text=True, vertical="top")
                out.append([cell])
        elif block["kind"] == "kpi":
            value = _plain(block.get("value"))
            if value is None:
                out.append([_text_cell(ws, "Sin datos con estos filtros")])
            else:
                cell = WriteOnlyCell(ws, value=value)
                cell.number_format = _value_format(block.get("money"), block.get("agg"), [value])
                cell.font = Font(bold=True, size=BOARD_KPI_FONT)
                out.append([cell])
        else:
            frame = block.get("frame")
            if frame is None or not len(frame):
                # A piece that can't be calculated says why (e.g. «Comparar
                # cortes» without its second file).
                out.append([_text_cell(ws, _plain(block.get("message")) or "Sin datos con estos filtros")])
            else:
                if block["kind"] == "chart" and block.get("chart") in SVG_ONLY_CHARTS:
                    note_cell = _text_cell(ws, SVG_ONLY_NOTE)
                    note_cell.font = styles.note_font
                    out.append([note_cell])
                header_row, body_rows = _board_table(out, frame, block, styles)
                fmt = block.get("format") if block["kind"] == "table" else None
                if fmt:
                    _conditional_format(
                        ws, fmt, header_row, frame.iloc[:body_rows], block.get("total_label", "Total general"),
                        bool(block.get("pivot") and block.get("columns_by")),
                    )
                    if fmt.get("kind") == "traffic":
                        legend = _text_cell(ws, traffic_legend(fmt, bool(block.get("money"))))
                        legend.font = styles.note_font
                        out.append([legend])
                _board_cuadre(out, block, styles)
                if block["kind"] == "chart":
                    chart = _board_chart(ws, frame, block, header_row, body_rows)
                    if chart is not None:
                        anchor_col = get_column_letter(len(frame.columns) + 2)
                        ws.add_chart(chart, f"{anchor_col}{header_row}")
                        while out.row - start < BOARD_CHART_ROWS:
                            out.append([])
        _board_comment(out, ws, block.get("comment"))
        out.append([])

    ws = wb.create_sheet(safe_sheet_name("Datos", used))
    note = None
    if datos_total_rows is not None and datos_total_rows > len(datos):
        note = (
            f"Se muestran las primeras {len(datos):,} de {datos_total_rows:,} filas filtradas "
            "(límite de esta descarga)."
        ).replace(",", ".")
    _write_frame(ws, datos, styles, money, note=note, computed=False, explicit_money=explicit_money)

    ws = wb.create_sheet(safe_sheet_name("Filtros", used))
    ws.column_dimensions["A"].width = 90
    title = WriteOnlyCell(ws, value="Filtros aplicados")
    title.font = styles.title_font
    ws.append([title])
    if filters_text:
        for line in filters_text:
            ws.append([_text_cell(ws, _plain(line))])
    else:
        ws.append(["Sin filtros: se usaron todas las filas."])
    ws.append([])
    for line in info_lines:
        ws.append([_text_cell(ws, _plain(line))])

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


# --- Comparar cortes (historia 13-4) -----------------------------------------

def build_compare_workbook(
    frame,
    *,
    labels,
    money=False,
    columns_report=None,
    filters_text=(),
    info_lines=(),
    style=None,
):
    """Returns the .xlsx bytes of «Comparar cortes».

    frame: the numeric comparison [dimension, label 1, label 2, Diferencia,
      % variación (0-100, NaN without a base), Cambio, Estado], every group,
      its "Total general" row last.
    labels: the two cuts' names; with `money` their columns and "Diferencia"
      are pesos.
    columns_report: how the second file's columns were matched
      ({"emparejadas": [{"primero", "segundo"}], "solo1", "solo2", "hoja", "archivo", "pocas"})
      or None (two periods of one file).
    Sheets: "Comparación", "Columnas" (when there is a report), "Filtros".
    """
    styles = _Styles(style)
    wb = Workbook(write_only=True)
    used = set()
    value_columns = [str(labels[0]), str(labels[1]), COMPARE_DIFF_COLUMN]

    ws = wb.create_sheet(safe_sheet_name("Comparación", used))
    for position, name in enumerate(frame.columns):
        width = styles.widths.get(str(name)) or _estimate_width(frame, position, name)
        ws.column_dimensions[get_column_letter(position + 1)].width = max(width, 12.0)
    ws.freeze_panes = "B2"
    ws.append(_header_row(ws, [str(c) for c in frame.columns], styles))
    if money:
        number_format = MONEY_FORMAT
    else:
        numbers = [_plain(v) for c in value_columns if c in frame.columns for v in frame[c]]
        number_format = _value_format(False, "sum", numbers)

    def cells(values, total):
        row = []
        for name, raw in zip(frame.columns, values):
            key = str(name)
            value = _plain(raw)
            numeric = isinstance(value, (int, float)) and not isinstance(value, bool)
            if key == COMPARE_PERCENT_COLUMN and numeric:
                value = value / 100
            if key == COMPARE_PERCENT_COLUMN and value is None:
                value = COMPARE_NO_BASE
            cell = _text_cell(ws, value) if isinstance(value, str) else WriteOnlyCell(ws, value=value)
            if numeric:
                cell.number_format = PERCENT_FORMAT if key == COMPARE_PERCENT_COLUMN else (
                    number_format if key in value_columns else cell.number_format
                )
            if total:
                cell.font = styles.total_font
                cell.border = Border(top=Side(style="thin", color="000000"))
            else:
                if styles.data_font is not None:
                    cell.font = styles.data_font
                if styles.data_border is not None:
                    cell.border = styles.data_border
            row.append(cell)
        return row

    last = len(frame) - 1
    for position, values in enumerate(frame.itertuples(index=False, name=None)):
        ws.append(cells(values, position == last))

    if columns_report:
        ws = wb.create_sheet(safe_sheet_name("Columnas", used))
        for letter, width in (("A", 40), ("B", 40), ("C", 32)):
            ws.column_dimensions[letter].width = width
        ws.append(_header_row(ws, ["Primer archivo", "Segundo archivo", "Resultado"], styles))
        for pair in columns_report.get("emparejadas") or []:
            first, second = str(pair.get("primero")), str(pair.get("segundo"))
            how = "Emparejadas" if first == second else "Emparejadas (mismo nombre escrito distinto)"
            ws.append([_text_cell(ws, _plain(first)), _text_cell(ws, _plain(second)), how])
        for name in columns_report.get("solo1") or []:
            ws.append([_text_cell(ws, _plain(name)), None, "Solo en el primer archivo"])
        for name in columns_report.get("solo2") or []:
            ws.append([None, _text_cell(ws, _plain(name)), "Solo en el segundo archivo"])
        ws.append([])
        if columns_report.get("archivo"):
            ws.append([_text_cell(ws, _plain(f"Segundo archivo: {columns_report['archivo']}"))])
        if columns_report.get("hoja"):
            ws.append([_text_cell(ws, _plain(f"Hoja usada del segundo archivo: {columns_report['hoja']}"))])
        if columns_report.get("pocas"):
            ws.append([_text_cell(ws, "Parece otro reporte: menos de la mitad de las columnas del primer "
                                      "archivo están en el segundo.")])

    ws = wb.create_sheet(safe_sheet_name("Filtros", used))
    ws.column_dimensions["A"].width = 90
    title = WriteOnlyCell(ws, value="Filtros aplicados (a los dos cortes)")
    title.font = styles.title_font
    ws.append([title])
    if filters_text:
        for line in filters_text:
            ws.append([_text_cell(ws, _plain(line))])
    else:
        ws.append(["Sin filtros: se usaron todas las filas."])
    ws.append([])
    for line in info_lines:
        ws.append([_text_cell(ws, _plain(line))])

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
