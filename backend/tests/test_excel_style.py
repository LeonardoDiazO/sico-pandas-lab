import io

import pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Border, Font, PatternFill, Side
from openpyxl.styles.colors import Color

from app.data_access.excel_style import (
    _apply_tint,
    capture_styles,
    is_currency_format,
    money_columns_from_style,
)


def _styled_xlsx(header_fill=None, bold=True, title_rows=1):
    wb = Workbook()
    ws = wb.active
    ws.title = "Ventas"
    for _ in range(title_rows):
        ws.append(["Reporte de ventas"])
    ws.append(["Cliente", "Total", "Kilos"])
    header_row = title_rows + 1
    for cell in ws[header_row]:
        if header_fill is not None:
            cell.fill = PatternFill("solid", fgColor=header_fill)
        cell.font = Font(bold=bold, color="FFFFFF", name="Arial", size=12)
        cell.border = Border(bottom=Side(style="medium"))
    ws.append(["A", 1000, 3])
    ws.append(["B", 2000, 4])
    ws.cell(row=header_row + 1, column=2).number_format = '"$"#,##0'
    ws.column_dimensions["A"].width = 35
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_captures_header_colors_fonts_borders_widths_and_formats():
    data = _styled_xlsx(header_fill="1F7A3A")
    style = capture_styles(data, {"Ventas": ["Cliente", "Total", "Kilos"]})["Ventas"]
    assert style["has_format"] is True
    assert style["header"]["fill"] == "1F7A3A"
    assert style["header"]["font"]["bold"] is True
    assert style["header"]["font"]["color"] == "FFFFFF"
    assert style["header"]["font"]["name"] == "Arial"
    assert style["header"]["border"] == {"bottom": "medium"}
    assert style["widths"]["Cliente"] == 35
    assert money_columns_from_style(style) == {"Total"}


def test_theme_color_with_tint_is_resolved():
    data = _styled_xlsx(header_fill=Color(theme=4, tint=0.4))
    style = capture_styles(data, {"Ventas": ["Cliente", "Total"]})["Ventas"]
    # accent1 of the default Office theme is 4F81BD; tint 0.4 lightens it.
    assert style["header"]["fill"] == _apply_tint("4F81BD", 0.4)
    assert style["header"]["fill"] != "4F81BD"


def test_indexed_color_is_resolved():
    data = _styled_xlsx(header_fill=Color(indexed=10))
    style = capture_styles(data, {"Ventas": ["Cliente"]})["Ventas"]
    assert style["header"]["fill"] == "FF0000"


def test_plain_header_has_no_format():
    data = _styled_xlsx(header_fill=None, bold=False)
    style = capture_styles(data, {"Ventas": ["Cliente", "Total"]})["Ventas"]
    assert style["has_format"] is False


def test_pandas_default_file_and_unknown_sheet():
    buf = io.BytesIO()
    pd.DataFrame({"x": [1]}).to_excel(buf, index=False)
    styles = capture_styles(buf.getvalue(), {"Sheet1": ["x"], "Otra": ["x"]})
    assert "Otra" not in styles
    assert "Sheet1" in styles


def test_never_raises_on_garbage():
    assert capture_styles(b"not an excel", {"Hoja": ["a"]}) == {}
    assert capture_styles(b"", {"Hoja": ["a"]}) == {}


def test_currency_format_detection():
    assert is_currency_format('"$ "#,##0')
    assert is_currency_format("[$COP] #,##0")
    assert not is_currency_format("#,##0.00")
    assert not is_currency_format("General")
    assert not is_currency_format(None)


def test_locale_tags_are_not_currency():
    assert not is_currency_format("[$-409]d/mm/yyyy")
    assert not is_currency_format("[$-es-CO]#,##0")
    assert not is_currency_format("[$-F800]dddd, mmmm dd, yyyy")
    assert is_currency_format("[$COP-240A] #,##0")
    assert is_currency_format("[$$-409]#,##0.00")
    assert is_currency_format("[$-409]\\$#,##0")
