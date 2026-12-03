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


# --- Mi tablero -------------------------------------------------------------

from app.notebook.excel_export import BOARD_CHART_ROWS, SVG_ONLY_NOTE, build_board_workbook  # noqa: E402


def _piece(kind, title, frame=None, chart=None, pivot=False, columns_by=None, **extra):
    return {"kind": kind, "title": title, "frame": frame, "chart": chart, "agg": extra.pop("agg", "sum"),
            "value_column": extra.pop("value_column", "Total"), "money": extra.pop("money", True),
            "pivot": pivot, "columns_by": columns_by, "total_label": "Total general", **extra}


def _months_frame():
    return pd.DataFrame({"Fecha": ["2026-01", "2026-02", "Total general"], "Total general": [10.0, 20.0, 30.0],
                         "% del total": [33.3, 66.7, 100.0]})


def _board(blocks, **kwargs):
    content = build_board_workbook(_datos(), blocks, filters_text=kwargs.pop("filters_text", ["Zona: Norte"]),
                                   info_lines=["x"], style=_STYLE, money_columns=["Total"], **kwargs)
    return load_workbook(io.BytesIO(content))


def _rows(ws):
    return [row[0].value for row in ws.iter_rows()]


def test_board_sheet_stacks_pieces_in_order_with_money_and_native_charts():
    wb = _board([
        _piece("kpi", "Saldo total", value=600.0, value_column="Saldo"),
        _piece("chart", "Saldo por vendedor y zona", _pivot_frame(), "agrupadas", pivot=True, columns_by="Zona",
               value_column="Saldo"),
        {"kind": "note", "title": "Nota", "text": "Revisar Ana\nSegunda línea"},
        _piece("table", "Resumen", _resumen(), "pareto"),
        _piece("kpi", "Sin datos", value=None, value_column="Saldo"),
    ])
    assert wb.sheetnames == ["Tablero", "Datos", "Filtros"]
    ws = wb["Tablero"]
    values = _rows(ws)
    assert values[:4] == ["Mi tablero", "Filtros: Zona: Norte", None, "Saldo total"]
    assert ws["A5"].value == 600 and ws["A5"].number_format == MONEY_FORMAT
    # Cross table: title, header with the file's format, rows, bold total
    assert ws["A7"].value == "Saldo por vendedor y zona"
    assert ws["A8"].value == "Vendedor" and ws["A8"].fill.fgColor.rgb.endswith("1F7A3A")
    assert ws["B9"].value == 300 and ws["B9"].number_format == MONEY_FORMAT
    assert abs(ws["E9"].value - 0.667) < 1e-9 and ws["E9"].number_format == PERCENT_FORMAT
    assert ws["A11"].value == "Total general" and ws["A11"].font.bold
    assert ws["E11"].value == 1 and ws["F11"].value is None  # total row: no "% acumulado"
    # Next block starts below the chart, never under it
    note_row = values.index("Nota") + 1
    assert note_row - 7 >= BOARD_CHART_ROWS
    assert values[note_row] == "Revisar Ana" and values[note_row + 1] == "Segunda línea"
    last_title = values.index("Sin datos")
    assert values[last_title + 1] == "Sin datos con estos filtros"
    assert len(ws._charts) == 1  # the table piece has no chart
    bar = ws._charts[0]
    assert bar.grouping == "clustered" and len(bar.series) == 2
    assert wb["Filtros"]["A2"].value == "Zona: Norte"


def test_board_chart_kinds_follow_the_screen():
    wb = _board([
        _piece("chart", "Pareto", _resumen(), "pareto"),
        _piece("chart", "Ranking", _resumen(), "ranking"),
        _piece("chart", "Apiladas", _pivot_frame(), "apiladas", pivot=True, columns_by="Zona"),
        _piece("chart", "Por mes", _months_frame(), "tendencia", pivot=True),
        _piece("chart", "Dona", _resumen(), "dona"),
    ])
    charts = wb["Tablero"]._charts
    assert len(charts) == 5
    pareto, ranking, stacked, months, dona = charts
    assert type(pareto).__name__ == "BarChart"
    line = [c for c in pareto._charts if type(c).__name__ == "LineChart"]
    assert line and line[0].y_axis.numFmt.formatCode == "0%" and line[0].y_axis.axId == 200
    assert type(ranking).__name__ == "BarChart" and ranking.type == "bar"
    assert stacked.grouping == "stacked"
    assert type(months).__name__ == "LineChart"
    assert type(dona).__name__ == "DoughnutChart"


def test_board_doughnut_with_a_negative_value_falls_back_to_bars():
    frame = _resumen().assign(Total=[100.0, -5.0])
    charts = _board([_piece("chart", "Dona", frame, "dona")])["Tablero"]._charts
    assert type(charts[0]).__name__ == "BarChart"


def test_board_server_only_charts_keep_their_table_with_a_note_and_no_chart():
    ws = _board([_piece("chart", "Histograma", _resumen(), "histograma")])["Tablero"]
    values = _rows(ws)
    assert values[values.index("Histograma") + 1] == SVG_ONLY_NOTE
    assert values[values.index("Histograma") + 2] == "Cliente"
    assert len(ws._charts) == 0


def test_board_number_format_is_chosen_per_column():
    frame = pd.DataFrame({"Vendedor": ["Ana", "Luis"], "Kilos": [2.0, 2.5]})
    ws = _board([_piece("table", "Promedio", frame, value_column="Kilos", money=False, agg="sum")])["Tablero"]
    header = _rows(ws).index("Vendedor") + 1
    assert ws.cell(row=header + 1, column=2).number_format == ws.cell(row=header + 2, column=2).number_format
    assert ws.cell(row=header + 1, column=2).number_format == "#,##0.00"
    mean = pd.DataFrame({"Vendedor": ["Ana"], "Kilos": [2.0]})
    ws = _board([_piece("table", "Promedio", mean, value_column="Kilos", money=False, agg="mean")])["Tablero"]
    header = _rows(ws).index("Vendedor") + 1
    assert ws.cell(row=header + 1, column=2).number_format == "#,##0.00"


# --- Ronda 2 (2026-12): varios valores ----------------------------------------


def _aging_frame():
    return pd.DataFrame(
        {
            "Vendedor": ["Ana", "Luis", "Total general"],
            "Corriente": [10.0, 0.0, 10.0],
            "1 - 30": [5.0, 20.0, 25.0],
            "Más de 90": [1.0, 2.0, 3.0],
            "Total general": [16.0, 22.0, 38.0],
        }
    )


_AGING_META = {"values": ["Corriente", "1 - 30", "Más de 90"],
               "money_columns": ["Corriente", "1 - 30", "Más de 90", "Total general"], "money": True}


def test_several_values_sheet_money_per_column_and_grouped_bars():
    wb = load_workbook(io.BytesIO(build_export_workbook(
        _datos(),
        pivot=_aging_frame(),
        pivot_meta={"columns_by": None, "value_column": "Corriente", "agg": "sum", "total_label": "Total general",
                    **_AGING_META},
        style=_STYLE,
        money_columns=["Total"],
    )))
    ws = wb["Resumen"]
    assert [c.value for c in ws[1]] == ["Vendedor", "Corriente", "1 - 30", "Más de 90", "Total general"]
    for col in "BCDE":
        assert ws[f"{col}2"].number_format == MONEY_FORMAT
    assert ws["E4"].value == 38 and ws["E4"].font.bold
    chart = ws._charts[0]
    assert chart.grouping == "clustered" and len(chart.series) == 3
    assert chart.y_axis.title is None  # not "Corriente": the legend names each value


def test_board_several_values_keep_their_columns_and_grouped_bars():
    wb = _board([_piece("chart", "Edades de cartera", _aging_frame(), "agrupadas", pivot=True,
                        value_column="Corriente", **_AGING_META)])
    ws = wb["Tablero"]
    assert [c.value for c in ws[5]][:5] == ["Vendedor", "Corriente", "1 - 30", "Más de 90", "Total general"]
    assert ws["C6"].value == 5 and ws["C6"].number_format == MONEY_FORMAT
    chart = ws._charts[0]
    assert chart.grouping == "clustered" and len(chart.series) == 3
    assert chart.y_axis.title is None  # not "Corriente": the legend names each value


# --- Cuadre al peso (historia 13-2) -------------------------------------------


def _cuadre(filtrado=False, agg="sum", sin=0):
    return {
        "metrica": "Total", "agg": agg, "dimension": "Cliente", "filtrado": filtrado,
        "total": 12345679401 if agg != "mean" else None, "filas": 4, "dinero": True, "decimales": 0, "sinNumero": sin,
        "partes": [
            {"tipo": "mostrados", "etiqueta": "Mostrados", "grupos": 2, "filas": 2,
             "valor": 12345679901 if agg != "mean" else None},
            {"tipo": "neto", "etiqueta": "Fuera del ranking (neto ≤ 0) (1)", "grupos": 1, "filas": 1,
             "valor": -500 if agg != "mean" else None},
            {"tipo": "vacio", "etiqueta": "Sin Cliente", "grupos": 1, "filas": 1, "valor": 0 if agg != "mean" else None},
        ],
    }


def _cuadre_block(ws):
    rows = [[c.value for c in row] for row in ws.iter_rows()]
    start = next(i for i, r in enumerate(rows) if r and r[0] == "Cuadre")
    return rows[start + 1:]


def test_summary_sheet_has_the_cuadre_block_with_the_adjusted_values():
    meta = {"label_column": "Cliente", "value_column": "Total", "agg": "sum", "overall": 1.0,
            "cuadre": _cuadre(filtrado=True, sin=1)}
    ws = _book(resumen_meta=meta)["Resumen"]
    block = _cuadre_block(ws)
    assert block[0][:3] == ["Concepto", "Filas", "Valor"]
    assert block[1][:3] == ["Total del archivo (con los filtros)", 4, 12345679401]
    assert block[2][:3] == ["Mostrados", 2, 12345679901]
    assert block[3][:3] == ["Fuera del ranking (neto ≤ 0) (1)", 1, -500]
    assert block[4][:3] == ["Sin Cliente", 1, 0]
    # The same words as the screen: pesos say "$ 0".
    assert block[5][0] == "1 fila sin número en Total (cuentan $ 0)."
    assert sum(r[1] for r in block[2:5]) == block[1][1]
    assert sum(r[2] for r in block[2:5]) == block[1][2]


def test_cuadre_format_follows_the_worker_flag_not_the_caller():
    """A cuadre rounded with 2 decimals (not money for the worker) keeps its
    cents even if the caller marked the column as money - and vice versa."""
    cuadre = {**_cuadre(), "dinero": False, "decimales": 2, "total": 10.5,
              "partes": [{"tipo": "mostrados", "etiqueta": "Mostrados", "grupos": 1, "filas": 4, "valor": 10.5}]}
    meta = {"label_column": "Cliente", "value_column": "Total", "agg": "sum", "overall": 1.0, "cuadre": cuadre}
    ws = _book(resumen_meta=meta)["Resumen"]
    rows = list(ws.iter_rows())
    start = next(i for i, r in enumerate(rows) if r[0].value == "Cuadre")
    assert rows[start + 2][2].value == 10.5
    assert rows[start + 2][2].number_format == "#,##0.00"
    pesos = {**_cuadre(), "dinero": True}
    ws = _book(resumen_meta={**meta, "cuadre": pesos})["Resumen"]
    rows = list(ws.iter_rows())
    start = next(i for i, r in enumerate(rows) if r[0].value == "Cuadre")
    assert rows[start + 2][2].number_format.startswith('"$ "')


def test_average_cuadre_has_rows_only_and_no_cuadre_means_no_block():
    meta = {"label_column": "Cliente", "value_column": "Total", "agg": "mean", "overall": 1.0,
            "cuadre": _cuadre(agg="mean")}
    block = _cuadre_block(_book(resumen_meta=meta)["Resumen"])
    assert block[1][:3] == ["Total del archivo", 4, None]
    plain = _book()["Resumen"]
    assert "Cuadre" not in [row[0].value for row in plain.iter_rows()]


def test_cross_table_and_board_pieces_carry_the_cuadre():
    wb = load_workbook(
        io.BytesIO(
            build_export_workbook(
                _datos(),
                pivot=_pivot_frame(),
                pivot_meta={"columns_by": "Zona", "value_column": "Saldo", "agg": "sum", "money": True,
                            "total_label": "Total general", "cuadre": _cuadre()},
                style=_STYLE,
                money_columns=["Total"],
            )
        )
    )
    block = _cuadre_block(wb["Tabla cruzada"])
    assert block[1][:3] == ["Total del archivo", 4, 12345679401]
    board = _board([
        _piece("table", "Tabla", frame=_pivot_frame(), pivot=True, columns_by="Zona", cuadre=_cuadre()),
        _piece("chart", "Gráfica", frame=_months_frame(), pivot=True, chart="tendencia", cuadre=_cuadre()),
    ])["Tablero"]
    values = _rows(board)
    assert values.count("Cuadre") == 2
    assert values.count("Total del archivo") == 2


# --- "Resaltar": formato condicional nativo (historia 13-3) ------------------


def _rules(ws):
    """{sqref: [(type, operator, formula, stopIfTrue)]} of a sheet."""
    out = {}
    for rng in ws.conditional_formatting:
        out[str(rng.sqref)] = [(r.type, r.operator, list(r.formula or []), r.stopIfTrue) for r in rng.rules]
    return out


def _ranked_summary():
    """Top 3 + "Otros (4)", with % and 80/20 (what the screen shows)."""
    return pd.DataFrame(
        {
            "Vendedor": ["Ana", "Luis", "Eva", "Otros (4)"],
            "Saldo": [500.0, 300.0, 100.0, 900.0],
            "% del total": [27.8, 16.7, 5.6, 50.0],
            "% acumulado": [27.8, 44.4, 50.0, 100.0],
            "80/20": ["✓", "", "", ""],
        }
    )


def _summary_book(fmt, resumen=None):
    resumen = _ranked_summary() if resumen is None else resumen
    return load_workbook(io.BytesIO(build_export_workbook(
        _datos(),
        resumen=resumen,
        resumen_meta={"label_column": "Vendedor", "value_column": "Saldo", "agg": "sum", "overall": 1800.0,
                      "format": fmt},
        money_columns=["Saldo"],
    )))


def test_bars_on_the_summary_skip_otros_and_percent_columns():
    rules = _rules(_summary_book({"kind": "bars"})["Resumen"])
    # Only the three ranked values: "Otros (4)" (row 5), % and 80/20 stay out.
    assert list(rules) == ["B2:B4"]
    (kind, _op, _f, _stop), = rules["B2:B4"]
    assert kind == "dataBar"
    ws = _summary_book({"kind": "bars"})["Resumen"]
    rule = next(iter(ws.conditional_formatting)).rules[0]
    assert rule.dataBar.cfvo[0].type == "num" and float(rule.dataBar.cfvo[0].val) == 0
    assert rule.dataBar.cfvo[1].type == "max"
    # A value <= 0 gets no bar: no minimum bar length.
    assert rule.dataBar.minLength == 0 and rule.dataBar.maxLength == 100


def test_no_format_means_no_rules():
    assert _rules(_summary_book(None)["Resumen"]) == {}


def test_scale_on_a_cross_table_is_one_range_without_totals():
    wb = load_workbook(io.BytesIO(build_export_workbook(
        _datos(),
        pivot=_pivot_frame(),
        pivot_meta={"columns_by": "Zona", "value_column": "Saldo", "agg": "sum", "money": True,
                    "total_label": "Total general", "format": {"kind": "scale"}},
    )))
    rules = _rules(wb["Tabla cruzada"])
    # One rule over Norte and Sur (rows 2-3): the totals row (4), the
    # "Total general" column (D) and the % columns are never in it.
    assert list(rules) == ["B2:B3 C2:C3"]
    assert rules["B2:B3 C2:C3"][0][0] == "colorScale"
    rule = next(iter(wb["Tabla cruzada"].conditional_formatting)).rules[0]
    colors = [c.rgb[-6:] for c in rule.colorScale.color]
    assert colors == ["F7FBFF", "6BAED6"]


def test_traffic_light_rules_red_first_with_stop_and_swapped_limits():
    fmt = {"kind": "traffic", "low": 1_000_000.0, "high": 10_000_000.0, "highIsRed": True}
    rules = _rules(_summary_book(fmt)["Resumen"])["B2:B4"]
    assert rules[0] == ("cellIs", "greaterThanOrEqual", ["10000000.0"], True)
    assert rules[1] == ("cellIs", "lessThan", ["1000000.0"], True)
    assert rules[2] == ("cellIs", "between", ["1000000.0", "10000000.0"], False)
    ws = _summary_book(fmt)["Resumen"]
    first = next(iter(ws.conditional_formatting)).rules[0]
    assert first.dxf.fill.fgColor.rgb.endswith("FFC7CE")
    assert first.dxf.font.color.rgb.endswith("9C0006")


def test_traffic_light_inverted_puts_green_on_top():
    fmt = {"kind": "traffic", "low": 10.0, "high": 20.0, "highIsRed": False}
    ws = _summary_book(fmt)["Resumen"]
    first = next(iter(ws.conditional_formatting)).rules[0]
    assert first.dxf.fill.fgColor.rgb.endswith("C6EFCE")


def test_traffic_legend_words_and_money():
    fmt = {"kind": "traffic", "low": 1_000_000.0, "high": 10_000_000.0, "highIsRed": True}
    assert excel_export.traffic_legend(fmt, True) == (
        "Rojo desde $ 10.000.000 · verde por debajo de $ 1.000.000 · amarillo entre ambos"
    )
    assert excel_export.traffic_legend({**fmt, "highIsRed": False, "low": 1.5}, False) == (
        "Verde desde 10.000.000 · rojo por debajo de 1,5 · amarillo entre ambos"
    )


def test_several_values_get_one_rule_per_column():
    frame = _aging_frame()
    wb = load_workbook(io.BytesIO(build_export_workbook(
        _datos(),
        pivot=frame,
        pivot_meta={"columns_by": None, "value_column": "Corriente", "agg": "sum", "total_label": "Total general",
                    "format": {"kind": "scale"}, **_AGING_META},
    )))
    rules = _rules(wb["Resumen"])
    # Each value with its own min/max; "Total general" (E) is not a value.
    assert sorted(rules) == ["B2:B3", "C2:C3", "D2:D3"]


def test_rows_by_month_skip_antes_de_but_keep_sin_fecha():
    frame = pd.DataFrame({
        "Fecha": ["Antes de 2026-01 (12 meses)", "2026-01", "2026-02", "(sin fecha)", "Total general"],
        "Total general": [900.0, 10.0, 20.0, 5.0, 935.0],
        "% del total": [96.3, 1.1, 2.1, 0.5, 100.0],
    })
    wb = load_workbook(io.BytesIO(build_export_workbook(
        _datos(),
        pivot=frame,
        pivot_meta={"columns_by": None, "value_column": "Saldo", "agg": "sum", "money": True,
                    "total_label": "Total general", "format": {"kind": "bars"}},
    )))
    # "Total general" is the only value here: highlighted, from 2026-01 to (sin fecha).
    assert list(_rules(wb["Resumen"])) == ["B3:B5"]


def test_text_cells_and_a_gap_split_the_range():
    resumen = pd.DataFrame({"Vendedor": ["A", "B", "Otros (2)", "C"], "Saldo": [1.0, "n/d", 5.0, 3.0]})
    rules = _rules(_summary_book({"kind": "scale"}, resumen)["Resumen"])
    assert list(rules) == ["B2 B5"]


def test_column_names_with_quotes_and_spaces():
    resumen = pd.DataFrame({"Ven'dedor \"X\"": ["A", "B"], "Sal do 'neto'": [1.0, 2.0]})
    wb = load_workbook(io.BytesIO(build_export_workbook(
        _datos(), resumen=resumen,
        resumen_meta={"label_column": "Ven'dedor \"X\"", "value_column": "Sal do 'neto'", "agg": "sum",
                      "overall": 3.0, "format": {"kind": "bars"}},
    )))
    assert list(_rules(wb["Resumen"])) == ["B2:B3"]


def test_board_table_piece_gets_rules_and_a_legend_row_charts_do_not():
    fmt = {"kind": "traffic", "low": 100.0, "high": 250.0, "highIsRed": True}
    blocks = [
        _piece("table", "Cruce", _pivot_frame(), pivot=True, columns_by="Zona", format=fmt),
        _piece("chart", "Barras", _pivot_frame(), chart="agrupadas", pivot=True, columns_by="Zona",
               format={"kind": "bars"}),
    ]
    ws = _board(blocks)["Tablero"]
    rules = _rules(ws)
    assert len(rules) == 1
    (sqref,) = rules
    assert sqref == "B6:B7 C6:C7"  # header on row 5, totals row 8 left out
    assert "Rojo desde $ 250 · verde por debajo de $ 100 · amarillo entre ambos" in _rows(ws)


def test_format_limit_rounds_half_up_like_the_screen():
    # The screen's formatLimit (Math.round) says "0,13": the Excel says the same.
    assert excel_export.format_limit(0.125, False) == "0,13"
    assert excel_export.format_limit(-0.004, False) == "0"
    assert excel_export.format_limit(2.5, True) == "$ 2,5"
    assert excel_export.format_limit(1e21, False) == "1.000.000.000.000.000.000.000"


def test_bars_skip_a_column_without_positive_values():
    resumen = pd.DataFrame({"Vendedor": ["A", "B"], "Saldo": [-50_000.0, 0.0]})
    assert _rules(_summary_book({"kind": "bars"}, resumen)["Resumen"]) == {}
    # The scale still colors them (it has no zero).
    assert list(_rules(_summary_book({"kind": "scale"}, resumen)["Resumen"])) == ["B2:B3"]


def test_traffic_legend_sits_under_the_summary_and_the_cross_table():
    fmt = {"kind": "traffic", "low": 100.0, "high": 250.0, "highIsRed": True}
    legend = "Semáforo: Rojo desde $ 250 · verde por debajo de $ 100 · amarillo entre ambos"
    assert legend in _rows(_summary_book(fmt)["Resumen"])
    wb = load_workbook(io.BytesIO(build_export_workbook(
        _datos(),
        pivot=_pivot_frame(),
        pivot_meta={"columns_by": "Zona", "value_column": "Saldo", "agg": "sum", "money": True,
                    "total_label": "Total general", "format": fmt},
    )))
    values = _rows(wb["Tabla cruzada"])
    assert values[values.index("Total general") + 1] == legend
    # Bars and the scale write no line (their colors carry no limits).
    assert not any(str(v).startswith("Semáforo") for v in _rows(_summary_book({"kind": "bars"})["Resumen"]))


# --- Comparar cortes (13-4) ---------------------------------------------------

from app.notebook.excel_export import build_compare_workbook  # noqa: E402


def _comparison_frame():
    return pd.DataFrame({
        "Zona": ["N", "A", "B", "Total general"],
        "Oct": [0.0, 100.0, 40.0, 140.0],
        "Nov": [80.0, 150.0, 0.0, 230.0],
        "Diferencia": [80.0, 50.0, -40.0, 90.0],
        "% variación": [np.nan, 50.0, -100.0, 64.2857],
        "Cambio": ["▲ Sube", "▲ Sube", "▼ Baja", "▲ Sube"],
        "Estado": ["Nuevo", "En ambos", "Ya no está", ""],
    })


def test_compare_workbook_money_percent_total_and_columns_sheet():
    report = {"emparejadas": [{"primero": "Zona", "segundo": "Zona"}, {"primero": "Razón", "segundo": "RAZON"}],
              "solo1": ["Fecha"], "solo2": ["Extra"], "hoja": "Datos"}
    content = build_compare_workbook(_comparison_frame(), labels=["Oct", "Nov"], money=True, columns_report=report,
                                     filters_text=["Zona = A"], info_lines=["Generado"], style=_STYLE)
    book = load_workbook(io.BytesIO(content))
    assert book.sheetnames == ["Comparación", "Columnas", "Filtros"]
    ws = book["Comparación"]
    assert [c.value for c in ws[1]] == list(_comparison_frame().columns)
    assert ws["B3"].number_format == MONEY_FORMAT and ws["D4"].value == -40
    assert ws["E3"].value == 0.5 and ws["E3"].number_format == PERCENT_FORMAT
    assert ws["E2"].value == "—"  # no base
    assert ws["A5"].value == "Total general" and ws["A5"].font.bold
    columns = [[c.value for c in row] for row in book["Columnas"].iter_rows(min_row=2)]
    assert ["Razón", "RAZON", "Emparejadas (mismo nombre escrito distinto)"] in columns
    assert [None, "Extra", "Solo en el segundo archivo"] in columns
    assert book["Filtros"]["A2"].value == "Zona = A"


def test_compare_workbook_counts_without_columns_sheet():
    frame = _comparison_frame()
    content = build_compare_workbook(frame, labels=["Oct", "Nov"], money=False)
    book = load_workbook(io.BytesIO(content))
    assert book.sheetnames == ["Comparación", "Filtros"]
    assert book["Comparación"]["B3"].number_format == "#,##0"


def test_board_table_with_extra_percent_column_and_a_message():
    block = _piece("table", "Cortes", _comparison_frame(), pivot=True, money=True,
                   money_columns=["Oct", "Nov", "Diferencia"], percent_columns=["% variación"],
                   blank_text={"% variación": "—"})
    lost = _piece("table", "Sin archivo", None, message="Vuelve a subir el segundo archivo en Comparar cortes.")
    ws = _board([block, lost])["Tablero"]
    values = [[c.value for c in row] for row in ws.iter_rows()]
    header = next(i for i, r in enumerate(values) if r[0] == "Zona")
    a_row = ws[header + 3]
    assert a_row[4].value == 0.5 and a_row[4].number_format == PERCENT_FORMAT
    assert a_row[1].number_format == MONEY_FORMAT
    # «—» where there is no base (group N is new), like the screen.
    assert ws[header + 2][0].value == "N" and ws[header + 2][4].value == "—"
    assert "Vuelve a subir el segundo archivo en Comparar cortes." in _rows(ws)


# --- Comentario de cada pieza (historia 13-7) --------------------------------


def test_board_comment_lines_go_under_each_block_only_with_text_and_as_text():
    wb = _board([
        _piece("kpi", "Saldo total", value=600.0, value_column="Saldo",
               comment={"what": "Subió 10 %", "next": "=SUMA(A1)"}),
        _piece("chart", "Pareto", _resumen(), "pareto", comment={"why": "Cliente nuevo"}),
        {"kind": "note", "title": "Nota", "text": "Solo nota"},
        _piece("table", "Sin comentario", _resumen(), "pareto"),
    ])
    ws = wb["Tablero"]
    values = _rows(ws)
    kpi = values.index("Saldo total")
    assert values[kpi + 2:kpi + 4] == ["Qué pasó: Subió 10 %", "Qué se hará: =SUMA(A1)"]
    assert "Por qué: " not in " ".join(str(v) for v in values[kpi:kpi + 4])
    # Never read as a formula.
    cell = ws.cell(row=kpi + 4, column=1)
    assert cell.data_type == "s"
    # The chart's comment goes after its padding: below the chart, never under it.
    pareto = values.index("Pareto")
    why = values.index("Por qué: Cliente nuevo")
    assert why - pareto >= BOARD_CHART_ROWS
    assert values.index("Nota") > why
    assert not any(str(v).startswith(("Qué pasó", "Por qué", "Qué se hará")) for v in values[values.index("Nota"):])


def test_board_comment_that_is_empty_or_not_a_dict_writes_nothing():
    wb = _board([
        _piece("kpi", "A", value=1.0, value_column="Saldo", comment={"what": "  ", "why": None}),
        _piece("kpi", "B", value=2.0, value_column="Saldo", comment="texto"),
    ])
    values = _rows(wb["Tablero"])
    assert not any(str(v).startswith(("Qué pasó", "Por qué", "Qué se hará")) for v in values)
