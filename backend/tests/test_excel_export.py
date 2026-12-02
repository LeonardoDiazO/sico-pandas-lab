import io

import numpy as np
import pandas as pd
from openpyxl import load_workbook

from app.notebook import excel_export
from app.notebook.excel_export import MONEY_FORMAT, PERCENT_FORMAT, build_export_workbook, safe_sheet_name

_STYLE = {
    "header": {"font": {"name": "Arial", "size": 12, "bold": True, "color": "FFFFFF"}, "fill": "1F7A3A",
               "border": {"bottom": "medium"}, "alignment": None},
    "data": {"font": {"name": "Arial", "size": 10, "bold": False, "color": "333333"}, "fill": None, "border": None},
    "widths": {"Cliente": 35.0},
    "number_formats": {},
    "has_format": True,
}


def _datos():
    return pd.DataFrame(
        {
            "Cliente": ["A", "=SUMA(1)", None, "D"],
            "Total": [1000.0, np.nan, -500.0, 12345678901.0],
            "Kilos": [1, 2, 3, 4],
            "Fecha": pd.to_datetime(["2026-01-01", None, "2026-02-01", "2026-03-01"]),
        }
    )


def _resumen():
    return pd.DataFrame(
        {"Cliente": ["D", "A"], "Total": [12345678901.0, 1000.0], "% del total": [99.9, 0.1],
         "% acumulado": [99.9, 100.0], "80/20": ["✓ ← 80% aquí", ""]}
    )


def _book(**kwargs):
    params = dict(
        resumen=_resumen(),
        resumen_meta={"label_column": "Cliente", "value_column": "Total", "agg": "sum", "overall": 12345679901.0},
        detalle=_datos(),
        filters_text=["Cliente excepto B", "Total desde 0"],
        info_lines=["Filas después de los filtros: 4"],
        style=_STYLE,
        money_columns=["Total"],
        datos_total_rows=4,
    )
    params.update(kwargs)
    return load_workbook(io.BytesIO(build_export_workbook(_datos(), **params)))


def test_sheets_and_file_format():
    wb = _book()
    assert wb.sheetnames == ["Resumen", "Detalle", "Datos", "Gráfica", "Filtros"]
    datos = wb["Datos"]
    header = datos["A1"]
    assert header.fill.fgColor.rgb.endswith("1F7A3A")
    assert header.font.color.rgb.endswith("FFFFFF")
    assert header.font.name == "Arial"
    assert header.border.bottom.style == "medium"
    assert datos.column_dimensions["A"].width == 35


def test_money_is_a_number_with_peso_format_and_specials():
    datos = _book()["Datos"]
    assert datos["B2"].value == 1000
    assert datos["B2"].number_format == MONEY_FORMAT
    assert datos["B3"].value is None  # null stays empty, never "$ nan"
    assert datos["B4"].value == -500
    assert datos["B5"].value == 12345678901
    assert datos["A3"].value == "=SUMA(1)" and datos["A3"].data_type == "s"  # never a formula
    assert datos["A4"].value is None
    assert datos["C2"].number_format != MONEY_FORMAT  # Kilos not marked as money
    assert datos["D2"].is_date


def test_summary_percentages_and_totals_row():
    resumen = _book()["Resumen"]
    assert abs(resumen["C2"].value - 0.999) < 1e-9 and resumen["C2"].number_format == PERCENT_FORMAT
    assert resumen["B2"].number_format == MONEY_FORMAT
    assert resumen["A4"].value == "Total"
    assert resumen["B4"].value == 12345679901
    assert resumen["A4"].font.bold


def test_native_chart_with_secondary_axis():
    sheet = _book()["Gráfica"]
    assert len(sheet._charts) == 1
    chart = sheet._charts[0]
    assert len(chart._charts) == 2  # bars + cumulative line
    assert chart._charts[1].y_axis.axId == 200


def test_filters_sheet_lists_filters():
    filtros = _book()["Filtros"]
    values = [row[0].value for row in filtros.iter_rows()]
    assert "Cliente excepto B" in values
    assert "Total desde 0" in values


def test_fallback_style_without_file_format():
    wb = _book(style=None, resumen=None, resumen_meta=None, detalle=None)
    assert wb.sheetnames == ["Datos", "Filtros"]
    header = wb["Datos"]["A1"]
    assert header.fill.fgColor.rgb.endswith(excel_export._FALLBACK_HEADER_FILL)
    assert header.font.bold


def test_truncated_data_gets_a_note(monkeypatch):
    wb = _book(datos_total_rows=300_000, resumen=None, resumen_meta=None, detalle=None)
    datos = wb["Datos"]
    assert "primeras 4 de 300.000" in datos["A1"].value
    assert datos["A2"].value == "Cliente"


def test_duplicate_column_names_keep_their_order():
    df = pd.DataFrame([[1, 2, 3]], columns=["x", "x", "y"])
    wb = load_workbook(io.BytesIO(build_export_workbook(df)))
    assert [c.value for c in wb["Datos"][1]] == ["x", "x", "y"]


def test_safe_sheet_names():
    used = set()
    assert safe_sheet_name("Ventas/2026: [enero]?", used) == "Ventas_2026_ _enero__"
    long_name = "x" * 40
    first = safe_sheet_name(long_name, used)
    second = safe_sheet_name(long_name, used)
    assert len(first) == 31 and len(second) <= 31 and first != second
    assert safe_sheet_name("", None) == "Hoja"


def test_explicit_money_list_drops_a_source_currency_format():
    style = {**_STYLE, "number_formats": {"Total": '"$"#,##0', "Kilos": '"$"#,##0'}}
    wb = _book(style=style, money_columns=["Total"], explicit_money=True, resumen=None, resumen_meta=None, detalle=None)
    datos = wb["Datos"]
    assert datos["B2"].number_format == MONEY_FORMAT
    assert "$" not in datos["C2"].number_format  # Kilos unmarked by the user
    # without an explicit list the file's own format is kept
    kept = _book(style=style, money_columns=["Total"], resumen=None, resumen_meta=None, detalle=None)["Datos"]
    assert kept["C2"].number_format == '"$"#,##0'


def test_user_percent_column_in_datos_is_not_rescaled():
    df = pd.DataFrame({"% del total": [50.0], "x": [1]})
    wb = load_workbook(io.BytesIO(build_export_workbook(df)))
    assert wb["Datos"]["A2"].value == 50
    assert wb["Datos"]["A2"].number_format != PERCENT_FORMAT


def test_out_of_ranking_groups_go_under_the_totals_row():
    fuera = pd.DataFrame({"Cliente": ["(vacío)", "Z"], "Total": [30.0, -10.0], "Motivo": ["sin valor en la columna", "neto ≤ 0"]})
    meta = {"label_column": "Cliente", "value_column": "Total", "agg": "sum", "overall": 12345679901.0, "fuera": fuera}
    resumen = _book(resumen_meta=meta)["Resumen"]
    assert resumen["A4"].value == "Total"
    assert resumen["A6"].value == "Fuera del ranking"
    assert [resumen["A7"].value, resumen["B7"].value, resumen["C7"].value] == ["(vacío)", 30, "sin valor en la columna"]
    assert resumen["B8"].value == -10


# --- Constructor del paso 4: tabla cruzada ---------------------------------


def _pivot_frame():
    return pd.DataFrame(
        {
            "Vendedor": ["Ana", "Luis", "Total general"],
            "Norte": [300.0, 0.0, 300.0],
            "Sur": [100.0, 200.0, 300.0],
            "Total general": [400.0, 200.0, 600.0],
            "% del total": [66.7, 33.3, 100.0],
            "% acumulado": [66.7, 100.0, np.nan],
        }
    )


def test_cross_table_sheet_money_totals_and_native_chart():
    wb = load_workbook(
        io.BytesIO(
            build_export_workbook(
                _datos(),
                pivot=_pivot_frame(),
                pivot_meta={"columns_by": "Zona", "value_column": "Saldo", "agg": "sum", "money": True,
                            "total_label": "Total general"},
                style=_STYLE,
                money_columns=["Total"],
            )
        )
    )
    assert wb.sheetnames == ["Tabla cruzada", "Datos", "Filtros"]
    ws = wb["Tabla cruzada"]
    assert [c.value for c in ws[1]] == ["Vendedor", "Norte", "Sur", "Total general", "% del total", "% acumulado"]
    assert ws["A1"].fill.fgColor.rgb.endswith("1F7A3A")  # format of the uploaded file
    assert ws["B2"].value == 300 and ws["B2"].number_format == MONEY_FORMAT
    assert abs(ws["E2"].value - 0.667) < 1e-9 and ws["E2"].number_format == PERCENT_FORMAT
    assert ws["A4"].value == "Total general" and ws["A4"].font.bold
    assert ws["D4"].value == 600 and ws["D4"].number_format == MONEY_FORMAT
    assert ws["E4"].value == 1 and ws["F4"].value is None
    chart = ws._charts[0]
    assert chart.grouping == "clustered"
    assert len(chart.series) == 2  # Norte, Sur - never the totals or %


def test_cross_table_series_are_capped():
    cols = {f"C{i}": [float(i)] * 2 for i in range(15)}
    frame = pd.DataFrame(
        {"Fila": ["A", "Total general"], **cols, "Otros (3)": [1.0, 1.0], "Total general": [1.0, 1.0]}
    )
    wb = load_workbook(
        io.BytesIO(
            build_export_workbook(
                _datos(),
                pivot=frame,
                pivot_meta={"columns_by": "X", "value_column": "Kilos", "agg": "count", "money": False},
            )
        )
    )
    series = wb["Tabla cruzada"]._charts[0].series
    assert len(series) == excel_export.MAX_PIVOT_SERIES
    # "Otros (3)" is kept within the cap (its header is in the last series' title reference)
    last_title = series[-1].tx.strRef.f
    ws = wb["Tabla cruzada"]
    col = "".join(ch for ch in last_title.split("!")[1] if ch.isalpha())
    assert ws[f"{col}1"].value == "Otros (3)"


def test_summary_without_percent_draws_bars_only():
    resumen = _resumen()[["Cliente", "Total"]]
    wb = _book(resumen=resumen, detalle=None)
    assert [c.value for c in wb["Resumen"][1]] == ["Cliente", "Total"]
    assert len(wb["Gráfica"]._charts) == 1
