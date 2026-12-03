"""Columnas calculadas guiadas (historia 13-6): validación, plantillas pandas
y notas de celdas vacías, sobre DataFrames de prueba (nombres raros
incluidos) y los dos reportes reales (SICO_TEST_FILES=<carpeta>)."""
import io
import math
import os

import pandas as pd
import pytest

from app.notebook import computed_columns as cc
from app.notebook.compare_builder import SECOND_VARIABLE
from app.notebook.execution import build_namespace, execute_code

TODAY = "2026-12-02"


def _run(code, df, second=None):
    namespace = build_namespace()
    namespace["df"] = df
    if second is not None:
        namespace[SECOND_VARIABLE] = second
    result = execute_code(code, namespace)
    return result, namespace


def _apply(df, raw, previous=(), second=None, today=TODAY):
    defs = cc.normalize_definitions(raw, list(df.columns), today)
    result, namespace = _run(cc.build_apply_code("df", defs, list(previous), today), df, second)
    assert result["error"] is None, result["error"]
    notes, second_notes, created, _rest = cc.split_markers(result["stdout"])
    return namespace, notes, second_notes, created


def _def(name, op, a, b=None, **extra):
    d = {"name": name, "op": op, "a": a, "role": "metrica", "money": False, **extra}
    if b is not None:
        d["b"] = b
    return d


def _cartera():
    return pd.DataFrame({
        "Cliente": ["A", "B", "C", "D"],
        "Saldo": [100.0, 50.0, 30.0, None],
        "Valor": [80.0, 0.0, 10.0, 5.0],
        "F.Vencto": ["2026-11-02", "abc", "2026-12-10", None],
    })


# --- Validación ------------------------------------------------------------------


def test_name_rules_and_reserved_names():
    base = ["Saldo", "Valor"]
    for name, start in [
        ("", "Escribe un nombre"),
        ("   ", "Escribe un nombre"),
        ("x" * 61, "El nombre puede tener como máximo 60"),
        ("Saldo", "Ya hay una columna llamada «Saldo»"),
        ("  saldo ", "Ya hay una columna llamada «Saldo»"),
        ("total general", "«Total general» es un nombre"),
        ("Cantidad de filas", "«Cantidad de filas» es un nombre"),
        ("OTROS", "«Otros» es un nombre"),
        ("(vacío)", "«(vacío)» es un nombre"),
    ]:
        with pytest.raises(ValueError) as exc:
            cc.normalize_definitions([_def(name, "subtract", "Saldo", "Valor")], base)
        assert str(exc.value).startswith(start), (name, str(exc.value))
    ok = cc.normalize_definitions([_def("  Neto ", "subtract", "Saldo", "Valor")], base)
    assert ok[0]["name"] == "Neto"
    with pytest.raises(ValueError) as dup:
        cc.normalize_definitions([_def("Neto", "add", "Saldo", "Valor"), _def("NETO", "add", "Saldo", "Valor")], base)
    assert "«Neto»" in str(dup.value)


def test_operands_op_order_and_limit():
    base = ["Saldo", "Valor", "Fecha"]
    bad = [
        ([_def("x", "eval", "Saldo", "Valor")], "La fórmula no es válida"),
        ([_def("x", "subtract", "Saldo", "Saldo")], "Elige dos columnas distintas"),
        ([_def("x", "subtract", "Saldo", "NoExiste")], "La columna «NoExiste» no está"),
        ([_def("x", "add", "Saldo", None)], "La columna «None» no está"),
        ([_def("x", "days", "Fecha", until={"kind": "column", "column": "Fecha"})], "Elige dos columnas de fecha"),
        ([_def("x", "days", "Fecha", until={"kind": "date", "date": "2026-13-01"})], "La fecha de corte"),
        ([_def("x", "days", "Fecha", until={"kind": "ayer"})], "Falta elegir"),
        ([{**_def("x", "add", "Saldo", "Valor"), "role": "otro"}], "El uso de la columna"),
        ([{**_def("x", "add", "Saldo", "Valor"), "money": "si"}], "La marca «Es dinero»"),
        # Una calculada solo usa las anteriores, nunca una posterior.
        ([_def("x", "add", "y", "Valor"), _def("y", "add", "Saldo", "Valor")], "La columna «y» no está"),
        ([_def(f"c{i}", "add", "Saldo", "Valor") for i in range(cc.MAX_COMPUTED + 1)], "Puedes tener como máximo 20"),
        ("nada", "La lista de columnas calculadas"),
    ]
    for raw, start in bad:
        with pytest.raises(ValueError) as exc:
            cc.normalize_definitions(raw, base)
        assert str(exc.value).startswith(start), (raw, str(exc.value))
    chained = cc.normalize_definitions([_def("y", "add", "Saldo", "Valor"), _def("x", "divide", "y", "Valor")], base)
    assert [d["name"] for d in chained] == ["y", "x"]
    days = cc.normalize_definitions([_def("d", "days", "Fecha")], base)[0]
    assert days["until"] == {"kind": "today"} and "b" not in days


def test_describe_definition_in_plain_words():
    assert cc.describe_definition(_def("n", "subtract", "Saldo", "Valor")) == "Saldo − Valor"
    assert cc.describe_definition(_def("n", "add", "Saldo", "Valor")) == "Saldo + Valor"
    assert cc.describe_definition(_def("n", "divide", "Saldo", "Valor")) == "Saldo ÷ Valor"
    assert cc.describe_definition(_def("n", "percent", "Desc", "Venta")) == "Desc como % de Venta"
    today = _def("n", "days", "F.Vencto", until={"kind": "today"})
    assert cc.describe_definition(today, TODAY) == "Días desde F.Vencto hasta hoy (02/12/2026)"
    fixed = _def("n", "days", "F.Vencto", until={"kind": "date", "date": "2026-10-31"})
    assert cc.describe_definition(fixed) == "Días desde F.Vencto hasta el 31/10/2026"
    column = _def("n", "days", "Fecha", until={"kind": "column", "column": "F.Vencto"})
    assert cc.describe_definition(column) == "Días desde Fecha hasta F.Vencto"
    entry = cc.profile_entry({**_def("n", "days", "Fecha"), "until": {"kind": "today"}, "role": "dimension"}, TODAY)
    assert entry["type"] == "categorica" and entry["computed"] is True


# --- Plantillas ----------------------------------------------------------------------


def test_the_five_formulas_and_their_empty_cells():
    ns, notes, _s, _c = _apply(_cartera(), [
        _def("Neto", "subtract", "Saldo", "Valor"),
        _def("Suma", "add", "Saldo", "Valor"),
        _def("Razón", "divide", "Saldo", "Valor"),
        _def("Pct", "percent", "Valor", "Saldo"),
        _def("Días", "days", "F.Vencto"),
    ])
    df = ns["df"]
    assert list(df["Neto"].iloc[:3]) == [20.0, 50.0, 20.0] and math.isnan(df["Neto"].iloc[3])
    assert df["Razón"].iloc[0] == pytest.approx(1.25) and math.isnan(df["Razón"].iloc[1])
    assert df["Pct"].iloc[0] == pytest.approx(80.0)
    assert df["Días"].iloc[0] == 30 and math.isnan(df["Días"].iloc[1]) and df["Días"].iloc[2] == -8
    assert not any(pd.Series(df[c]).isin([float("inf"), float("-inf")]).any() for c in ["Razón", "Pct"])
    assert "«Razón»: 1 fila queda vacía porque Valor es 0" in notes
    assert "«Días»: 1 fila queda vacía porque F.Vencto no trae una fecha que se pueda leer" in notes
    assert "«Neto»: 1 fila queda vacía porque Saldo o Valor está vacía" in notes
    # Nada de lo auxiliar queda en la sesión.
    assert not [k for k in ns if k.startswith("_cc") or k.startswith("_a_fecha")]


def test_text_as_number_converts_and_counts_the_rest():
    df = pd.DataFrame({"Devolucion Neta": ["10", "N/D", "5.5", "abc"], "Venta Neta": [1.0, 2.0, 3.0, 4.0]})
    ns, notes, _s, _c = _apply(df, [_def("Total", "add", "Devolucion Neta", "Venta Neta")])
    total = ns["df"]["Total"]
    assert total.iloc[0] == 11.0 and total.iloc[2] == 8.5 and total.isna().sum() == 2
    assert notes == ["«Total»: 2 filas quedan vacías porque Devolucion Neta no trae un número"]


def test_strange_names_are_only_text():
    weird = "x'); import os #"
    df = pd.DataFrame({weird: [1.0, 2.0], "a\"b\nc": [3.0, 4.0], "Saldo $": [5.0, 6.0]})
    ns, _n, _s, _c = _apply(df, [
        _def("r'esta\"", "subtract", weird, "a\"b\nc"),
        _def("{df}", "percent", "r'esta\"", "Saldo $"),
    ])
    assert list(ns["df"]["r'esta\""]) == [-2.0, -2.0]
    assert ns["df"]["{df}"].iloc[0] == pytest.approx(-40.0)
    assert "os" not in ns


def test_apply_is_idempotent_and_replaces_the_previous_list():
    df = _cartera()
    first = [_def("Neto", "subtract", "Saldo", "Valor"), _def("Pct", "percent", "Neto", "Saldo")]
    ns, *_ = _apply(df, first)
    assert list(ns["df"].columns)[-2:] == ["Neto", "Pct"]
    defs = cc.normalize_definitions(first, list(_cartera().columns), TODAY)
    again = execute_code(cc.build_apply_code("df", defs, ["Neto", "Pct"], TODAY), ns)
    assert again["error"] is None and list(ns["df"].columns) == list(df.columns) + ["Neto", "Pct"]
    renamed = cc.normalize_definitions([_def("Saldo neto", "subtract", "Saldo", "Valor")], list(_cartera().columns))
    execute_code(cc.build_apply_code("df", renamed, ["Neto", "Pct"], TODAY), ns)
    assert list(ns["df"].columns) == list(df.columns) + ["Saldo neto"]
    execute_code(cc.build_apply_code("df", [], ["Saldo neto"], TODAY), ns)
    assert list(ns["df"].columns) == list(df.columns)


def test_all_or_nothing_when_a_column_is_missing_in_the_session():
    df = _cartera()
    defs = cc.normalize_definitions(
        [_def("Neto", "subtract", "Saldo", "Valor"), _def("Malo", "add", "Saldo", "Otra")],
        list(df.columns) + ["Otra"], TODAY,
    )
    result, ns = _run(cc.build_apply_code("df", defs, [], TODAY), df)
    assert result["error"] is not None
    assert list(ns["df"].columns) == list(_cartera().columns)  # «Neto» tampoco quedó


def test_preview_does_not_touch_the_session():
    df = _cartera()
    defs = cc.normalize_definitions([_def("Neto", "subtract", "Saldo", "Valor"), _def("Días", "days", "F.Vencto")],
                                    list(df.columns), TODAY)
    result, ns = _run(cc.build_preview_code("df", defs, 1, TODAY), df)
    assert result["error"] is None
    assert list(ns["df"].columns) == list(_cartera().columns)
    records = result["result_records"]
    assert records[0] == {"a": "2026-11-02", "resultado": 30.0}
    assert records[1]["resultado"] is None
    notes, *_ = cc.split_markers(result["stdout"])
    assert cc.preview_note_lines(notes, "Días")[0].startswith("1 fila queda vacía porque F.Vencto")
    assert not [k for k in ns if k.startswith("_cc")]


def test_days_until_a_fixed_date_or_another_column():
    df = pd.DataFrame({"Fecha": pd.to_datetime(["2026-10-01", "2026-10-15"]), "Vence": ["2026-10-31", "2026-10-10"]})
    ns, *_ = _apply(df, [
        _def("Al corte", "days", "Fecha", until={"kind": "date", "date": "2026-10-31"}),
        _def("Plazo", "days", "Fecha", until={"kind": "column", "column": "Vence"}),
    ])
    assert list(ns["df"]["Al corte"]) == [30.0, 16.0]
    assert list(ns["df"]["Plazo"]) == [30.0, -5.0]


def test_second_cut_gets_the_columns_it_can_and_says_which_not():
    df = _cartera()
    second = pd.DataFrame({"Cliente": ["A"], "Saldo": [10.0], "F.Vencto": ["2026-12-01"]})
    second.attrs["sico_columnas"] = {"x": 1}
    ns, _n, second_notes, created = _apply(df, [
        _def("Neto", "subtract", "Saldo", "Valor"),
        _def("Doble", "add", "Neto", "Saldo"),
        _def("Días", "days", "F.Vencto"),
    ], second=second)
    assert created == ["Días"]
    assert list(ns[SECOND_VARIABLE].columns) == ["Cliente", "Saldo", "F.Vencto", "Días"]
    assert ns[SECOND_VARIABLE].attrs.get("sico_columnas") == {"x": 1}
    assert any("«Neto»" in n and "Valor" in n for n in second_notes)
    assert any("«Doble»" in n for n in second_notes)
    # Sin segundo corte no se imprime nada de él.
    _ns, _n2, none_notes, none_created = _apply(_cartera(), [_def("Neto", "subtract", "Saldo", "Valor")])
    assert none_created is None and none_notes == []


def test_second_code_alone_for_a_second_file_loaded_later():
    defs = cc.normalize_definitions([_def("Neto", "subtract", "Saldo", "Valor")], ["Saldo", "Valor"], TODAY)
    second = pd.DataFrame({"Saldo": [5.0], "Valor": [1.0]})
    result, ns = _run(cc.build_second_code(defs, TODAY), pd.DataFrame(), second)
    assert result["error"] is None
    assert ns[SECOND_VARIABLE]["Neto"].iloc[0] == 4.0
    assert cc.split_markers(result["stdout"])[2] == ["Neto"]


# --- Revisión (triage 13-6) -----------------------------------------------------------


def test_each_empty_row_is_counted_once_and_empty_end_dates_have_a_note():
    df = pd.DataFrame({
        "A": [None, "x", 4.0, 6.0],
        "B": [0.0, None, 0.0, 3.0],
        "Inicio": ["2026-10-01", None, "2026-10-01", "2026-10-01"],
        "Vence": ["2026-10-31", "2026-10-31", None, "zzz"],
    })
    ns, notes, _s, _c = _apply(df, [
        _def("R", "divide", "A", "B"),
        _def("Plazo", "days", "Inicio", until={"kind": "column", "column": "Vence"}),
    ])
    r_notes = [n for n in notes if n.startswith("«R»")]
    counted = sum(int(n.split(": ")[1].split(" ")[0]) for n in r_notes)
    assert counted == int(ns["df"]["R"].isna().sum()) == 3
    assert "«R»: 2 filas quedan vacías porque A o B está vacía" in r_notes
    assert "«R»: 1 fila queda vacía porque B es 0" in r_notes
    assert "«Plazo»: 1 fila queda vacía porque Vence está vacía" in notes
    assert "«Plazo»: 1 fila queda vacía porque Inicio está vacía" in notes
    assert "«Plazo»: 1 fila queda vacía porque Vence no trae una fecha que se pueda leer" in notes
    assert int(ns["df"]["Plazo"].isna().sum()) == 3


def test_line_breaks_in_column_names_do_not_split_the_notes():
    df = pd.DataFrame({"Valor\nneto": [1.0, None], "Base": [2.0, 0.0]})
    ns, notes, _s, _c = _apply(df, [_def("Razón", "divide", "Valor\nneto", "Base")])
    assert notes == ["«Razón»: 1 fila queda vacía porque Valor neto o Base está vacía"]
    defs = cc.normalize_definitions([_def("Razón", "divide", "Valor\nneto", "Base")], list(df.columns), TODAY)
    result, _ns = _run(cc.build_preview_code("df", defs, 0, TODAY), df)
    preview_notes, _sn, _cr, rest = cc.split_markers(result["stdout"])
    assert cc.preview_note_lines(preview_notes, "Razón") == ["1 fila queda vacía porque Valor neto o Base está vacía"]
    assert rest == []
    with pytest.raises(ValueError) as exc:
        cc.normalize_definitions([_def("a\nb", "add", "Valor\nneto", "Base")], list(df.columns))
    assert str(exc.value) == "El nombre no puede tener saltos de línea ni tabulaciones."


class _Boom(pd.DataFrame):
    """Un segundo corte que falla al preparar sus calculadas."""

    @property
    def _constructor(self):
        return _Boom

    def drop(self, *args, **kwargs):
        raise RuntimeError("falla del segundo corte")


def test_a_failure_in_the_second_cut_changes_neither_table():
    df = _cartera()
    defs = cc.normalize_definitions([_def("Neto", "subtract", "Saldo", "Valor")], list(df.columns), TODAY)
    second = _Boom({"Saldo": [1.0], "Valor": [2.0]})
    result, ns = _run(cc.build_apply_code("df", defs, [], TODAY), df, second)
    assert result["error"] is not None
    assert list(ns["df"].columns) == list(_cartera().columns)
    assert list(ns[SECOND_VARIABLE].columns) == ["Saldo", "Valor"]
    assert not [k for k in ns if k.startswith("_cc") or k.startswith("_a_fecha")]


def test_a_failed_preview_leaves_nothing_in_the_session():
    df = _cartera()
    defs = cc.normalize_definitions([_def("Neto", "subtract", "Saldo", "Valor")], list(df.columns) + ["Otra"], TODAY)
    defs[0]["b"] = "Otra"
    result, ns = _run(cc.build_preview_code("df", defs, 0, TODAY), df)
    assert result["error"] is not None
    assert not [k for k in ns if k.startswith("_cc") or k.startswith("_a_fecha")]


def test_the_second_file_keeps_its_own_column_with_the_same_name():
    df = _cartera()
    second = pd.DataFrame({"Saldo": [10.0], "Valor": [4.0], "Neto": [999.0]})
    ns, _n, second_notes, created = _apply(df, [
        _def("Neto", "subtract", "Saldo", "Valor"), _def("Suma", "add", "Saldo", "Valor"),
    ], second=second)
    assert created == ["Suma"] and ns[SECOND_VARIABLE]["Neto"].iloc[0] == 999.0
    assert any("«Neto»" in n and "ya trae una columna" in n for n in second_notes)
    # Al volver a aplicar (renombrada o borrada) solo se quitan las que se le crearon.
    defs = cc.normalize_definitions([_def("Otra", "add", "Saldo", "Valor")], list(_cartera().columns), TODAY)
    again = execute_code(cc.build_apply_code("df", defs, ["Neto", "Suma"], TODAY), ns)
    assert again["error"] is None
    assert list(ns[SECOND_VARIABLE].columns) == ["Saldo", "Valor", "Neto", "Otra"]
    assert ns[SECOND_VARIABLE]["Neto"].iloc[0] == 999.0


# --- Los dos archivos reales -----------------------------------------------------------


def _real(name):
    folder = os.environ.get("SICO_TEST_FILES", "")
    path = os.path.join(folder, name)
    if not folder or not os.path.exists(path):
        pytest.skip("Archivos reales de prueba no disponibles (SICO_TEST_FILES).")
    from app.data_access.excel_profiler import profile_excel

    class _Subida:
        def __init__(self, filename, stream):
            self.filename = filename
            self._stream = stream

        def __getattr__(self, attr):
            return getattr(self._stream, attr)

    with open(path, "rb") as fh:
        return profile_excel(_Subida(name, io.BytesIO(fh.read())))["dataframe"]


def test_real_cartera_subtract_divide_and_days():
    df = _real("cxc_rptvzd_ADMON.xls")
    ns, notes, *_ = _apply(df, [
        _def("Saldo − Valor", "subtract", "Saldo", "Valor"),
        _def("Saldo ÷ Valor", "divide", "Saldo", "Valor"),
        _def("Días desde F.Vencto hasta hoy", "days", "F.Vencto"),
    ])
    out = ns["df"]
    assert len(out) == 519 and out["Saldo − Valor"].notna().sum() == 519
    zeros = int((pd.to_numeric(df["Valor"], errors="coerce") == 0).sum())
    assert out["Saldo ÷ Valor"].isna().sum() == zeros
    assert f"«Saldo ÷ Valor»: {zeros} filas quedan vacías porque Valor es 0" in notes
    assert list(out["Días desde F.Vencto hasta hoy"].iloc[:2]) == [198.0, 167.0]


def test_real_proveedor_percent_and_text_as_number():
    df = _real("est_proveedorvdart_admon.xls")
    ns, notes, *_ = _apply(df, [
        _def("Valor Descuento como % de Valor Gravado", "percent", "Valor Descuento", "Valor Gravado"),
        _def("Devolucion Neta + Venta Neta", "add", "Devolucion Neta", "Venta Neta"),
    ])
    out = ns["df"]
    pct = out["Valor Descuento como % de Valor Gravado"]
    gravado = pd.to_numeric(df["Valor Gravado"], errors="coerce")
    descuento = pd.to_numeric(df["Valor Descuento"], errors="coerce")
    expected = (descuento / gravado.where(gravado != 0) * 100)
    assert pct.fillna(-1).tolist() == pytest.approx(expected.fillna(-1).tolist())
    total = out["Devolucion Neta + Venta Neta"]
    numbers = pd.to_numeric(df["Devolucion Neta"], errors="coerce") + pd.to_numeric(df["Venta Neta"], errors="coerce")
    assert total.fillna(0).sum() == pytest.approx(numbers.fillna(0).sum())
