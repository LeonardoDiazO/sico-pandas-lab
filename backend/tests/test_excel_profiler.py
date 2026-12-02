import datetime as dt
import io

import pandas as pd
import pytest

from app.data_access.excel_profiler import _merge_header_rows, profile_excel


class _Upload:
    """Minimal stand-in for a werkzeug FileStorage (same shape as test_excel_loader.py)."""

    def __init__(self, filename, stream):
        self.filename = filename
        self._stream = stream

    def __getattr__(self, name):
        return getattr(self._stream, name)


def _to_xlsx_bytes(rows):
    """rows: list of lists (no pandas header) -> raw .xlsx bytes."""
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, index=False, header=False)
    buf.seek(0)
    return buf


def _clean_xlsx_bytes():
    header = ["vendedor", "sede", "fecha", "neto"]
    rows = [header]
    for i in range(20):
        rows.append([f"V{i % 3}", f"S{i % 2}", 20260701 + i, 1000.0 + i])
    return _to_xlsx_bytes(rows)


def _matecol_like_xlsx_bytes(n_invoices=15):
    """Synthetic reproduction of the structure documented in
    GUIA_PRACTICA_FACTURAS_MATECOL.md sections 4 and 6 — invented data only,
    no real client names/NIT/amounts. Shape: 5 metadata rows, a header split
    across 2 rows, invoice rows interspersed with SUBTOTAL/blank rows, and
    trailing TOTALES rows.
    """
    rows = []
    # 5 metadata rows (sparse: only 1-2 filled cells out of 18)
    rows.append(["Hora:", "08:00", None, None, None, None, None, None, None,
                 None, None, None, None, None, None, None, None, None])
    rows.append(["Fecha:", "2026-07-01", None, None, None, None, None, None, None,
                 None, None, None, None, None, None, None, None, None])
    rows.append(["Usuario:", "demo", None, None, None, None, None, None, None,
                 None, None, None, None, None, None, None, None, None])
    rows.append(["Periodo:", "202607", None, None, None, None, None, None, None,
                 None, None, None, None, None, None, None, None, None])
    rows.append([None] * 18)

    # header split across 2 rows (first half of labels on one row, second half
    # on the next — reproduces the "encabezado partido en dos líneas" case)
    labels = ["cod_cliente", "nombre_cliente", "rep_legal", "factura", "dia",
              "vdor", "bod", "inv", "gravado", "excluido", "bruto",
              "descuento", "subtotal", "iva5", "iva19", "impoconsumo", "neto"]
    half = len(labels) // 2
    header_row_1 = [None] + labels[:half] + [None] * (18 - 1 - half)
    header_row_2 = [None] * (1 + half) + labels[half:] + [None] * (18 - 1 - half - len(labels[half:]))
    rows.append(header_row_1)
    rows.append(header_row_2)

    invoice_rows = []
    for i in range(n_invoices):
        invoice_rows.append([
            f"9000000{i}", f"CLIENTE INVENTADO {i}", "REPRESENTANTE X",
            f"F 0003{1000 + i}", 20260701 + i, str(i % 4), str(i % 2), "FE",
            100.0 + i, 0.0, 119.0 + i, 0.0, 100.0 + i, 5.0, 19.0 + i, 0.0,
            119.0 + i,
        ])
        if i % 5 == 4:
            invoice_rows.append(["SUBTOTAL TIPO --> " + str(i)] + [None] * 17)
        if i % 7 == 6:
            invoice_rows.append([None] * 18)
    rows.extend(invoice_rows)

    rows.append(["TOTALES -->"] + [None] * 17)
    rows.append(["TOT.DOCUMENTOS -->"] + [None] * 17)
    rows.append(["TOTALES ACUMULADO -->"] + [None] * 17)

    return _to_xlsx_bytes(rows), n_invoices


def _sparse_then_dense_xlsx_bytes():
    """Synthetic reproduction of a real report's structure (Story 7.1) —
    invented data only, no real client names/NIT/amounts. Shape: sparse
    metadata rows, a blank row, a 10-column header, then a long run of data
    rows where 4 of the 10 columns are empty (only 6 filled), followed by a
    few rows where all 10 columns are filled. The sparse run is long enough
    to dominate the header-detection scan window (MAX_HEADER_SCAN_ROWS +
    HEADER_LOOKAHEAD_ROWS = 40), while the trailing dense rows keep the
    file's overall column-count mode at 10 - reproducing the exact mismatch
    between "local" and "global" typical width that caused the real bug.
    """
    rows = []
    rows.append(["Hora .....:", "10:00:35"] + [None] * 8)
    rows.append(["Fecha ...:", "2026-06-02", None, "REPORTE DETALLADO"] + [None] * 6)
    rows.append(["Usuario :", "sist03"] + [None] * 8)
    rows.append([None] * 10)
    rows.append([
        "Fecha", "Documento", "Consec", "Concepto", "Tipo Costo",
        "Cant", "Valor/Unit", "Codigo", "Descripcion", "Valor Total",
    ])

    sparse_rows = []
    for i in range(45):
        # Documento, Concepto, Tipo Costo, Codigo left empty - matches the
        # real file's data-entry pattern for this region of the report.
        sparse_rows.append([
            20260602, None, i + 1, None, None,
            1, 1000.0 + i, None, f"CLIENTE INVENTADO {i}", 1000.0 + i,
        ])
    rows.extend(sparse_rows)

    # Outnumber the sparse rows so the GLOBAL mode of non-null-cell-counts
    # across the whole file is 10 (dense), even though the scan window right
    # after the header (MAX_HEADER_SCAN_ROWS + HEADER_LOOKAHEAD_ROWS = 40
    # rows) is entirely sparse (width 6) - this mismatch between the local
    # and global typical width is exactly what caused the real bug.
    dense_rows = []
    for i in range(200):
        dense_rows.append([
            20260603, f"DOC{i:04d}", 46 + i, "CONCEPTO X", "TIPO Y",
            1, 2000.0 + i, f"COD{i:03d}", f"CLIENTE INVENTADO {i}", 2000.0 + i,
        ])
    rows.extend(dense_rows)

    return _to_xlsx_bytes(rows), len(sparse_rows) + len(dense_rows)


def _tied_local_width_xlsx_bytes():
    """Epic 7 code review regression fixture: the LOCAL sample window
    (MAX_HEADER_SCAN_ROWS + HEADER_LOOKAHEAD_ROWS = 40 rows) can itself be
    evenly split between a sparse metadata preamble and the real
    header+data - a tie between two candidate "typical widths". Story 7.1's
    fix took `width_counts.mode().iloc[0]`, which on a tie picks the
    *smallest* mode value first (pandas sorts ascending) - i.e. the sparse
    metadata width, not the real data width. Shape: 20 metadata rows (width
    2 out of 10), then a width-10 header + 19 width-10 data rows (exactly
    filling the rest of the 40-row window: 20 + 1 + 19 = 40), then more
    width-10 data rows beyond the window.
    """
    rows = []
    for i in range(20):
        rows.append([f"Etiqueta{i}:", f"valor{i}"] + [None] * 8)
    rows.append([f"col{i}" for i in range(10)])
    for i in range(19):
        rows.append([i] * 10)
    for i in range(200):
        rows.append([i] * 10)
    return _to_xlsx_bytes(rows)


def _sales_report_xlsx_bytes(n_rows=200):
    """Reproduces a real bug found manually testing the app: a plain, clean
    sales report (header at row 0, no metadata/junk) with MORE descriptive
    columns than numeric ones -- Fecha/Vendedor/Ciudad/Producto (4 text/date
    columns) + Cantidad/Neto (2 numeric) -- and Fecha written as an actual
    Excel date (not a YYYYMMDD integer, unlike _clean_xlsx_bytes() above).
    Every real data row is only 2/6 = 33% numeric, below the old fixed 40%
    floor, which made the profiler misdetect a data row as a second header
    line and walk the "header" all the way to row 10."""
    import datetime

    header = ["Fecha", "Vendedor", "Ciudad", "Producto", "Cantidad", "Neto"]
    rows = [header]
    vendedores = ["Ana", "Luis", "Marta"]
    ciudades = ["Bogota", "Medellin"]
    for i in range(n_rows):
        rows.append(
            [
                datetime.date(2026, 1, 1) + datetime.timedelta(days=i % 200),
                vendedores[i % len(vendedores)],
                ciudades[i % len(ciudades)],
                f"Producto{i % 4}",
                (i % 50) + 1,
                1000.0 + i,
            ]
        )
    return _to_xlsx_bytes(rows)


def test_sales_report_with_mostly_descriptive_columns_is_usable():
    xlsx = _sales_report_xlsx_bytes()
    result = profile_excel(_Upload("ventas.xlsx", xlsx))
    assert result["verdict"] == "usable"
    assert result["header_row_index"] == 0
    names = [c["name"] for c in result["columns"]]
    assert names == ["Fecha", "Vendedor", "Ciudad", "Producto", "Cantidad", "Neto"]
    assert result["dataframe"] is not None
    assert len(result["dataframe"]) == 200


def test_sales_report_date_column_with_real_timestamps_is_typed_fecha():
    """Regression: openpyxl hands real Excel date cells back as pd.Timestamp
    (midnight-time by default), which .astype(str) renders as
    "2026-05-09 00:00:00" -- the trailing time-of-day used to make
    DATE_SEPARATOR_PATTERN never match, so the column fell through to
    "categorica" instead of "fecha"."""
    xlsx = _sales_report_xlsx_bytes()
    result = profile_excel(_Upload("ventas.xlsx", xlsx))
    types = {c["name"]: c["type"] for c in result["columns"]}
    assert types["Fecha"] == "fecha"


def test_clean_excel_is_usable_with_header_at_row_zero():
    result = profile_excel(_Upload("limpio.xlsx", _clean_xlsx_bytes()))
    assert result["verdict"] == "usable"
    assert result["header_row_index"] == 0
    types = {c["name"]: c["type"] for c in result["columns"]}
    assert types["vendedor"] == "categorica"
    assert types["neto"] == "numerica"
    assert types["fecha"] == "fecha"
    assert result["dataframe"] is not None
    assert list(result["dataframe"].columns) == ["vendedor", "sede", "fecha", "neto"]
    assert len(result["dataframe"]) == 20


def test_matecol_like_file_is_usable_con_limpieza():
    xlsx, n_invoices = _matecol_like_xlsx_bytes()
    result = profile_excel(_Upload("matecol.xlsx", xlsx))
    assert result["verdict"] == "usable_con_limpieza"
    assert result["header_row_index"] is not None
    assert result["header_row_index"] > 0
    assert result["columns"]
    assert result["detail"]
    assert result["dataframe"] is not None
    assert len(result["dataframe"]) == n_invoices


def test_sparse_data_region_after_header_is_still_detected():
    """Regression test (Story 7.1) - a header + valid data must not be
    rejected just because the data body starts out with fewer non-empty
    columns per row than the file's overall (later) steady state."""
    xlsx, n_rows = _sparse_then_dense_xlsx_bytes()
    result = profile_excel(_Upload("reporte.xlsx", xlsx))
    assert result["verdict"] in ("usable", "usable_con_limpieza")
    assert result["header_row_index"] == 4
    assert result["columns"]
    assert result["dataframe"] is not None
    assert len(result["dataframe"]) == n_rows


def test_tied_local_width_prefers_the_wider_candidate():
    """Regression test (Epic 7 code review) - when the local sample window
    is evenly split between a sparse metadata preamble and the real header
    + data, typical_width must resolve to the wider (data) candidate, not
    whichever mode value sorts first."""
    xlsx = _tied_local_width_xlsx_bytes()
    result = profile_excel(_Upload("empatado.xlsx", xlsx))
    assert result["header_row_index"] == 20
    assert result["dataframe"] is not None
    assert len(result["dataframe"]) == 219


def test_empty_file_is_no_usable():
    empty = _to_xlsx_bytes([[None] * 5 for _ in range(5)])
    result = profile_excel(_Upload("vacio.xlsx", empty))
    assert result["verdict"] == "no_usable"
    assert result["header_row_index"] is None
    assert result["detail"]
    assert result["dataframe"] is None


def test_rejects_non_excel_extension():
    with pytest.raises(ValueError):
        profile_excel(_Upload("datos.csv", io.BytesIO(b"a,b\n1,2")))


def test_duplicate_header_labels_do_not_crash():
    """Real report headers sometimes reuse a label across split header cells
    (e.g. two columns both literally called "Cliente") — profiling must not
    blow up on that, it should dedupe the names."""
    header = ["cliente", "cliente", "neto", "cantidad"]
    rows = [header]
    for i in range(15):
        rows.append([f"C{i}", f"C{i} full name", 100.0 + i, i])
    xlsx = _to_xlsx_bytes(rows)

    result = profile_excel(_Upload("dup.xlsx", xlsx))

    assert result["verdict"] == "usable"
    names = [c["name"] for c in result["columns"]]
    assert names == ["cliente", "cliente_2", "neto", "cantidad"]


def test_numeric_column_keeps_numeric_dtype_not_object():
    """Regression: header=None reads used to leave every column as object
    dtype (the text header cell polluted the column before slicing), which
    silently broke df.describe()/select_dtypes for every bound upload."""
    import numpy as np

    result = profile_excel(_Upload("limpio.xlsx", _clean_xlsx_bytes()))
    df = result["dataframe"]
    assert pd.api.types.is_numeric_dtype(df["neto"])
    assert df.select_dtypes(include=[np.number]).columns.tolist() == ["neto"]
    assert df["neto"].mean() == pytest.approx(1009.5)


def test_no_real_header_is_no_usable_not_a_mangled_data_row():
    """A raw numeric dump with no header row at all must not have its first
    data row consumed as column names."""
    rows = [[100.0 + i, 200.0 + i, 300.0 + i] for i in range(20)]
    xlsx = _to_xlsx_bytes(rows)

    result = profile_excel(_Upload("sin_encabezado.xlsx", xlsx))

    assert result["verdict"] == "no_usable"
    assert result["header_row_index"] is None
    assert result["dataframe"] is None


def test_junk_pattern_matches_bare_tot_marker():
    from app.data_access.excel_profiler import JUNK_TEXT_PATTERN

    assert JUNK_TEXT_PATTERN.search("TOT.")
    assert JUNK_TEXT_PATTERN.search("TOT. ")
    assert JUNK_TEXT_PATTERN.search("TOT.DOCUMENTOS -->")
    assert not JUNK_TEXT_PATTERN.search("ROTOT.")


def test_junk_pattern_matches_bare_total_not_only_totale_or_totales():
    """Regression: a real bug in production - "\\bTOTALES?\\b" (missing
    grouping parens around "ES?") matched the literal "TOTALE" + an optional
    trailing "S", i.e. only "TOTALE"/"TOTALES", NEVER bare "TOTAL". A real
    report's "TOTAL GENERAL --> " grand-total row (its own NETO column
    holding the sum of the ENTIRE file) slipped through the junk filter
    untouched because of this, landing in the cleaned data with an empty
    "Vendedor" and a wildly outlying value that corrupted any grouping/Pareto
    by that column."""
    from app.data_access.excel_profiler import JUNK_TEXT_PATTERN

    assert JUNK_TEXT_PATTERN.search("TOTAL GENERAL --> ")
    assert JUNK_TEXT_PATTERN.search("TOTAL")
    assert JUNK_TEXT_PATTERN.search("TOTAL:")
    assert JUNK_TEXT_PATTERN.search("TOTALES")
    assert not JUNK_TEXT_PATTERN.search("ROTOTAL")


def test_junk_pattern_matches_subtotales_plural_symmetrically_with_total():
    """SUBTOTAL had no plural form ("SUBTOTALES") while TOTAL/TOTALES did -
    same class of bug as the bare-TOTAL fix above, just the other keyword."""
    from app.data_access.excel_profiler import JUNK_TEXT_PATTERN

    assert JUNK_TEXT_PATTERN.search("SUBTOTAL")
    assert JUNK_TEXT_PATTERN.search("SUBTOTALES POR ZONA")


def test_legitimate_rows_whose_real_text_contains_the_word_total_are_kept():
    """Regression: fixing the false negative above (bare "TOTAL" never
    matching) naively by matching "TOTAL" anywhere in any cell would
    introduce a false POSITIVE - a real data row whose product/client name
    happens to contain that common Spanish word (e.g. "ACEITE TOTAL 20W50",
    "SEGUROS TOTAL SA") would get wiped out along with actual summary rows.
    A real total/subtotal row's marker is its ONLY non-numeric content; here
    each row also has a real, non-numeric vendor code alongside the "total"
    text, so none of them should be dropped."""
    header = ["vendedor", "producto", "neto"]
    rows = [
        header,
        ["V1", "ACEITE TOTAL 20W50", 1000.0],
        ["V2", "SEGUROS TOTAL SA", 2000.0],
        ["V1", "PEGANTE NORMAL", 1500.0],
    ]
    xlsx = _to_xlsx_bytes(rows)

    result = profile_excel(_Upload("productos.xlsx", xlsx))

    assert result["dataframe"] is not None
    assert len(result["dataframe"]) == 3
    assert set(result["dataframe"]["producto"]) == {
        "ACEITE TOTAL 20W50",
        "SEGUROS TOTAL SA",
        "PEGANTE NORMAL",
    }


def test_grand_total_row_with_empty_dimension_and_huge_value_is_filtered_out():
    """End-to-end reproduction of the real bug (anonymized shape of
    est_proveedorvdart_admon.xls): a "SUBTOTAL" row per group (already
    filtered correctly before this fix) plus a single "TOTAL GENERAL" row at
    the very end of the file, in the same description column, holding the
    grand total of the whole report - orders of magnitude larger than any
    individual row. Must never survive into the cleaned DataFrame."""
    header = ["vendedor", "descripcion", "neto"]
    rows = [header]
    for i in range(20):
        rows.append([f"V{i % 4}", f"Producto {i}", 1000.0 + i])
        if i % 5 == 4:
            rows.append([None, "SUBTOTAL PROVEEDOR -->", 5000.0])
    rows.append([None, "TOTAL GENERAL --> ", 999999999.0])
    xlsx = _to_xlsx_bytes(rows)

    result = profile_excel(_Upload("reporte.xlsx", xlsx))

    assert result["dataframe"] is not None
    assert result["dataframe"]["vendedor"].isna().sum() == 0
    assert result["dataframe"]["neto"].max() < 999999999.0


def test_profiling_a_representative_size_file_is_fast():
    import time

    xlsx, _ = _matecol_like_xlsx_bytes(n_invoices=300)
    start = time.perf_counter()
    result = profile_excel(_Upload("grande.xlsx", xlsx))
    elapsed = time.perf_counter() - start
    assert elapsed < 5
    assert result["verdict"] in ("usable", "usable_con_limpieza", "no_usable")


# --- two-row stacked headers get merged, not silently reduced to the last row ------


def test_merge_header_rows_combines_a_category_row_with_the_specific_row():
    rows = pd.DataFrame(
        [
            ["Vendedor", None, "Cantidad"],
            ["Descripcion", "Codigo", "Venta"],
        ]
    )
    merged = _merge_header_rows(rows)
    assert list(merged) == ["Vendedor Descripcion", "Codigo", "Cantidad Venta"]


def test_merge_header_rows_single_row_is_unchanged():
    rows = pd.DataFrame([["Vendedor", "Neto"]])
    assert list(_merge_header_rows(rows)) == ["Vendedor", "Neto"]


def test_merge_header_rows_all_blank_column_stays_none():
    rows = pd.DataFrame([[None, "a"], [None, "b"]])
    merged = _merge_header_rows(rows)
    assert pd.isna(merged[0])
    assert merged[1] == "a b"


def _stacked_two_row_header_xlsx_bytes():
    """Reproduces the real bug (est_proveedorvdart_admon.xls): a broad
    category row (Proveedor/Vendedor/Articulo, some cells blank) stacked
    directly above the specific field-name row, where three DIFFERENT
    columns share the exact same specific label "Descripcion" - only
    distinguishable via the category row above them, which the pre-fix
    profiler silently discarded (keeping only the last, most-specific row),
    leaving all three as indistinguishable "Descripcion"/"Descripcion_2"/
    "Descripcion_3"."""
    # A numeric column (Neto) is essential, not incidental - it is what lets
    # the header-detection walk tell "still header" from "data starts here";
    # without it every row here (2 header rows + 20 all-text data rows)
    # looks equally text-like, so the walk never stops and this fixture
    # would test something other than the two-row-header case it's meant to.
    rows = [
        ["Proveedor", None, "Vendedor", "Articulo", None],
        ["Codigo", "Descripcion", "Descripcion", "Descripcion", "Neto"],
    ]
    for i in range(20):
        rows.append([f"P{i:03d}", f"Proveedor {i}", f"Vendedor {i % 4}", f"Producto {i}", 1000.0 + i])
    return _to_xlsx_bytes(rows)


def test_loose_metadata_line_above_the_header_is_not_folded_into_column_names():
    """Regression: the first version of the header-merge fix was too eager -
    it combined EVERY text row between the header and the density boundary,
    including a loose one-cell metadata line ("Reporte generado: ...") right
    above the real header, producing a column literally named
    "Reporte generado: vendedor". A metadata line is sparse (one filled cell
    in an otherwise wide row) compared to the real header row beside it -
    only a comparably dense row (an actual second header line) should ever
    get folded in."""
    rows = [
        ["Reporte generado:", None, None],
        ["vendedor", "neto", "cantidad"],
    ]
    for i in range(12):
        rows.append([f"V{i % 3}", 100.0 + i, i])
    xlsx = _to_xlsx_bytes(rows)

    result = profile_excel(_Upload("sucio.xlsx", xlsx))

    assert result["header_row_index"] == 1
    names = [c["name"] for c in result["columns"]]
    assert names == ["vendedor", "neto", "cantidad"]


def test_stacked_two_row_header_recovers_distinct_names_for_repeated_specific_labels():
    xlsx = _stacked_two_row_header_xlsx_bytes()
    result = profile_excel(_Upload("reporte.xlsx", xlsx))
    names = [c["name"] for c in result["columns"]]
    assert names == [
        "Proveedor Codigo",
        "Descripcion",
        "Vendedor Descripcion",
        "Articulo Descripcion",
        "Neto",
    ]


def _header(values):
    return list(_merge_header_rows(pd.DataFrame([values])))


def test_aging_bucket_header_turned_into_a_date_by_excel_is_repaired():
    # Real report: "1 - 30" became 30-Jan and "+90" became the number 90.
    names = _header(["Corriente", dt.datetime(2026, 1, 30), "31 - 60", "61 - 90", 90.0, "Saldo"])
    assert names == ["Corriente", "1 - 30", "31 - 60", "61 - 90", "Más de 90", "Saldo"]


def test_aging_bucket_repair_uses_the_left_range_too():
    # "6 - 10" became 10-Jun; only the range on its left gives it away.
    names = _header(["1 - 5", pd.Timestamp(2026, 6, 10), "Total"])
    assert names == ["1 - 5", "6 - 10", "Total"]


def test_header_date_without_range_context_shows_only_the_date():
    names = _header(["Cliente", dt.datetime(2026, 5, 9), dt.datetime(2026, 5, 9, 14, 30)])
    assert names == ["Cliente", "2026-05-09", "2026-05-09 14:30:00"]


def test_header_whole_number_without_range_context_drops_the_decimal():
    names = _header(["Año", 2026.0, 90.0, 12.5])
    assert names == ["Año", "2026", "90", "12.5"]


def test_number_not_matching_the_left_range_end_is_not_called_mas_de():
    names = _header(["31 - 60", 75.0])
    assert names == ["31 - 60", "75"]


def test_date_whose_day_does_not_follow_the_ranges_is_left_as_a_date():
    names = _header([dt.datetime(2026, 3, 5), "31 - 60"])
    assert names == ["2026-03-05", "31 - 60"]


def test_header_cells_are_trimmed():
    assert _header(["  Zona   ", "Saldo "]) == ["Zona", "Saldo"]


def test_a_run_of_converted_buckets_resolves_from_one_text_range():
    names = _header(["Cliente", dt.datetime(2026, 1, 5), dt.datetime(2026, 6, 10), "11 - 15"])
    assert names == ["Cliente", "1 - 5", "6 - 10", "11 - 15"]


def test_day_first_conversion_is_also_repaired():
    # In a day/month locale "1 - 10" becomes 1-Oct (month 10, day 1).
    names = _header(["Corriente", dt.datetime(2026, 10, 1), "11 - 20"])
    assert names == ["Corriente", "1 - 10", "11 - 20"]


def test_spanish_range_labels_give_context_too():
    names = _header(["1 a 30", "31 a 60 días", 90.0])
    assert names == ["1 a 30", "31 a 60 días", "Más de 60"] or names[2] == "90"
    assert _header(["31 a 60", "61 a 90", 90.0])[2] == "Más de 90"


def test_number_one_past_the_left_range_end_is_the_open_bucket():
    assert _header(["61 - 90", 91.0]) == ["61 - 90", "Más de 90"]


def test_date_only_header_cell_type_and_blank_gap_are_handled():
    names = _header(["Corriente", None, dt.date(2026, 1, 30), None, "31 - 60"])
    assert [names[0], names[2], names[4]] == ["Corriente", "1 - 30", "31 - 60"]
    assert pd.isna(names[1]) and pd.isna(names[3])


def test_profile_finds_the_header_row_that_holds_a_date_and_a_number():
    rows = [[None] * 6, [None] * 6,
            ["Cliente", "Corriente", dt.datetime(2026, 1, 30), "31 - 60", "61 - 90", 90.0]]
    for i in range(10):
        rows.append([f"C{i % 3}", 100.0 + i, 50.0, 0.0, 0.0, float(i)])
    profile = profile_excel(_Upload("cartera.xlsx", _to_xlsx_bytes(rows)))
    assert [c["name"] for c in profile["columns"]] == [
        "Cliente", "Corriente", "1 - 30", "31 - 60", "61 - 90", "Más de 90",
    ]


def _receivables_like_xlsx_bytes(n_rows=120):
    """Shape of a real receivables report (cxc_rptvzd_ADMON.xls), invented
    data: money columns that repeat a lot (zeros, the same monthly fee) and an
    almost-unique invoice number. The cardinality rule alone got both wrong."""
    header = ["Zn", "Codigo", "Vd", "Documento", "Dias", "Corriente", "1 - 30",
              "31 - 60", "Más de 90", "Saldo", "Valor", "Medida"]
    rows = [header]
    for i in range(n_rows):
        fee = [145635, 179131, 248128][i % 3]
        rows.append([
            i % 3 + 1,                 # Zn: zone code, repeats
            1065615300 + (i % 25),     # Codigo: client NIT, repeats
            i % 7 + 1,                 # Vd: seller code
            4349 + i,                  # Documento: unique invoice number
            30 * (i % 5),              # Dias
            0,                         # Corriente
            fee if i % 4 == 0 else 0,  # 1 - 30
            fee if i % 4 == 1 else 0,  # 31 - 60
            fee if i % 4 == 3 else 0,  # Más de 90
            fee,                       # Saldo
            fee,                       # Valor
            i % 4,                     # Medida: no name hint, repeats
        ])
    return _to_xlsx_bytes(rows)


def test_column_names_settle_measure_vs_identifier_on_a_receivables_report():
    result = profile_excel(_Upload("cartera.xlsx", _receivables_like_xlsx_bytes()))
    types = {c["name"]: c["type"] for c in result["columns"]}
    for name in ["Dias", "Corriente", "1 - 30", "31 - 60", "Más de 90", "Saldo", "Valor"]:
        assert types[name] == "numerica", name
    for name in ["Zn", "Codigo", "Vd", "Documento"]:
        assert types[name] == "categorica", name
    # No name hint: the value-shape rule still decides (whole, repeated -> category).
    assert types["Medida"] == "categorica"
    assert pd.api.types.is_numeric_dtype(result["dataframe"]["Saldo"])


def test_first_word_measure_wins_otherwise_identifier_wins():
    names = [
        "Valor Factura", "Saldo Documento", "Numero de Unidades", "Total Documentos", "Total",
        "Documento", "Factura Valor", "Forma de Pago", "Tipo Venta", "Medio de Pago",
    ]
    rows = [names]
    for i in range(40):
        rows.append([1000 + i if n in ("Documento", "Factura Valor") else i % 3 for n in names])
    types = {c["name"]: c["type"] for c in profile_excel(_Upload("x.xlsx", _to_xlsx_bytes(rows)))["columns"]}
    for name in ["Valor Factura", "Saldo Documento", "Numero de Unidades", "Total Documentos", "Total"]:
        assert types[name] == "numerica", name
    # An identifier word (not first after a measure) or a qualifier word
    # (tipo, forma, medio...) makes a code, even next to "pago"/"venta".
    for name in ["Documento", "Factura Valor", "Forma de Pago", "Tipo Venta", "Medio de Pago"]:
        assert types[name] == "categorica", name


def test_negative_values_make_an_unhinted_whole_number_column_a_measure():
    rows = [["Ajuste", "Grupo"]]
    for i in range(40):
        rows.append([(-1) ** i * (i % 3), i % 3])
    types = {c["name"]: c["type"] for c in profile_excel(_Upload("x.xlsx", _to_xlsx_bytes(rows)))["columns"]}
    assert types["Ajuste"] == "numerica"
    assert types["Grupo"] == "categorica"


def test_a_lone_negative_sentinel_does_not_make_a_code_a_measure():
    rows = [["Bodega"]]
    for i in range(200):
        rows.append([-1 if i == 0 else i % 4])
    types = {c["name"]: c["type"] for c in profile_excel(_Upload("x.xlsx", _to_xlsx_bytes(rows)))["columns"]}
    assert types["Bodega"] == "categorica"
