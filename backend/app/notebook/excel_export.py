"""Builds the native .xlsx the "Descargar Excel" button of Sin código ->
paso 4 downloads: what the user is looking at (after the filters), with the
format copied from the file they uploaded (app.data_access.excel_style).

Runs in the Flask process with DataFrames the worker hands back through the
"get" message (numeric, never the display-formatted strings): pesos are real
numbers with the `"$ "#,##0` number format, so they can be summed in Excel;
percentages are fractions with a percent format.

Sheets, in order (each only when there is something to put in it):
- "Resumen": the grouped summary (value, % del total, % acumulado, 80/20)
  plus a totals row.
- "Detalle": every filtered row ordered by the chosen column, with its
  % del total / % acumulado.
- "Datos": the filtered rows as they are (first MAX_DATA_ROWS, with a note).
- "Gráfica": a native, editable Excel chart - bars per group plus the
  % acumulado line on a secondary axis (the Pareto).
- "Filtros": which filters produced this file, and the row counts.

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
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.data_access.excel_style import is_currency_format

MAX_DATA_ROWS = 200_000
# Copying the data font/border to every cell costs one styled cell object
# per value - only done up to this many rows (the header style always is).
MAX_STYLED_DATA_ROWS = 20_000
# Groups drawn in the chart (the rest still are in "Resumen").
MAX_CHART_GROUPS = 30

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


def _chart_sheet(wb, resumen, label_column, value_column, money, styles, used):
    ws = wb.create_sheet(safe_sheet_name("Gráfica", used))
    top = resumen.head(MAX_CHART_GROUPS)
    ws.column_dimensions["A"].width = 32
    ws.column_dimensions["B"].width = 18
    ws.column_dimensions["C"].width = 14
    ws.append(_header_row(ws, [label_column, value_column, "% acumulado"], styles))
    for label, value, cum in zip(top[label_column], top[value_column], top["% acumulado"]):
        v = WriteOnlyCell(ws, value=_plain(value))
        v.number_format = MONEY_FORMAT if money else DECIMAL_FORMAT
        c = WriteOnlyCell(ws, value=None if _plain(cum) is None else _plain(cum) / 100)
        c.number_format = PERCENT_FORMAT
        ws.append([_text_cell(ws, _plain(label)) if isinstance(_plain(label), str) else _plain(label), v, c])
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


def build_export_workbook(
    datos,
    *,
    resumen=None,
    resumen_meta=None,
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

    if resumen is not None and resumen_meta:
        value_column = resumen_meta["value_column"]
        agg = resumen_meta.get("agg", "sum")
        resumen_money = money if agg != "count" else money - {value_column}
        ws = wb.create_sheet(safe_sheet_name("Resumen", used))
        _write_frame(ws, resumen, styles, resumen_money, explicit_money=explicit_money)
        _totals_row(ws, resumen, value_column, resumen_meta.get("overall"), agg, styles, resumen_money)
        fuera = resumen_meta.get("fuera")
        if fuera is not None and len(fuera):
            _out_of_ranking_rows(ws, fuera, value_column, styles, value_column in resumen_money)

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
