import ast

from app.notebook.chart_builder import HIGH_CARDINALITY_THRESHOLD
from app.notebook.table_builder import (
    build_column_values_code,
    build_summary_code,
    build_summary_detail_code,
    build_sort_code,
)


def _sin_cuadre(stdout):
    """stdout without the CUADRE= line every summary prints (13-2)."""
    return "".join(line for line in stdout.splitlines(keepends=True) if not line.startswith("CUADRE="))


def _assert_valid_python(code):
    ast.parse(code)  # raises SyntaxError if the generated code is malformed


def test_sort_descending_by_default_shape():
    code = build_sort_code("df", "neto", False)
    _assert_valid_python(code)
    assert "sort_values('neto', ascending=False)" in code


def test_sort_ascending():
    code = build_sort_code("df", "neto", True)
    _assert_valid_python(code)
    assert "sort_values('neto', ascending=True)" in code


def test_sort_includes_percentage_of_total_and_cumulative_percentage():
    """User feedback: "detallado en la que la agrupación ya no sea
    necesaria" + "explicar mejor el porcentaje" - the raw (ungrouped) sort
    view now carries the same '% del total'/'% acumulado' columns the
    grouped summary (Story 8.2) already has, computed over every row
    individually instead of per group."""
    code = build_sort_code("df", "neto", False)
    _assert_valid_python(code)
    assert "% del total" in code
    assert "% acumulado" in code
    assert "cumsum()" in code


def test_sort_last_line_is_a_bare_expression_not_an_assignment():
    code = build_sort_code("df", "neto", False)
    last_line = code.strip().splitlines()[-1]
    assert not last_line.startswith("_ordenado =")
    assert "assign(" in last_line


def test_sort_zero_total_does_not_produce_inf_or_nan():
    """Same degenerate case already fixed for the grouped summary (Story
    8.2/8.3 code review): a signed value column whose rows cancel out to
    exactly zero must not leak 'inf'/'nan' into the table."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", "B"], "saldo": [1000.0, -1000.0]})
    code = build_sort_code("df", "saldo", False)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "inf" not in result["result_html"]
    assert "nan" not in result["result_html"]


def test_column_name_with_a_single_quote_does_not_break_generated_syntax():
    """Column names come from user-uploaded Excel content - repr() must be
    used to embed them, not manual string concatenation (same security
    pattern already established by chart_builder.py)."""
    code = build_sort_code("df", "vendor's net", False)
    _assert_valid_python(code)


def test_sort_formats_money_column_as_colombian_pesos():
    """User feedback: "en esta parte de ordenar tabla no está colocando los
    valores en peso colombiano" - a money value column (e.g. 'neto') must
    display as "$ 1.234.567" in the sorted table, same treatment
    chart_builder.py already applies to chart legends/axes. The sort/%
    columns above (computed from the real numeric _ordenado[value_column])
    must stay correct - only the DISPLAYED value_column changes."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"cliente": ["A", "B", "C"], "neto": [50.0, 200.0, 1234567.0]}
    )
    code = build_sort_code("df", "neto", False)
    _assert_valid_python(code)
    assert "'$ ' + f'{(v if abs(v) >= 0.5 else 0):,.0f}'.replace(',', 'X').replace('.', ',').replace('X', '.')" in code

    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert ">$ 1.234.567<" in html
    assert ">$ 200<" in html
    assert ">$ 50<" in html
    # the % columns must still be computed from the real numeric values, not
    # from the money-formatted strings (would otherwise raise/produce garbage)
    assert "inf" not in html
    assert "nan" not in html


def test_sort_non_money_column_has_no_peso_sign():
    code = build_sort_code("df", "cantidad", False)
    _assert_valid_python(code)
    assert "$" not in code


def test_sort_runs_end_to_end_against_a_real_dataframe():
    """Empirical verification (same standard as Epic 7's review), not just a
    string assertion - executes the generated code against a synthetic
    DataFrame via the real execution.py pipeline and checks the actual
    resulting order."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"cliente": ["A", "B", "C"], "neto": [50.0, 200.0, 100.0]}
    )
    code = build_sort_code("df", "neto", False)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert result["result_html"] is not None
    # descending: B (200) first, then C (100), then A (50)
    idx_b = result["result_html"].index(">B<")
    idx_c = result["result_html"].index(">C<")
    idx_a = result["result_html"].index(">A<")
    assert idx_b < idx_c < idx_a
    # total = 350 -> B=57.1%(cum 57.1), C=28.6%(cum 85.7), A=14.3%(cum 100.0)
    row_b = result["result_html"][idx_b : result["result_html"].index("</tr>", idx_b)]
    cells_b = [c for c in row_b.split("<td>")[1:]]
    assert "57.1</td>" in cells_b[1]
    assert "100.0" not in row_b  # sanity: B is not the last cumulative row


# --- Story 8.2: grouped summary with % of total and cumulative % ----------


def test_summary_single_column_shape():
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    # .fillna('(vacío)') on the grouping column - Epic 8 code review: a
    # single-column groupby with no null handling used to silently drop
    # rows with a null category, understating the total (see
    # test_summary_single_column_with_null_category_does_not_drop_rows).
    assert "groupby(df['cliente'].fillna('(vacío)'))" in code
    assert "['neto']" in code
    assert "% del total" in code
    assert "% acumulado" in code
    assert "cumsum()" in code


def test_summary_single_column_with_null_category_does_not_drop_rows():
    """Code review regression: pandas groupby(dropna=True, the default)
    silently drops rows whose grouping column is null - understating the
    total/percentages with no indication to the user. fillna() before
    grouping keeps them under a '(vacío)' bucket instead, same as the
    multi-column composite-key path already did."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", "B", None], "neto": [100.0, 200.0, 50.0]})
    # Historic behavior (negatives=None): the null bucket stays in the table.
    code = build_summary_code("df", ["cliente"], "neto", negatives=None)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "(vacío)" in result["result_html"]
    # the total across all 3 rows (350.0) must be reflected in the
    # percentages, not just the 2 non-null rows (300.0). "neto" is money
    # (_looks_like_money), so its displayed value is "$ 50", not "50.0".
    assert ">$ 50<" in result["result_html"]

    # Default (auditoría 2026-11-18): the null bucket leaves the ranking but
    # is still reported, with its total, after the 80/20 sentence - never
    # silently dropped.
    result = execute_code(build_summary_code("df", ["cliente"], "neto"), namespace)
    assert result["error"] is None
    assert "(vacío)" not in result["result_html"]
    assert "Fuera del ranking: (vacío) = $ 50 (sin valor en la columna; 1 fila)" in result["stdout"]


def test_summary_multiple_columns_uses_composite_grouping_key():
    """Reuses chart_builder._grouping_expr() - must not diverge from the
    exact composite-key logic (join separator, fillna for nulls) already
    established and tested there."""
    code = build_summary_code("df", ["cliente", "mes"], "neto")
    _assert_valid_python(code)
    assert ".astype(str).agg(' - '.join, axis=1)" in code
    assert "fillna('(vacío)')" in code


def test_summary_last_line_is_a_bare_expression_not_an_assignment():
    """execution.py only captures the LAST expression statement (ast.Expr)
    of a cell as the result - if the DataFrame were assigned to a variable
    on the last line instead, result_html would stay None."""
    code = build_summary_code("df", ["cliente"], "neto")
    last_line = code.strip().splitlines()[-1]
    # The display copy is popped out of the session by the last expression.
    assert last_line == "globals().pop('_vista')"
    assert any(line.startswith("_vista = pd.DataFrame(") for line in code.splitlines())


def test_summary_column_name_with_a_single_quote_does_not_break_generated_syntax():
    code = build_summary_code("df", ["vendor's code"], "amount's")
    _assert_valid_python(code)


def test_summary_runs_end_to_end_and_percentages_sum_to_roughly_100():
    """Empirical verification (same standard as Epic 7's review) - executes
    the generated code against a synthetic DataFrame via the real
    execution.py pipeline and checks the actual computed percentages, not
    just that the code parses."""
    import re

    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "A", "B", "C", "C", "C"],
            "neto": [100.0, 100.0, 300.0, 200.0, 200.0, 100.0],
        }
    )
    # totals per client: A=200, B=300, C=500 -> total=1000
    # sorted desc: C (50%), B (30%), A (20%) -> cumulative: 50, 80, 100
    code = build_summary_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert html is not None

    percentages = [float(m.replace(",", ".")) for m in re.findall(r'<td[^>]*>(\d+,\d) %</td>', html)]
    # 3 groups x 2 numeric columns (% del total, % acumulado) = 6 cells.
    # "neto" is money (_looks_like_money) - its own cells render as "$ 200"
    # (no decimals), so they never match this "digit,digit %" pattern - only
    # the percentage columns do ("50,0 %", Spanish decimal comma).
    assert len(percentages) == 6
    # "% acumulado" is the 3rd <td> in each row (neto, % del total, % acumulado, ...)
    row_c = html[html.index(">C<") : html.index("</tr>", html.index(">C<"))]
    cells_c = re.findall(r"<td[^>]*>([^<]*)</td>", row_c)
    assert cells_c[0] == "$ 500"  # neto total for C, Colombian-formatted pesos
    assert cells_c[2] == "50,0 %"


# --- Story 8.3: highlight where the cumulative % crosses 80% (Pareto) -----


def test_summary_includes_80_20_marker_column():
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "'80/20'" in code
    assert "_acum[_acum >= 80]" in code


def test_summary_last_line_is_still_a_bare_expression_after_marker_added():
    """Regression guard (Story 8.2's invariant must survive Story 8.3's
    extension): the if-block that computes the marker/prints the insight is
    a separate top-level statement before the final expression - it must
    not turn the DataFrame construction into something execution.py's
    last-expression capture would miss."""
    code = build_summary_code("df", ["cliente"], "neto")
    assert code.strip().splitlines()[-1] == "globals().pop('_vista')"
    frame_line = next(line for line in code.splitlines() if line.startswith("_vista = pd.DataFrame("))
    assert "'80/20': _marca" in frame_line


def test_summary_prints_plain_language_pareto_insight():
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "print(f'{_n_cruce} de {_n_total} {_palabra} el {_pct_cruce:.0f}% del total.')" in code


def test_summary_pareto_runs_end_to_end_marks_the_right_row_and_prints_insight():
    """Empirical verification (same standard as Epic 7's review) - executes
    the generated code against a synthetic DataFrame and checks both the
    marker landed on the correct row AND the printed sentence has the
    correct numbers, not just that the code parses."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "A", "B", "C", "C", "C", "D"],
            "neto": [100.0, 100.0, 300.0, 200.0, 200.0, 100.0, 50.0],
        }
    )
    # totals: C=500 (47.6%), B=300 (28.6%), A=200 (19.0%), D=50 (4.8%) -> total=1050
    # sorted desc: C(cum 47.6), B(cum 76.2), A(cum 95.2), D(cum 100.0)
    # crossing row is A (3rd) - the correct insight is "3 of 4 categories
    # concentrate ~95%", i.e. counted from the TOP down to and including the
    # crossing row, not from the crossing row to the end (that would wrongly
    # say "2 de 4" - regression-tests the code-review-caught counting bug).
    code = build_summary_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert html is not None
    assert html.count("✓ ← 80% aquí") == 1

    stdout = result["stdout"]
    assert "3 de 4" in stdout
    assert "95% del total." in stdout


def test_summary_with_zero_groups_does_not_crash_or_print_anything():
    """AC3 edge case: an empty grouping (e.g. a filtered-to-nothing
    DataFrame) must not raise - no crossing row exists, so no marker and no
    print, but the table (empty) still renders."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": [], "neto": []})
    code = build_summary_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    # Only the cuadre line (13-2): no sentence, no "Fuera del ranking".
    assert _sin_cuadre(result["stdout"]) == ""


def test_summary_pareto_count_is_correct_when_crossing_happens_on_the_last_row():
    """Code review regression test: values [500, 290, 210] sorted descending
    give cumulative % of 50, 79, 100 - the 80% crossing happens on the LAST
    (smallest) row. The correct insight is "3 de 3 categorías concentran el
    100% del total" (all three are needed) - the pre-fix bug computed
    len(_cruce) = 1 here (only the trailing row itself), which would have
    printed the nonsensical "1 de 3 categoría concentra el 100% del total."
    as if the single smallest category alone explained the whole total."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"cliente": ["A", "B", "C"], "neto": [500.0, 290.0, 210.0]}
    )
    code = build_summary_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "3 de 3" in result["stdout"]
    assert "100% del total." in result["stdout"]


def test_summary_zero_total_does_not_produce_inf_or_nan():
    """Code review regression: a signed value column whose group totals
    cancel out to exactly zero (e.g. a 'saldo' column with equal and
    opposite balances) makes `_t.sum() == 0`, so a naive percentage
    division produces +/-inf, and cumsum of inf values produces NaN -
    which used to render as the literal text 'inf'/'nan' directly in the
    table and the printed sentence. Must degrade to 0% instead of leaking
    that arithmetic garbage to the user."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", "B"], "saldo": [1000.0, -1000.0]})
    code = build_summary_code("df", ["cliente"], "saldo")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "inf" not in result["result_html"]
    assert "nan" not in result["result_html"]
    assert "inf" not in result["stdout"]


def test_summary_pareto_matches_the_canonical_abcde_example():
    """Reference example the user gave directly (A/B/C/D/E clients,
    $50k/$20k/$15k/$10k/$5k) - A+B+C = 85% of the $100k total, so exactly 3
    of 5 clients are needed to cross 80%. Locks in this exact worked example
    as a permanent regression case, same role the Matecol fixture plays for
    excel_profiler.py."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "B", "C", "D", "E"],
            "facturacion": [50000, 20000, 15000, 10000, 5000],
        }
    )
    code = build_summary_code("df", ["cliente"], "facturacion")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert _sin_cuadre(result["stdout"]) == "3 de 5 categorías concentran el 85% del total.\n"
    html = result["result_html"]
    assert html.count("✓ ← 80% aquí") == 1
    # User feedback: a single arrow buried in a long table (80+ real rows)
    # was easy to miss/misread - every row from the top through the
    # crossing row now gets a plain checkmark too, so the "top 80%" reads
    # as one visually obvious block instead of one lonely marker.
    row_a = html[html.index(">A<") : html.index("</tr>", html.index(">A<"))]
    row_b = html[html.index(">B<") : html.index("</tr>", html.index(">B<"))]
    row_d = html[html.index(">D<") : html.index("</tr>", html.index(">D<"))]
    row_e = html[html.index(">E<") : html.index("</tr>", html.index(">E<"))]
    assert "✓" in row_a and "80%" not in row_a
    assert "✓" in row_b and "80%" not in row_b
    assert "✓" not in row_d
    assert "✓" not in row_e


# --- "Resumen detallado": drill into each group's individual rows ---------


def test_detail_last_line_is_a_bare_expression_not_an_assignment():
    """Uses a non-money value column ("cantidad") deliberately - this test is
    about the bare-expression/no-assignment structural invariant, not about
    money formatting (see test_detail_money_column_final_line_formats_pesos
    below for that). _final itself (built via the plain .drop(columns=...)
    chain, assigned on the second-to-last line) is the bare final expression
    in the non-money case."""
    code = build_summary_detail_code("df", ["cliente"], "cantidad")
    _assert_valid_python(code)
    lines = code.strip().splitlines()
    assert lines[-1] == "_final"
    assert "drop(columns=" in lines[-2]


def test_detail_money_column_final_line_formats_pesos():
    """A money value column (e.g. 'neto') gets its own final line: the plain
    .drop(columns=...) chain is assigned to _final first, then the bare
    expression becomes _final.assign(...) with the money-formatted column -
    still a bare expression (execution.py needs the last statement to be one
    to capture result_html), just a different final line than the non-money
    case above."""
    code = build_summary_detail_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    last_line = code.strip().splitlines()[-1]
    assert last_line.startswith("_final.assign(")
    assert "'$ ' + f'{(v if abs(v) >= 0.5 else 0):,.0f}'.replace(',', 'X').replace('.', ',').replace('X', '.')" in last_line


def test_detail_includes_percentage_of_its_own_group():
    code = build_summary_detail_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "% de su grupo" in code


def test_detail_column_name_with_a_single_quote_does_not_break_generated_syntax():
    code = build_summary_detail_code("df", ["vendor's code"], "amount's")
    _assert_valid_python(code)


def test_detail_runs_end_to_end_one_subtotal_row_per_group_then_its_own_rows():
    """Empirical verification against the real execution.py pipeline: each
    group gets exactly one 'TOTAL' row, followed by its own individual rows
    sorted by value descending, groups ordered by total descending - the
    "como un Excel con subtotales" shape the user asked for."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["LATIN", "OL GROUP", "LATIN", "LATIN", "OL GROUP"],
            "factura": ["F1", "F2", "F3", "F4", "F5"],
            "neto": [1000.0, 500.0, 2000.0, 300.0, 700.0],
        }
    )
    code = build_summary_detail_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert html is not None
    # LATIN's total (3300) is bigger than OL GROUP's (1200) -> LATIN's block comes first
    assert html.index("LATIN") < html.index("OL GROUP")
    assert html.count("TOTAL") == 2
    # within LATIN's block, individual rows appear in value-descending order
    # (2000, 1000, 300) - "neto" is money, so displayed as Colombian pesos.
    idx_total = html.index("LATIN — TOTAL")
    idx_2000 = html.index(">$ 2.000<")
    idx_1000 = html.index(">$ 1.000<")
    idx_300 = html.index(">$ 300<")
    assert idx_total < idx_2000 < idx_1000 < idx_300
    # LATIN's 3 individual invoices all show up as separate rows (the user's
    # literal ask: "que salga LATIN LOGISTICS ... las n veces")
    assert ">F1<" in html and ">F3<" in html and ">F4<" in html


def test_detail_percentage_of_group_is_correct_not_percentage_of_grand_total():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"cliente": ["A", "A"], "neto": [300.0, 100.0]}
    )
    code = build_summary_detail_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    # 300 is 75% of A's own total (400), not of some larger grand total
    assert ">75.0<" in html
    assert ">25.0<" in html


def test_detail_null_category_is_kept_under_vacio_bucket_not_dropped():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", None], "neto": [100.0, 50.0]})
    code = build_summary_detail_code("df", ["cliente"], "neto", negatives=None)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "(vacío)" in result["result_html"]
    assert ">$ 50<" in result["result_html"]

    result = execute_code(build_summary_detail_code("df", ["cliente"], "neto"), namespace)
    assert result["error"] is None
    assert "(vacío)" not in result["result_html"]
    assert "Fuera del ranking: (vacío) = $ 50" in result["stdout"]


def test_detail_zero_group_total_does_not_produce_inf_or_nan():
    """Same degenerate case already guarded elsewhere in this module: a
    group whose rows cancel out to exactly zero must not leak 'inf'/'nan'
    into the '% de su grupo' column."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", "A"], "saldo": [1000.0, -1000.0]})
    code = build_summary_detail_code("df", ["cliente"], "saldo")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "inf" not in result["result_html"]
    assert "nan" not in result["result_html"]


def test_detail_multiple_columns_uses_composite_grouping_key():
    code = build_summary_detail_code("df", ["cliente", "mes"], "neto")
    _assert_valid_python(code)
    assert ".astype(str).agg(' - '.join, axis=1)" in code


def test_detail_includes_80_20_marker_column():
    """Bug report: checking "Mostrar detalle" silently dropped the 80/20
    Pareto analysis the user already had in the plain summary - the marker
    belongs on each group's TOTAL row (the group-level metric), not on the
    individual rows underneath it (which already have their own
    '% de su grupo')."""
    code = build_summary_detail_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "'80/20'" in code
    assert "_acum[_acum >= 80]" in code


def test_detail_prints_plain_language_pareto_insight():
    code = build_summary_detail_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "print(f'{_n_cruce} de {_n_total} {_palabra} el {_pct_cruce:.0f}% del total.')" in code


def test_detail_pareto_marker_lands_on_the_correct_group_total_row_not_an_individual_row():
    """Empirical verification (same standard as Story 8.3) - same A/B/C/D
    dataset already used to regression-test the aggregate summary's marker
    position (test_summary_pareto_runs_end_to_end_marks_the_right_row_and_prints_insight),
    now checking the marker lands on the group's "— TOTAL" row in the
    detailed view, not on one of its individual rows."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "A", "B", "C", "C", "C", "D"],
            "neto": [100.0, 100.0, 300.0, 200.0, 200.0, 100.0, 50.0],
        }
    )
    # totals: C=500 (47.6%), B=300 (28.6%), A=200 (19.0%), D=50 (4.8%) -> total=1050
    # sorted desc: C(cum 47.6), B(cum 76.2), A(cum 95.2), D(cum 100.0) -> crossing row is A
    code = build_summary_detail_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert html is not None
    assert html.count("✓ ← 80% aquí") == 1
    row_a_total = html[html.index("A — TOTAL") : html.index("</tr>", html.index("A — TOTAL"))]
    assert "✓ ← 80% aquí" in row_a_total

    stdout = result["stdout"]
    assert "3 de 4" in stdout
    assert "95% del total." in stdout


def test_detail_zero_total_does_not_produce_inf_or_nan_in_the_80_20_columns():
    """Same zero-total guard as build_summary_code, now also needed for the
    group-level '% del total'/'% acumulado'/'80/20' columns this detailed
    view carries on each TOTAL row."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", "B"], "saldo": [1000.0, -1000.0]})
    code = build_summary_detail_code("df", ["cliente"], "saldo")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "inf" not in result["result_html"]
    assert "nan" not in result["result_html"]
    assert "inf" not in result["stdout"]


# --- Excel-style column filters (Story 8.4, user feedback: "colocar los
# filtros para ordenar también en ordenar tabla" / "también en Resumen y
# porcentaje por columna") -----------------------------------------------


def test_column_values_code_returns_sorted_distinct_values():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"vdor": ["C", "A", "B", "A", None]})
    code = build_column_values_code("df", "vdor")
    _assert_valid_python(code)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert result["result_records"] == [{"vdor": "A"}, {"vdor": "B"}, {"vdor": "C"}]


def test_column_values_code_stringifies_numeric_values():
    """Filter comparison (_filter_lines) also uses .astype(str) - both sides
    must agree on the string form regardless of the column's real dtype."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"legal": [3, 6, 3]})
    code = build_column_values_code("df", "legal")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert result["result_records"] == [{"legal": "3"}, {"legal": "6"}]


def test_sort_with_filter_only_includes_selected_values():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"vdor": ["A", "B", "C"], "neto": [100.0, 200.0, 300.0]}
    )
    code = build_sort_code("df", "neto", False, filters=[{"column": "vdor", "values": ["A", "C"]}])
    _assert_valid_python(code)
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert ">A<" in html and ">C<" in html
    assert ">B<" not in html


def test_sort_filter_percentages_reflect_the_filtered_subset_not_the_whole_file():
    """Excel's own behavior when you filter+look at a %: the total is of
    what's VISIBLE, not the whole underlying file."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"vdor": ["A", "B", "C"], "cantidad": [100.0, 200.0, 300.0]}
    )
    # Filtered to just A and C (100 + 300 = 400 total) - A should be 25%, not
    # 100/(100+200+300)=16.7% (the unfiltered grand total).
    code = build_sort_code(
        "df", "cantidad", False, filters=[{"column": "vdor", "values": ["A", "C"]}]
    )
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "25.0" in result["result_html"]
    assert "16.7" not in result["result_html"]


def test_sort_without_filters_is_unaffected_by_the_filters_parameter():
    """filters=None (the default) must produce byte-identical code to before
    this feature existed - no regression for the common, filter-less case."""
    with_default = build_sort_code("df", "neto", False)
    with_empty_list = build_sort_code("df", "neto", False, filters=[])
    with_none = build_sort_code("df", "neto", False, filters=None)
    assert with_default == with_empty_list == with_none
    assert "_filtrado" not in with_default


def test_summary_with_filter_only_aggregates_selected_values():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "A", "B", "C"],
            "vdor": ["V1", "V1", "V2", "V1"],
            "neto": [100.0, 50.0, 200.0, 300.0],
        }
    )
    # Filtered to vdor=V1 only -> cliente A totals 150, C totals 300; B (V2) excluded entirely.
    code = build_summary_code(
        "df", ["cliente"], "neto", filters=[{"column": "vdor", "values": ["V1"]}]
    )
    _assert_valid_python(code)
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert ">B<" not in html
    assert ">A<" in html and ">C<" in html


def test_summary_detail_with_filter_excludes_non_matching_rows_and_groups():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "A", "B"],
            "legal": [3, 6, 3],
            "neto": [100.0, 50.0, 200.0],
        }
    )
    code = build_summary_detail_code(
        "df", ["cliente"], "neto", filters=[{"column": "legal", "values": ["3"]}]
    )
    _assert_valid_python(code)
    result = execute_code(code, namespace)
    assert result["error"] is None
    html = result["result_html"]
    assert "150.0" not in html  # A's un-filtered total (100+50) must not appear
    assert ">B<" in html


def test_filters_with_a_single_quote_in_the_value_do_not_break_generated_syntax():
    """Filter values, like column names, can come from real (messy)
    user-uploaded Excel content - repr() must be used to embed them."""
    code = build_sort_code(
        "df", "neto", False, filters=[{"column": "cliente", "values": ["O'Brien", "A"]}]
    )
    _assert_valid_python(code)


# --- Pareto diagram (bars + cumulative-% line), drawn automatically ------
# (user feedback: "esta grafica la tenemos que sacar al instante en que
# hacemos el Resumen y porcentaje por columna con sus ejes en porcentaje")


def test_summary_code_also_draws_a_pareto_chart():
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "_ax1.bar(" in code
    assert "_ax2 = _ax1.twinx()" in code
    assert "_ax2.plot(" in code
    assert "_ax2.axhline(80" in code
    # the table itself is still the cell's final expression - the chart must
    # not replace it
    assert code.strip().splitlines()[-1] == "globals().pop('_vista')"


def test_summary_pareto_chart_runs_end_to_end_and_produces_an_image():
    """Empirical verification: execution.py's _capture_figure() must pick up
    the chart automatically (it runs after every cell regardless of the
    cell's final expression), so the SAME response carries both the table
    (result_html) and the chart (chart_svg)."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["A", "A", "B", "C", "C", "C"],
            "neto": [100.0, 100.0, 300.0, 200.0, 200.0, 100.0],
        }
    )
    code = build_summary_code("df", ["cliente"], "neto")
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert result["result_html"] is not None
    assert result["chart_svg"]


def test_summary_pareto_chart_hides_x_labels_past_the_cardinality_threshold():
    """A real file had 79 clients - individual x-axis labels for that many
    bars would only overlap into unreadable clutter, so they're hidden past
    HIGH_CARDINALITY_THRESHOLD (same one chart_builder.py uses)."""
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert f"if len(_t) <= {HIGH_CARDINALITY_THRESHOLD}:" in code
    assert "_ax1.set_xticks([])" in code


def test_summary_pareto_chart_formats_money_column_y_axis_as_colombian_pesos():
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "_fmt_valor = lambda v: '$ ' + f'{(v if abs(v) >= 0.5 else 0):,.0f}'.replace(',', 'X').replace('.', ',').replace('X', '.')" in code
    assert "_ax1.yaxis.set_major_formatter(plt.FuncFormatter(lambda y, _pos: _fmt_valor(y)))" in code


def test_summary_pareto_chart_non_money_y_axis_has_spanish_separators_and_no_peso_sign():
    code = build_summary_code("df", ["cliente"], "cantidad")
    _assert_valid_python(code)
    assert "_fmt_valor = lambda v: f'{(v if abs(v) >= 0.5 else 0):,.0f}'.replace(',', 'X').replace('.', ',').replace('X', '.')" in code
    assert "$" not in code


# --- Pareto (80/20) also for "Ordenar tabla", at individual-ROW level -----
# (user feedback: "tengo entendido que deberia hacerse no con el acumulado
# por representante legal sino por el detallado")


def test_sort_descending_also_gets_the_80_20_marker_and_chart():
    code = build_sort_code("df", "neto", False)
    _assert_valid_python(code)
    assert "'80/20'" in code
    assert "_ax1.bar(" in code
    assert "_ax2 = _ax1.twinx()" in code


def test_sort_ascending_does_not_get_the_80_20_marker_or_chart():
    """Ascending order ("menor a mayor") has no natural "80/20 from the top"
    reading - keeps the pre-existing %/cumulative-only view unchanged."""
    code = build_sort_code("df", "neto", True)
    _assert_valid_python(code)
    assert "'80/20'" not in code
    assert "_ax1.bar(" not in code


def test_sort_descending_pareto_marks_the_right_row_and_prints_row_level_insight():
    """Empirical verification: the 80/20 is computed over INDIVIDUAL ROWS
    (not grouped by any category), and the printed sentence says "fila(s)",
    not "categoría(s)"."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    # 4 individual invoice rows (same client repeated - the row-level 80/20
    # must not collapse them into one group, unlike build_summary_code).
    namespace["df"] = pd.DataFrame(
        {
            "cliente": ["LATIN", "LATIN", "LATIN", "OTRO"],
            "neto": [500.0, 290.0, 150.0, 60.0],
        }
    )
    code = build_sort_code("df", "neto", False)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert result["result_html"] is not None
    assert result["chart_svg"]
    # totals: 500+290+150+60=1000 -> cum 50, 79, 94, 100 - crossing at row 3 (94%)
    assert "3 de 4" in result["stdout"]
    assert "fila" in result["stdout"]
    assert "categoría" not in result["stdout"]


def test_sort_descending_pareto_formats_money_column_in_chart_y_axis():
    code = build_sort_code("df", "neto", False)
    _assert_valid_python(code)
    assert "_fmt_valor = lambda v: '$ ' + f'{(v if abs(v) >= 0.5 else 0):,.0f}'.replace(',', 'X').replace('.', ',').replace('X', '.')" in code
    assert "_ax1.yaxis.set_major_formatter(plt.FuncFormatter(lambda y, _pos: _fmt_valor(y)))" in code


def test_sort_descending_pareto_zero_total_does_not_produce_inf_or_nan():
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame({"cliente": ["A", "B"], "saldo": [1000.0, -1000.0]})
    code = build_sort_code("df", "saldo", False)
    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "inf" not in result["result_html"]
    assert "nan" not in result["result_html"]
    assert "inf" not in result["stdout"]


def test_pareto_chart_bars_get_a_hover_tooltip_with_name_value_and_cumulative_pct():
    """User feedback: "sería bueno tener un tooltip... para diferenciar[los]
    cuando no caben todos los representantes" - the Pareto chart's bars
    (both in build_summary_code and build_sort_code's descending branch)
    must be hoverable even when x-axis labels are hidden."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = pd.DataFrame(
        {"cliente": ["LATIN LOGISTICS", "OL GROUP"], "neto": [1234567.0, 500.0]}
    )
    code = build_summary_code("df", ["cliente"], "neto")
    _assert_valid_python(code)
    assert "_bp.set_gid('tt-' + _urlp.quote(f'{_i}: {_fmt_valor(_v)} ({_pct_txt(_a)} acum)'))" in code

    result = execute_code(code, namespace)
    assert result["error"] is None
    assert "<title>LATIN LOGISTICS: $ 1.234.567" in result["chart_svg"]


def test_summary_cumulative_share_never_drifts_past_100():
    """Regression (real file): cumsum of already-rounded '% del total'
    ended at 100.1% - the cumulative share is now computed from the raw
    running total, so the last row is exactly 100."""
    import matplotlib

    matplotlib.use("Agg")
    import pandas as pd

    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    # Thirds (33.3 + 33.3 + 33.3) and a tiny remainder: rounded shares sum
    # to something other than 100.
    namespace["df"] = pd.DataFrame(
        {"vendedor": ["A", "B", "C", "D"], "cantidad": [3333.0, 3333.0, 3333.0, 6.0]}
    )
    result = execute_code(build_summary_code("df", ["vendedor"], "cantidad"), namespace)
    assert result["error"] is None
    shares = [float(r["% acumulado"].replace(" %", "").replace(",", ".")) for r in result["result_records"]]
    assert shares[-1] == 100.0
    assert all(v <= 100.0 for v in shares)


# --- Análisis a mano (2026-12): filtros de rango/fecha/excluir y dinero ----

import pandas as _pd  # noqa: E402
import pytest  # noqa: E402

from app.notebook.chart_builder import _looks_like_money, money_columns  # noqa: E402
from app.notebook.table_builder import (  # noqa: E402
    MAX_FILTER_VALUES,
    _filter_lines,
    build_column_range_code,
    build_filtered_count_code,
    describe_filter,
    normalize_filters,
)


def _run_cell(code, df):
    from app.notebook.execution import build_namespace, execute_code

    namespace = build_namespace()
    namespace["df"] = df
    result = execute_code(code, namespace)
    assert result["error"] is None, result["error"]
    return result, namespace


def _ventas():
    return _pd.DataFrame(
        {
            "Cliente": ["A", "B", "C", "D", None],
            "Total": [100.0, 250.0, None, -40.0, 10.0],
            "Kilos": [1, 2, 3, 4, 5],
            "Fecha": [20260105, 20260210, 20260315, 20260420, "basura"],
        }
    )


def _filtered(filters):
    lines, source = _filter_lines("df", filters)
    _result, ns = _run_cell("\n".join(lines + [f"_out = {source}"]), _ventas())
    return ns["_out"]


def test_category_filter_include_and_exclude():
    assert list(_filtered([{"column": "Cliente", "values": ["A", "B"]}])["Cliente"]) == ["A", "B"]
    excluded = _filtered([{"column": "Cliente", "values": ["A", "B"], "exclude": True}])
    assert list(excluded["Cliente"].fillna("(vacío)")) == ["C", "D", "(vacío)"]


def test_range_filter_one_bound_swaps_and_drops_nulls():
    assert list(_filtered([{"column": "Total", "min": 0}])["Total"]) == [100.0, 250.0, 10.0]
    assert list(_filtered([{"column": "Total", "max": 50}])["Total"]) == [-40.0, 10.0]
    # min > max is swapped
    assert list(_filtered([{"column": "Total", "min": 200, "max": 50}])["Total"]) == [100.0]


def test_date_filter_handles_yyyymmdd_and_reports_unparseable():
    lines, source = _filter_lines("df", [{"column": "Fecha", "from": "2026-02-01", "to": "2026-03-15"}])
    result, ns = _run_cell("\n".join(lines + [f"_out = {source}"]), _ventas())
    assert list(ns["_out"]["Cliente"]) == ["B", "C"]
    assert "1 filas con fecha no reconocible" in result["stdout"]


def test_date_filter_on_real_and_text_dates():
    df = _pd.DataFrame({"F": ["05/01/2026", "20/02/2026", "xx"], "v": [1, 2, 3]})
    lines, source = _filter_lines("df", [{"column": "F", "from": "2026-02-01"}])
    _result, ns = _run_cell("\n".join(lines + [f"_out = {source}"]), df)
    assert list(ns["_out"]["v"]) == [2]


def test_normalize_filters_rejects_bad_shapes():
    for bad in (
        [{"column": "x"}],
        [{"column": "x", "min": "1"}],
        [{"column": "x", "min": True}],
        [{"column": "x", "from": "no-fecha"}],
        [{"column": "x", "values": ["a"], "exclude": "si"}],
        [{"column": "", "values": []}],
        "x",
    ):
        with pytest.raises(ValueError):
            normalize_filters(bad)
    assert normalize_filters([{"column": "x", "from": "2026-03-01", "to": "2026-01-01"}]) == [
        {"column": "x", "from": "2026-01-01", "to": "2026-03-01"}
    ]


def test_describe_filter_lines():
    assert describe_filter({"column": "Ciudad", "values": ["Cali"]}) == "Ciudad = Cali"
    assert describe_filter({"column": "Ciudad", "values": ["Cali"], "exclude": True}) == "Ciudad excepto Cali"
    assert describe_filter({"column": "Total", "min": 1000.0}) == "Total desde 1.000"
    assert describe_filter({"column": "F", "from": "2026-01-01", "to": "2026-02-01"}) == "F entre 2026-01-01 y 2026-02-01"


def test_filtered_count_and_column_range_codes():
    result, _ = _run_cell(build_filtered_count_code("df", [{"column": "Total", "min": 0}]), _ventas())
    assert "FILAS=3/5" in result["stdout"]
    result, _ = _run_cell(build_column_range_code("df", "Total", "numero"), _ventas())
    assert "RANGO=-40.0|250.0|0" in result["stdout"]
    result, _ = _run_cell(build_column_range_code("df", "Fecha", "fecha"), _ventas())
    assert "RANGO=2026-01-05|2026-04-20|1" in result["stdout"]


def test_column_values_search_and_total():
    df = _pd.DataFrame({"c": [f"LATIN {i}" for i in range(MAX_FILTER_VALUES + 20)] + ["OTRO"]})
    result, _ = _run_cell(build_column_values_code("df", "c"), df)
    assert f"TOTAL_VALORES={MAX_FILTER_VALUES + 21}" in result["stdout"]
    assert len(result["result_records"]) <= MAX_FILTER_VALUES
    result, _ = _run_cell(build_column_values_code("df", "c", search="otro"), df)
    assert result["result_records"] == [{"c": "OTRO"}]


def test_money_context_overrides_the_name_heuristic():
    assert _looks_like_money("Total") is True  # new keyword
    assert _looks_like_money("% del total") is False
    assert _looks_like_money("Kilos") is False
    with money_columns(["Kilos"]):
        assert _looks_like_money("Kilos") is True
        assert _looks_like_money("Total") is False
    assert _looks_like_money("Kilos") is False


def test_sort_formats_every_explicit_money_column_and_keeps_nulls():
    with money_columns(["Kilos", "Total"]):
        code = build_sort_code("df", "Kilos", False)
    result, _ = _run_cell(code, _ventas())
    html = result["result_html"]
    assert "$ 5" in html and "$ 250" in html  # Kilos (order column) and Total (other)
    assert "$ nan" not in html
    assert "$ -40" in html


def test_sort_without_money_list_keeps_historic_single_column_format():
    code = build_sort_code("df", "Kilos", False)
    assert "_vista" not in code


def test_date_filter_on_tz_aware_dates():
    df = _pd.DataFrame(
        {"F": _pd.to_datetime(["2026-01-05", "2026-02-10"]).tz_localize("America/Bogota"), "v": [1, 2]}
    )
    lines, source = _filter_lines("df", [{"column": "F", "from": "2026-02-01"}])
    _result, ns = _run_cell("\n".join(lines + [f"_out = {source}"]), df)
    assert list(ns["_out"]["v"]) == [2]


def test_column_range_ignores_infinite_values():
    df = _pd.DataFrame({"x": [1.0, float("inf"), -float("inf"), 5.0]})
    result, _ = _run_cell(build_column_range_code("df", "x", "numero"), df)
    assert "RANGO=1.0|5.0|0" in result["stdout"]


def test_units_are_never_money():
    for name in ("Total kilos", "Total unidades", "Horas", "Total cajas", "Días", "Margen %", "Porcentaje"):
        assert _looks_like_money(name) is False, name
    assert _looks_like_money("Total") is True


# --- Constructor del paso 4 (2026-12): tabla cruzada -----------------------

from app.notebook.table_builder import (  # noqa: E402
    DISPLAY_SCRATCH,
    MARGIN_LABEL,
    NOTICE_PREFIX,
    PIVOT_SCRATCH,
    build_pivot_code,
    pivot_lines,
)


def _cartera(n=200):
    return _pd.DataFrame(
        {
            "Vendedor": [f"V{i % 25}" for i in range(n)],
            "Zona": [f"Z{i % 15}" for i in range(n)],
            "Saldo": [float(i * 10) for i in range(n)],
            "Fecha": _pd.date_range("2023-01-01", periods=n, freq="5D"),
        }
    )


def _pivot(df, rows, columns=None, value=None, agg="sum", money=None, filters=None, **kwargs):
    """(screen result, namespace holding the numeric `_pv`). The screen code
    leaves nothing behind, so the numeric table comes from pivot_lines()."""
    with money_columns(money):
        code = build_pivot_code("df", rows, columns, value, agg, filters=filters, **kwargs)
    _assert_valid_python(code)
    result, ns = _run_cell(code, df)
    assert not [n for n in PIVOT_SCRATCH + DISPLAY_SCRATCH if n in ns], "helpers left in the session"
    lines, source = _filter_lines("df", filters or [])
    with money_columns(money):
        numeric_code = "\n".join(lines + pivot_lines(source, rows, columns, value, agg, **kwargs))
    _r, numeric = _run_cell(numeric_code, df)
    return result, numeric


def test_pivot_cross_table_totals_and_otros():
    df = _cartera()
    result, ns = _pivot(df, ["Vendedor"], "Zona", "Saldo", "sum", money=["Saldo"], top_rows=20)
    pv = ns["_pv"]
    # 20 rows + "Otros (5)" + totals; 12 columns + "Otros (3)" + totals + % columns
    assert list(pv.index[-2:]) == ["Otros (5)", MARGIN_LABEL]
    assert len(pv.index) == 22
    assert "Otros (3)" in pv.columns and MARGIN_LABEL in pv.columns
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == df["Saldo"].sum()
    # Totals per row and per column add up
    body = pv.drop(index=MARGIN_LABEL)
    value_cols = [c for c in pv.columns if c not in (MARGIN_LABEL, "% del total", "% acumulado")]
    assert abs(body[value_cols].sum(axis=1) - body[MARGIN_LABEL]).max() < 1e-6
    assert abs(pv.loc[MARGIN_LABEL, value_cols] - body[value_cols].sum()).max() < 1e-6
    # Rows ranked by their total, largest first
    assert list(body[MARGIN_LABEL].iloc[:20]) == sorted(body[MARGIN_LABEL].iloc[:20], reverse=True)
    assert pv.loc[MARGIN_LABEL, "% del total"] == 100.0
    # Notices in plain words, out of the table
    notices = [line for line in result["stdout"].splitlines() if line.startswith(NOTICE_PREFIX)]
    assert any("Hay 25 valores de Vendedor" in n and "«Otros»" in n for n in notices)
    assert any("Hay 15 valores de Zona" in n for n in notices)
    # Money on screen: every value cell in pesos, percentages "46,3 %"
    first = result["result_records"][0]
    assert str(first[MARGIN_LABEL]).startswith("$ ")
    assert first["% del total"].endswith(" %") and "." not in first["% del total"]


def test_pivot_count_without_value_counts_rows():
    df = _cartera(30)
    result, ns = _pivot(df, ["Zona"], None, None, "count")
    pv = ns["_pv"]
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == 30
    assert pv.loc["Z0", MARGIN_LABEL] == 2
    assert str(pv[MARGIN_LABEL].dtype) == "int64"
    assert not str(result["result_records"][0][MARGIN_LABEL]).startswith("$")


def test_pivot_date_rows_group_by_month_in_time_order():
    df = _cartera(200)  # ~33 months
    result, ns = _pivot(df, ["Fecha"], None, "Saldo", "sum", date_columns=["Fecha"], top_rows=20)
    pv = ns["_pv"]
    labels = list(pv.index)
    assert labels[0].startswith("Antes de ")
    months = labels[1:-1]
    assert months == sorted(months) and len(months) == 20
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == df["Saldo"].sum()
    assert "% acumulado" not in pv.columns  # no running share over time
    assert "meses en Fecha" in result["stdout"]


def test_pivot_mean_totals_come_from_raw_rows_and_no_percent():
    df = _pd.DataFrame({"Zona": ["A", "A", "B"], "Tipo": ["x", "y", "x"], "Precio": [10.0, 20.0, 60.0]})
    _result, ns = _pivot(df, ["Zona"], "Tipo", "Precio", "mean")
    pv = ns["_pv"]
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == 30.0  # mean of every row, not of the cells
    assert "% del total" not in pv.columns


def test_pivot_respects_filters_and_show_percent_off():
    df = _cartera(60)
    _result, ns = _pivot(
        df, ["Vendedor"], "Zona", "Saldo", "sum",
        filters=[{"column": "Zona", "values": ["Z1", "Z2"]}], show_percent=False,
    )
    pv = ns["_pv"]
    assert set(pv.columns) == {"Z1", "Z2", MARGIN_LABEL}
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == df[df["Zona"].isin(["Z1", "Z2"])]["Saldo"].sum()


def test_summary_top_n_announces_and_hides_percent():
    df = _cartera(60)
    code = build_summary_code("df", ["Vendedor"], "Saldo", top_n=20, show_percent=False, announce_top_n=True)
    result, _ = _run_cell(code, df)
    assert NOTICE_PREFIX + "Hay 25 valores de Vendedor" in result["stdout"]
    records = result["result_records"]
    assert len(records) == 21 and records[-1]["Vendedor"].startswith("Otros (")
    assert set(records[0]) == {"Vendedor", "Saldo"}


def test_pivot_blank_keys_become_vacio_and_are_counted():
    df = _pd.DataFrame({"Zona": ["A", None, "  ", "B"], "Tipo": ["x", "y", None, ""], "Saldo": [1.0, 2.0, 3.0, 4.0]})
    _result, ns = _pivot(df, ["Zona"], "Tipo", "Saldo", "sum")
    pv = ns["_pv"]
    assert "(vacío)" in pv.index and "(vacío)" in pv.columns
    body = pv.drop(index=MARGIN_LABEL)
    assert body[MARGIN_LABEL].sum() == pv.loc[MARGIN_LABEL, MARGIN_LABEL] == 10.0


def test_pivot_real_values_named_like_its_own_labels_are_renamed():
    df = _pd.DataFrame(
        {"Zona": ["Total general", "B"], "Tipo": ["Zona", "% del total"], "Saldo": [5.0, 7.0]}
    )
    result, ns = _pivot(df, ["Zona"], "Tipo", "Saldo", "sum")
    pv = ns["_pv"]
    assert "Total general (dato)" in pv.index
    assert {"Zona (dato)", "% del total (dato)"} <= set(pv.columns)
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == 12.0
    assert result["result_records"][-1]["Zona"] == MARGIN_LABEL  # reset_index works


def test_pivot_without_positive_total_shows_no_percent():
    df = _pd.DataFrame({"Zona": ["A", "B"], "Saldo": [100.0, -300.0]})
    result, ns = _pivot(df, ["Zona"], None, "Saldo", "sum")
    assert "% del total" not in ns["_pv"].columns and "% acumulado" not in ns["_pv"].columns
    assert NOTICE_PREFIX + "El total general es cero o negativo" in result["stdout"]


def test_pivot_screen_has_one_header_row_names_left_and_spanish_numbers():
    df = _pd.DataFrame(
        {
            "Vendedor": ["Ana", "Ana", "Luis"],
            "Zona": ["Norte", "Sur", "Norte"],
            "Saldo": [249088.0, 1000.0, 200000.0],
            "Unidades": [1234.0, 2.5, 10.0],
        }
    )
    result, _ns = _pivot(df, ["Vendedor"], "Zona", "Saldo", "sum", money=["Saldo"])
    html = result["result_html"]
    assert html.count("<tr", 0, html.index("</thead>")) == 1  # one header row
    assert "<th>Vendedor</th>" in html
    first = result["result_records"][0]
    assert first["Vendedor"] == "Ana"  # records still keyed by the row label
    assert first["Norte"] == "$ 249.088"
    assert first["% del total"] == "55,6 %"
    # A non-money value: thousands "." and decimal ",".
    result, _ns = _pivot(df, ["Vendedor"], None, "Unidades", "sum", money=[])
    first = result["result_records"][0]
    assert first[MARGIN_LABEL] == "1.236,5"
    assert result["result_records"][1][MARGIN_LABEL] == "10"


def test_summary_screen_has_one_header_row_and_spanish_percent():
    df = _pd.DataFrame({"Vendedor": ["A", "B", "B"], "Unidades": [4630.0, 2685.0, 2685.0]})
    result, _ = _run_cell(build_summary_code("df", ["Vendedor"], "Unidades"), df)
    html = result["result_html"]
    assert html.count("<tr", 0, html.index("</thead>")) == 1
    records = result["result_records"]
    assert records[0]["Vendedor"] == "B"
    assert records[0]["Unidades"] == "5.370"
    assert records[1]["% del total"] == "46,3 %"


def test_filter_description_uses_spanish_numbers():
    assert describe_filter({"column": "Saldo", "min": 1234567.5}) == "Saldo desde 1.234.567,5"


def test_summary_leaves_no_display_helpers_in_the_session():
    df = _pd.DataFrame({"Vendedor": ["A", "B"], "Saldo": [1.0, 2.0]})
    _result, ns = _run_cell(build_summary_code("df", ["Vendedor"], "Saldo"), df)
    assert not [n for n in DISPLAY_SCRATCH + ("_vista",) if n in ns]


def test_summary_by_two_columns_keys_records_by_both_names():
    df = _pd.DataFrame({"Vendedor": ["A", "A", "B"], "Zona": ["N", "S", "N"], "Saldo": [1.0, 2.0, 3.0]})
    result, _ = _run_cell(build_summary_code("df", ["Vendedor", "Zona"], "Saldo"), df)
    records = result["result_records"]
    assert [r["Vendedor - Zona"] for r in records] == ["B - N", "A - S", "A - N"]
    assert "<th>Vendedor - Zona</th>" in result["result_html"]


def test_tiny_values_never_print_minus_zero():
    df = _pd.DataFrame({"Vendedor": ["A", "B", "C"], "Unidades": [-0.001, 50.0, 50.0]})
    result, _ = _run_cell(build_summary_code("df", ["Vendedor"], "Unidades", negatives=None), df)
    tiny = next(r for r in result["result_records"] if r["Vendedor"] == "A")
    assert tiny["Unidades"] == "0"
    assert tiny["% del total"] == "0,0 %"
    df = df.rename(columns={"Unidades": "Saldo"})
    with money_columns(["Saldo"]):
        result, _ = _run_cell(build_summary_code("df", ["Vendedor"], "Saldo", negatives=None), df)
    tiny = next(r for r in result["result_records"] if r["Vendedor"] == "A")
    assert tiny["Saldo"] == "$ 0"


# --- Ronda 2 (2026-12): negativos en la cruzada, varios valores, "<0,1 %" ---


def test_pivot_negative_and_blank_rows_leave_the_percentages():
    df = _pd.DataFrame(
        {
            "Vendedor": ["A", "A", "B", "0", None, "C"],
            "Zona": ["N", "S", "N", "S", "N", "S"],
            "Saldo": [60.0, 20.0, 15.0, -18.0, 7.0, 5.0],
        }
    )
    result, ns = _pivot(df, ["Vendedor"], "Zona", "Saldo", "sum", money=["Saldo"])
    pv = ns["_pv"]
    labels = list(pv.index)
    # Rows > 0 first, then the ones out of the % (blank and <= 0), then the total.
    assert labels[:3] == ["A", "B", "C"]
    assert set(labels[3:5]) == {"0", "(vacío)"} and labels[-1] == MARGIN_LABEL
    # Shares over the rows > 0 (100): the running share ends at exactly 100.
    assert abs(pv.loc["C", "% acumulado"] - 100.0) < 1e-9
    assert pv["% acumulado"].max() <= 100.0 + 1e-9
    for k in ("0", "(vacío)", MARGIN_LABEL):
        assert _pd.isna(pv.loc[k, "% acumulado"])
    assert _pd.isna(pv.loc["0", "% del total"]) and _pd.isna(pv.loc[MARGIN_LABEL, "% del total"])
    notices = [line for line in result["stdout"].splitlines() if line.startswith(NOTICE_PREFIX)]
    assert any("1 valor de Vendedor con Saldo neto ≤ 0" in n and "no entra en los %" in n for n in notices)
    assert any("filas sin Vendedor" in n for n in notices)
    # On screen: empty cells, never "NaN".
    assert "NaN" not in result["result_html"] and "nan" not in result["result_html"]
    total = result["result_records"][-1]
    assert total["Vendedor"] == MARGIN_LABEL and total["% acumulado"] == ""


def test_pivot_total_row_has_no_running_share():
    df = _cartera(40)
    result, ns = _pivot(df, ["Vendedor"], None, "Saldo", "sum")
    assert _pd.isna(ns["_pv"].loc[MARGIN_LABEL, "% acumulado"])
    assert ns["_pv"].loc[MARGIN_LABEL, "% del total"] == 100.0
    assert result["result_records"][-1]["% acumulado"] == ""


def test_tiny_positive_share_reads_less_than_a_tenth():
    df = _pd.DataFrame({"Zona": ["A", "B"], "Saldo": [100000.0, 40.0]})
    result, _ns = _pivot(df, ["Zona"], None, "Saldo", "sum")
    assert result["result_records"][1]["% del total"] == "<0,1 %"
    summary, _ = _run_cell(build_summary_code("df", ["Zona"], "Saldo"), df)
    assert summary["result_records"][1]["% del total"] == "<0,1 %"


def test_pivot_several_values_one_column_each_with_money_total():
    df = _pd.DataFrame(
        {
            "Vendedor": ["A", "A", "B", "C"],
            "Corriente": [10.0, 0.0, 5.0, 1.0],
            "1 - 30": [0.0, 20.0, 0.0, 1.0],
            "Más de 90": [3.0, 0.0, 50.0, 0.0],
        }
    )
    values = ["Corriente", "1 - 30", "Más de 90"]
    result, ns = _pivot(df, ["Vendedor"], None, None, "sum", money=values, values=values)
    pv = ns["_pv"]
    assert list(pv.columns) == values + [MARGIN_LABEL]
    assert "% del total" not in pv.columns
    # Ranked by every value together: B (55), A (33), C (2).
    assert list(pv.index) == ["B", "A", "C", MARGIN_LABEL]
    assert pv.loc["A", MARGIN_LABEL] == 33.0
    assert list(pv.loc[MARGIN_LABEL, values]) == [16.0, 21.0, 53.0]
    first = result["result_records"][0]
    assert first["Corriente"] == "$ 5" and first[MARGIN_LABEL] == "$ 55"


def test_pivot_several_values_without_all_money_has_no_row_total():
    df = _pd.DataFrame({"Vendedor": ["A", "B"], "Saldo": [10.0, 5.0], "Dias": [30.0, 60.0]})
    result, ns = _pivot(df, ["Vendedor"], None, None, "sum", money=["Saldo"], values=["Saldo", "Dias"])
    assert MARGIN_LABEL not in ns["_pv"].columns
    # Pesos + días don't add up: rows ranked by the first value (Saldo).
    assert list(ns["_pv"].index) == ["A", "B", MARGIN_LABEL]
    first = result["result_records"][0]
    assert first["Vendedor"] == "A" and first["Saldo"] == "$ 10" and first["Dias"] == "30"


def test_pivot_several_values_averaged_are_ranked_by_the_first_value():
    df = _pd.DataFrame({"Vendedor": ["A", "B", "C"], "Saldo": [10.0, 30.0, 20.0], "Dias": [90.0, 1.0, 5.0]})
    _result, ns = _pivot(df, ["Vendedor"], None, None, "mean", money=["Saldo", "Dias"], values=["Saldo", "Dias"])
    assert list(ns["_pv"].index) == ["B", "C", "A", MARGIN_LABEL]


def test_pivot_date_rows_leave_blank_dates_and_negative_months_out_of_the_percent():
    import math

    df = _pd.DataFrame(
        {
            "Fecha": [_pd.Timestamp("2026-01-10"), _pd.Timestamp("2026-02-10"), _pd.Timestamp("2026-03-10"), None],
            "Saldo": [300.0, -50.0, 100.0, 40.0],
        }
    )
    result, ns = _pivot(df, ["Fecha"], None, "Saldo", "sum", date_columns=["Fecha"])
    pv = ns["_pv"]
    pct = pv["% del total"]
    assert math.isnan(pct["(sin fecha)"])
    assert math.isnan(pct["2026-02"])
    assert math.isnan(pct[MARGIN_LABEL])
    assert pct["2026-01"] + pct["2026-03"] == pytest.approx(100.0)
    assert "% acumulado" not in pv.columns
    assert NOTICE_PREFIX + "1 valor de Fecha con Saldo neto ≤ 0" in result["stdout"]
    assert NOTICE_PREFIX + "Las filas sin Fecha (sin fecha) no entran en los %." in result["stdout"]


# --- Ver las filas detrás de una cifra (13.1): filtro «grupo» ---------------

from app.notebook.table_builder import DETAIL_MAX_ROWS, build_detail_rows_code  # noqa: E402


def _detail(df, filters, value=None):
    """(rows, total, sum or None, records) of build_detail_rows_code."""
    code = build_detail_rows_code("df", filters, value)
    _assert_valid_python(code)
    result, ns = _run_cell(code, df)
    assert not [n for n in PIVOT_SCRATCH + ("_det_num", "_detalle") if n in ns], "helpers left in the session"
    lines = result["stdout"].splitlines()
    rows, total = (int(x) for x in next(l for l in lines if l.startswith("FILAS="))[6:].split("/"))
    suma = next((float(l[5:]) for l in lines if l.startswith("SUMA=")), None)
    return rows, total, suma, result["result_records"]


def _zonas():
    return _pd.DataFrame(
        {
            "Vendedor": ["A", "A", "B", "B", "C", None, "  ", "D", "E", "A"],
            "Subzona": ["N", "S", "N", "S", "N", "N", "S", None, "N", "N"],
            "Zona": ["COSTA NORTE"] * 5 + ["CENTRO"] * 5,
            "Saldo": [10.5, 20.0, 30.25, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0],
            "Fecha": ["2026-03-01", "2026-03-20", "2026-04-02", "basura", None,
                      "2026-01-10", "2026-02-11", "2026-03-05", "2026-04-30", "2026-04-01"],
        }
    )


def test_group_filter_is_validated_and_described():
    canonical = normalize_filters([
        {"column": "Zona", "group": "COSTA NORTE"},
        {"column": "Vendedor", "group": "Otros (12)", "rest": ["A", "B"]},
        {"column": "Fecha", "group": "2026-03", "month": True},
    ])
    assert canonical[0] == {"column": "Zona", "group": "COSTA NORTE", "month": False}
    assert canonical[1]["rest"] == ["A", "B"]
    assert [describe_filter(f) for f in canonical] == [
        "Zona = COSTA NORTE", "Vendedor: Otros (12)", "Fecha: 2026-03",
    ]
    assert describe_filter({"column": "Zona", "group": "", "month": False}) == "Zona = (vacío)"
    for bad in (
        {"column": "Zona", "group": 3},
        {"column": "Zona", "group": "A", "month": "sí"},
        {"column": "Zona", "group": "A", "rest": "A"},
        {"column": "Zona", "group": "A", "rest": [1]},
    ):
        with pytest.raises(ValueError):
            normalize_filters([bad])


def test_group_filter_rows_and_sum_match_the_pivot_cell_with_other_filters():
    df = _zonas()
    filters = [{"column": "Zona", "values": ["COSTA NORTE"]}]
    _result, ns = _pivot(df, ["Vendedor"], "Subzona", "Saldo", "sum", filters=filters)
    pv = ns["_pv"]
    rows, total, suma, records = _detail(df, filters + [{"column": "Vendedor", "group": "B"}], "Saldo")
    assert (rows, total) == (2, 10)
    assert suma == pv.loc["B", MARGIN_LABEL] == 70.25
    assert {r["Vendedor"] for r in records} == {"B"}
    # Cross cell: Vendedor A x Subzona N (only A rows of COSTA NORTE in N)
    rows, _t, suma, _r = _detail(
        df, filters + [{"column": "Vendedor", "group": "A"}, {"column": "Subzona", "group": "N"}], "Saldo"
    )
    assert rows == 1 and suma == pv.loc["A", "N"] == 10.5
    # "Total general" column of A: no Subzona condition -> every A row
    rows, _t, suma, _r = _detail(df, filters + [{"column": "Vendedor", "group": "A"}], "Saldo")
    assert suma == pv.loc["A", MARGIN_LABEL] == 30.5


def test_group_filter_rest_opens_everything_not_shown():
    df = _cartera(60)
    _result, ns = _pivot(df, ["Vendedor"], None, "Saldo", "sum", top_rows=20)
    pv = ns["_pv"]
    shown = [k for k in pv.index if k not in (MARGIN_LABEL,) and not k.startswith("Otros (")]
    otros = next(k for k in pv.index if k.startswith("Otros ("))
    rows, _t, suma, _r = _detail(df, [{"column": "Vendedor", "group": otros, "rest": shown}], "Saldo")
    assert suma == pytest.approx(pv.loc[otros, MARGIN_LABEL])
    assert rows == int((~df["Vendedor"].isin(shown)).sum())


def test_group_filter_blank_and_month_keys():
    df = _zonas()
    # None and "  " are both the "(vacío)" bucket, like the cross table.
    _result, ns = _pivot(df, ["Vendedor"], None, "Saldo", "sum")
    rows, _t, suma, _r = _detail(df, [{"column": "Vendedor", "group": "(vacío)"}], "Saldo")
    assert rows == 2 and suma == ns["_pv"].loc["(vacío)", MARGIN_LABEL] == 130.0
    # A blank label is only the cells with spaces (the summary's own group).
    rows_blank, _t, suma_blank, _r = _detail(df, [{"column": "Vendedor", "group": "  "}], "Saldo")
    assert (rows_blank, suma_blank) == (1, 70.0)
    # Month keys: same parser and same rows as the table's month axis.
    _result, ns = _pivot(df, ["Fecha"], None, "Saldo", "sum", date_columns=["Fecha"])
    pv = ns["_pv"]
    for key in ("2026-03", "2026-04", "(sin fecha)"):
        _rows, _t, suma, _r = _detail(df, [{"column": "Fecha", "group": key, "month": True}], "Saldo")
        assert suma == pytest.approx(pv.loc[key, MARGIN_LABEL]), key


def test_group_filter_month_rest_is_antes_de():
    df = _cartera(200)
    _result, ns = _pivot(df, ["Fecha"], None, "Saldo", "sum", date_columns=["Fecha"])
    pv = ns["_pv"]
    antes = pv.index[0]
    shown = [k for k in pv.index[1:] if k != MARGIN_LABEL]
    _rows, _t, suma, _r = _detail(
        df, [{"column": "Fecha", "group": antes, "month": True, "rest": shown}], "Saldo"
    )
    assert suma == pytest.approx(pv.loc[antes, MARGIN_LABEL])


def test_group_filter_matches_every_row_of_a_summary_table():
    # Summary tables (builder without "Columnas por", step 3 cards) group the
    # raw values: a "  " group of its own, nulls out of the ranking.
    df = _zonas()
    result, _ns = _run_cell(build_summary_code("df", ["Vendedor"], "Saldo"), df)
    shown = {str(r["Vendedor"]): r["Saldo"] for r in result["result_records"] if r["Vendedor"] != "Total"}
    assert "  " in shown
    for label, value in shown.items():
        if isinstance(value, (int, float)):
            _rows, _t, suma, _r = _detail(df, [{"column": "Vendedor", "group": label}], "Saldo")
            assert suma == pytest.approx(value), label


def test_detail_rows_sum_only_for_numeric_columns():
    df = _pd.DataFrame({"Z": ["a", "a"], "Codigo": ["12", "x"], "Flag": [True, False], "V": [1.0, float("inf")]})
    for column in ("Codigo", "Flag"):
        assert _detail(df, [{"column": "Z", "group": "a"}], column)[2] is None


def test_group_filter_renamed_label_and_numbers_as_text():
    df = _pd.DataFrame({"Zona": ["Total general", "B", 3.0], "Saldo": [5.0, 7.0, 1.0]})
    rows, _t, suma, _r = _detail(df, [{"column": "Zona", "group": "Total general (dato)"}], "Saldo")
    assert rows == 1 and suma == 5.0
    rows, _t, suma, _r = _detail(df, [{"column": "Zona", "group": "3.0"}], "Saldo")
    assert rows == 1 and suma == 1.0
    # A text cell "3.0" is still found by its own label.
    df = _pd.DataFrame({"Zona": ["3.0", "B"], "Saldo": [2.0, 7.0]})
    assert _detail(df, [{"column": "Zona", "group": "3.0"}], "Saldo")[:1] == (1,)


def test_detail_rows_quoted_columns_text_value_and_cap():
    name = "Cliente's \"ñ\""
    df = _pd.DataFrame({name: ["x'y"] * 150 + ["z"] * 5, "Texto": ["a"] * 155, "Valor": [1.0] * 155})
    rows, total, suma, records = _detail(df, [{"column": name, "group": "x'y"}], "Valor")
    assert (rows, total, suma) == (150, 155, 150.0)
    assert len(records) == DETAIL_MAX_ROWS == 100
    # A text column has no sum; no value column either.
    assert _detail(df, [{"column": name, "group": "z"}], "Texto")[2] is None
    assert _detail(df, [], None)[:3] == (155, 155, None)


# --- Cuadre al peso (historia 13-2) -------------------------------------------

import json as _json  # noqa: E402
import os as _os  # noqa: E402

from app.notebook.table_builder import CUADRE_PREFIX, CUADRE_SCRATCH, build_pivot_code  # noqa: E402

# Folder with the two real client reports (not in the repo: client data).
# Without SICO_PRUEBA_XLS_DIR the real-file test says so when it skips.
_SCRATCH_XLS = _os.environ.get("SICO_PRUEBA_XLS_DIR")


def _cuadre_de(code, df):
    result, namespace = _run_cell(code, df)
    lines = [l for l in result["stdout"].splitlines() if l.startswith(CUADRE_PREFIX)]
    assert len(lines) == 1, result["stdout"]
    # No helper of the cuadre stays in the session.
    assert not [n for n in CUADRE_SCRATCH if n in namespace]
    return _json.loads(lines[0][len(CUADRE_PREFIX):])


def _assert_cierra(cuadre, filas):
    assert cuadre["filas"] == filas
    assert sum(p["filas"] for p in cuadre["partes"]) == filas
    assert all(p["filas"] > 0 for p in cuadre["partes"])
    if cuadre["total"] is not None:
        decimales = cuadre["decimales"]
        suma = round(sum(p["valor"] for p in cuadre["partes"]), decimales)
        assert suma == cuadre["total"]


def _partes(cuadre):
    return {p["tipo"]: p for p in cuadre["partes"]}


def _raro():
    """Names nobody would program for: quotes, spaces, a «Total general» value."""
    return _pd.DataFrame(
        {
            "Cliente 'raro' \"x\"": ["Total general", "B", "B", "C", None, "D", " "],
            "Valor neto $": [100.4, 50.3, 50.3, -20.0, 7.0, 3.3, 1.0],
        }
    )


def test_cuadre_del_resumen_cierra_con_nombres_raros():
    df = _raro()
    dim, val = df.columns
    cuadre = _cuadre_de(build_summary_code("df", [dim], val, top_n=2), df)
    _assert_cierra(cuadre, len(df))
    partes = _partes(cuadre)
    # Exact total of the rows, rounded once (pesos: no decimals).
    assert cuadre["total"] == round(_pd.to_numeric(df[val]).sum())
    assert cuadre["dinero"] is True and cuadre["decimales"] == 0
    assert partes["neto"]["etiqueta"] == "Fuera del ranking (neto ≤ 0) (1)" and partes["neto"]["valor"] == -20
    assert partes["vacio"]["filas"] == 1 and partes["vacio"]["etiqueta"] == f"Sin {dim}"
    assert partes["otros"]["etiqueta"].startswith("Otros (")
    assert partes["mostrados"]["grupos"] == 2


def test_cuadre_ajusta_por_mayor_residuo():
    """0,4 + 0,4 + 0,4 = 1,2 -> $ 1: the parts are adjusted so they add up
    to the rounded total, never to 0 (each one rounded alone)."""
    df = _pd.DataFrame({"Grupo": ["A", "B", None], "Saldo": [0.4, 0.4, 0.4]})
    cuadre = _cuadre_de(build_summary_code("df", ["Grupo"], "Saldo", top_n=1), df)
    assert cuadre["total"] == 1
    assert sorted(p["valor"] for p in cuadre["partes"]) == [0, 0, 1]
    _assert_cierra(cuadre, 3)


def test_cuadre_no_dinero_lleva_dos_decimales():
    df = _pd.DataFrame({"Grupo": ["A", "B", "C"], "Kilos": [0.333, 0.333, 0.334]})
    cuadre = _cuadre_de(build_summary_code("df", ["Grupo"], "Kilos"), df)
    assert cuadre["dinero"] is False and cuadre["decimales"] == 2
    assert cuadre["total"] == 1.0
    _assert_cierra(cuadre, 3)


def test_cuadre_promedio_solo_cuadra_filas_y_conteo_sin_pesos():
    df = _raro()
    dim, val = df.columns
    promedio = _cuadre_de(build_summary_code("df", [dim], val, agg="mean"), df)
    assert promedio["total"] is None and all(p["valor"] is None for p in promedio["partes"])
    assert _partes(promedio)["neto"]["etiqueta"].startswith("Fuera del ranking (promedio ≤ 0)")
    _assert_cierra(promedio, len(df))
    conteo = _cuadre_de(build_summary_code("df", [dim], val, agg="count"), df)
    assert conteo["dinero"] is False and conteo["total"] == len(df)
    _assert_cierra(conteo, len(df))


def test_cuadre_con_filtros_y_metrica_sin_numeros():
    df = _pd.DataFrame({"Zona": ["N", "N", "S"], "Valor": [float("nan")] * 3})
    cuadre = _cuadre_de(
        build_summary_code("df", ["Zona"], "Valor", filters=[{"column": "Zona", "values": ["N"]}]), df
    )
    assert cuadre["filtrado"] is True and cuadre["filas"] == 2
    assert cuadre["total"] == 0 and cuadre["sinNumero"] == 2
    _assert_cierra(cuadre, 2)


def test_cuadre_valor_no_finito_queda_sin_valor():
    df = _pd.DataFrame({"Zona": ["N", "S"], "Valor": [float("inf"), 1.0]})
    cuadre = _cuadre_de(build_summary_code("df", ["Zona"], "Valor"), df)
    assert cuadre["total"] is None
    assert all(p["valor"] is None for p in cuadre["partes"])
    assert "NaN" not in _json.dumps(cuadre) and "Infinity" not in _json.dumps(cuadre)


def test_cuadre_de_la_tabla_cruzada_con_fechas():
    fechas = [f"2026-{m:02d}-15" for m in range(1, 13)] + [None, None]
    df = _pd.DataFrame({"Fecha x": fechas, "Saldo": [10.5] * 12 + [3.0, 4.0]})
    df["Fecha x"] = _pd.to_datetime(df["Fecha x"])
    cuadre = _cuadre_de(build_pivot_code("df", ["Fecha x"], None, "Saldo", top_rows=6, date_columns=["Fecha x"]), df)
    partes = _partes(cuadre)
    assert partes["otros"]["etiqueta"].startswith("Antes de 2026-07") and partes["otros"]["grupos"] == 6
    assert partes["vacio"]["filas"] == 2 and partes["vacio"]["etiqueta"] == "Sin Fecha x"
    assert cuadre["total"] == 133
    _assert_cierra(cuadre, len(df))


def test_cuadre_de_la_tabla_cruzada_con_otros_y_neto():
    df = _raro()
    dim, val = df.columns
    cuadre = _cuadre_de(build_pivot_code("df", [dim], None, val, top_rows=3), df)
    partes = _partes(cuadre)
    assert partes["otros"]["grupos"] >= 1
    _assert_cierra(cuadre, len(df))
    # Without % the rows <= 0 stay in "Mostrados".
    sin_pct = _cuadre_de(build_pivot_code("df", [dim], None, val, top_rows=10, show_percent=False), df)
    assert "neto" not in _partes(sin_pct)
    _assert_cierra(sin_pct, len(df))
    con_pct = _cuadre_de(build_pivot_code("df", [dim], None, val, top_rows=10), df)
    assert _partes(con_pct)["neto"]["valor"] == -20


def test_cuadre_cruzada_otros_negativo_no_cuenta_como_fuera_del_ranking():
    """A folded "Otros (k)" with a total <= 0 is the "otros" part only: the
    "Fuera del ranking (n)" label counts the real groups (n == grupos)."""
    df = _pd.DataFrame(
        {
            "Tercero «x»": ["A", "B", "C", "D", "E"],
            "Saldo $": [100.0, 50.0, -5.0, -10.0, -20.0],
        }
    )
    dim, val = df.columns
    cuadre = _cuadre_de(build_pivot_code("df", [dim], None, val, top_rows=3), df)
    partes = _partes(cuadre)
    assert partes["otros"]["valor"] < 0
    neto = partes["neto"]
    assert neto["etiqueta"] == f"Fuera del ranking (neto ≤ 0) ({neto['grupos']})"
    assert neto["grupos"] == 1 and neto["valor"] == -5
    _assert_cierra(cuadre, len(df))


def test_cuadre_cruzada_contar_filas_llave_compuesta_y_columnas_con_filtros():
    df = _raro()
    dim, val = df.columns
    df["Zona 'z'"] = ["N", "N", "S", "S", "N", "S", "N"]
    # "Contar filas" without a value column: the count is the rows.
    conteo = _cuadre_de(build_pivot_code("df", [dim], None, None, agg="count"), df)
    assert conteo["dinero"] is False and conteo["total"] == len(df)
    _assert_cierra(conteo, len(df))
    # Two "Filas por" columns: one key per pair.
    compuesta = _cuadre_de(build_pivot_code("df", [dim, "Zona 'z'"], None, val), df)
    assert compuesta["total"] == round(_pd.to_numeric(df[val]).sum())
    _assert_cierra(compuesta, len(df))
    # "Columnas por" and a filter at once: over the filtered rows.
    filtros = [{"column": "Zona 'z'", "values": ["N"]}]
    cruzada = _cuadre_de(build_pivot_code("df", [dim], "Zona 'z'", val, filters=filtros), df)
    norte = df[df["Zona 'z'"] == "N"]
    assert cruzada["filtrado"] is True and cruzada["filas"] == len(norte)
    assert cruzada["total"] == round(norte[val].sum())
    _assert_cierra(cruzada, len(norte))


def test_cuadre_redondea_la_mitad_hacia_arriba():
    """$ 2,5 -> $ 3 (never Python's half-to-even $ 2)."""
    df = _pd.DataFrame({"Grupo": ["A", "B"], "Saldo": [1.25, 1.25]})
    cuadre = _cuadre_de(build_summary_code("df", ["Grupo"], "Saldo"), df)
    assert cuadre["total"] == 3
    _assert_cierra(cuadre, 2)


def test_pop_cuadre_line_quita_toda_linea_cuadre():
    from app.notebook.table_builder import pop_cuadre_line

    cuadre, rest = pop_cuadre_line('antes\nCUADRE={"total": 1}\ndespués')
    assert cuadre == {"total": 1} and rest == "antes\ndespués"
    # Not JSON / not a dict: no cuadre, and the raw line never stays.
    assert pop_cuadre_line("CUADRE={roto\nok") == (None, "ok")
    assert pop_cuadre_line("CUADRE=[1]") == (None, "")
    assert pop_cuadre_line(None) == (None, "")


def test_varios_valores_no_lleva_cuadre():
    df = _pd.DataFrame({"Zona": ["N", "S"], "Corriente": [1.0, 2.0], "1 - 30": [3.0, 4.0]})
    result, _ns = _run_cell(build_pivot_code("df", ["Zona"], None, "Corriente", values=["Corriente", "1 - 30"]), df)
    assert CUADRE_PREFIX not in result["stdout"]


@pytest.mark.parametrize(
    "archivo, dimension, metrica, top_n, total",
    [
        ("cxc_rptvzd_ADMON.xls", "Subzona", "Saldo", None, 427576949),
        ("est_proveedorvdart_admon.xls", "Proveedor Descripcion", "N E T O", 10, 381544535),
    ],
)
def test_cuadre_con_los_archivos_reales(archivo, dimension, metrica, top_n, total):
    import io

    if not _SCRATCH_XLS:
        pytest.skip("SICO_PRUEBA_XLS_DIR no está configurada (carpeta con los .xls reales de prueba)")
    path = _os.path.join(_SCRATCH_XLS, archivo)
    if not _os.path.exists(path):
        pytest.fail(f"SICO_PRUEBA_XLS_DIR está configurada pero falta {archivo}")
    from app.data_access.excel_profiler import profile_excel

    class _Subida:
        def __init__(self, name, stream):
            self.filename = name
            self._stream = stream

        def __getattr__(self, name):
            return getattr(self._stream, name)

    with open(path, "rb") as fh:
        df = profile_excel(_Subida(archivo, io.BytesIO(fh.read())))["dataframe"]
    cuadre = _cuadre_de(build_summary_code("df", [dimension], metrica, top_n=top_n), df)
    assert cuadre["total"] == total
    _assert_cierra(cuadre, len(df))
    if top_n:
        assert "otros" in _partes(cuadre)


# --- «Juntar el resto en Otros» desmarcado (rest_row=False) ----------------


def test_summary_without_rest_row_shows_only_the_first_n():
    df = _cartera(60)
    code = build_summary_code("df", ["Vendedor"], "Saldo", top_n=20, announce_top_n=True, rest_row=False)
    result, ns = _run_cell(code, df)
    records = result["result_records"]
    assert len(records) == 20
    assert not any(str(r["Vendedor"]).startswith("Otros") for r in records)
    assert "Los otros 5 no salen en la tabla" in result["stdout"]
    # The cuadre still accounts for every row, naming the hidden part.
    cuadre = _cuadre_de(code, df)
    _assert_cierra(cuadre, len(df))
    assert _partes(cuadre)["otros"]["etiqueta"] == "Sin mostrar (5)"


def test_summary_rest_row_default_still_folds_into_otros():
    df = _cartera(60)
    result, _ = _run_cell(build_summary_code("df", ["Vendedor"], "Saldo", top_n=20), df)
    assert result["result_records"][-1]["Vendedor"].startswith("Otros (")


def test_pivot_without_rest_row_drops_otros_but_keeps_the_grand_total():
    df = _cartera()
    result, ns = _pivot(df, ["Vendedor"], "Zona", "Saldo", "sum", money=["Saldo"], top_rows=20, rest_row=False)
    pv = ns["_pv"]
    assert not any(str(k).startswith("Otros") for k in pv.index)
    assert len(pv.index) == 21 and pv.index[-1] == MARGIN_LABEL
    # «Total general» is still every filtered row (the hidden ones count).
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == df["Saldo"].sum()
    assert "no se muestra" in result["stdout"]


def test_pivot_dates_without_rest_row_drops_antes_de():
    df = _pd.DataFrame({
        "Fecha x": [f"2026-{m:02d}-15" for m in range(1, 13)],
        "Saldo": [float(m) for m in range(1, 13)],
    })
    result, ns = _pivot(df, ["Fecha x"], None, "Saldo", top_rows=6, date_columns=["Fecha x"], rest_row=False)
    pv = ns["_pv"]
    assert not any(str(k).startswith("Antes de") for k in pv.index)
    assert list(pv.index[:-1]) == [f"2026-{m:02d}" for m in range(7, 13)]
    assert pv.loc[MARGIN_LABEL, MARGIN_LABEL] == df["Saldo"].sum()


def test_pivot_shows_up_to_100_rows_by_default():
    df = _pd.DataFrame({"Cliente": [f"C{i:03d}" for i in range(120)], "Saldo": [float(200 - i) for i in range(120)]})
    _result, ns = _pivot(df, ["Cliente"], None, "Saldo")
    pv = ns["_pv"]
    assert len(pv.index) == 102 and pv.index[-2] == "Otros (20)"
