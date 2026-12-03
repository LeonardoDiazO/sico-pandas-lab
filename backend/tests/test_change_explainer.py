"""«Explicar este cambio» (historia 13-5): change_explainer, ejecutado como lo
ejecuta el worker (execution.execute_code sobre un namespace con `df` y,
con dos archivos, `df_corte_2`), y la ruta /explain-change."""
import io
import json
import os

import pandas as pd
import pytest

from app.notebook.change_explainer import (
    MAX_DIMENSIONS,
    MAX_GROUPS,
    MAX_LEADER_TEXT,
    MEAN_MESSAGE,
    PROBLEM_PREFIX,
    REASON_LIMIT,
    REASON_NO_ROWS,
    RESULT_PREFIX,
    ExplainChangeError,
    assemble,
    build_code_for,
    build_explain_change_code,
    problem_message,
    validate_explain,
)
from app.notebook.compare_builder import SECOND_VARIABLE

_CAUSAL = ("porque", "debido a", "causa de", "por culpa")


def _namespace(df, second=None):
    from app.notebook.execution import build_namespace

    namespace = build_namespace()
    namespace["df"] = df
    if second is not None:
        namespace[SECOND_VARIABLE] = second
    return namespace


def _run(df, second=None, before=None, after=None, values=("Saldo",), agg="sum", dims=("Zona", "Vendedor")):
    from app.notebook.execution import execute_code

    before = before or {"variable": "df", "label": "Oct"}
    after = after or {"variable": SECOND_VARIABLE if second is not None else "df", "label": "Nov"}
    namespace = _namespace(df, second)
    keys = set(namespace)
    code = build_explain_change_code(before, after, list(values), agg, list(dims))
    result = execute_code(code, namespace)
    assert result["error"] is None, result["error"]
    return result, namespace, keys


def _explained(*args, **kwargs):
    result, namespace, keys = _run(*args, **kwargs)
    lines = [l for l in result["stdout"].splitlines() if l.startswith(RESULT_PREFIX)]
    assert lines, result["stdout"]
    data = assemble(json.loads(lines[0][len(RESULT_PREFIX):]), result["result_records"])
    assert set(namespace) == keys, "nada queda en la sesión"
    return data, result


def _dim(data, column):
    return next(d for d in data["dimensions"] if d["column"] == column)


def _cuadra(data):
    """Por columna: subidas + bajadas mostradas + el resto = cambio total."""
    for dim in data["dimensions"]:
        shown = sum(g["change"] for g in dim["ups"] + dim["downs"])
        assert shown + dim["rest"]["change"] == pytest.approx(data["change"], abs=1e-6)


def _oct():
    return pd.DataFrame({
        "Zona": ["COSTA", "COSTA", "NORTE", "SUR", "SUR"],
        "Vendedor": ["Ana", "Luis", "Ana", "Eva", "Luis"],
        "Saldo": [100.0, 50.0, 80.0, 40.0, 30.0],
    })


def _nov():
    return pd.DataFrame({
        "Zona": ["COSTA", "NORTE", "SUR", "SUR"],
        "Vendedor": ["Ana", "Ana", "Eva", "Pia"],
        "Saldo": [60.0, 50.0, 60.0, 30.0],
    })


# --- Matriz I/O ------------------------------------------------------------------


def test_two_files_orders_by_concentration_and_adds_up_to_the_peso():
    data, _r = _explained(_oct(), _nov())
    assert (data["before"], data["after"], data["change"]) == (300.0, 200.0, -100.0)
    assert data["changePct"] == pytest.approx(-100 / 3)
    zona = _dim(data, "Zona")
    # COSTA -90, NORTE -30, SUR +20 -> movimiento 140; 90 / 140 = 64 %.
    assert zona["concentration"] == pytest.approx(90 / 140 * 100)
    assert zona["leader"] == {"group": "COSTA", "change": -90.0}
    assert [g["group"] for g in zona["downs"]] == ["COSTA", "NORTE"]
    assert zona["ups"][0]["share"] == pytest.approx(-20.0)
    assert zona["downs"][0]["share"] == pytest.approx(90.0)
    concentrations = [d["concentration"] for d in data["dimensions"]]
    assert concentrations == sorted(concentrations, reverse=True)
    _cuadra(data)
    assert data["balanced"] is False and data["noChange"] is False


def test_two_periods_of_the_same_variable():
    df = pd.DataFrame({
        "Zona": ["A", "A", "B", "B"],
        "Vendedor": ["x", "y", "x", "y"],
        "Fecha": ["2026-01-10", "2026-02-11", "2026-01-20", "2026-02-02"],
        "Saldo": [10.0, 30.0, 5.0, 1.0],
    })
    before = {"variable": "df", "label": "2026-01", "filters": [{"column": "Fecha", "from": "2026-01-01", "to": "2026-01-31"}]}
    after = {"variable": "df", "label": "2026-02", "filters": [{"column": "Fecha", "from": "2026-02-01", "to": "2026-02-28"}]}
    data, _r = _explained(df, before=before, after=after)
    assert (data["before"], data["after"], data["change"]) == (15.0, 31.0, 16.0)
    assert data["labels"] == ["2026-01", "2026-02"]
    _cuadra(data)


def test_new_and_gone_values_are_marked():
    data, _r = _explained(_oct(), _nov())
    vendedor = _dim(data, "Vendedor")
    groups = {g["group"]: g for g in vendedor["ups"] + vendedor["downs"]}
    assert groups["Pia"]["state"] == "nuevo" and groups["Pia"]["before"] == 0.0
    assert groups["Luis"]["state"] == "ya_no_esta" and groups["Luis"]["after"] == 0.0
    assert groups["Ana"]["state"] == "ambos"


def test_balanced_change_has_no_share_of_the_change():
    first = pd.DataFrame({"Zona": ["A", "B"], "Vendedor": ["x", "y"], "Saldo": [100.0, 100.0]})
    second = pd.DataFrame({"Zona": ["A", "B"], "Vendedor": ["x", "y"], "Saldo": [110.0, 90.0]})
    data, _r = _explained(first, second)
    assert data["balanced"] is True and data["change"] == 0.0
    zona = _dim(data, "Zona")
    assert zona["ups"][0]["change"] == 10.0 and zona["downs"][0]["change"] == -10.0
    assert all(g["share"] is None for g in zona["ups"] + zona["downs"])
    assert zona["concentration"] == pytest.approx(50.0)


def test_almost_balanced_change_has_no_share_of_the_change():
    # Menos de medio peso.
    first = pd.DataFrame({"Zona": ["A", "B"], "Saldo": [100.0, 100.0]})
    data, _r = _explained(first, first.assign(Saldo=[110.0, 90.3]), dims=("Zona",))
    assert data["change"] == pytest.approx(0.3) and data["balanced"] is True
    assert all(g["share"] is None for g in _dim(data, "Zona")["ups"] + _dim(data, "Zona")["downs"])
    # Más de medio peso, pero menos del 1 % de lo que se movió (5 de 1.005).
    data, _r = _explained(first, first.assign(Saldo=[605.0, -400.0]), dims=("Zona",))
    assert data["change"] == pytest.approx(5.0) and data["balanced"] is True
    zona = _dim(data, "Zona")
    assert all(g["share"] is None for g in zona["ups"] + zona["downs"])
    assert zona["concentration"] == pytest.approx(505 / 1005 * 100)
    # Con 1 % o más del movimiento, sí hay % del cambio.
    data, _r = _explained(first, first.assign(Saldo=[160.0, 50.0]), dims=("Zona",))
    assert data["balanced"] is False and _dim(data, "Zona")["ups"][0]["share"] == pytest.approx(600.0)
    _cuadra(data)


def test_a_tie_puts_first_the_column_with_more_values():
    first = pd.DataFrame({"Dos": ["x", "y", "y"], "Tres": ["p", "q", "s"], "Saldo": [10.0, 10.0, 10.0]})
    data, _r = _explained(first, first.assign(Saldo=[20.0, 10.0, 10.0]), dims=("Dos", "Tres"))
    assert [d["concentration"] for d in data["dimensions"]] == [100.0, 100.0]
    assert [d["column"] for d in data["dimensions"]] == ["Tres", "Dos"]


def test_up_to_max_groups_values_are_analysed():
    many = pd.DataFrame({"Zona": [f"Z{i}" for i in range(MAX_GROUPS)], "Saldo": 1.0})
    data, _r = _explained(many, many.assign(Saldo=2.0), dims=("Zona",))
    assert _dim(data, "Zona")["groups"] == MAX_GROUPS and not data["skipped"]
    more = pd.DataFrame({"Zona": [f"Z{i}" for i in range(MAX_GROUPS + 1)], "Saldo": 1.0})
    data, _r = _explained(more, more.assign(Saldo=2.0), dims=("Zona",))
    assert data["skipped"] == [{"column": "Zona", "reason": "tiene demasiados valores distintos"}]


def test_columns_past_the_limit_are_listed_after_the_others():
    from app.notebook.execution import execute_code

    dims = ["Pais"] + [f"C{i}" for i in range(MAX_DIMENSIONS + 2)]
    first = pd.DataFrame({"Saldo": [1.0, 2.0], "Pais": ["CO", "CO"], **{d: ["a", "b"] for d in dims[1:]}})
    request = validate_explain({"before": {"variable": "df", "label": "Oct"}, "after": {"variable": SECOND_VARIABLE, "label": "Nov"},
                                "valueColumns": ["Saldo"], "dimensions": dims})
    result = execute_code(build_code_for(request), _namespace(first, first.assign(Saldo=[5.0, 2.0])))
    line = next(l for l in result["stdout"].splitlines() if l.startswith(RESULT_PREFIX))
    summary = json.loads(line[len(RESULT_PREFIX):])
    # Las del límite no viajan por stdout.
    assert REASON_LIMIT not in line
    data = assemble(summary, result["result_records"], request["skipped"])
    assert len(data["dimensions"]) == MAX_DIMENSIONS - 1
    assert data["skipped"] == [{"column": "Pais", "reason": "tiene un solo valor"}] + [
        {"column": d, "reason": REASON_LIMIT} for d in dims[MAX_DIMENSIONS:]
    ]


def test_infinite_cells_do_not_count():
    first = pd.DataFrame({"Zona": ["A", "B"], "Saldo": [10.0, 5.0]})
    second = pd.DataFrame({"Zona": ["A", "B"], "Saldo": ["inf", 7.0]})
    data, _r = _explained(first, second, dims=("Zona",))
    assert (data["before"], data["after"]) == (15.0, 7.0)
    assert data["notNumber"] == [0, 1]
    _cuadra(data)


def test_no_rows_and_nothing_analysed_are_said_plainly():
    empty = _oct().iloc[0:0]
    data, _r = _explained(empty, empty.copy(), dims=("Zona",))
    assert data["skipped"] == [{"column": "Zona", "reason": REASON_NO_ROWS}]
    assert data["noChange"] is False and data["dimensions"] == []
    # El total cambió pero ninguna columna se pudo analizar.
    first = _oct().assign(Pais="CO")
    data, _r = _explained(first, first.assign(Saldo=1.0), dims=("Pais",))
    assert data["change"] != 0 and data["dimensions"] == [] and data["noChange"] is False


def test_a_long_leader_is_cut_in_the_summary():
    long_text = "x" * 5000
    first = pd.DataFrame({"Detalle": [long_text, "corto"], "Saldo": [1.0, 1.0]})
    data, _r = _explained(first, first.assign(Saldo=[9.0, 1.0]), dims=("Detalle",))
    detalle = _dim(data, "Detalle")
    assert detalle["leader"]["group"] == long_text[:MAX_LEADER_TEXT]
    assert detalle["ups"][0]["group"] == long_text


def test_frontend_uses_the_same_second_variable():
    path = os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "src", "app", "shared", "compare-cuts",
                        "compare-cuts.component.ts")
    with open(path, encoding="utf-8") as fh:
        assert f"export const SECOND_VARIABLE = '{SECOND_VARIABLE}';" in fh.read()


def test_no_change_says_there_is_nothing_to_explain():
    data, result = _explained(_oct(), _oct().copy())
    assert data["noChange"] is True and data["change"] == 0.0
    assert all(not d["ups"] and not d["downs"] for d in data["dimensions"])
    assert result["result_records"] == []


def test_skipped_columns_say_why():
    first = _oct().assign(Pais="CO")
    second = _nov()
    many = pd.DataFrame({"Zona": [f"Z{i}" for i in range(600)], "Saldo": 1.0})
    data, _r = _explained(first, second, dims=("Zona", "Pais"))
    assert data["skipped"] == [{"column": "Pais", "reason": "no está en el corte «Nov»"}]
    single = first.copy()
    data, _r = _explained(first, single.assign(Saldo=2.0), dims=("Zona", "Pais"))
    assert {"column": "Pais", "reason": "tiene un solo valor"} in data["skipped"]
    data, _r = _explained(many, many.assign(Saldo=2.0), dims=("Zona",))
    assert data["skipped"] == [{"column": "Zona", "reason": "tiene demasiados valores distintos"}]


def test_count_changes_in_rows():
    data, _r = _explained(_oct(), _nov(), values=(), agg="count")
    assert (data["before"], data["after"], data["change"]) == (5.0, 4.0, -1.0)
    _cuadra(data)


def test_several_value_columns_are_added_per_row():
    first = pd.DataFrame({"Zona": ["A", "B"], "Corriente": [10.0, 5.0], "1 - 30": [1.0, "x"], "Más de 90": [None, 4.0]})
    second = pd.DataFrame({"Zona": ["A", "B"], "Corriente": [20.0, 5.0], "1 - 30": [1.0, 2.0], "Más de 90": [0.0, 4.0]})
    data, _r = _explained(first, second, values=("Corriente", "1 - 30", "Más de 90"), dims=("Zona",))
    assert (data["before"], data["after"]) == (20.0, 32.0)
    assert data["notNumber"] == [1, 0]
    _cuadra(data)


def test_mean_is_refused():
    with pytest.raises(ExplainChangeError) as exc:
        validate_explain({"before": {"variable": "df"}, "after": {"variable": "df"}, "agg": "mean",
                          "valueColumns": ["Saldo"], "dimensions": ["Zona"]})
    assert str(exc.value) == MEAN_MESSAGE


def test_dirty_data_and_a_name_with_quotes():
    first = pd.DataFrame({"Zona d'Oro": ["A", None, " ", "B"], "Sal'do": [10, "texto", 5, None]})
    second = pd.DataFrame({"Zona d'Oro": ["A", None, "B", "B"], "Sal'do": [12, 3, 1, 1]})
    data, _r = _explained(first, second, values=("Sal'do",), dims=("Zona d'Oro",))
    zona = _dim(data, "Zona d'Oro")
    groups = {g["group"]: g for g in zona["ups"] + zona["downs"]}
    # Nulo y celda en blanco: la misma clave «(vacío)» que las tablas.
    assert groups["(vacío)"]["before"] == 5.0 and groups["(vacío)"]["after"] == 3.0
    assert (data["before"], data["after"]) == (15.0, 17.0)
    _cuadra(data)


def test_zero_base_has_no_percentage():
    first = pd.DataFrame({"Zona": ["A"], "Saldo": [0.0]})
    second = pd.DataFrame({"Zona": ["A", "B"], "Saldo": [5.0, 5.0]})
    data, _r = _explained(first, second, dims=("Zona",))
    assert data["changePct"] is None
    groups = {g["group"]: g for g in _dim(data, "Zona")["ups"]}
    assert groups["A"]["pct"] is None and groups["B"]["pct"] is None


def test_one_row_filters_both_sides_by_its_group():
    group = [{"column": "Zona", "group": "COSTA"}]
    data, _r = _explained(
        _oct(), _nov(),
        before={"variable": "df", "label": "Oct", "filters": group},
        after={"variable": SECOND_VARIABLE, "label": "Nov", "filters": group},
        dims=("Vendedor",),
    )
    assert (data["before"], data["after"]) == (150.0, 60.0)
    assert [d["column"] for d in data["dimensions"]] == ["Vendedor"]


def test_missing_value_column_or_variable_is_a_problem():
    from app.notebook.execution import execute_code

    namespace = _namespace(_oct(), _nov().drop(columns=["Saldo"]))
    code = build_explain_change_code({"variable": "df", "label": "Oct"}, {"variable": SECOND_VARIABLE, "label": "Nov"},
                                     ["Saldo"], "sum", ["Zona"])
    result = execute_code(code, namespace)
    line = next(l for l in result["stdout"].splitlines() if l.startswith(PROBLEM_PREFIX))
    problem = json.loads(line[len(PROBLEM_PREFIX):])
    assert problem_message(problem) == (400, "La columna «Saldo» no está en el corte «Nov»."), problem
    namespace = _namespace(_oct())
    result = execute_code(code, namespace)
    line = next(l for l in result["stdout"].splitlines() if l.startswith(PROBLEM_PREFIX))
    status, message = problem_message(json.loads(line[len(PROBLEM_PREFIX):]), SECOND_VARIABLE)
    assert status == 409 and "segundo archivo" in message
    assert not [k for k in namespace if k.startswith("_exp") or k == "_lado_a"]


# --- Reglas -------------------------------------------------------------------------


def test_validation_rules():
    base = {"before": {"variable": "df"}, "after": {"variable": "df"}, "valueColumns": ["Saldo"], "dimensions": ["Zona"]}
    for bad, start in [
        ({**base, "before": {"variable": "df; import os"}}, "Falta la variable"),
        ({**base, "after": {"variable": "df", "filters": [{"column": "Z"}]}}, "Los filtros"),
        ({**base, "valueColumns": []}, "Falta la columna de valor"),
        ({**base, "dimensions": []}, "No hay columnas"),
        ({**base, "agg": "max"}, "Solo se puede"),
    ]:
        with pytest.raises(ExplainChangeError) as exc:
            validate_explain(bad)
        assert str(exc.value).startswith(start)
    ok = validate_explain({**base, "dimensions": [f"C{i}" for i in range(20)] + ["Saldo"]})
    assert len(ok["dimensions"]) == MAX_DIMENSIONS and len(ok["skipped"]) == 20 - MAX_DIMENSIONS
    assert ok["before"]["label"] == "Corte 1" and ok["after"]["label"] == "Corte 2"
    same = validate_explain({**base, "before": {"variable": "df", "label": "Mes"}, "after": {"variable": "df", "label": "Mes"}})
    assert (same["before"]["label"], same["after"]["label"]) == ("Mes (1)", "Mes (2)")


def test_texts_have_no_causal_words():
    data, _r = _explained(_oct(), _nov())
    text = json.dumps(data, ensure_ascii=False).lower()
    assert not any(word in text for word in _CAUSAL)


# --- Los dos archivos reales -----------------------------------------------------------


def _real_path(name):
    # Como las demás pruebas con archivos reales: solo SICO_TEST_FILES.
    return os.path.join(os.environ.get("SICO_TEST_FILES") or "", name)


@pytest.mark.parametrize("archivo, valor", [("cxc_rptvzd_ADMON.xls", "Saldo"), ("est_proveedorvdart_admon.xls", "Venta Neta")])
def test_real_reports_with_their_own_columns(archivo, valor):
    path = _real_path(archivo)
    if not os.environ.get("SICO_TEST_FILES") or not os.path.exists(path):
        pytest.skip("Archivos reales de prueba no disponibles.")
    from app.data_access.excel_profiler import profile_excel

    class _Subida:
        def __init__(self, name, stream):
            self.filename = name
            self._stream = stream

        def __getattr__(self, name):
            return getattr(self._stream, name)

    with open(path, "rb") as fh:
        profile = profile_excel(_Subida(archivo, io.BytesIO(fh.read())))
    df = profile["dataframe"]
    dims = [c["name"] for c in profile["columns"] if c["type"] == "categorica"]
    second = df.iloc[12:].copy()
    second[valor] = pd.to_numeric(second[valor], errors="coerce") * 1.05
    data, _r = _explained(df, second, values=(valor,), dims=dims[:MAX_DIMENSIONS])
    assert data["before"] == pytest.approx(pd.to_numeric(df[valor], errors="coerce").sum())
    assert data["after"] == pytest.approx(pd.to_numeric(second[valor], errors="coerce").sum())
    assert data["dimensions"]
    _cuadra(data)


# --- Ruta ----------------------------------------------------------------------------


class _LocalManager:
    """Ejecuta el código aquí mismo (sin worker) o devuelve un error fijo."""

    def __init__(self, namespace=None, error=None):
        self.namespace = namespace
        self.error = error

    def execute(self, _session, code):
        from app.notebook.execution import execute_code

        if self.error:
            return {"stdout": "", "result_html": None, "result_text": None, "result_records": None,
                    "chart_svg": None, "error": self.error}
        return execute_code(code, self.namespace)


@pytest.fixture
def app():
    from app import create_app

    return create_app()


_BODY = {
    "before": {"variable": "df", "filters": [], "label": "Oct"},
    "after": {"variable": SECOND_VARIABLE, "filters": [], "label": "Nov"},
    "valueColumns": ["Saldo"], "agg": "sum", "dimensions": ["Zona", "Vendedor"],
}


def test_route_explains_and_rejects(app):
    app.config["WORKER_MANAGER"] = _LocalManager(_namespace(_oct(), _nov()))
    client = app.test_client()
    data = client.post("/api/notebook/explain-change", json=_BODY).get_json()["data"]
    assert data["change"] == -100.0 and data["error"] is None and data["money"] is True
    assert _dim(data, "Zona")["downs"][0]["group"] == "COSTA"
    _cuadra(data)
    mean = client.post("/api/notebook/explain-change", json={**_BODY, "agg": "mean"})
    assert mean.status_code == 400 and mean.get_json()["message"] == MEAN_MESSAGE
    bad = client.post("/api/notebook/explain-change", json={**_BODY, "before": {"variable": "df", "filters": [{"x": 1}]}})
    assert bad.status_code == 400 and bad.get_json()["message"] == "Los filtros no son válidos."
    app.config["WORKER_MANAGER"] = _LocalManager(_namespace(_oct()))
    lost = client.post("/api/notebook/explain-change", json=_BODY)
    assert lost.status_code == 409


def test_route_worker_error_is_reported(app):
    app.config["WORKER_MANAGER"] = _LocalManager(error={"type": "TimeoutError", "message": "tardó", "traceback": ""})
    body = app.test_client().post("/api/notebook/explain-change", json=_BODY).get_json()
    assert body["data"]["error"]["type"] == "TimeoutError"
    assert body["message"] == "No se pudo explicar el cambio."
