"""build_catalog() unit tests - a fake WorkerManager stands in for the real
one so these never spin up a real worker subprocess (same reasoning as
test_worker_manager.py's own docstring), just record what code strings it
was asked to execute and hand back canned CellResult-shaped dicts."""
import pytest

from app.notebook.analysis_catalog import MAX_AUTO_BLOCKS, TOP_N, build_catalog


def _pareto(blocks):
    return [b for b in blocks if b["tipo"] == "pareto"]


class _FakeManager:
    def __init__(self, unique_counts=None, stdout="3 de 5 categorías concentran el 82% del total."):
        self.unique_counts = unique_counts or {}
        self.stdout = stdout
        self.executed_codes = []

    def execute(self, session_id, code):
        self.executed_codes.append(code)
        # A cardinality-check call looks like `<var>['<col>'].nunique()` -
        # detect it by the code shape (same code chart_builder.py's own
        # build_cardinality_check_code produces) rather than needing a
        # second fake method.
        if ".nunique()" in code:
            for column, count in self.unique_counts.items():
                if repr(column) in code:
                    return {"result_text": str(count), "error": None}
            return {"result_text": "0", "error": None}
        return {
            "result_html": "<table></table>",
            "chart_svg": "<svg></svg>",
            "stdout": self.stdout,
            "error": None,
        }


CLASSIFICATIONS = [
    {"name": "Vendedor", "role": "dimension"},
    {"name": "Ciudad", "role": "dimension"},
    {"name": "Factura", "role": "identificador"},
    {"name": "Neto", "role": "metrica"},
    {"name": "Fecha", "role": "fecha"},
]


def test_no_dimensions_or_no_metrics_returns_no_blocks():
    manager = _FakeManager()
    only_metrics = [c for c in CLASSIFICATIONS if c["role"] not in ("dimension", "fecha")]
    assert build_catalog("s1", manager, "df", only_metrics) == []

    only_dimensions = [c for c in CLASSIFICATIONS if c["role"] == "dimension"]
    assert build_catalog("s1", manager, "df", only_dimensions) == []


def test_generates_one_block_per_usable_dimension_and_metric():
    manager = _FakeManager(unique_counts={"Vendedor": 5, "Ciudad": 3})
    blocks = _pareto(build_catalog("s1", manager, "df", CLASSIFICATIONS))
    assert len(blocks) == 2  # 1 metrica (Neto) x 2 usable dimensions
    dims = {b["dimension"] for b in blocks}
    assert dims == {"Vendedor", "Ciudad"}
    assert all(b["metrica"] == "Neto" for b in blocks)
    assert all(b["resultado"]["error"] is None for b in blocks)


def test_block_lifts_stdout_into_insight_and_clears_it_from_resultado():
    manager = _FakeManager(
        unique_counts={"Vendedor": 5}, stdout="3 de 5 vendedores concentran el 82% del total."
    )
    classifications = [
        {"name": "Vendedor", "role": "dimension"},
        {"name": "Neto", "role": "metrica"},
    ]
    blocks = build_catalog("s1", manager, "df", classifications)
    assert blocks[0]["insight"] == "3 de 5 vendedores concentran el 82% del total."
    assert blocks[0]["resultado"]["stdout"] is None  # lifted out, not shown twice


def test_block_attaches_a_plain_language_explanation():
    manager = _FakeManager(unique_counts={"Vendedor": 5})
    classifications = [
        {"name": "Vendedor", "role": "dimension"},
        {"name": "Neto", "role": "metrica"},
    ]
    blocks = build_catalog("s1", manager, "df", classifications)
    assert "Vendedor" in blocks[0]["resultado"]["explanation"]
    assert "Neto" in blocks[0]["resultado"]["explanation"]


def test_errored_block_keeps_error_and_has_no_insight():
    class _ErroringManager(_FakeManager):
        def execute(self, session_id, code):
            if ".nunique()" in code:
                return super().execute(session_id, code)
            return {"error": {"type": "TimeoutError", "message": "boom"}, "stdout": None}

    manager = _ErroringManager(unique_counts={"Vendedor": 5})
    classifications = [
        {"name": "Vendedor", "role": "dimension"},
        {"name": "Neto", "role": "metrica"},
    ]
    blocks = build_catalog("s1", manager, "df", classifications)
    assert blocks[0]["insight"] is None
    assert blocks[0]["resultado"]["error"] is not None


def test_high_cardinality_dimension_gets_a_top_n_card_instead_of_being_dropped():
    """Auditoría 2026-11-18: a dimension with 88 values used to vanish from
    the dashboard. Now it gets a "Top 15 + Otros (k)" card."""
    manager = _FakeManager(unique_counts={"Vendedor": 5, "Ciudad": 88})
    blocks = _pareto(build_catalog("s1", manager, "df", CLASSIFICATIONS))
    by_dim = {b["dimension"]: b for b in blocks}
    assert set(by_dim) == {"Vendedor", "Ciudad"}
    assert by_dim["Ciudad"]["topN"] == TOP_N
    assert by_dim["Ciudad"]["valoresDistintos"] == 88
    assert by_dim["Vendedor"]["topN"] is None
    ciudad_code = by_dim["Ciudad"]["codigo"]
    assert f"if len(_t) > {TOP_N}:" in ciudad_code


def test_respects_max_auto_blocks_cap():
    many_dimensions = [{"name": f"Dim{i}", "role": "dimension"} for i in range(20)]
    many_metrics = [{"name": f"Met{i}", "role": "metrica"} for i in range(3)]
    manager = _FakeManager(unique_counts={f"Dim{i}": 2 for i in range(20)})
    blocks = build_catalog("s1", manager, "df", many_dimensions + many_metrics)
    assert len(blocks) == MAX_AUTO_BLOCKS


def test_prioritizes_money_looking_metrics_first():
    classifications = [
        {"name": "Cantidad", "role": "metrica"},
        {"name": "Neto", "role": "metrica"},  # "neto" is a money keyword
        {"name": "Vendedor", "role": "dimension"},
    ]
    manager = _FakeManager(unique_counts={"Vendedor": 2})
    blocks = build_catalog("s1", manager, "df", classifications)
    assert blocks[0]["metrica"] == "Neto"
    assert blocks[1]["metrica"] == "Cantidad"


def test_non_numeric_cardinality_result_skips_that_dimension():
    classifications = [
        {"name": "Vendedor", "role": "dimension"},
        {"name": "Neto", "role": "metrica"},
    ]

    class _BrokenManager(_FakeManager):
        def execute(self, session_id, code):
            if ".nunique()" in code:
                return {"result_text": "no-es-un-numero", "error": None}
            return super().execute(session_id, code)

    blocks = build_catalog("s1", _BrokenManager(), "df", classifications)
    assert blocks == []


def test_report_does_not_omit_high_cardinality_dimensions_anymore():
    manager = _FakeManager(unique_counts={"Vendedor": 5, "Ciudad": 79})
    report = {}
    blocks = _pareto(build_catalog("s1", manager, "df", CLASSIFICATIONS, report))
    assert [b["dimension"] for b in blocks] == ["Vendedor", "Ciudad"]
    assert report["omitidas"] == []
    assert report["limite_alcanzado"] is False


def test_report_flags_when_max_auto_blocks_cuts_the_catalog():
    many_metrics = [{"name": "Vendedor", "role": "dimension"}] + [
        {"name": f"M{i}", "role": "metrica"} for i in range(MAX_AUTO_BLOCKS + 2)
    ]
    manager = _FakeManager(unique_counts={"Vendedor": 3})
    report = {}
    blocks = build_catalog("s1", manager, "df", many_metrics, report)
    assert len(blocks) == MAX_AUTO_BLOCKS
    assert report["limite_alcanzado"] is True


def test_single_value_dimension_is_omitted_and_reported():
    manager = _FakeManager(unique_counts={"Vendedor": 5, "Ciudad": 1})
    report = {}
    blocks = _pareto(build_catalog("s1", manager, "df", CLASSIFICATIONS, report))
    assert [b["dimension"] for b in blocks] == ["Vendedor"]
    assert report["omitidas"] == [{"dimension": "Ciudad", "valores": 1}]


# --- auditoría 2026-11-18 ----------------------------------------------------


def test_block_carries_the_exact_code_it_ran_with_a_one_line_header():
    manager = _FakeManager(unique_counts={"Vendedor": 5})
    classifications = [
        {"name": "Vendedor\nRegión", "role": "dimension"},
        {"name": "Neto", "role": "metrica"},
    ]
    manager.unique_counts = {"Vendedor\nRegión": 5}
    blocks = build_catalog("s1", manager, "df", classifications)
    codigo = blocks[0]["codigo"]
    assert codigo in manager.executed_codes
    first_line = codigo.splitlines()[0]
    assert first_line.startswith("# ")
    assert "Vendedor Región" in first_line  # newline flattened, still a comment


def test_mean_aggregation_changes_title_and_generated_code():
    manager = _FakeManager(unique_counts={"Vendedor": 5})
    classifications = [
        {"name": "Vendedor", "role": "dimension"},
        {"name": "Precio", "role": "metrica"},
    ]
    blocks = build_catalog("s1", manager, "df", classifications, aggregations={"Precio": "mean"})
    assert blocks[0]["titulo"] == "Promedio de Precio por Vendedor"
    assert blocks[0]["agg"] == "mean"
    assert "['Precio'].mean()" in blocks[0]["codigo"]


def test_out_of_ranking_lines_are_lifted_into_their_own_field():
    stdout = (
        "2 de 3 categorías concentran el 85% del total.\n"
        "Fuera del ranking: (vacío) = $ 1.200 (sin valor en la columna; 34 filas)\n"
        "Fuera del ranking: Luis = $ -300 (neto ≤ 0)\n"
    )
    manager = _FakeManager(unique_counts={"Vendedor": 5}, stdout=stdout)
    classifications = [{"name": "Vendedor", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]
    block = build_catalog("s1", manager, "df", classifications)[0]
    assert block["insight"] == "2 de 3 categorías concentran el 85% del total."
    assert block["fueraDelRanking"] == [
        {"grupo": "(vacío)", "valor": "$ 1.200", "motivo": "sin valor en la columna", "filas": 34},
        {"grupo": "Luis", "valor": "$ -300", "motivo": "neto ≤ 0", "filas": None},
    ]


def test_trend_blocks_are_extra_and_capped_at_two():
    classifications = [
        {"name": "Vendedor", "role": "dimension"},
        {"name": "Neto", "role": "metrica"},
        {"name": "F1", "role": "fecha"},
        {"name": "F2", "role": "fecha"},
        {"name": "F3", "role": "fecha"},
    ]
    manager = _FakeManager(unique_counts={"Vendedor": 5})
    blocks = build_catalog("s1", manager, "df", classifications)
    trends = [b for b in blocks if b["tipo"] == "tendencia"]
    assert [b["dimension"] for b in trends] == ["F1", "F2"]
    assert all(b["metrica"] == "Neto" for b in trends)


def test_trend_blocks_do_not_consume_max_auto_blocks():
    many = [{"name": f"D{i}", "role": "dimension"} for i in range(MAX_AUTO_BLOCKS)] + [
        {"name": "Neto", "role": "metrica"},
        {"name": "Fecha", "role": "fecha"},
    ]
    manager = _FakeManager(unique_counts={f"D{i}": 3 for i in range(MAX_AUTO_BLOCKS)})
    blocks = build_catalog("s1", manager, "df", many)
    assert len(_pareto(blocks)) == MAX_AUTO_BLOCKS
    assert len([b for b in blocks if b["tipo"] == "tendencia"]) == 1


def test_filters_apply_to_cardinality_probe_and_every_card():
    manager = _FakeManager(unique_counts={"Vendedor": 5, "Ciudad": 3})
    filters = [{"column": "Ciudad", "values": ["Cali"]}]
    blocks = build_catalog("s1", manager, "df", CLASSIFICATIONS, filters=filters)
    probes = [c for c in manager.executed_codes if ".nunique()" in c]
    assert probes and all("_filtrado" in c for c in probes)
    assert all("_filtrado" in b["codigo"] for b in blocks)
    assert all("# Filtrado por: Ciudad = Cali" in b["codigo"] for b in blocks)


def test_pareto_block_exposes_the_vital_count_of_its_sentence():
    manager = _FakeManager(
        unique_counts={"Vendedor": 90}, stdout="23 de 90 categorías concentran el 80% del total."
    )
    classifications = [{"name": "Vendedor", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]
    block = _pareto(build_catalog("s1", manager, "df", classifications))[0]
    assert block["vitales"] == 23 and block["gruposRanking"] == 90
    assert block["topN"] == TOP_N


def test_pareto_block_without_sentence_has_no_vital_count():
    manager = _FakeManager(unique_counts={"Vendedor": 5}, stdout="")
    classifications = [{"name": "Vendedor", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]
    block = _pareto(build_catalog("s1", manager, "df", classifications))[0]
    assert block["vitales"] is None and block["gruposRanking"] is None


# --- Ronda 2 (2026-12): pares 1 a 1, texto libre, orden ----------------------

import json as _json  # noqa: E402

from app.notebook.analysis_catalog import STRUCTURE_PREFIX, _prioritized_metrics  # noqa: E402
from app.notebook.chart_builder import money_columns  # noqa: E402


class _StructureManager(_FakeManager):
    """Answers the structure probe with canned measurements."""

    def __init__(self, unique_counts, info, pairs):
        super().__init__(unique_counts=unique_counts)
        self.structure = {"info": info, "pares": pairs}

    def execute(self, session_id, code):
        if STRUCTURE_PREFIX in code:
            self.executed_codes.append(code)
            return {"stdout": STRUCTURE_PREFIX + _json.dumps(self.structure), "error": None}
        return super().execute(session_id, code)


def _info(distintos, largo, numerico=0.0, llenas=519):
    return {"distintos": distintos, "llenas": llenas, "largo": largo, "numerico": numerico}


def test_one_to_one_pairs_count_once_with_the_name_column_and_free_text_is_skipped():
    counts = {"Zn": 3, "Zona": 3, "Vd": 10, "Nombre vendedor": 10, "Detalle": 409, "Razon Social": 97}
    info = {
        "Zn": _info(3, 1, 1.0), "Zona": _info(3, 11),
        "Vd": _info(10, 1, 1.0), "Nombre vendedor": _info(10, 18),
        "Detalle": _info(409, 55), "Razon Social": _info(97, 25),
    }
    pairs = [["Zn", "Zona", 1.0], ["Vd", "Nombre vendedor", 0.998], ["Zona", "Nombre vendedor", 0.4]]
    manager = _StructureManager(counts, info, pairs)
    classifications = [{"name": n, "role": "dimension"} for n in counts] + [{"name": "Saldo", "role": "metrica"}]
    report = {}
    blocks = _pareto(build_catalog("s1", manager, "df", classifications, report))
    dims = [b["dimension"] for b in blocks]
    assert dims == ["Zona", "Nombre vendedor", "Razon Social"]  # 2-30 values first
    assert {"dimension": "Zn", "igualA": "Zona"} in report["repetidas"]
    assert {"dimension": "Vd", "igualA": "Nombre vendedor"} in report["repetidas"]
    assert report["textoLibre"] == [{"dimension": "Detalle"}]


def test_pairs_under_the_threshold_both_count():
    counts = {"Zn": 3, "Zona": 3}
    info = {"Zn": _info(3, 1, 1.0), "Zona": _info(3, 11)}
    manager = _StructureManager(counts, info, [["Zn", "Zona", 0.9]])
    classifications = [{"name": n, "role": "dimension"} for n in counts] + [{"name": "Saldo", "role": "metrica"}]
    report = {}
    blocks = _pareto(build_catalog("s1", manager, "df", classifications, report))
    assert {b["dimension"] for b in blocks} == {"Zn", "Zona"}
    assert report["repetidas"] == []


def test_money_names_lead_over_columns_only_marked_as_money():
    names = ["Dias", "Corriente", "1 - 30", "Saldo", "Valor"]
    with money_columns(["Corriente", "1 - 30", "Saldo", "Valor"]):
        assert _prioritized_metrics(names) == ["Saldo", "Valor", "Corriente", "1 - 30", "Dias"]


def test_structure_code_measures_a_real_dataframe_and_leaves_nothing_behind():
    import pandas as pd

    from app.notebook.analysis_catalog import _read_marker, _structure_code
    from app.notebook.execution import build_namespace, execute_code

    zonas = ["COSTA NORTE", "ZONA ANDINA", "ZONA PACIFICA"] * 4
    df = pd.DataFrame(
        {
            "Zn": [str(1 + ["COSTA NORTE", "ZONA ANDINA", "ZONA PACIFICA"].index(z)) for z in zonas],
            "Zona": zonas,
            "Detalle": [f"PERIODO FACTURADO DEL {i} DE MAYO AL {i} DE JUNIO DEL 2026" for i in range(12)],
        }
    )
    namespace = build_namespace()
    namespace["df"] = df
    before = {k for k in namespace if k.startswith("_")}
    result = execute_code(_structure_code("df", ["Zn", "Zona", "Detalle"], []), namespace)
    assert result["error"] is None, result["error"]
    data = _read_marker(result["stdout"], STRUCTURE_PREFIX)
    pairs = {(a, b): share for a, b, share in data["pares"]}
    assert pairs[("Zn", "Zona")] == pytest.approx(1.0)
    assert data["info"]["Detalle"]["largo"] > 40
    assert data["info"]["Zn"]["numerico"] == pytest.approx(1.0)
    assert {k for k in namespace if k.startswith("_")} == before


# --- Cuadre al peso (historia 13-2) -------------------------------------------


def test_block_lifts_the_cuadre_out_of_stdout():
    cuadre = (
        'CUADRE={"total": 300, "filas": 4, "dinero": true, "decimales": 0, "sinNumero": 0, '
        '"partes": [{"tipo": "mostrados", "etiqueta": "Mostrados", "grupos": 2, "filas": 4, "valor": 300}]}'
    )
    manager = _FakeManager(
        unique_counts={"Vendedor": 5},
        stdout="3 de 5 vendedores concentran el 82% del total.\n" + cuadre,
    )
    classifications = [{"name": "Vendedor", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]
    block = build_catalog("s1", manager, "df", classifications)[0]
    assert block["cuadre"]["total"] == 300
    assert block["insight"] == "3 de 5 vendedores concentran el 82% del total."
    assert block["fueraDelRanking"] == []


class _FailingAfterCuadre(_FakeManager):
    """The summary cell prints its CUADRE line and then fails."""

    def execute(self, session_id, code):
        result = super().execute(session_id, code)
        if "stdout" in result:
            result = {**result, "error": "KeyError: 'x'"}
        return result


def test_block_with_error_drops_the_raw_cuadre_line():
    manager = _FailingAfterCuadre(
        unique_counts={"Vendedor": 5}, stdout='algo\nCUADRE={"total": 1, "partes": []}'
    )
    classifications = [{"name": "Vendedor", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]
    block = build_catalog("s1", manager, "df", classifications)[0]
    assert block["cuadre"] is None
    assert "CUADRE=" not in (block["resultado"].get("stdout") or "")
    assert block["resultado"]["stdout"] == "algo"


def test_block_without_cuadre_line_has_none():
    manager = _FakeManager(unique_counts={"Vendedor": 5})
    classifications = [{"name": "Vendedor", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]
    assert build_catalog("s1", manager, "df", classifications)[0]["cuadre"] is None


class _RealManager:
    """Runs the code in a real cell namespace (no worker process)."""

    def __init__(self, df):
        from app.notebook.execution import build_namespace

        self.namespace = build_namespace()
        self.namespace["df"] = df

    def execute(self, session_id, code):
        from app.notebook.execution import execute_code

        return execute_code(code, self.namespace)


def test_filtered_totals_also_gives_the_whole_file():
    import pandas as pd

    from app.notebook.analysis_catalog import filtered_totals

    df = pd.DataFrame({"Zona 'x'": ["N", "N", "S"], "Saldo $": [10.5, "texto", -2.25]})
    archivo = {}
    rows, totals = filtered_totals(
        "s1", _RealManager(df), "df", ["Saldo $"], [{"column": "Zona 'x'", "values": ["N"]}], archivo=archivo
    )
    assert (rows, totals) == (2, {"Saldo $": 10.5})
    assert archivo == {"filasArchivo": 3, "totalesArchivo": {"Saldo $": 8.25}}


def test_catalog_card_cuadre_matches_the_totals_with_real_code():
    """The card's cuadre total is the same figure as the summary's total
    (same expression over the same filtered rows)."""
    import pandas as pd

    from app.notebook.analysis_catalog import filtered_totals

    df = pd.DataFrame({"Subzona": ["A", "A", "B", None, "C"], "Saldo": [0.4, 0.4, 0.4, 5.0, -3.0]})
    manager = _RealManager(df)
    classifications = [{"name": "Subzona", "role": "dimension"}, {"name": "Saldo", "role": "metrica"}]
    block = _pareto(build_catalog("s1", manager, "df", classifications))[0]
    _rows, totals = filtered_totals("s1", manager, "df", ["Saldo"], [])
    cuadre = block["cuadre"]
    assert cuadre["total"] == round(totals["Saldo"])
    assert sum(p["valor"] for p in cuadre["partes"]) == cuadre["total"]
    assert sum(p["filas"] for p in cuadre["partes"]) == len(df)
