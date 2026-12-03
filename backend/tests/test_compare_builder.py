"""«Comparar cortes» (historia 13-4): compare_builder, run like the worker
runs it (execution.execute_code over a namespace with `df` and, in file
mode, `df_corte_2`)."""
import json
import os

import pandas as pd
import pytest

from app.notebook.chart_builder import money_columns
from app.notebook.compare_builder import (
    COMPARE_MAX_ROWS,
    COMPARE_SCRATCH,
    PROBLEM_PREFIX,
    SECOND_VARIABLE,
    SUMMARY_PREFIX,
    board_compare_lines,
    build_compare_code,
    build_compare_export_code,
    match_columns,
    name_key,
    period_label,
    problem_message,
    validate_compare,
)
from app.notebook.table_builder import NOTICE_PREFIX


def _run(code, df, second=None, extra=None):
    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = df
    if second is not None:
        namespace[SECOND_VARIABLE] = second
    namespace.update(extra or {})
    result = execute_code(code, namespace)
    assert result["error"] is None, result["error"]
    return result, namespace


def _leftovers(namespace):
    return sorted(k for k in namespace if k.startswith("_") and k not in ("__builtins__", "__import__"))


def _sel(**overrides):
    payload = {"mode": "file", "dimension": "Zona", "valueColumn": "Saldo", "agg": "sum", "labels": ["Oct", "Nov"]}
    payload.update(overrides)
    selection, problem = validate_compare(payload)
    assert problem is None, problem
    return selection


def _marker(stdout, prefix):
    lines = [l for l in stdout.splitlines() if l.startswith(prefix)]
    return json.loads(lines[0][len(prefix):]) if lines else None


def _notices(stdout):
    return [l[len(NOTICE_PREFIX):] for l in stdout.splitlines() if l.startswith(NOTICE_PREFIX)]


def _by_group(records, key="Zona"):
    return {r[key]: r for r in records}


def _matrix_frames():
    first = pd.DataFrame({
        "Zona": ["A", "Gone", "Neg", "Cero", "Igual"],
        "Saldo": [100.0, 40.0, -100.0, 0.0, 70.0],
    })
    second = pd.DataFrame({
        "Zona": ["A", "New", "Neg", "Cero", "Igual"],
        "Saldo": [150.0, 80.0, -50.0, 30.0, 70.0],
    })
    return first, second


# --- Matriz -------------------------------------------------------------------


def test_matrix_rows_values_change_and_state():
    first, second = _matrix_frames()
    result, namespace = _run(build_compare_code("df", [], _sel()), first, second)
    rows = _by_group(result["result_records"])
    assert rows["A"] == {"Zona": "A", "Oct": "$ 100", "Nov": "$ 150", "Diferencia": "$ 50", "% variación": "50,0 %",
                         "Cambio": "▲ Sube", "Estado": "En ambos"}
    assert (rows["New"]["Oct"], rows["New"]["Nov"], rows["New"]["Diferencia"], rows["New"]["% variación"],
            rows["New"]["Cambio"], rows["New"]["Estado"]) == ("$ 0", "$ 80", "$ 80", "—", "▲ Sube", "Nuevo")
    assert (rows["Gone"]["Diferencia"], rows["Gone"]["% variación"], rows["Gone"]["Cambio"], rows["Gone"]["Estado"]) == (
        "$ -40", "-100,0 %", "▼ Baja", "Ya no está")
    # Negative base: % over |corte 1|; zero base: "—"; equal: 0 %.
    assert (rows["Neg"]["Diferencia"], rows["Neg"]["% variación"], rows["Neg"]["Cambio"]) == ("$ 50", "50,0 %", "▲ Sube")
    assert (rows["Cero"]["Diferencia"], rows["Cero"]["% variación"], rows["Cero"]["Estado"]) == ("$ 30", "—", "En ambos")
    assert (rows["Igual"]["Diferencia"], rows["Igual"]["% variación"], rows["Igual"]["Cambio"]) == (
        "$ 0", "0,0 %", "= Igual")
    # Ordered by |Diferencia|, Total general last and it adds up to the peso.
    assert [r["Zona"] for r in result["result_records"]][-1] == "Total general"
    total = result["result_records"][-1]
    assert (total["Oct"], total["Nov"], total["Diferencia"], total["Estado"]) == ("$ 110", "$ 280", "$ 170", "")
    assert [r["Zona"] for r in result["result_records"][:2]] == ["New", "A"]
    summary = _marker(result["stdout"], SUMMARY_PREFIX)
    assert summary["nuevos"] == 1 and summary["yaNoEstan"] == 1 and summary["enAmbos"] == 4
    assert summary["diferencia"] == summary["total2"] - summary["total1"] == 170
    assert any("solo está en «Nov» (Nuevo)" in n for n in _notices(result["stdout"]))
    assert any("solo está en «Oct» (Ya no está)" in n for n in _notices(result["stdout"]))
    assert _leftovers(namespace) == []
    assert SECOND_VARIABLE in namespace  # the second file stays


def test_total_adds_up_with_float_noise():
    first = pd.DataFrame({"Zona": ["A", "B", "C"], "Saldo": [0.1, 0.2, 0.3]})
    second = pd.DataFrame({"Zona": ["A", "B", "C"], "Saldo": [0.2, 0.2, 0.3000000000001]})
    _r, namespace = _run(build_compare_export_code("df", [], _sel()), first, second)
    frame = namespace["_xl_cmp"]
    total = frame.iloc[-1]
    assert total["Diferencia"] == pytest.approx(total["Nov"] - total["Oct"])
    assert frame.set_index("Zona").loc["B", "Cambio"] == "= Igual"
    assert frame.set_index("Zona").loc["C", "Cambio"] == "= Igual"


def test_value_as_text_counts_as_empty_with_a_notice():
    first = pd.DataFrame({"Zona": ["A", "B", "C"], "Saldo": [1.0, 2.0, 3.0]})
    second = pd.DataFrame({"Zona": ["A", "B", "C", "D"], "Saldo": ["N/D", "N/D", 5.0, "N/D"]})
    result, _ns = _run(build_compare_code("df", [], _sel()), first, second)
    assert "En «Nov», 3 celdas de «Saldo» no son número: cuentan como vacías." in _notices(result["stdout"])
    rows = _by_group(result["result_records"])
    assert rows["A"]["Nov"] == "$ 0" and rows["C"]["Nov"] == "$ 5"


def test_count_rows_and_no_money():
    first, second = _matrix_frames()
    result, _ns = _run(build_compare_code("df", [], _sel(valueColumn=None, agg="count")), first, second)
    total = result["result_records"][-1]
    assert (total["Oct"], total["Nov"], total["Diferencia"]) == ("5", "5", "0")
    assert _marker(result["stdout"], SUMMARY_PREFIX)["dinero"] is False


def test_filters_apply_to_both_cuts_and_problems():
    first = pd.DataFrame({"Zona": ["A", "A", "B"], "Vendedor": ["x", "y", "x"], "Saldo": [10.0, 20.0, 30.0]})
    second = pd.DataFrame({"Zona": ["A", "A", "B"], "Vendedor": ["x", "y", "y"], "Saldo": [11.0, 21.0, 31.0]})
    filters = [{"column": "Vendedor", "values": ["x"]}]
    result, _ns = _run(build_compare_code("df", filters, _sel()), first, second)
    rows = _by_group(result["result_records"])
    assert rows["A"]["Oct"] == "$ 10" and rows["A"]["Nov"] == "$ 11"
    assert rows["B"]["Estado"] == "Ya no está"
    # A filter on a column the second file doesn't have: blocked with its name.
    blocked, _ns = _run(build_compare_code("df", [{"column": "Ciudad", "values": ["x"]}], _sel()),
                        first.assign(Ciudad="x"), second)
    assert _marker(blocked["stdout"], PROBLEM_PREFIX) == {"tipo": "filtro", "columna": "Ciudad"}
    assert blocked["result_records"] is None
    # The dimension / value not in the second file.
    missing, _ns = _run(build_compare_code("df", [], _sel()), first, second.drop(columns=["Saldo"]))
    assert _marker(missing["stdout"], PROBLEM_PREFIX) == {"tipo": "columna", "columna": "Saldo"}
    # The second file is not in the session.
    lost, namespace = _run(build_compare_code("df", [], _sel()), first)
    assert _marker(lost["stdout"], PROBLEM_PREFIX) == {"tipo": "sin_corte_2"}
    assert _leftovers(namespace) == []
    assert problem_message({"tipo": "sin_corte_2"})[0] == 409
    assert problem_message({"tipo": "columna", "columna": "X"}) == (400, "La columna «X» no está en el segundo archivo.")
    assert "«Ciudad»" in problem_message({"tipo": "filtro", "columna": "Ciudad"})[1]


def test_swap_takes_the_second_file_as_corte_1():
    first, second = _matrix_frames()
    result, _ns = _run(build_compare_code("df", [], _sel(swap=True, labels=["Nov", "Oct"])), first, second)
    rows = _by_group(result["result_records"])
    assert rows["A"]["Nov"] == "$ 150" and rows["A"]["Diferencia"] == "$ -50"
    assert rows["New"]["Estado"] == "Ya no está" and rows["Gone"]["Estado"] == "Nuevo"


def test_periods_of_one_date_column():
    df = pd.DataFrame({
        "Zona": ["A", "A", "B", "B", "C"],
        "Fecha": ["03/10/2026", "28/10/2026", "02/11/2026", "texto", "20/11/2026"],
        "Saldo": [10.0, 5.0, 7.0, 99.0, 4.0],
    })
    selection = _sel(mode="dates", dateColumn="Fecha", labels=[],
                     periods=[{"from": "2026-10-01", "to": "2026-10-31"}, {"from": "2026-11-01", "to": "2026-11-30"}])
    assert selection["labels"] == ["2026-10", "2026-11"]
    result, namespace = _run(build_compare_code("df", [], selection), df)
    rows = _by_group(result["result_records"])
    assert rows["A"]["2026-10"] == "$ 15" and rows["A"]["Estado"] == "Ya no está"
    assert rows["B"]["2026-11"] == "$ 7" and rows["C"]["Estado"] == "Nuevo"
    assert "1 fila sin fecha reconocible en «Fecha» quedó fuera de los dos periodos." in _notices(result["stdout"])
    assert _leftovers(namespace) == []


def test_date_dimension_groups_by_month():
    first = pd.DataFrame({"Fecha": pd.to_datetime(["2026-01-05", "2026-01-20", None]), "Saldo": [1.0, 2.0, 3.0]})
    second = pd.DataFrame({"Fecha": pd.to_datetime(["2026-01-07", "2026-02-01", None]), "Saldo": [5.0, 1.0, 3.0]})
    result, _ns = _run(build_compare_code("df", [], _sel(dimension="Fecha"), date_columns=["Fecha"]), first, second)
    rows = _by_group(result["result_records"], "Fecha")
    assert set(rows) == {"2026-01", "2026-02", "(sin fecha)", "Total general"}
    assert rows["2026-01"]["Oct"] == "$ 3" and rows["2026-01"]["Nov"] == "$ 5"


def test_many_groups_cap_on_screen_but_not_in_excel():
    first = pd.DataFrame({"Zona": [f"Z{i:03d}" for i in range(600)], "Saldo": [float(i) for i in range(600)]})
    second = first.assign(Saldo=first["Saldo"] * 2)
    result, _ns = _run(build_compare_code("df", [], _sel()), first, second)
    assert len(result["result_records"]) == COMPARE_MAX_ROWS + 1
    assert result["result_records"][-1]["Zona"] == "Total general"
    assert any("Hay 600 valores de Zona" in n for n in _notices(result["stdout"]))
    exported, namespace = _run(build_compare_export_code("df", [], _sel()), first, second)
    assert len(namespace["_xl_cmp"]) == 601
    # The Excel brings every group: it never says "muestro los 199".
    assert not any("muestro" in n for n in _notices(exported["stdout"]))


def test_odd_names_go_through_repr():
    dim = "Zo'na \"x\" {a}\nb"
    value = "Sal{do} 'neto'"
    first = pd.DataFrame({dim: ["Total general", "B"], value: [1.0, 2.0]})
    second = pd.DataFrame({dim: ["Total general", "C"], value: [4.0, 3.0]})
    selection = _sel(dimension=dim, valueColumn=value, labels=["Diferencia", "a'b\"{c}"])
    assert selection["labels"] == ["Diferencia (corte)", "a'b\"{c}"]
    with money_columns([value]):
        result, namespace = _run(build_compare_code("df", [{"column": dim, "values": ["Total general", "B", "C"]}],
                                                    selection), first, second)
    rows = _by_group(result["result_records"], dim)
    # A real "Total general" key never clashes with the totals row.
    assert rows["Total general (dato)"]["Diferencia"] == "$ 3"
    assert _leftovers(namespace) == []


def test_board_lines_keep_the_board_filtered_rows():
    first, second = _matrix_frames()
    marker = pd.DataFrame({"x": [1]})
    code = "\n".join(board_compare_lines("df", [{"column": "Zona", "values": ["A"]}], _sel(), "_xl_p0", "_xl_c0"))
    _r, namespace = _run(code, first, second, extra={"_filtrado": marker})
    assert namespace["_filtrado"] is marker
    assert namespace["_xl_c0"] is None and list(namespace["_xl_p0"]["Zona"]) == ["A", "Total general"]
    _r, namespace = _run(code, first, second)
    assert "_filtrado" not in namespace


# --- Emparejar columnas y validar ---------------------------------------------


def test_name_key_and_match_columns():
    assert name_key("  Razón   Social ") == name_key("razon social")
    result = match_columns([" Saldo", "Razón", "Zona", "Solo1"], ["saldo", "Razon", "Zona", "Extra"])
    assert result["renombres"] == {"saldo": " Saldo", "Razon": "Razón"}
    assert [p["primero"] for p in result["emparejadas"]] == [" Saldo", "Razón", "Zona"]
    assert result["solo_1"] == ["Solo1"] and result["solo_2"] == ["Extra"]
    assert result["pocas"] is False
    few = match_columns(["A", "B", "C"], ["A", "x", "y"])
    assert few["pocas"] is True
    # Exact name wins over a normalized one; never by position.
    exact = match_columns(["saldo", "Saldo"], ["Saldo", "SALDO"])
    assert exact["renombres"] == {"SALDO": "saldo"}
    assert match_columns(["A", "B"], ["X", "Y"])["emparejadas"] == []


def test_validate_compare_rules():
    assert validate_compare({"mode": "x", "dimension": "Z"})[1] == "La forma de comparar no es válida."
    assert validate_compare({"dimension": "Z", "agg": "mean", "valueColumn": "S"})[1].startswith("Solo se puede")
    assert validate_compare({"dimension": "Z", "agg": "sum"})[1].startswith("Falta elegir el valor")
    assert validate_compare({"dimension": "Z", "agg": "count", "valueColumn": "S"})[0]["value"] is None
    crossing = validate_compare({"dimension": "Z", "agg": "count", "mode": "dates", "dateColumn": "F",
                                 "periods": [{"from": "2026-10-01", "to": "2026-11-05"},
                                             {"from": "2026-11-01", "to": "2026-11-30"}]})
    assert crossing[1].startswith("Los periodos se cruzan")
    same = validate_compare({"dimension": "Z", "agg": "count", "labels": ["Mes", "Mes"]})[0]
    assert same["labels"] == ["Mes (1)", "Mes (2)"]
    long = validate_compare({"dimension": "Z", "agg": "count", "labels": ["x" * 60, ""]})[0]
    assert len(long["labels"][0]) == 40 and long["labels"][1] == "Segundo archivo"
    assert validate_compare({"dimension": "Estado", "agg": "count"})[0]["dim_label"] == "Estado (grupo)"
    assert period_label("2026-10-01", "2026-10-31") == "2026-10"
    assert period_label("2026-10-01", "2026-10-15") == "01/10/2026 a 15/10/2026"
    assert period_label("2026-02-01", "2026-02-28") == "2026-02"


# --- Los dos archivos reales --------------------------------------------------


_REAL = [
    ("cxc_rptvzd_ADMON.xls", "Zona", "Saldo"),
    ("est_proveedorvdart_admon.xls", "Proveedor Descripcion", "Venta Neta"),
]


@pytest.mark.parametrize("archivo, dimension, valor", _REAL)
def test_real_reports_against_a_derived_second_cut(archivo, dimension, valor):
    """Corte 2 derived from each real report: rows removed, values changed
    and headers with other capitals (optional: SICO_TEST_FILES=<folder>)."""
    import io

    folder = os.environ.get("SICO_TEST_FILES", "")
    path = os.path.join(folder, archivo)
    if not folder or not os.path.exists(path):
        pytest.skip("Archivos reales de prueba no disponibles (SICO_TEST_FILES).")
    from app.data_access.excel_profiler import profile_excel

    class _Subida:
        def __init__(self, name, stream):
            self.filename = name
            self._stream = stream

        def __getattr__(self, name):
            return getattr(self._stream, name)

    with open(path, "rb") as fh:
        df = profile_excel(_Subida(archivo, io.BytesIO(fh.read())))["dataframe"]
    raw = df.iloc[10:].copy()
    raw[valor] = pd.to_numeric(raw[valor], errors="coerce") * 1.1
    raw.columns = [str(c).upper() for c in raw.columns]
    matching = match_columns(list(df.columns), list(raw.columns))
    assert not matching["solo_1"] and not matching["pocas"]
    second = raw.rename(columns=matching["renombres"])
    result, namespace = _run(build_compare_export_code("df", [], _sel(dimension=dimension, valueColumn=valor)), df, second)
    frame = namespace["_xl_cmp"]
    total = frame.iloc[-1]
    expected_1 = pd.to_numeric(df[valor], errors="coerce").sum()
    expected_2 = pd.to_numeric(second[valor], errors="coerce").sum()
    assert total["Oct"] == pytest.approx(expected_1) and total["Nov"] == pytest.approx(expected_2)
    assert total["Diferencia"] == pytest.approx(total["Nov"] - total["Oct"], abs=1e-5)
    assert frame.iloc[:-1]["Diferencia"].sum() == pytest.approx(total["Diferencia"], abs=1e-3)


# --- Revisión (13-4) ------------------------------------------------------------


def test_period_end_day_with_a_time_is_inside_and_rows_without_date_are_plural():
    df = pd.DataFrame({
        "Zona": ["A", "A", "B", "B", "B"],
        "Fecha": pd.to_datetime(["2026-10-31 18:30", "2026-11-30 23:00", "2026-10-01", None, None]),
        "Saldo": [10.0, 4.0, 2.0, 1.0, 1.0],
    })
    selection = _sel(mode="dates", dateColumn="Fecha", labels=[],
                     periods=[{"from": "2026-10-01", "to": "2026-10-31"}, {"from": "2026-11-01", "to": "2026-11-30"}])
    result, _ns = _run(build_compare_code("df", [], selection, date_columns=["Fecha"]), df)
    rows = _by_group(result["result_records"])
    assert rows["A"]["2026-10"] == "$ 10" and rows["A"]["2026-11"] == "$ 4"
    assert "2 filas sin fecha reconocible en «Fecha» quedaron fuera de los dos periodos." in _notices(result["stdout"])


def test_label_equal_to_the_renamed_dimension_never_clashes():
    first, second = _matrix_frames()
    selection = _sel(labels=["Zona (grupo)", "Zona"])
    assert selection["dim_label"] not in selection["labels"]
    assert selection["dim_label"] not in ("Diferencia", "% variación", "Cambio", "Estado")
    _r, namespace = _run(build_compare_export_code("df", [], selection), first, second)
    assert namespace["_xl_cmp_problema"] is None
    assert list(namespace["_xl_cmp"].columns)[:3] == [selection["dim_label"], "Zona (grupo)", "Zona"]
    code = "\n".join(board_compare_lines("df", [], selection, "_xl_p0", "_xl_c0"))
    _r, namespace = _run(code, first, second)
    assert len(namespace["_xl_p0"]) == 7  # 6 groups + "Total general"


def test_labels_with_a_suffix_keep_the_40_character_limit():
    long = "x" * 40
    assert all(len(l) <= 40 for l in _sel(labels=[long, long])["labels"])
    labels = _sel(labels=[long, long])["labels"]
    assert labels[0] != labels[1] and labels[0].endswith(" (1)") and labels[1].endswith(" (2)")
    assert _sel(labels=["Diferencia", "Nov"])["labels"][0] == "Diferencia (corte)"


def test_a_base_that_is_zero_with_float_noise_has_no_percentage():
    first = pd.DataFrame({"Zona": ["A", "A", "B"], "Saldo": [100.1, -100.1, 5.0]})
    second = pd.DataFrame({"Zona": ["A", "B"], "Saldo": [30.0, 5.0]})
    result, _ns = _run(build_compare_code("df", [], _sel()), first, second)
    rows = _by_group(result["result_records"])
    assert rows["A"]["% variación"] == "—"
    _r, namespace = _run(build_compare_export_code("df", [], _sel()), first, second)
    assert pd.isna(namespace["_xl_cmp"].set_index("Zona").loc["A", "% variación"])
