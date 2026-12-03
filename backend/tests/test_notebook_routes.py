import io

import pandas as pd
import pytest

from app import create_app
from app.notebook import computed_columns as computed_columns_module


@pytest.fixture
def client():
    app = create_app()
    return app.test_client()


def _clean_xlsx_bytes():
    buf = io.BytesIO()
    rows = [{"vendedor": f"V{i % 3}", "neto": 100.0 + i} for i in range(10)]
    pd.DataFrame(rows).to_excel(buf, index=False)
    buf.seek(0)
    return buf


def _high_cardinality_xlsx_bytes(n_rows=20):
    """A categorical column with more unique values than HIGH_CARDINALITY_THRESHOLD,
    like `No.Factura` in the real Matecol report referenced by Story 5.4's AC."""
    buf = io.BytesIO()
    rows = [{"factura": f"F{i:04d}", "neto": 100.0 + i} for i in range(n_rows)]
    pd.DataFrame(rows).to_excel(buf, index=False)
    buf.seek(0)
    return buf


def _messy_xlsx_bytes(n_rows=12):
    """One metadata row pushes the real header to row 1, so profile_excel()
    always returns verdict "usable_con_limpieza" for this fixture."""
    rows = [["Reporte generado:", None, None], ["vendedor", "neto", "cantidad"]]
    for i in range(n_rows):
        rows.append([f"V{i % 3}", 100.0 + i, i])
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, index=False, header=False)
    buf.seek(0)
    return buf


def test_upload_excel_response_includes_profile_without_breaking_existing_contract(client):
    data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}

    response = client.post("/api/notebook/upload-excel", data=data, content_type="multipart/form-data")

    assert response.status_code == 200
    body = response.get_json()
    assert body["success"] is True
    result = body["data"]
    # existing contract, unchanged
    assert result["variable"] == "df"
    assert result["rows"] == 10
    assert result["columns"] == ["vendedor", "neto"]
    # new fields added by this story
    assert result["bound"] is True
    profile = result["profile"]
    assert profile["verdict"] == "usable"
    assert profile["headerRowIndex"] == 0
    assert {c["name"] for c in profile["columns"]} == {"vendedor", "neto"}


def test_upload_excel_still_rejects_non_excel_file(client):
    data = {"file": (io.BytesIO(b"a,b\n1,2"), "datos.csv")}

    response = client.post("/api/notebook/upload-excel", data=data, content_type="multipart/form-data")

    assert response.status_code == 400
    body = response.get_json()
    assert body["success"] is False


def test_messy_excel_is_not_bound_until_confirmed(client):
    upload_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    upload_response = client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    upload_body = upload_response.get_json()
    assert upload_body["success"] is True
    result = upload_body["data"]
    assert result["bound"] is False
    assert result["profile"]["verdict"] == "usable_con_limpieza"
    assert result["profile"]["headerRowIndex"] == 1
    assert result["rows"] == 12
    assert set(result["columns"]) == {"vendedor", "neto", "cantidad"}

    # not bound yet: referencing the variable in a cell must fail
    exec_response = client.post("/api/notebook/execute", json={"code": "df.shape"})
    exec_body = exec_response.get_json()
    assert exec_body["data"]["error"] is not None
    assert exec_body["data"]["error"]["type"] == "NameError"

    confirm_response = client.post("/api/notebook/confirm-excel-cleanup")
    confirm_body = confirm_response.get_json()
    assert confirm_body["success"] is True
    confirmed = confirm_body["data"]
    assert confirmed["bound"] is True
    assert confirmed["variable"] == "df"
    assert confirmed["rows"] == 12
    # Regression: confirm-excel-cleanup must also return the column-type
    # profile, not just upload-excel's immediate-bind response - Epic 5's
    # "Gráfica sin código" panel reads this to populate its selectors, and
    # was otherwise unreachable for any Excel that needed cleanup.
    assert confirmed["profile"]["verdict"] == "usable_con_limpieza"
    assert {c["name"] for c in confirmed["profile"]["columns"]} == {"vendedor", "neto", "cantidad"}

    # now bound: the same session can use it
    exec_response_2 = client.post("/api/notebook/execute", json={"code": "df.shape[0]"})
    exec_body_2 = exec_response_2.get_json()
    assert exec_body_2["data"]["error"] is None
    assert exec_body_2["data"]["result_text"] == "12"


def test_confirm_excel_cleanup_excludes_selected_columns(client):
    """New: the user can deselect columns they don't need on the cleanup
    preview screen before confirming - those columns must not end up in the
    bound DataFrame nor in the returned profile."""
    messy_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=messy_data, content_type="multipart/form-data")

    confirm_response = client.post(
        "/api/notebook/confirm-excel-cleanup", json={"excludeColumns": ["cantidad"]}
    )
    confirm_body = confirm_response.get_json()
    assert confirm_response.status_code == 200
    assert confirm_body["success"] is True
    confirmed = confirm_body["data"]
    assert set(confirmed["columns"]) == {"vendedor", "neto"}
    assert {c["name"] for c in confirmed["profile"]["columns"]} == {"vendedor", "neto"}

    exec_response = client.post("/api/notebook/execute", json={"code": "list(df.columns)"})
    exec_body = exec_response.get_json()
    assert exec_body["data"]["error"] is None
    assert "cantidad" not in exec_body["data"]["result_text"]


def test_confirm_excel_cleanup_ignores_unknown_exclude_column_names(client):
    messy_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=messy_data, content_type="multipart/form-data")

    confirm_response = client.post(
        "/api/notebook/confirm-excel-cleanup", json={"excludeColumns": ["no_existe"]}
    )
    confirm_body = confirm_response.get_json()
    assert confirm_response.status_code == 200
    assert set(confirm_body["data"]["columns"]) == {"vendedor", "neto", "cantidad"}


def test_confirm_excel_cleanup_rejects_excluding_all_columns(client):
    messy_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=messy_data, content_type="multipart/form-data")

    confirm_response = client.post(
        "/api/notebook/confirm-excel-cleanup",
        json={"excludeColumns": ["vendedor", "neto", "cantidad"]},
    )
    assert confirm_response.status_code == 400
    assert confirm_response.get_json()["success"] is False

    # the pending upload must still be there to retry with a valid selection
    retry_response = client.post("/api/notebook/confirm-excel-cleanup", json={"excludeColumns": []})
    assert retry_response.get_json()["success"] is True


def test_confirm_excel_cleanup_without_pending_upload_is_rejected(client):
    response = client.post("/api/notebook/confirm-excel-cleanup")
    body = response.get_json()
    assert response.status_code == 400
    assert body["success"] is False


def test_cancel_excel_cleanup_discards_the_pending_upload(client):
    upload_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    cancel_response = client.post("/api/notebook/cancel-excel-cleanup")
    assert cancel_response.get_json()["success"] is True

    confirm_response = client.post("/api/notebook/confirm-excel-cleanup")
    assert confirm_response.status_code == 400


def test_uploading_a_clean_file_discards_a_previously_staged_pending_upload(client):
    """Regression: a stale "usable_con_limpieza" pending upload used to
    survive a later clean/broken upload for the same session, so a delayed
    confirm-excel-cleanup call could silently bind the discarded old file."""
    messy_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=messy_data, content_type="multipart/form-data")

    clean_data = {"file": (_clean_xlsx_bytes(), "limpio.xlsx")}
    clean_response = client.post("/api/notebook/upload-excel", data=clean_data, content_type="multipart/form-data")
    assert clean_response.get_json()["data"]["bound"] is True

    # the stale pending upload from the messy file must be gone, not silently bindable
    confirm_response = client.post("/api/notebook/confirm-excel-cleanup")
    assert confirm_response.status_code == 400


def test_confirm_excel_cleanup_restages_on_bind_timeout_instead_of_losing_data(client, monkeypatch):
    messy_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=messy_data, content_type="multipart/form-data")

    manager = client.application.config["WORKER_MANAGER"]
    original_bind = manager.bind
    calls = {"count": 0}

    def _flaky_bind(session_id, name, value):
        calls["count"] += 1
        if calls["count"] == 1:
            raise TimeoutError("simulated timeout")
        return original_bind(session_id, name, value)

    monkeypatch.setattr(manager, "bind", _flaky_bind)

    first_response = client.post("/api/notebook/confirm-excel-cleanup")
    assert first_response.status_code == 504
    assert first_response.get_json()["success"] is False

    # the cleaned DataFrame must still be there to retry, not lost
    second_response = client.post("/api/notebook/confirm-excel-cleanup")
    second_body = second_response.get_json()
    assert second_body["success"] is True
    assert second_body["data"]["bound"] is True
    assert second_body["data"]["rows"] == 12


def test_generate_chart_returns_an_image_for_a_bound_dataframe(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "chartType": "torta"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    assert body["data"]["error"] is None
    assert body["data"]["chart_svg"]


def test_generate_chart_histograma_without_value_column_is_rejected(client):
    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": [], "valueColumn": None, "chartType": "histograma"},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_generate_chart_rejects_unknown_chart_type(client):
    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": None, "chartType": "scatter"},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_generate_chart_for_missing_variable_surfaces_a_clean_error_not_500(client):
    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df_no_existe", "columns": ["vendedor"], "valueColumn": None, "chartType": "barras"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    assert body["data"]["error"] is not None
    assert body["data"]["error"]["type"] == "NameError"


def test_generate_chart_cardinality_check_non_integer_result_is_a_clean_error(client, monkeypatch):
    """result_text is a display-string channel (execution.py's repr()), not a
    typed contract - if it's ever not a clean integer, the route must return
    a normal error response, not crash with an unhandled ValueError -> 500."""
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    manager = client.application.config["WORKER_MANAGER"]
    monkeypatch.setattr(
        manager,
        "execute",
        lambda session_id, code: {
            "stdout": "",
            "result_html": None,
            "result_text": "not-a-number",
            "image_base64": None,
            "error": None,
        },
    )

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "chartType": "torta"},
    )
    assert response.status_code == 502
    assert response.get_json()["success"] is False


def test_generate_chart_warns_on_high_cardinality_before_generating(client):
    upload_data = {"file": (_high_cardinality_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["factura"], "valueColumn": "neto", "chartType": "torta"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    data = body["data"]
    assert data["needsConfirmation"] is True
    assert data["chart_svg"] is None
    assert data["cardinalityWarning"]["columns"] == ["factura"]
    assert data["cardinalityWarning"]["uniqueCount"] == 20
    assert data["cardinalityWarning"]["threshold"] == 15
    assert data["cardinalityWarning"]["suggestion"]


def test_generate_chart_with_force_generates_despite_high_cardinality(client):
    upload_data = {"file": (_high_cardinality_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["factura"],
            "valueColumn": "neto",
            "chartType": "torta",
            "force": True,
        },
    )
    data = response.get_json()["data"]
    assert data["needsConfirmation"] is False
    assert data["cardinalityWarning"] is None
    assert data["error"] is None
    assert data["chart_svg"]


def test_generate_chart_low_cardinality_never_warns(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "chartType": "torta"},
    )
    data = response.get_json()["data"]
    assert data["needsConfirmation"] is False
    assert data["chart_svg"]


def test_generate_chart_histograma_never_triggers_cardinality_warning(client):
    """histograma ignores the grouping column entirely (Story 5.2/5.3) - even
    with a high-cardinality column in the file, it must never warn. (The
    "linea never warns" half of this rule is covered at the unit level by
    test_chart_builder.py::test_needs_cardinality_check_only_for_torta_and_barras,
    since building a date-typed fixture here would need a real "fecha" column.)"""
    upload_data = {"file": (_high_cardinality_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": [], "valueColumn": "neto", "chartType": "histograma"},
    )
    data = response.get_json()["data"]
    assert data["needsConfirmation"] is False
    assert data["chart_svg"]


def test_generate_chart_histograma_without_columns_key_succeeds(client):
    """Regression test (Epic 7 code review) - histograma never uses grouping
    columns (Story 5.2/5.3), so a caller that omits the `columns` field
    entirely (the pre-Story-7.2 shape for this chart type) must still
    succeed, not get a blanket 400 from the new list-shape validation."""
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "valueColumn": "neto", "chartType": "histograma"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    assert body["data"]["error"] is None
    assert body["data"]["chart_svg"]


# --- Story 7.2: multiple columns -----------------------------------------------


def _two_categorical_columns_xlsx_bytes():
    """Unlike _clean_xlsx_bytes() (only "vendedor"/"neto" - kept minimal so
    other tests asserting its exact column list don't break), this fixture
    has two categorical columns to group by together. Includes a second
    numeric column ("cantidad") so at least half the row is numeric -
    mostly-categorical rows can otherwise fool _detect_header_row()'s
    data-vs-header walk (a pre-existing excel_profiler.py characteristic,
    unrelated to this story - not something to fix here, just avoid tripping
    it with an unnecessarily text-heavy fixture)."""
    buf = io.BytesIO()
    rows = [
        {"vendedor": f"V{i % 3}", "sede": f"S{i % 2}", "cantidad": i + 1, "neto": 100.0 + i}
        for i in range(10)
    ]
    pd.DataFrame(rows).to_excel(buf, index=False)
    buf.seek(0)
    return buf


def test_generate_chart_with_multiple_categorical_columns_succeeds(client):
    upload_data = {"file": (_two_categorical_columns_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["vendedor", "sede"],
            "valueColumn": "neto",
            "chartType": "barras",
        },
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    assert body["data"]["error"] is None
    assert body["data"]["chart_svg"]


def test_generate_chart_linea_rejects_multiple_columns(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["vendedor", "sede"],
            "valueColumn": "neto",
            "chartType": "linea",
        },
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


# --- Column-type compatibility (code review fix, Epics 4-8) ---------------


def _xlsx_bytes_with_date():
    """A "fecha" column for testing línea's type check - _clean_xlsx_bytes()
    has no date column."""
    buf = io.BytesIO()
    rows = [
        {"fecha": pd.Timestamp("2026-01-01") + pd.Timedelta(days=i), "neto": 100.0 + i}
        for i in range(10)
    ]
    pd.DataFrame(rows).to_excel(buf, index=False)
    buf.seek(0)
    return buf


def test_generate_chart_rejects_linea_with_a_non_fecha_column_when_types_are_provided(client):
    """Code review fix: previously nothing validated that a línea chart's
    column was actually a date - selecting a categórica column hung the
    worker for CELL_TIMEOUT_SECONDS (pd.to_datetime's dateutil fallback on
    non-date text) and surfaced a raw TimeoutError. `columnTypes` is the
    same {name: type} shape the frontend already sends to
    /interpret-chart-request - this route now uses it too, when provided."""
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["vendedor"],
            "valueColumn": "neto",
            "chartType": "linea",
            "columnTypes": {"vendedor": "categorica", "neto": "numerica"},
        },
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_generate_chart_accepts_linea_with_a_fecha_column_when_types_are_provided(client):
    upload_data = {"file": (_xlsx_bytes_with_date(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["fecha"],
            "valueColumn": "neto",
            "chartType": "linea",
            "columnTypes": {"fecha": "fecha", "neto": "numerica"},
        },
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["data"]["error"] is None
    assert body["data"]["chart_svg"]


def test_generate_chart_rejects_torta_with_a_non_categorica_column_when_types_are_provided(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["neto"],
            "valueColumn": "neto",
            "chartType": "torta",
            "columnTypes": {"vendedor": "categorica", "neto": "numerica"},
        },
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_generate_chart_without_column_types_skips_the_compatibility_check(client):
    """Backward compatibility: `columnTypes` is optional - a caller that
    doesn't send it (or an older frontend build) keeps the pre-existing
    behavior instead of a hard 400."""
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "chartType": "linea"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["data"]["error"] is None


def test_generate_chart_cardinality_check_uses_combined_columns(client):
    """Variant of test_generate_chart_warns_on_high_cardinality_before_generating
    (Story 5.4) - with 2+ columns, the cardinality check must run over the
    combination, not just the first column, so it can warn even when no
    single selected column alone is high-cardinality."""
    upload_data = {"file": (_high_cardinality_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["factura", "neto"], "valueColumn": None, "chartType": "barras"},
    )
    body = response.get_json()
    data = body["data"]
    assert data["needsConfirmation"] is True
    assert data["cardinalityWarning"]["columns"] == ["factura", "neto"]
    assert data["cardinalityWarning"]["uniqueCount"] >= 20


def test_no_usable_excel_is_not_bound_and_does_not_crash(client):
    empty = io.BytesIO()
    pd.DataFrame([[None] * 3 for _ in range(5)]).to_excel(empty, index=False, header=False)
    empty.seek(0)
    data = {"file": (empty, "vacio.xlsx")}

    response = client.post("/api/notebook/upload-excel", data=data, content_type="multipart/form-data")

    assert response.status_code == 200
    result = response.get_json()["data"]
    assert result["bound"] is False
    assert result["profile"]["verdict"] == "no_usable"
    assert result["rows"] == 0
    assert result["columns"] == []


# --- POST /api/notebook/interpret-chart-request (Story 6.1) -----------------------

_COLUMNS_PAYLOAD = [
    {"name": "vendedor", "type": "categorica"},
    {"name": "neto", "type": "numerica"},
]


def test_interpret_chart_request_resolved_returns_200_with_selection(client, monkeypatch):
    monkeypatch.setattr(
        "app.notebook.routes.interpret_chart_request",
        lambda question, columns: {
            "resolved": True,
            "column": "vendedor",
            "valueColumn": None,
            "chartType": "torta",
            "reason": None,
        },
    )
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": _COLUMNS_PAYLOAD},
    )
    assert response.status_code == 200
    body = response.get_json()
    assert body["success"] is True
    assert body["data"] == {
        "resolved": True,
        "column": "vendedor",
        "valueColumn": None,
        "chartType": "torta",
        "reason": None,
    }


def test_interpret_chart_request_unresolved_is_still_a_200_not_an_error(client, monkeypatch):
    """Same discriminant pattern as cardinalityWarning (Story 5.4) - "couldn't
    resolve this" is a valid feature outcome, not an HTTP error."""
    monkeypatch.setattr(
        "app.notebook.routes.interpret_chart_request",
        lambda question, columns: {
            "resolved": False,
            "column": None,
            "valueColumn": None,
            "chartType": None,
            "reason": "No puedo comparar dos periodos con una sola gráfica.",
        },
    )
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "compárame julio contra junio", "columns": _COLUMNS_PAYLOAD},
    )
    assert response.status_code == 200
    body = response.get_json()
    assert body["success"] is True
    assert body["data"]["resolved"] is False
    assert "comparar" in body["data"]["reason"]


def test_interpret_chart_request_missing_question_is_400(client):
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"columns": _COLUMNS_PAYLOAD},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_interpret_chart_request_blank_question_is_400(client):
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "   ", "columns": _COLUMNS_PAYLOAD},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_interpret_chart_request_missing_columns_is_400(client):
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor"},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_interpret_chart_request_empty_columns_is_400(client):
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": []},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_interpret_chart_request_malformed_columns_is_400(client):
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": ["vendedor"]},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_interpret_chart_request_unavailable_interpreter_is_503_not_500(client, monkeypatch):
    from app.notebook.nl_chart_interpreter import InterpreterUnavailableError

    def _raise(question, columns):
        raise InterpreterUnavailableError("El asistente no está disponible en este momento.")

    monkeypatch.setattr("app.notebook.routes.interpret_chart_request", _raise)
    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": _COLUMNS_PAYLOAD},
    )
    assert response.status_code == 503
    body = response.get_json()
    assert body["success"] is False
    assert "no está disponible" in body["message"]


# --- Story 6.2: per-session rate limit on the assistant -----------------------------


def _stub_resolved_interpretation(question, columns):
    return {
        "resolved": True,
        "column": "vendedor",
        "valueColumn": None,
        "chartType": "torta",
        "reason": None,
    }


def test_interpret_chart_request_limit_reached_returns_429_and_never_calls_interpreter(client, monkeypatch):
    manager = client.application.config["WORKER_MANAGER"]
    manager.assistant_max_requests = 0

    def _fail_if_called(question, columns):
        raise AssertionError("interpret_chart_request must not be called once the session limit is reached")

    monkeypatch.setattr("app.notebook.routes.interpret_chart_request", _fail_if_called)

    response = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": _COLUMNS_PAYLOAD},
    )
    assert response.status_code == 429
    body = response.get_json()
    assert body["success"] is False
    assert "límite" in body["message"].lower()


def test_interpret_chart_request_sessions_have_independent_limits(client, monkeypatch):
    manager = client.application.config["WORKER_MANAGER"]
    manager.assistant_max_requests = 1
    monkeypatch.setattr("app.notebook.routes.interpret_chart_request", _stub_resolved_interpretation)

    first = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": _COLUMNS_PAYLOAD},
        headers={"X-Session-Id": "session-a"},
    )
    assert first.status_code == 200

    exhausted = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "otra pregunta", "columns": _COLUMNS_PAYLOAD},
        headers={"X-Session-Id": "session-a"},
    )
    assert exhausted.status_code == 429

    other_session = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": _COLUMNS_PAYLOAD},
        headers={"X-Session-Id": "session-b"},
    )
    assert other_session.status_code == 200


# --- Story 7.3: plain-language chart explanation ----------------------------------


def test_generate_chart_response_includes_explanation_on_success(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "chartType": "torta"},
    )
    data = response.get_json()["data"]
    assert data["explanation"]
    assert "vendedor" in data["explanation"]
    assert "neto" in data["explanation"]


def test_generate_chart_explanation_is_null_when_cardinality_warning_blocks_generation(client):
    upload_data = {"file": (_high_cardinality_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df", "columns": ["factura"], "valueColumn": "neto", "chartType": "torta"},
    )
    data = response.get_json()["data"]
    assert data["needsConfirmation"] is True
    assert data["explanation"] is None


def test_generate_chart_explanation_is_null_on_execution_error(client):
    response = client.post(
        "/api/notebook/generate-chart",
        json={"variable": "df_no_existe", "columns": ["vendedor"], "valueColumn": None, "chartType": "barras"},
    )
    data = response.get_json()["data"]
    assert data["error"] is not None
    assert data["explanation"] is None


def test_interpret_chart_request_unavailable_does_not_permanently_consume_quota(client, monkeypatch):
    """Regression test (Epic 6 code review): a provider outage / missing API
    key must not burn through the session's limited assistant budget with
    zero successful answers - the reserved slot is refunded on
    InterpreterUnavailableError."""
    from app.notebook.nl_chart_interpreter import InterpreterUnavailableError

    manager = client.application.config["WORKER_MANAGER"]
    manager.assistant_max_requests = 1

    def _raise(question, columns):
        raise InterpreterUnavailableError("El asistente no está disponible en este momento.")

    monkeypatch.setattr("app.notebook.routes.interpret_chart_request", _raise)

    headers = {"X-Session-Id": "refund-test-session"}
    first = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "hazme una torta por vendedor", "columns": _COLUMNS_PAYLOAD},
        headers=headers,
    )
    assert first.status_code == 503

    second = client.post(
        "/api/notebook/interpret-chart-request",
        json={"question": "otra pregunta", "columns": _COLUMNS_PAYLOAD},
        headers=headers,
    )
    # still 503 (interpreter still unavailable), NOT 429 - the failed first
    # attempt must not have consumed the session's only allowed slot
    assert second.status_code == 503


# --- Story 8.1: sort raw rows by a value column ---------------------------


def test_sort_table_returns_rows_ordered_descending_by_default(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/sort-table",
        json={"variable": "df", "valueColumn": "neto", "ascending": False},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    data = body["data"]
    assert data["error"] is None
    assert data["result_html"] is not None
    # descending: the highest neto (109, vendedor V0 since i=9) comes first.
    # "neto" is recognized as a money column (_looks_like_money), so the
    # table displays it with the "$ " pesos prefix (Story 8.2) -- not a
    # plain number.
    assert data["result_html"].index(">$ 109<") < data["result_html"].index(">$ 100<")
    assert "% del total" in data["result_html"]
    assert "% acumulado" in data["result_html"]
    assert data["explanation"] is not None
    assert "neto" in data["explanation"]


def test_sort_table_ascending(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/sort-table",
        json={"variable": "df", "valueColumn": "neto", "ascending": True},
    )
    data = response.get_json()["data"]
    assert data["error"] is None
    assert data["result_html"].index(">$ 100<") < data["result_html"].index(">$ 109<")


def test_sort_table_missing_value_column_is_rejected(client):
    response = client.post("/api/notebook/sort-table", json={"variable": "df"})
    body = response.get_json()
    assert response.status_code == 400
    assert body["success"] is False


def test_sort_table_missing_variable_is_rejected(client):
    response = client.post("/api/notebook/sort-table", json={"valueColumn": "neto"})
    body = response.get_json()
    assert response.status_code == 400
    assert body["success"] is False


def test_sort_table_unbound_variable_surfaces_a_clean_error_not_500(client):
    response = client.post(
        "/api/notebook/sort-table",
        json={"variable": "df_no_existe", "valueColumn": "neto"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    assert body["data"]["error"] is not None
    assert body["data"]["error"]["type"] == "NameError"


# --- Story 8.2: grouped summary with % of total and cumulative % ----------


def test_summary_table_returns_group_totals_and_percentages(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    data = body["data"]
    assert data["error"] is None
    assert "% del total" in data["result_html"]
    assert "% acumulado" in data["result_html"]
    assert data["explanation"] is not None
    assert "vendedor" in data["explanation"]
    assert "neto" in data["explanation"]


def test_summary_table_missing_columns_is_rejected(client):
    response = client.post(
        "/api/notebook/summary-table", json={"variable": "df", "valueColumn": "neto"}
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_summary_table_missing_value_column_is_rejected(client):
    response = client.post(
        "/api/notebook/summary-table", json={"variable": "df", "columns": ["vendedor"]}
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_summary_table_empty_columns_list_is_rejected(client):
    response = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": [], "valueColumn": "neto"},
    )
    assert response.status_code == 400
    assert response.get_json()["success"] is False


def test_summary_table_unbound_variable_surfaces_a_clean_error_not_500(client):
    response = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df_no_existe", "columns": ["vendedor"], "valueColumn": "neto"},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    assert body["data"]["error"] is not None
    assert body["data"]["error"]["type"] == "NameError"


# --- "Resumen detallado": drill into each group's individual rows ---------


def test_summary_table_detail_true_returns_subtotal_and_individual_rows(client):
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "detail": True},
    )
    body = response.get_json()
    assert response.status_code == 200
    assert body["success"] is True
    data = body["data"]
    assert data["error"] is None
    assert "TOTAL" in data["result_html"]
    assert "% de su grupo" in data["result_html"]
    assert "80/20" in data["result_html"]
    assert data["explanation"] is not None
    assert "% de su grupo" in data["explanation"]
    assert "80/20" in data["explanation"]


def test_summary_table_detail_false_or_absent_keeps_the_aggregate_only_view(client):
    """Regression guard: `detail` defaults to the pre-existing aggregate-only
    behavior (Story 8.2/8.3) when omitted, so existing callers are unaffected."""
    upload_data = {"file": (_clean_xlsx_bytes(), "datos.xlsx")}
    client.post("/api/notebook/upload-excel", data=upload_data, content_type="multipart/form-data")

    response = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["vendedor"], "valueColumn": "neto", "detail": False},
    )
    body = response.get_json()
    assert response.status_code == 200
    data = body["data"]
    assert data["error"] is None
    assert "TOTAL" not in data["result_html"]
    assert "80/20" in data["result_html"]


def test_confirm_excel_cleanup_drops_excluded_columns_from_quality(client):
    """Review pass 2: the quality panel must not keep reporting a column the
    user just excluded."""
    messy_data = {"file": (_messy_xlsx_bytes(), "sucio.xlsx")}
    client.post("/api/notebook/upload-excel", data=messy_data, content_type="multipart/form-data")
    confirmed = client.post(
        "/api/notebook/confirm-excel-cleanup", json={"excludeColumns": ["cantidad"]}
    ).get_json()["data"]
    quality = confirmed["profile"]["quality"]
    assert quality is not None
    assert "cantidad" not in {c["name"] for c in quality["columns"]}


# --- Análisis a mano (2026-12): filtros, dinero y Excel --------------------


def _styled_sales_xlsx(sheets=("Ventas",)):
    """Header with a green fill + white bold font, a "$" number format on
    Total and a wide Cliente column - the "archivo con formato" case."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    for index, name in enumerate(sheets):
        ws = wb.active if index == 0 else wb.create_sheet()
        ws.title = name
        ws.append(["Cliente", "Total", "Kilos", "Fecha"])
        for cell in ws[1]:
            cell.fill = PatternFill("solid", fgColor="1F7A3A" if index == 0 else "AA0000")
            cell.font = Font(bold=True, color="FFFFFF")
        for i in range(12):
            ws.append([f"C{i % 4}", 1000.0 * (i + 1) + 0.5, i + 1, f"2026-0{1 + i % 3}-15"])
        for row in range(2, 14):
            ws.cell(row=row, column=2).number_format = '"$"#,##0'
        ws.column_dimensions["A"].width = 40
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def _upload_styled(client):
    body = client.post(
        "/api/notebook/upload-excel",
        data={"file": (_styled_sales_xlsx(), "ventas.xlsx")},
        content_type="multipart/form-data",
    ).get_json()
    assert body["data"]["bound"] is True
    return body


def test_upload_suggests_money_from_name_and_cell_format(client):
    body = _upload_styled(client)
    money = {c["name"]: c["money"] for c in body["data"]["profile"]["columns"]}
    assert money["Total"] is True  # name ("total") and "$" cell format
    assert money["Kilos"] is False
    assert money["Cliente"] is False
    # the captured style is internal - never serialized
    assert "style" not in body["data"]["profile"]


def test_filtered_count_counts_rows_and_rejects_bad_filters(client):
    _upload_styled(client)
    body = client.post(
        "/api/notebook/filtered-count",
        json={"variable": "df", "filters": [{"column": "Kilos", "min": 5, "max": 2}]},
    ).get_json()
    assert body["data"]["rows"] == 4 and body["data"]["total"] == 12  # min>max swapped: 2..5
    bad = client.post("/api/notebook/filtered-count", json={"variable": "df", "filters": [{"column": "Kilos"}]})
    assert bad.status_code == 400


def test_filtered_count_date_filter(client):
    _upload_styled(client)
    body = client.post(
        "/api/notebook/filtered-count",
        json={"variable": "df", "filters": [{"column": "Fecha", "from": "2026-02-01", "to": "2026-02-28"}]},
    ).get_json()
    assert body["data"]["rows"] == 4


def test_column_range_numeric_and_date(client):
    _upload_styled(client)
    numeric = client.post("/api/notebook/column-range", json={"variable": "df", "column": "Kilos"}).get_json()
    assert numeric["data"]["min"] == 1 and numeric["data"]["max"] == 12
    dates = client.post(
        "/api/notebook/column-range", json={"variable": "df", "column": "Fecha", "kind": "fecha"}
    ).get_json()
    assert dates["data"]["min"] == "2026-01-15" and dates["data"]["max"] == "2026-03-15"


def test_column_values_reports_total_and_searches(client):
    _upload_styled(client)
    body = client.post("/api/notebook/column-values", json={"variable": "df", "column": "Cliente"}).get_json()
    assert body["data"]["totalValues"] == 4 and body["data"]["truncated"] is False
    found = client.post(
        "/api/notebook/column-values", json={"variable": "df", "column": "Cliente", "search": "c3"}
    ).get_json()
    assert found["data"]["result_records"] == [{"Cliente": "C3"}]


def test_generate_chart_respects_filters(client):
    _upload_styled(client)
    body = client.post(
        "/api/notebook/generate-chart",
        json={
            "variable": "df",
            "columns": ["Cliente"],
            "valueColumn": "Kilos",
            "chartType": "barras",
            "filters": [{"column": "Cliente", "values": ["C0"]}],
            "moneyColumns": ["Kilos"],
        },
    ).get_json()
    svg = body["data"]["chart_svg"]
    assert svg is not None
    assert "C1" not in svg  # only the filtered client is drawn
    assert "%24" in svg or "$" in svg  # Kilos marked as money -> pesos in tooltips/axis


def test_money_columns_must_be_a_list_of_strings(client):
    _upload_styled(client)
    response = client.post(
        "/api/notebook/sort-table", json={"variable": "df", "valueColumn": "Kilos", "moneyColumns": "Kilos"}
    )
    assert response.status_code == 400


def test_sort_table_formats_marked_money_column(client):
    _upload_styled(client)
    data = client.post(
        "/api/notebook/sort-table",
        json={"variable": "df", "valueColumn": "Kilos", "moneyColumns": ["Kilos", "Total"]},
    ).get_json()["data"]
    assert ">$ 12<" in data["result_html"]
    assert ">$ 12.000<" in data["result_html"] or ">$ 12.001<" in data["result_html"]


def test_export_excel_copies_file_format_and_lists_filters(client):
    from openpyxl import load_workbook

    _upload_styled(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={
            "variable": "df",
            "filters": [{"column": "Cliente", "values": ["C3"], "exclude": True}],
            "moneyColumns": ["Total"],
            "groupColumns": ["Cliente"],
            "valueColumn": "Total",
            "agg": "sum",
            "sortColumn": "Total",
        },
    )
    assert response.status_code == 200
    assert response.mimetype.endswith("spreadsheetml.sheet")
    wb = load_workbook(io.BytesIO(response.data))
    assert wb.sheetnames == ["Resumen", "Detalle", "Datos", "Gráfica", "Filtros"]
    datos = wb["Datos"]
    assert datos["A1"].fill.fgColor.rgb.endswith("1F7A3A")
    assert datos.column_dimensions["A"].width == 40
    assert datos.max_row == 10  # 9 rows without C3 + header
    assert isinstance(datos["B2"].value, float)
    assert datos["B2"].number_format == '"$ "#,##0'
    resumen = wb["Resumen"]
    assert [resumen.cell(row=r, column=1).value for r in range(2, 5)] == ["C2", "C1", "C0"]
    assert resumen["C2"].number_format == "0.0%"
    assert resumen.cell(row=5, column=1).value == "Total"
    assert len(wb["Gráfica"]._charts) == 1
    assert "Cliente excepto C3" in [row[0].value for row in wb["Filtros"].iter_rows()]


def test_export_excel_without_rows_is_rejected(client):
    _upload_styled(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "filters": [{"column": "Kilos", "min": 1000}]},
    )
    assert response.status_code == 400


def test_export_excel_plain_file_uses_fallback_style(client):
    from openpyxl import load_workbook

    from app.notebook.excel_export import _FALLBACK_HEADER_FILL

    client.post(
        "/api/notebook/upload-excel",
        data={"file": (_clean_xlsx_bytes(), "datos.xlsx")},
        content_type="multipart/form-data",
    )
    response = client.post("/api/notebook/export-excel", json={"variable": "df"})
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    assert wb.sheetnames == ["Datos", "Filtros"]
    assert wb["Datos"]["A1"].fill.fgColor.rgb.endswith(_FALLBACK_HEADER_FILL)
    # no moneyColumns sent: name heuristic ("neto")
    assert wb["Datos"]["B2"].number_format == '"$ "#,##0'


def test_export_excel_stacked_sheets_use_first_sheet_style(client):
    from openpyxl import load_workbook

    client.post(
        "/api/notebook/upload-excel",
        data={"file": (_styled_sales_xlsx(("Ene", "Feb")), "libro.xlsx")},
        content_type="multipart/form-data",
    )
    chosen = client.post("/api/notebook/select-sheets", json={"sheets": ["Ene", "Feb"]}).get_json()
    assert chosen["data"]["bound"] is True
    response = client.post("/api/notebook/export-excel", json={"variable": "df"})
    wb = load_workbook(io.BytesIO(response.data))
    datos = wb["Datos"]
    assert datos["A1"].value == "Hoja"
    assert datos["A1"].fill.fgColor.rgb.endswith("1F7A3A")



def test_export_excel_after_confirming_cleanup_keeps_the_file_header_style(client):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.append(["Reporte de ventas 2026"])
    ws.append([])
    ws.append(["Cliente", "Neto"])
    for cell in ws[3]:
        cell.fill = PatternFill("solid", fgColor="7030A0")
        cell.font = Font(bold=True)
    for i in range(10):
        ws.append([f"C{i % 3}", 100.0 + i])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    upload = client.post(
        "/api/notebook/upload-excel", data={"file": (buf, "sucio.xlsx")}, content_type="multipart/form-data"
    ).get_json()
    assert upload["data"]["bound"] is False
    assert client.post("/api/notebook/confirm-excel-cleanup", json={}).get_json()["data"]["bound"] is True

    response = client.post("/api/notebook/export-excel", json={"variable": "df"})
    assert response.status_code == 200
    header = load_workbook(io.BytesIO(response.data))["Datos"]["A1"]
    assert "Cliente" in header.value
    assert header.fill.fgColor.rgb.endswith("7030A0")


def _ranking_xlsx():
    rows = [
        {"Cliente": "A", "Neto": 100.0},
        {"Cliente": "A", "Neto": 50.0},
        {"Cliente": "B", "Neto": 30.0},
        {"Cliente": "C", "Neto": -80.0},
        {"Cliente": None, "Neto": 20.0},
        {"Cliente": "D", "Neto": None},
    ]
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, index=False)
    buf.seek(0)
    return buf


def test_export_summary_ranks_like_the_screen_and_lists_the_rest(client):
    from openpyxl import load_workbook

    client.post(
        "/api/notebook/upload-excel", data={"file": (_ranking_xlsx(), "r.xlsx")}, content_type="multipart/form-data"
    )
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Cliente"], "valueColumn": "Neto", "agg": "sum"},
    )
    resumen = load_workbook(io.BytesIO(response.data))["Resumen"]
    rows = [[c.value for c in row] for row in resumen.iter_rows()]
    labels = [r[0] for r in rows]
    # ranked like the screen: A, B (D's net is 0 -> out); total = 150 + 30
    assert labels[1:3] == ["A", "B"]
    total_row = rows[labels.index("Total")]
    assert total_row[1] == 180
    fuera = labels.index("Fuera del ranking")
    out = {r[0]: r[2] for r in rows[fuera + 1:]}
    assert out["C"] == "neto ≤ 0" and out["(vacío)"] == "sin valor en la columna"


def test_export_count_totals_match_the_group_counts(client):
    from openpyxl import load_workbook

    client.post(
        "/api/notebook/upload-excel", data={"file": (_ranking_xlsx(), "r.xlsx")}, content_type="multipart/form-data"
    )
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Cliente"], "valueColumn": "Neto", "agg": "count"},
    )
    rows = [[c.value for c in row] for row in load_workbook(io.BytesIO(response.data))["Resumen"].iter_rows()]
    labels = [r[0] for r in rows]
    ranked = rows[1:labels.index("Total")]
    assert rows[labels.index("Total")][1] == sum(r[1] for r in ranked)


def test_export_detail_sorts_numerically_with_text_cells_and_cleans_namespace(client):
    from openpyxl import load_workbook

    buf = io.BytesIO()
    pd.DataFrame({"Cliente": ["A", "B", "C", "D"], "Neto": [5, "N/A", 30, 10]}).to_excel(buf, index=False)
    buf.seek(0)
    client.post("/api/notebook/upload-excel", data={"file": (buf, "t.xlsx")}, content_type="multipart/form-data")
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "sortColumn": "Neto"})
    assert response.status_code == 200
    detalle = load_workbook(io.BytesIO(response.data))["Detalle"]
    assert [detalle.cell(row=r, column=1).value for r in range(2, 6)] == ["C", "D", "A", "B"]
    leftover = client.post("/api/notebook/execute", json={"code": "'_xl_datos' in globals() or '_xl_datos' in dir()"})
    assert leftover.get_json()["data"]["result_text"] == "False"


# --- Constructor del paso 4 (2026-12): tabla cruzada y descarga ------------


def _cartera_xlsx(n=60):
    buf = io.BytesIO()
    pd.DataFrame(
        {
            "Nombre vendedor": [f"V{i % 25}" for i in range(n)],
            "Zona": [f"Z{i % 15}" for i in range(n)],
            "Saldo": [1000.0 * (i + 1) for i in range(n)],
        }
    ).to_excel(buf, index=False)
    buf.seek(0)
    return buf


def _upload_cartera(client, n=60):
    body = client.post(
        "/api/notebook/upload-excel",
        data={"file": (_cartera_xlsx(n), "cartera.xlsx")},
        content_type="multipart/form-data",
    ).get_json()
    assert body["data"]["bound"] is True


def test_pivot_table_cross_with_otros_notice_and_money(client):
    _upload_cartera(client)
    body = client.post(
        "/api/notebook/pivot-table",
        json={
            "variable": "df",
            "rows": ["Nombre vendedor"],
            "columnsBy": "Zona",
            "valueColumn": "Saldo",
            "agg": "sum",
            "topN": 20,
            "moneyColumns": ["Saldo"],
        },
    ).get_json()
    assert body["success"] is True
    data = body["data"]
    assert data["error"] is None
    records = data["result_records"]
    assert len(records) == 22  # 20 + Otros + Total general
    assert records[-1]["Nombre vendedor"] == "Total general"
    assert records[-1]["Total general"] == "$ 1.830.000"
    assert "Otros (3)" in records[0]
    assert any("Hay 25 valores de Nombre vendedor" in n for n in data["notices"])
    assert any("Hay 15 valores de Zona" in n for n in data["notices"])
    assert "AVISO" not in (data["stdout"] or "")
    assert data["valueColumn"] == "Saldo"


def test_pivot_table_count_without_value_and_validation(client):
    _upload_cartera(client, 30)
    data = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Zona"], "agg": "count"},
    ).get_json()["data"]
    assert data["result_records"][-1]["Total general"] == "30"  # display text, Spanish format
    assert data["valueColumn"] == "Cantidad de filas"
    for bad in (
        {"variable": "df", "rows": [], "valueColumn": "Saldo"},
        {"variable": "df", "rows": ["Zona"], "agg": "sum"},  # sum needs a value
        {"variable": "df", "rows": ["Zona"], "columnsBy": "Zona", "valueColumn": "Saldo"},
        {"variable": "df", "rows": ["Zona"], "valueColumn": "Saldo", "agg": "max"},
        {"variable": "df", "rows": ["Zona"], "valueColumn": "Saldo", "topN": 0},
        {"variable": "df", "rows": ["Zona"], "valueColumn": "Saldo", "filters": [{"column": "Zona"}]},
    ):
        assert client.post("/api/notebook/pivot-table", json=bad).status_code == 400, bad


def test_pivot_table_filters_leaving_no_rows_is_not_a_500(client):
    _upload_cartera(client, 30)
    response = client.post(
        "/api/notebook/pivot-table",
        json={
            "variable": "df",
            "rows": ["Zona"],
            "valueColumn": "Saldo",
            "filters": [{"column": "Zona", "values": ["Z1"]}, {"column": "Nombre vendedor", "values": ["V2"]}],
        },
    )
    assert response.status_code == 200


def test_pivot_table_date_rows_by_month(client):
    _upload_styled(client)  # "Fecha" is a fecha column in the profile
    data = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Fecha"], "valueColumn": "Total", "agg": "sum"},
    ).get_json()["data"]
    labels = [r["Fecha"] for r in data["result_records"]]
    assert labels == ["2026-01", "2026-02", "2026-03", "Total general"]


def test_summary_table_top_n_count_rows_and_hidden_percent(client):
    _upload_cartera(client)
    data = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "agg": "count", "topN": 20, "showPercent": False},
    ).get_json()["data"]
    records = data["result_records"]
    assert len(records) == 21 and records[-1]["Nombre vendedor"] == "Otros (5)"
    assert set(records[0]) == {"Nombre vendedor", "Cantidad de filas"}
    assert data["notices"] and "Hay 25 valores" in data["notices"][0]
    assert client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Zona"], "valueColumn": "Saldo", "topN": "20"},
    ).status_code == 400


def test_summary_and_pivot_without_rest_row_leave_out_otros(client):
    _upload_cartera(client)
    summary = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "agg": "count", "topN": 20, "restRow": False},
    ).get_json()["data"]
    names = [r["Nombre vendedor"] for r in summary["result_records"]]
    assert len(names) == 20 and not any(n.startswith("Otros") for n in names)
    assert "Los otros 5 no salen" in summary["notices"][0]
    otros = [p for p in summary["cuadre"]["partes"] if p["tipo"] == "otros"]
    assert otros and otros[0]["etiqueta"] == "Sin mostrar (5)"
    pivot = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "columnsBy": "Zona", "valueColumn": "Saldo",
              "topN": 10, "restRow": False},
    ).get_json()["data"]
    rows = [r["Nombre vendedor"] for r in pivot["result_records"]]
    assert not any(str(r).startswith("Otros") for r in rows) and rows[-1] == "Total general"
    bad = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Zona"], "valueColumn": "Saldo", "topN": 5, "restRow": "no"},
    )
    assert bad.status_code == 400 and "Juntar el resto" in bad.get_json()["message"]


def test_pivot_todos_shows_every_row_up_to_100(client):
    _upload_cartera(client)
    data = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "columnsBy": "Zona", "valueColumn": "Saldo", "topN": None},
    ).get_json()["data"]
    rows = [r["Nombre vendedor"] for r in data["result_records"]]
    assert not any(str(r).startswith("Otros") for r in rows)


def test_export_excel_cross_table_matches_screen(client):
    from openpyxl import load_workbook

    _upload_cartera(client)
    payload = {
        "variable": "df",
        "groupColumns": ["Nombre vendedor"],
        "columnsBy": "Zona",
        "valueColumn": "Saldo",
        "agg": "sum",
        "showPercent": True,
        "topN": 20,
        "moneyColumns": ["Saldo"],
        "filters": [{"column": "Saldo", "min": 0}],
    }
    response = client.post("/api/notebook/export-excel", json=payload)
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    assert wb.sheetnames == ["Tabla cruzada", "Datos", "Filtros"]
    ws = wb["Tabla cruzada"]
    header = [c.value for c in ws[1]]
    assert header[0] == "Nombre vendedor" and "Otros (3)" in header and "Total general" in header
    assert header[-2:] == ["% del total", "% acumulado"]
    # The "Cuadre" block (13-2) goes under the table: find its totals row.
    last = next(r for r in range(1, ws.max_row + 1) if ws.cell(row=r, column=1).value == "Total general")
    assert last == 23  # header + 20 + Otros + Total general
    assert ws.cell(row=last, column=1).value == "Total general"
    total_col = header.index("Total general") + 1
    assert ws.cell(row=last, column=total_col).value == 1830000
    assert ws.cell(row=last, column=total_col).font.bold
    assert ws.cell(row=2, column=total_col).number_format == '"$ "#,##0'
    assert ws.cell(row=2, column=len(header) - 1).number_format == "0.0%"
    # Same numbers as the screen
    screen_data = client.post(
        "/api/notebook/pivot-table",
        json={**{k: v for k, v in payload.items() if k != "groupColumns"}, "rows": ["Nombre vendedor"]},
    ).get_json()["data"]
    screen = screen_data["result_records"]
    # The route sends the screen's cuadre to the "Cuadre" block of the sheet.
    cuadre = screen_data["cuadre"]
    at = next(r for r in range(1, ws.max_row + 1) if ws.cell(row=r, column=1).value == "Cuadre")
    assert [ws.cell(row=at + 2, column=c).value for c in (1, 2, 3)] == [
        "Total del archivo (con los filtros)", cuadre["filas"], cuadre["total"]
    ]
    parts = [ws.cell(row=at + 3 + i, column=1).value for i in range(len(cuadre["partes"]))]
    assert parts == [p["etiqueta"] for p in cuadre["partes"]]
    first_label = ws.cell(row=2, column=1).value
    assert screen[0]["Nombre vendedor"] == first_label
    on_screen = int(screen[0]["Total general"].replace("$ ", "").replace(".", ""))
    assert ws.cell(row=2, column=total_col).value == on_screen
    assert len(ws._charts) == 1
    filtros = [row[0].value for row in wb["Filtros"].iter_rows()]
    assert any(str(v).startswith("Tabla: suma de Saldo") for v in filtros)
    assert any("Hay 25 valores de Nombre vendedor" in str(v) for v in filtros)


def test_export_excel_summary_follows_top_n_and_percent_choice(client):
    from openpyxl import load_workbook

    _upload_cartera(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={
            "variable": "df",
            "groupColumns": ["Nombre vendedor"],
            "valueColumn": "Saldo",
            "agg": "sum",
            "topN": 5,
            "showPercent": False,
        },
    )
    wb = load_workbook(io.BytesIO(response.data))
    resumen = wb["Resumen"]
    assert [c.value for c in resumen[1]][:2] == ["Nombre vendedor", "Saldo"]
    assert resumen.cell(row=7, column=1).value == "Otros (20)"
    assert resumen.cell(row=8, column=1).value == "Total"
    assert len(wb["Gráfica"]._charts) == 1


def _names_left(client, names):
    code = f"print(sorted(n for n in {tuple(names)!r} if n in globals()))"
    return client.post("/api/notebook/execute", json={"code": code}).get_json()["data"]["stdout"].strip()


def test_pivot_and_count_summary_leave_nothing_in_the_session(client):
    from app.notebook.table_builder import PIVOT_SCRATCH

    _upload_cartera(client, 30)
    client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "columnsBy": "Zona", "valueColumn": "Saldo",
              "filters": [{"column": "Saldo", "min": 0}]},
    )
    client.post("/api/notebook/summary-table", json={"variable": "df", "columns": ["Zona"], "agg": "count"})
    client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Zona"], "columnsBy": "Nombre vendedor", "agg": "count"},
    )
    assert _names_left(client, PIVOT_SCRATCH + ("_conteo", "_xl_conteo", "_xl_pivot")) == "[]"


def test_pivot_and_export_reject_unknown_or_non_numeric_columns_in_plain_words(client):
    _upload_cartera(client, 30)
    missing = client.post(
        "/api/notebook/pivot-table", json={"variable": "df", "rows": ["Zona"], "valueColumn": "Nada"}
    )
    assert missing.status_code == 400 and "no está en el archivo" in missing.get_json()["message"]
    text_value = client.post(
        "/api/notebook/pivot-table", json={"variable": "df", "rows": ["Zona"], "valueColumn": "Nombre vendedor"}
    )
    assert text_value.status_code == 400 and "no es una columna de números" in text_value.get_json()["message"]
    bad_cols = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Zona"], "columnsBy": "Otra", "valueColumn": "Saldo"},
    )
    assert bad_cols.status_code == 400
    no_rows = client.post("/api/notebook/export-excel", json={"variable": "df", "columnsBy": "Zona"})
    assert no_rows.status_code == 400 and "Filas por" in no_rows.get_json()["message"]
    export_missing = client.post(
        "/api/notebook/export-excel", json={"variable": "df", "groupColumns": ["Zona"], "valueColumn": "Nada"}
    )
    assert export_missing.status_code == 400


def test_pivot_table_says_when_top_n_was_capped_and_explains_itself(client):
    _upload_cartera(client)
    data = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "valueColumn": "Saldo", "topN": 150},
    ).get_json()["data"]
    assert "como máximo 100 filas" in data["notices"][0]
    assert "Nombre vendedor" in data["explanation"]


def test_pivot_counts_rows_without_touching_a_real_column_named_like_the_count(client):
    buf = io.BytesIO()
    pd.DataFrame({"Zona": ["A", "A", "B"], "Cantidad de filas": [10, 20, 30]}).to_excel(buf, index=False)
    buf.seek(0)
    client.post("/api/notebook/upload-excel", data={"file": (buf, "c.xlsx")}, content_type="multipart/form-data")
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Zona"], "valueColumn": "Cantidad de filas", "agg": "sum"},
    ).data))
    assert wb["Resumen"]["B2"].value == 30  # summed, not replaced by ones


def test_export_excel_date_rows_by_month(client):
    from openpyxl import load_workbook

    _upload_styled(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Fecha"], "valueColumn": "Total", "agg": "sum"},
    )
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    assert wb.sheetnames[0] == "Resumen"
    ws = wb["Resumen"]
    assert [ws.cell(row=r, column=1).value for r in range(2, 6)] == ["2026-01", "2026-02", "2026-03", "Total general"]
    assert type(ws._charts[0]).__name__ == "LineChart"


def test_export_excel_count_rows_without_value(client):
    from openpyxl import load_workbook

    _upload_cartera(client, 30)
    summary = load_workbook(io.BytesIO(client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Zona"], "valueColumn": None, "agg": "count"},
    ).data))
    resumen = summary["Resumen"]
    assert [c.value for c in resumen[1]][:2] == ["Zona", "Cantidad de filas"]
    assert resumen["B2"].value == 2
    cross = load_workbook(io.BytesIO(client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Zona"], "columnsBy": "Nombre vendedor", "valueColumn": None,
              "agg": "count"},
    ).data))
    ws = cross["Tabla cruzada"]
    header = [c.value for c in ws[1]]
    total_row = next(r for r in range(1, ws.max_row + 1) if ws.cell(row=r, column=1).value == "Total general")
    assert ws.cell(row=total_row, column=header.index("Total general") + 1).value == 30


# --- Mi tablero (paso 4) -----------------------------------------------------


def _board_pieces():
    base = {"agg": "sum", "showPercent": True, "topN": 20, "valueColumn": "Saldo"}
    return [
        {**base, "kind": "kpi", "title": "Saldo total", "groupColumns": ["Nombre vendedor"], "columnsBy": None,
         "group": None, "chart": None},
        {**base, "kind": "chart", "title": "Saldo por vendedor y zona", "groupColumns": ["Nombre vendedor"],
         "columnsBy": "Zona", "chart": "agrupadas"},
        {"kind": "note", "title": "Nota", "text": "Para la reunión"},
        {**base, "kind": "chart", "title": "Saldo por vendedor", "groupColumns": ["Nombre vendedor"],
         "columnsBy": None, "chart": "pareto", "topN": 5},
        {**base, "kind": "kpi", "title": "Saldo de V24", "groupColumns": ["Nombre vendedor"], "columnsBy": None,
         "group": "V24", "chart": None},
    ]


def test_export_board_matches_the_screen_in_one_tablero_sheet(client):
    from openpyxl import load_workbook

    _upload_cartera(client)
    filters = [{"column": "Saldo", "min": 0}]
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "filters": filters, "pieces": _board_pieces(), "moneyColumns": ["Saldo"]},
    )
    assert response.status_code == 200
    assert "tablero-" in response.headers["Content-Disposition"]
    # Nothing of the board stays in the worker's namespace
    assert _names_left(client, ("_pv", "_t", "_acum", "_xl_resumen", "_xl_p0", "_xl_p1", "_xl_p3", "_xl_datos")) == "[]"
    wb = load_workbook(io.BytesIO(response.data))
    assert wb.sheetnames == ["Tablero", "Datos", "Filtros"]
    ws = wb["Tablero"]
    column_a = [row[0].value for row in ws.iter_rows()]
    # Same total the screen's cross table shows
    screen_total = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "valueColumn": "Saldo", "agg": "sum",
              "filters": filters, "moneyColumns": ["Saldo"]},
    ).get_json()["data"]["result_records"][-1]["Total general"]
    kpi_row = column_a.index("Saldo total") + 2
    kpi = ws.cell(row=kpi_row, column=1)
    assert kpi.value == int(screen_total.replace("$ ", "").replace(".", "")) == 1830000
    assert kpi.number_format == '"$ "#,##0'
    # Reading order: kpi, cross table, note, summary, group figure
    order = [t for t in column_a if t in {"Saldo total", "Saldo por vendedor y zona", "Nota",
                                          "Saldo por vendedor", "Saldo de V24"}]
    assert order == ["Saldo total", "Saldo por vendedor y zona", "Nota", "Saldo por vendedor", "Saldo de V24"]
    # The summary piece: same first group and Top 5 + Otros as the screen
    screen = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "valueColumn": "Saldo", "filters": filters,
              "topN": 5, "moneyColumns": ["Saldo"]},
    ).get_json()["data"]["result_records"]
    header_row = column_a.index("Saldo por vendedor") + 2
    assert ws.cell(row=header_row + 1, column=1).value == screen[0]["Nombre vendedor"]
    assert ws.cell(row=header_row + 6, column=1).value == "Otros (20)"
    group_row = column_a.index("Saldo de V24") + 2
    every_group = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "valueColumn": "Saldo", "filters": filters,
              "topN": None, "moneyColumns": ["Saldo"]},
    ).get_json()["data"]["result_records"]
    v24 = next(r for r in every_group if r["Nombre vendedor"] == "V24")
    assert ws.cell(row=group_row, column=1).value == int(str(v24["Saldo"]).replace("$ ", "").replace(".", ""))
    assert len(ws._charts) == 2  # one per chart piece


def test_export_board_validation_in_plain_words(client):
    _upload_cartera(client, 10)
    note = {"kind": "note", "title": "n", "text": "x"}
    too_many = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": [note] * 13})
    assert too_many.status_code == 400 and "12 piezas" in too_many.get_json()["message"]
    unknown = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "pieces": [{"kind": "table", "title": "X", "groupColumns": ["Ciudad"],
                                            "valueColumn": "Saldo", "agg": "sum"}]},
    )
    assert unknown.status_code == 400 and "«Ciudad» no está en el archivo" in unknown.get_json()["message"]
    bad_kind = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": [{"kind": "video"}]})
    assert bad_kind.status_code == 400
    empty = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": []})
    assert empty.status_code == 400


def test_export_board_with_no_rows_or_lost_session(client):
    _upload_cartera(client, 10)
    pieces = [_board_pieces()[0]]
    none_left = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "pieces": pieces, "filters": [{"column": "Saldo", "min": 10 ** 9}]},
    )
    assert none_left.status_code == 400 and "ninguna fila" in none_left.get_json()["message"]
    client.post("/api/notebook/restart", json={})
    lost = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces})
    assert lost.status_code == 409 and "vuelve a subir el archivo" in lost.get_json()["message"]


def test_export_board_failing_piece_leaves_nothing_in_the_session(client, monkeypatch):
    from app.notebook import routes
    from app.notebook.table_builder import PIVOT_SCRATCH

    _upload_cartera(client, 20)
    original = routes._summary_export_lines
    monkeypatch.setattr(routes, "_summary_export_lines", lambda *a, **k: original(*a, **k) + ["raise ValueError('falla')"])
    pieces = _board_pieces()[:4]  # kpi (pivot), cross table, note, summary (fails)
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces})
    assert response.status_code == 422
    left = _names_left(client, PIVOT_SCRATCH + routes._SUMMARY_SCRATCH + ("_xl_total", "_xl_datos", "_xl_p0", "_xl_p1", "_xl_p3"))
    assert left == "[]"


def test_export_board_timeout_is_plain_spanish(client, monkeypatch):
    _upload_cartera(client, 10)
    manager = client.application.config["WORKER_MANAGER"]
    restarted = {"stdout": "", "error": {"type": "TimeoutError", "message": "Execution exceeded 30s", "traceback": ""},
                 "session_restarted": True}
    monkeypatch.setattr(manager, "run_and_collect", lambda *a, **k: (restarted, {}))
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": [_board_pieces()[0]]})
    assert response.status_code == 409 and "vuelve a subir el archivo" in response.get_json()["message"]
    slow = {**restarted, "session_restarted": False}
    monkeypatch.setattr(manager, "run_and_collect", lambda *a, **k: (slow, {}))
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": [_board_pieces()[0]]})
    assert response.status_code == 504 and "tardó demasiado" in response.get_json()["message"]


def test_export_board_rejects_an_unknown_chart_and_allows_notes_with_no_rows(client):
    _upload_cartera(client, 10)
    bad = {**_board_pieces()[1], "chart": "torta3d"}
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": [bad]})
    assert response.status_code == 400 and "gráfica de la pieza 1" in response.get_json()["message"]
    notes = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "pieces": [{"kind": "note", "title": "Nota", "text": "x"}],
              "filters": [{"column": "Saldo", "min": 10 ** 9}]},
    )
    assert notes.status_code == 200


def test_export_board_without_percent_and_rows_by_month_per_piece(client):
    from openpyxl import load_workbook

    _upload_styled(client)
    pieces = [
        {"kind": "table", "title": "Sin porcentajes", "groupColumns": ["Cliente"], "valueColumn": "Total",
         "agg": "sum", "showPercent": False, "topN": 20, "chart": "pareto", "dateColumns": ["Fecha"]},
        {"kind": "chart", "title": "Por mes", "groupColumns": ["Fecha"], "valueColumn": "Total", "agg": "sum",
         "showPercent": True, "topN": 20, "chart": "tendencia", "dateColumns": ["Fecha"]},
    ]
    # The request-level dates say nothing: each piece's own dates rule.
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces, "dateColumns": []})
    assert response.status_code == 200
    ws = load_workbook(io.BytesIO(response.data))["Tablero"]
    rows = [[c.value for c in r] for r in ws.iter_rows()]
    first = [r[0] for r in rows]
    header = rows[first.index("Sin porcentajes") + 1]
    assert [h for h in header if h] == ["Cliente", "Total"]
    month_header = rows[first.index("Por mes") + 1]
    assert month_header[0] == "Fecha" and "Total general" in month_header
    assert str(rows[first.index("Por mes") + 2][0]).startswith("2026-0")
    assert type(ws._charts[0]).__name__ == "LineChart"


# --- Ronda 2 (2026-12): varios valores, resumen filtrado, rangos de cartera --


def _aging_xlsx():
    buf = io.BytesIO()
    pd.DataFrame(
        {
            "Nombre vendedor": ["Ana", "Ana", "Luis", "Marta", "Marta"],
            "Zona": ["Norte", "Sur", "Norte", "Sur", "Sur"],
            "Dias": [10, 40, 95, 5, 70],
            "Corriente": [100.0, 0.0, 0.0, 50.0, 0.0],
            "1 - 30": [0.0, 0.0, 0.0, 0.0, 0.0],
            "31 - 60": [0.0, 30.0, 0.0, 0.0, 0.0],
            "Más de 90": [0.0, 0.0, 70.0, 0.0, 20.0],
            "Saldo": [100.0, 30.0, 70.0, 50.0, -40.0],
        }
    ).to_excel(buf, index=False)
    buf.seek(0)
    return buf


_AGING = ["Corriente", "1 - 30", "31 - 60", "Más de 90"]


def _upload_aging(client):
    body = client.post(
        "/api/notebook/upload-excel",
        data={"file": (_aging_xlsx(), "cartera.xlsx")},
        content_type="multipart/form-data",
    ).get_json()
    assert body["data"]["bound"] is True
    return body


def test_upload_marks_aging_buckets_as_money_when_the_file_has_money(client):
    body = _upload_aging(client)
    money = {c["name"]: c.get("money") for c in body["data"]["profile"]["columns"]}
    assert money["Saldo"] is True
    assert all(money[name] is True for name in _AGING)
    assert money["Dias"] is False


def test_pivot_table_several_values_side_by_side(client):
    _upload_aging(client)
    data = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "values": _AGING, "agg": "sum", "moneyColumns": _AGING},
    ).get_json()["data"]
    assert data["error"] is None
    assert data["values"] == _AGING
    records = data["result_records"]
    # The JSON keys come sorted (Flask): the column order is the values' own.
    assert set(records[0]) == {"Nombre vendedor", *_AGING, "Total general"}
    assert records[-1]["Nombre vendedor"] == "Total general"
    assert records[-1]["Total general"] == "$ 270"
    assert "% del total" not in records[0]


def test_summary_table_accepts_several_values(client):
    _upload_aging(client)
    data = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "values": _AGING, "moneyColumns": _AGING},
    ).get_json()["data"]
    assert data["values"] == _AGING
    assert data["result_records"][-1]["Total general"] == "$ 270"


def test_several_values_are_validated(client):
    _upload_aging(client)
    for bad in (
        {"values": _AGING, "columnsBy": "Zona"},
        {"values": _AGING + ["Saldo", "Dias", "Corriente"]},
        {"values": ["Saldo", "Saldo"]},
        {"values": ["Saldo", "Zona"]},  # not a number
        {"values": "Saldo"},
    ):
        payload = {"variable": "df", "rows": ["Nombre vendedor"], "agg": "sum", **bad}
        assert client.post("/api/notebook/pivot-table", json=payload).status_code == 400, bad


def test_export_and_board_with_several_values(client):
    _upload_aging(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Nombre vendedor"], "values": _AGING, "agg": "sum",
              "moneyColumns": _AGING + ["Saldo"]},
    )
    assert response.status_code == 200
    from openpyxl import load_workbook

    ws = load_workbook(io.BytesIO(response.data))["Resumen"]
    assert [c.value for c in ws[1]] == ["Nombre vendedor"] + _AGING + ["Total general"]
    response = client.post(
        "/api/notebook/export-excel",
        json={
            "variable": "df",
            "moneyColumns": _AGING + ["Saldo"],
            "pieces": [{"kind": "chart", "title": "Edades", "groupColumns": ["Nombre vendedor"], "values": _AGING,
                        "valueColumn": "Corriente", "agg": "sum", "chart": "agrupadas"}],
        },
    )
    assert response.status_code == 200
    ws = load_workbook(io.BytesIO(response.data))["Tablero"]
    header = next(r for r in ws.iter_rows(values_only=True) if r and r[0] == "Nombre vendedor")
    assert list(header[:6]) == ["Nombre vendedor"] + _AGING + ["Total general"]
    # Same numbers as the screen, every value column (and the row total) in pesos.
    rows = list(ws.iter_rows())
    at = next(i for i, r in enumerate(rows) if r[0].value == "Nombre vendedor")
    ana = next(r for r in rows[at + 1:] if r[0].value == "Ana")
    assert [c.value for c in ana[1:6]] == [100, 0, 30, 0, 130]
    assert all("$" in c.number_format for c in ana[1:6])


def test_auto_analysis_summary_counts_filtered_rows_and_net_totals(client):
    _upload_aging(client)
    classifications = [
        {"name": "Nombre vendedor", "role": "dimension"},
        {"name": "Zona", "role": "dimension"},
        {"name": "Saldo", "role": "metrica"},
        {"name": "Dias", "role": "metrica", "agg": "mean"},
    ]
    resumen = client.post("/api/notebook/auto-analysis", json={"classifications": classifications}).get_json()[
        "data"
    ]["resumen"]
    assert resumen["filas"] == 5 and resumen["filasArchivo"] == 5
    assert resumen["totales"] == {"Saldo": 210.0}  # net: includes the -40
    filtered = client.post(
        "/api/notebook/auto-analysis",
        json={"classifications": classifications, "filters": [{"column": "Zona", "values": ["Sur"]}]},
    ).get_json()["data"]["resumen"]
    assert filtered["filas"] == 3 and filtered["filasArchivo"] == 5
    assert filtered["totales"] == {"Saldo": 40.0}


def test_auto_analysis_summary_when_the_filtered_count_fails(client, monkeypatch):
    import app.notebook.routes as routes

    _upload_aging(client)
    monkeypatch.setattr(routes, "filtered_totals", lambda *a, **k: (None, {}))
    classifications = [
        {"name": "Nombre vendedor", "role": "dimension"},
        {"name": "Saldo", "role": "metrica"},
    ]
    plain = client.post("/api/notebook/auto-analysis", json={"classifications": classifications}).get_json()[
        "data"
    ]["resumen"]
    assert plain["totales"] is None
    assert plain["filas"] == 5  # no filters: the file's rows
    filtered = client.post(
        "/api/notebook/auto-analysis",
        json={"classifications": classifications, "filters": [{"column": "Zona", "values": ["Sur"]}]},
    ).get_json()["data"]["resumen"]
    assert filtered["totales"] is None
    assert filtered["filas"] is None  # never the file's rows under "con los filtros"


# --- Ver las filas detrás de una cifra (13.1) --------------------------------


def test_detail_rows_returns_count_sum_and_rows_of_a_group(client):
    _upload_styled(client)
    pivot = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Cliente"], "valueColumn": "Total", "agg": "sum",
              "filters": [{"column": "Kilos", "min": 2}], "moneyColumns": ["Total"]},
    ).get_json()["data"]
    assert pivot["error"] is None
    body = client.post(
        "/api/notebook/detail-rows",
        json={"variable": "df", "valueColumn": "Total",
              "filters": [{"column": "Kilos", "min": 2}, {"column": "Cliente", "group": "C0"}]},
    ).get_json()
    data = body["data"]
    assert data["error"] is None
    assert (data["rows"], data["total"]) == (2, 12)  # C0 rows with Kilos >= 2: Kilos 5 and 9
    assert data["sum"] == 5000.5 + 9000.5
    assert data["shown"] == 2 and {r["Cliente"] for r in data["records"]} == {"C0"}
    assert data["maxRows"] == 100
    assert "result_html" not in data


def test_detail_rows_rest_and_month_groups(client):
    _upload_styled(client)
    rest = client.post(
        "/api/notebook/detail-rows",
        json={"variable": "df", "filters": [{"column": "Cliente", "group": "Otros (2)", "rest": ["C0", "C1"]}]},
    ).get_json()["data"]
    assert rest["rows"] == 6 and rest["sum"] is None  # no value column: no sum
    month = client.post(
        "/api/notebook/detail-rows",
        json={"variable": "df", "valueColumn": "Kilos",
              "filters": [{"column": "Fecha", "group": "2026-02", "month": True}]},
    ).get_json()["data"]
    assert month["rows"] == 4 and month["sum"] == 2 + 5 + 8 + 11


def test_detail_rows_rejects_bad_filters_and_value_column(client):
    _upload_styled(client)
    bad = client.post(
        "/api/notebook/detail-rows", json={"variable": "df", "filters": [{"column": "Cliente", "group": 1}]}
    )
    assert bad.status_code == 400
    bad_value = client.post("/api/notebook/detail-rows", json={"variable": "df", "valueColumn": 3})
    assert bad_value.status_code == 400
    no_variable = client.post("/api/notebook/detail-rows", json={"filters": []})
    assert no_variable.status_code == 400
    # A column that is not in the file: 200 with the error inside, the dialog shows it.
    missing = client.post(
        "/api/notebook/detail-rows", json={"variable": "df", "filters": [{"column": "NoExiste", "group": "x"}]}
    ).get_json()["data"]
    assert missing["error"] is not None and missing["rows"] is None
    # A value column that is not there: the rows, without a sum.
    no_sum = client.post(
        "/api/notebook/detail-rows",
        json={"variable": "df", "valueColumn": "NoExiste", "filters": [{"column": "Cliente", "group": "C0"}]},
    ).get_json()["data"]
    assert no_sum["error"] is None and no_sum["rows"] > 0 and no_sum["sum"] is None


def test_export_excel_with_group_filter_lists_the_group(client):
    from openpyxl import load_workbook

    _upload_styled(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={
            "variable": "df",
            "filters": [
                {"column": "Kilos", "min": 2},
                {"column": "Cliente", "group": "C0"},
                {"column": "Fecha", "group": "2026-02", "month": True},
            ],
            "moneyColumns": ["Total"],
        },
    )
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    assert wb.sheetnames == ["Datos", "Filtros"]
    assert wb["Datos"].max_row == 1 + 1  # C0 in February with Kilos >= 2: one row (Kilos 5)
    filtros = [row[0].value for row in wb["Filtros"].iter_rows()]
    assert "Cliente = C0" in filtros and "Fecha: 2026-02" in filtros


# --- Cuadre al peso (historia 13-2) -------------------------------------------


def _cierra(cuadre, filas, total):
    assert cuadre["filas"] == filas and cuadre["total"] == total
    assert sum(p["filas"] for p in cuadre["partes"]) == filas
    if total is not None:
        assert sum(p["valor"] for p in cuadre["partes"]) == total


def test_summary_and_pivot_routes_return_the_cuadre(client):
    _upload_aging(client)
    summary = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "valueColumn": "Saldo", "topN": 1},
    ).get_json()["data"]
    _cierra(summary["cuadre"], 5, 210)
    assert [p["tipo"] for p in summary["cuadre"]["partes"]] == ["mostrados", "otros"]
    assert "CUADRE=" not in (summary.get("stdout") or "")
    pivot = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "columnsBy": "Zona", "valueColumn": "Saldo",
              "filters": [{"column": "Zona", "values": ["Sur"]}]},
    ).get_json()["data"]
    assert pivot["cuadre"]["filtrado"] is True
    _cierra(pivot["cuadre"], 3, 40)


def test_no_cuadre_in_detail_or_several_values(client):
    _upload_aging(client)
    detail = client.post(
        "/api/notebook/summary-table",
        json={"variable": "df", "columns": ["Nombre vendedor"], "valueColumn": "Saldo", "detail": True},
    ).get_json()["data"]
    assert "cuadre" not in detail
    several = client.post(
        "/api/notebook/pivot-table",
        json={"variable": "df", "rows": ["Nombre vendedor"], "values": _AGING, "agg": "sum"},
    ).get_json()["data"]
    assert "cuadre" not in several


def test_auto_analysis_cards_and_summary_carry_the_cuadre(client):
    _upload_aging(client)
    classifications = [
        {"name": "Nombre vendedor", "role": "dimension"},
        {"name": "Zona", "role": "dimension"},
        {"name": "Saldo", "role": "metrica"},
    ]
    data = client.post(
        "/api/notebook/auto-analysis",
        json={"classifications": classifications, "filters": [{"column": "Zona", "values": ["Sur"]}]},
    ).get_json()["data"]
    for block in data["bloques"]:
        if block["tipo"] == "pareto":
            _cierra(block["cuadre"], 3, 40)
    cuadre = data["resumen"]["cuadre"]
    assert (cuadre["filasArchivo"], cuadre["filas"], cuadre["filasQuitadas"], cuadre["conFiltros"]) == (5, 3, 2, True)
    assert cuadre["metricas"] == [
        {"metrica": "Saldo", "dinero": True, "decimales": 0, "archivo": 210, "filtrado": 40, "quitado": 170}
    ]


def test_export_excel_summary_and_board_have_the_cuadre_block(client):
    from openpyxl import load_workbook

    _upload_aging(client)
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "groupColumns": ["Nombre vendedor"], "valueColumn": "Saldo", "agg": "sum"},
    )
    assert response.status_code == 200
    rows = [r for r in load_workbook(io.BytesIO(response.data))["Resumen"].iter_rows(values_only=True)]
    at = next(i for i, r in enumerate(rows) if r and r[0] == "Cuadre")
    assert rows[at + 2][:3] == ("Total del archivo", 5, 210)
    response = client.post(
        "/api/notebook/export-excel",
        json={
            "variable": "df",
            "pieces": [
                {"kind": "table", "title": "Tabla", "groupColumns": ["Nombre vendedor"], "columnsBy": "Zona",
                 "valueColumn": "Saldo", "agg": "sum"},
                {"kind": "chart", "title": "Gráfica", "groupColumns": ["Nombre vendedor"], "valueColumn": "Saldo",
                 "agg": "sum", "chart": "pareto"},
                {"kind": "kpi", "title": "Cifra", "groupColumns": ["Nombre vendedor"], "valueColumn": "Saldo",
                 "agg": "sum"},
                # Several values side by side: no cuadre either.
                {"kind": "table", "title": "Varios", "groupColumns": ["Nombre vendedor"], "values": _AGING,
                 "agg": "sum"},
            ],
        },
    )
    assert response.status_code == 200
    values = [r[0] for r in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows(values_only=True) if r]
    assert "Varios" in values
    assert values.count("Cuadre") == 2


def test_pop_cuadre_strips_the_line_even_with_an_error_and_rounds_half_up():
    from app.notebook.routes import _pop_cuadre, _round_once

    ok = {'stdout': 'a' + chr(10) + 'CUADRE={"total": 3}', 'error': None}
    assert _pop_cuadre(ok) == {'total': 3} and ok['stdout'] == 'a'
    failed = {'stdout': 'CUADRE={"total": 3}' + chr(10) + 'b', 'error': 'KeyError'}
    assert _pop_cuadre(failed) is None and failed['stdout'] == 'b'
    broken = {'stdout': 'CUADRE={roto', 'error': None}
    assert _pop_cuadre(broken) is None and broken['stdout'] == ''
    assert _round_once(2.5, 0) == 3 and _round_once(0.125, 2) == 0.13
    assert _round_once(float('nan'), 0) is None


# --- "Resaltar" de las tablas (historia 13-3) ---------------------------------


def _cf(ws):
    return {str(r.sqref): [rule.type for rule in r.rules] for r in ws.conditional_formatting}


def _export(client, **payload):
    return client.post("/api/notebook/export-excel", json={"variable": "df", "moneyColumns": ["Saldo"], **payload})


def test_export_excel_format_bars_on_summary_and_scale_on_cross_table(client):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    _upload_cartera(client)
    summary = _export(client, groupColumns=["Nombre vendedor"], valueColumn="Saldo", agg="sum", topN=5,
                      format={"kind": "bars"})
    assert summary.status_code == 200
    resumen = load_workbook(io.BytesIO(summary.data))["Resumen"]
    # Top 5 on rows 2-6; "Otros (20)" (row 7), the totals and % columns stay out.
    assert resumen.cell(row=7, column=1).value == "Otros (20)"
    assert _cf(resumen) == {"B2:B6": ["dataBar"]}
    cross = _export(client, groupColumns=["Nombre vendedor"], columnsBy="Zona", valueColumn="Saldo", agg="sum",
                    topN=5, format={"kind": "scale"})
    ws = load_workbook(io.BytesIO(cross.data))["Tabla cruzada"]
    header = [c.value for c in ws[1]]
    rules = _cf(ws)
    assert len(rules) == 1  # one range for the whole body
    (sqref,) = rules
    letters = {part.split(":")[0].rstrip("0123456789") for part in sqref.split()}
    excluded = {
        get_column_letter(i + 1)
        for i, h in enumerate(header)
        if h in ("Total general", "% del total", "% acumulado") or str(h).startswith("Otros (")
    }
    assert letters and not (letters & excluded) and "A" not in letters
    assert _cf_rows(sqref) and not (_cf_rows(sqref) & _folded_rows(ws))  # never the Otros / totals rows


def _cf_rows(sqref):
    """Every row number a sqref ("B2:D6 F2") covers."""
    import re as _re

    rows = set()
    for part in sqref.split():
        numbers = [int(n) for n in _re.findall(r"\d+", part)]
        rows.update(range(numbers[0], numbers[-1] + 1))
    return rows


def _folded_rows(ws):
    """Rows of the "Otros (k)" / "Antes de ..." / totals labels in column A."""
    return {
        cell.row for (cell,) in ws.iter_rows(min_col=1, max_col=1)
        if str(cell.value or "").startswith(("Otros (", "Antes de ", "Total general"))
    }


def _cf_columns(sqref):
    return {part.split(":")[0].rstrip("0123456789") for part in sqref.split()}


def test_export_excel_traffic_light_on_a_cross_table_writes_its_legend_under_the_table_too(client):
    from openpyxl import load_workbook

    _upload_cartera(client)
    response = _export(client, groupColumns=["Nombre vendedor"], columnsBy="Zona", valueColumn="Saldo", agg="sum",
                       topN=5, format={"kind": "traffic", "low": 2_000, "high": 50_000, "highIsRed": True})
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    ws = wb["Tabla cruzada"]
    rules = list(ws.conditional_formatting)
    assert len(rules) == 1  # one range for the whole body
    assert [r.operator for r in rules[0].rules] == ["greaterThanOrEqual", "lessThan", "between"]
    assert not (_cf_rows(str(rules[0].sqref)) & _folded_rows(ws))
    legend = "Rojo desde $ 50.000 · verde por debajo de $ 2.000 · amarillo entre ambos"
    assert f"Semáforo de la tabla: {legend}." in [row[0].value for row in wb["Filtros"].iter_rows()]
    # Under the totals row of the same sheet: whoever opens only this sheet reads the limits.
    column_a = [row[0].value for row in ws.iter_rows()]
    total_at = column_a.index("Total general")
    assert column_a[total_at + 1] == f"Semáforo: {legend}"


def test_export_excel_traffic_light_with_several_values_reads_pesos_only_when_all_are(client):
    from openpyxl import load_workbook

    buf = io.BytesIO()
    pd.DataFrame({
        "Grupo": ["A", "B", "C", "A"], "Saldo": [10.0, 20.0, 30.0, 5.0], "Cantidad": [1, 2, 3, 4],
    }).to_excel(buf, index=False)
    buf.seek(0)
    client.post("/api/notebook/upload-excel", data={"file": (buf, "v.xlsx")}, content_type="multipart/form-data")
    response = _export(client, groupColumns=["Grupo"], values=["Saldo", "Cantidad"], agg="sum",
                       format={"kind": "traffic", "low": 2, "high": 20})
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    legend = "Rojo desde 20 · verde por debajo de 2 · amarillo entre ambos"
    assert f"Semáforo de la tabla: {legend}." in [row[0].value for row in wb["Filtros"].iter_rows()]
    sheet = next(ws for ws in wb.worksheets if list(ws.conditional_formatting))
    assert f"Semáforo: {legend}" in [row[0].value for row in sheet.iter_rows()]
    assert len(list(sheet.conditional_formatting)) == 2  # one rule per value column


def test_export_excel_traffic_light_swaps_limits_and_writes_its_legend(client):
    from openpyxl import load_workbook

    _upload_cartera(client)
    response = _export(client, groupColumns=["Nombre vendedor"], valueColumn="Saldo", agg="sum", topN=5,
                       format={"kind": "traffic", "low": 10_000_000, "high": 1_000_000, "highIsRed": True})
    assert response.status_code == 200
    wb = load_workbook(io.BytesIO(response.data))
    rules = next(iter(wb["Resumen"].conditional_formatting)).rules
    assert [(r.operator, r.formula) for r in rules] == [
        ("greaterThanOrEqual", ["10000000.0"]), ("lessThan", ["1000000.0"]), ("between", ["1000000.0", "10000000.0"])
    ]
    filtros = [row[0].value for row in wb["Filtros"].iter_rows()]
    assert (
        "Semáforo de la tabla: Rojo desde $ 10.000.000 · verde por debajo de $ 1.000.000 · amarillo entre ambos."
        in filtros
    )


def test_export_excel_invalid_format_is_a_400_in_plain_words(client):
    _upload_cartera(client, 10)
    base = {"groupColumns": ["Nombre vendedor"], "valueColumn": "Saldo", "agg": "sum"}
    for bad in (
        {"kind": "glitter"},
        "bars",
        {"kind": "traffic", "low": "1", "high": 2},
        {"kind": "traffic", "low": 1},
        {"kind": "traffic", "low": 1, "high": 2, "highIsRed": "sí"},
        {"kind": "traffic", "low": True, "high": 2},
        {"kind": "traffic", "low": 10 ** 400, "high": 2},  # too big for a float: 400, never a 500
    ):
        response = _export(client, **base, format=bad)
        assert response.status_code == 400, bad
        assert response.get_json()["message"] == "El formato de la tabla no es válido."
    for raw in ("NaN", "Infinity"):
        body = (
            '{"variable": "df", "groupColumns": ["Nombre vendedor"], "valueColumn": "Saldo", '
            '"format": {"kind": "traffic", "low": ' + raw + ', "high": 2}}'
        )
        response = client.post("/api/notebook/export-excel", data=body, content_type="application/json")
        assert response.status_code == 400, raw
    # Bars and the scale have no limits: stray ones are ignored, like the screen does.
    assert _export(client, **base, format={"kind": "bars", "low": "x"}).status_code == 200


def test_export_board_table_piece_keeps_its_format_and_bad_ones_name_the_piece(client):
    from openpyxl import load_workbook

    _upload_cartera(client)
    table = {"kind": "table", "title": "Tabla", "groupColumns": ["Nombre vendedor"], "columnsBy": None,
             "valueColumn": "Saldo", "agg": "sum", "showPercent": True, "topN": 5, "chart": "pareto",
             "format": {"kind": "traffic", "low": 50_000, "high": 100_000, "highIsRed": False}}
    chart = {**table, "kind": "chart", "title": "Gráfica", "format": {"kind": "bars"}}
    response = _export(client, pieces=[table, chart])
    assert response.status_code == 200
    ws = load_workbook(io.BytesIO(response.data))["Tablero"]
    assert len(list(ws.conditional_formatting)) == 1  # the chart piece never gets one
    assert "Verde desde $ 100.000 · rojo por debajo de $ 50.000 · amarillo entre ambos" in [
        row[0].value for row in ws.iter_rows()
    ]
    bad = _export(client, pieces=[{"kind": "note", "title": "n", "text": ""}, {**table, "format": {"kind": "x"}}])
    assert bad.status_code == 400
    assert bad.get_json()["message"] == "El formato de la tabla de la pieza 2 no es válido."


def test_export_excel_format_with_quotes_and_spaces_in_the_column_names(client):
    from openpyxl import load_workbook

    label = "Ven'de dor " + '"X"'
    value = "Sal do 'neto'"
    buf = io.BytesIO()
    pd.DataFrame({label: ["A", "B", "C"], value: [5.0, -2.0, 9.0]}).to_excel(buf, index=False)
    buf.seek(0)
    client.post("/api/notebook/upload-excel", data={"file": (buf, "q.xlsx")}, content_type="multipart/form-data")
    response = client.post("/api/notebook/export-excel", json={
        "variable": "df", "groupColumns": [label], "valueColumn": value, "agg": "sum",
        "format": {"kind": "scale"},
    })
    assert response.status_code == 200
    rules = _cf(load_workbook(io.BytesIO(response.data))["Resumen"])
    assert list(rules.values()) == [["colorScale"]]


@pytest.mark.parametrize("name, rows, columns_by, value", [
    ("cxc_rptvzd_ADMON.xls", "Nombre vendedor", "Zona", "Saldo"),
    ("est_proveedorvdart_admon.xls", "Vendedor Descripcion", "Proveedor Descripcion", "Venta Neta"),
])
def test_export_excel_format_with_the_real_reports(client, name, rows, columns_by, value):
    """Two different real reports (optional: SICO_TEST_FILES=<folder>)."""
    import os

    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    folder = os.environ.get("SICO_TEST_FILES", "")
    path = os.path.join(folder, name)
    if not folder or not os.path.exists(path):
        pytest.skip("Archivos reales de prueba no disponibles (SICO_TEST_FILES).")
    with open(path, "rb") as fh:
        data = client.post("/api/notebook/upload-excel", data={"file": (fh, name)},
                           content_type="multipart/form-data").get_json()["data"]
    if data.get("needsSheetSelection"):
        first = data["sheets"][0]["name"]
        data = client.post("/api/notebook/select-sheets", json={"sheets": [first]}).get_json()["data"]
    if not data.get("bound"):
        client.post("/api/notebook/confirm-excel-cleanup", json={"excludeColumns": []})
    for fmt, sheet, extra in (
        ({"kind": "bars"}, "Resumen", {}),
        ({"kind": "scale"}, "Tabla cruzada", {"columnsBy": columns_by}),
        ({"kind": "traffic", "low": 1_000_000, "high": 10_000_000}, "Resumen", {}),
    ):
        response = client.post("/api/notebook/export-excel", json={
            "variable": "df", "groupColumns": [rows], "valueColumn": value, "agg": "sum", "topN": 5,
            "format": fmt, **extra,
        })
        assert response.status_code == 200, (name, fmt)
        ws = load_workbook(io.BytesIO(response.data))[sheet]
        ranges = list(ws.conditional_formatting)
        assert ranges, (name, fmt)
        header = [c.value for c in ws[1]]
        excluded = {
            get_column_letter(i + 1) for i, h in enumerate(header)
            if h in ("% del total", "% acumulado", "80/20") or str(h).startswith("Otros (")
            or (h == "Total general" and sheet == "Tabla cruzada")
        }
        for r in ranges:
            letters, covered = _cf_columns(str(r.sqref)), _cf_rows(str(r.sqref))
            assert "A" not in letters and not (letters & excluded), (name, fmt, r.sqref)
            assert not (covered & _folded_rows(ws)), (name, fmt, r.sqref)


# --- Comparar cortes (13.4) ---------------------------------------------------


def _xlsx_of(df):
    buf = io.BytesIO()
    df.to_excel(buf, index=False)
    buf.seek(0)
    return buf


def _compare_main():
    return pd.DataFrame({
        "Zona": ["A", "B", "C", "D", "A"],
        "Razón": ["x", "y", "x", "y", "y"],
        "Saldo": [100.0, 40.0, -100.0, 70.0, 5.0],
        "Fecha": pd.to_datetime(["2026-10-03", "2026-10-20", "2026-11-02", "2026-11-25", "2026-10-09"]),
    })


def _compare_second():
    # Other capitals, accents and spaces in the headers; "N/D" in the value.
    return pd.DataFrame({
        "zona": ["A", "N", "C", "D", "A"],
        "Razon": ["x", "y", "x", "y", "y"],
        " SALDO ": [150.0, 80.0, -50.0, "N/D", 6.0],
        "Extra": [1, 2, 3, 4, 5],
    })


_CMP = {"mode": "file", "dimension": "Zona", "valueColumn": "Saldo", "agg": "sum", "labels": ["Oct", "Nov"]}


def _upload_compare(client, second=None, name="noviembre 2026.xlsx"):
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main()), "octubre.xlsx")},
                content_type="multipart/form-data")
    return client.post(
        "/api/notebook/comparison-file",
        data={"file": (_xlsx_of(_compare_second() if second is None else second), name)},
        content_type="multipart/form-data",
    )


def test_comparison_file_matches_columns_and_keeps_the_main_file(client):
    response = _upload_compare(client)
    assert response.status_code == 200
    data = response.get_json()["data"]
    assert data["rows"] == 5 and data["label"] == "noviembre 2026"
    assert {p["primero"]: p["segundo"] for p in data["emparejadas"]} == {
        "Zona": "zona", "Razón": "Razon", "Saldo": "SALDO"}
    assert data["solo1"] == ["Fecha"] and data["solo2"] == ["Extra"]
    assert data["pocas"] is False and data["warning"] is None
    # The main file, its profile and its rows didn't change.
    pivot = client.post("/api/notebook/pivot-table", json={
        "variable": "df", "rows": ["Zona"], "valueColumn": "Saldo", "agg": "sum"}).get_json()["data"]
    assert pivot["error"] is None and pivot["result_records"][-1]["Total general"] == "$ 115"
    names = client.post("/api/notebook/execute", json={"code": "list(df_corte_2.columns)"}).get_json()["data"]
    assert names["result_text"] == "['Zona', 'Razón', 'Saldo', 'Extra']"


def test_comparison_file_errors_and_other_report_warning(client):
    no_main = client.post("/api/notebook/comparison-file", data={"file": (_xlsx_of(_compare_second()), "b.xlsx")},
                          content_type="multipart/form-data")
    assert no_main.status_code == 400
    other = _upload_compare(client, second=pd.DataFrame({"Zona": ["A"], "Otra": [1], "Mas": [2]}))
    data = other.get_json()["data"]
    assert data["pocas"] is True and data["warning"].startswith("Parece otro reporte")
    bad = client.post("/api/notebook/comparison-file", data={"file": (io.BytesIO(b"a,b"), "b.csv")},
                      content_type="multipart/form-data")
    assert bad.status_code == 400
    missing = client.post("/api/notebook/comparison-file", data={}, content_type="multipart/form-data")
    assert missing.status_code == 400


def test_comparison_file_takes_the_sheet_with_more_matched_columns(client):
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main()), "octubre.xlsx")},
                content_type="multipart/form-data")
    buf = io.BytesIO()
    with pd.ExcelWriter(buf) as writer:
        pd.DataFrame({"Otra": ["a", "b"], "Cosa": [1, 2]}).to_excel(writer, sheet_name="Notas", index=False)
        _compare_second().to_excel(writer, sheet_name="Datos", index=False)
    buf.seek(0)
    data = client.post("/api/notebook/comparison-file", data={"file": (buf, "libro.xlsx")},
                       content_type="multipart/form-data").get_json()
    assert data["data"]["sheet"] == "Datos" and "«Datos»" in data["message"]


def test_compare_cuts_filters_both_cuts_and_totals_match_the_builder(client):
    _upload_compare(client)
    filters = [{"column": "Razón", "values": ["y"]}]
    body = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": _CMP, "filters": filters})
    assert body.status_code == 200
    data = body.get_json()["data"]
    assert data["error"] is None
    total = data["result_records"][-1]
    assert total["Zona"] == "Total general"
    main_total = client.post("/api/notebook/pivot-table", json={
        "variable": "df", "rows": ["Zona"], "valueColumn": "Saldo", "agg": "sum", "filters": filters,
    }).get_json()["data"]["result_records"][-1]["Total general"]
    assert total["Oct"] == main_total == "$ 115"
    assert total["Nov"] == "$ 86"  # N (80) + A (6); D's "N/D" counts as empty
    assert data["resumen"]["diferencia"] == data["resumen"]["total2"] - data["resumen"]["total1"]
    assert data["labels"] == ["Oct", "Nov"] and data["totalLabel"] == "Total general"
    assert any("no es número" in n for n in data["notices"])
    assert "COMPARACION=" not in (data["stdout"] or "")
    # Nothing of the comparison stays in the session (only the second file).
    left = client.post("/api/notebook/execute", json={
        "code": "sorted(k for k in globals() if k.startswith('_') and k not in ('__builtins__', '__import__'))"
    }).get_json()["data"]
    assert left["result_text"] == "[]"


def test_compare_cuts_dates_mode_and_its_errors(client):
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main()), "octubre.xlsx")},
                content_type="multipart/form-data")
    periods = [{"from": "2026-10-01", "to": "2026-10-31"}, {"from": "2026-11-01", "to": "2026-11-30"}]
    dates = {**_CMP, "mode": "dates", "dateColumn": "Fecha", "periods": periods, "labels": []}
    data = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": dates}).get_json()["data"]
    assert data["labels"] == ["2026-10", "2026-11"]
    rows = {r["Zona"]: r for r in data["result_records"]}
    assert rows["A"]["2026-10"] == "$ 105" and rows["A"]["Estado"] == "Ya no está"
    crossing = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": {
        **dates, "periods": [{"from": "2026-10-01", "to": "2026-11-05"}, periods[1]]}})
    assert crossing.status_code == 400 and crossing.get_json()["message"].startswith("Los periodos se cruzan")
    no_column = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": {**dates, "dateColumn": "X"}})
    assert no_column.status_code == 400
    # File mode without a second file in the session: 409.
    lost = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": _CMP})
    assert lost.status_code == 409
    assert lost.get_json()["message"] == "Vuelve a subir el segundo archivo en Comparar cortes."


def test_compare_cuts_missing_column_or_filter_in_the_second_file(client):
    _upload_compare(client, second=_compare_second().drop(columns=[" SALDO "]))
    missing = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": _CMP})
    assert missing.status_code == 400
    assert missing.get_json()["message"] == "La columna «Saldo» no está en el segundo archivo."
    _upload_compare(client)
    blocked = client.post("/api/notebook/compare-cuts", json={
        "variable": "df", "compare": _CMP, "filters": [{"column": "Fecha", "from": "2026-10-01"}]})
    assert blocked.status_code == 400 and "«Fecha»" in blocked.get_json()["message"]
    bad = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": {**_CMP, "agg": "mean"}})
    assert bad.status_code == 400
    not_in_main = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": {**_CMP, "dimension": "Extra"}})
    assert not_in_main.status_code == 400


def test_export_comparison_sheets_and_formats(client):
    from openpyxl import load_workbook

    _upload_compare(client)
    response = client.post("/api/notebook/export-comparison", json={
        "variable": "df", "compare": _CMP, "filters": [{"column": "Razón", "values": ["x", "y"]}]})
    assert response.status_code == 200
    book = load_workbook(io.BytesIO(response.data))
    assert book.sheetnames == ["Comparación", "Columnas", "Filtros"]
    ws = book["Comparación"]
    header = [c.value for c in ws[1]]
    assert header == ["Zona", "Oct", "Nov", "Diferencia", "% variación", "Cambio", "Estado"]
    last = [c for c in ws[ws.max_row]]
    assert last[0].value == "Total general" and last[0].font.bold
    assert last[3].value == last[2].value - last[1].value
    assert last[1].number_format == '"$ "#,##0' and last[4].number_format == "0.0%"
    columns = [[c.value for c in row] for row in book["Columnas"].iter_rows(min_row=2)]
    assert ["Razón", "Razon", "Emparejadas (mismo nombre escrito distinto)"] in columns
    assert ["Fecha", None, "Solo en el primer archivo"] in columns
    assert ["Segundo archivo: noviembre 2026.xlsx", None, None] in columns
    client.post("/api/notebook/execute", json={"code": "del df_corte_2"})
    lost = client.post("/api/notebook/export-comparison", json={"variable": "df", "compare": _CMP})
    assert lost.status_code == 409


def test_board_compare_piece_recalculates_and_keeps_the_other_pieces(client):
    from openpyxl import load_workbook

    _upload_compare(client)
    filters = [{"column": "Razón", "values": ["y"]}]
    pieces = [
        {"kind": "table", "title": "Antes", "groupColumns": ["Zona"], "valueColumn": "Saldo", "agg": "sum"},
        {"kind": "compare", "title": "Cortes", "compare": _CMP},
        {"kind": "table", "title": "Después", "groupColumns": ["Zona"], "valueColumn": "Saldo", "agg": "sum"},
    ]
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces, "filters": filters})
    assert response.status_code == 200
    rows = [r for r in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows(values_only=True)]
    titles = [r[0] for r in rows]
    assert "Cortes" in titles
    start = titles.index("Cortes")
    assert rows[start + 1][:5] == ("Zona", "Oct", "Nov", "Diferencia", "% variación")
    total = next(r for r in rows[start:] if r[0] == "Total general")
    assert total[1:4] == (115, 86, -29)
    # Formats of the piece in "Tablero": pesos, % as a fraction, «—» without a base.
    sheet = load_workbook(io.BytesIO(response.data))["Tablero"]
    cells = {}
    for r in sheet.iter_rows(min_row=start + 3):
        if r[0].value in ("A", "N"):
            cells.setdefault(r[0].value, r)  # the comparison's rows come first
    assert cells["A"][1].number_format == '"$ "#,##0' and cells["A"][3].number_format == '"$ "#,##0'
    assert cells["A"][4].value == pytest.approx(0.2) and cells["A"][4].number_format == "0.0%"
    assert cells["N"][4].value == "—"
    # The piece after the comparison still sees the filtered rows (_filtrado intact).
    after = titles.index("Después")
    after_rows = [r[0] for r in rows[after + 2: after + 6] if r[0]]
    assert "C" not in after_rows and "A" in after_rows
    # Without the second file the piece says so; the rest of the board still downloads.
    client.post("/api/notebook/execute", json={"code": "del df_corte_2"})
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces})
    assert response.status_code == 200
    rows = [r[0] for r in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows(values_only=True)]
    assert "Vuelve a subir el segundo archivo en Comparar cortes." in rows
    bad = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": [
        {"kind": "compare", "title": "x", "compare": {**_CMP, "agg": "mean"}}]})
    assert bad.status_code == 400


def test_compare_cuts_without_the_main_file_says_so_in_plain_words(client):
    _upload_compare(client)
    client.post("/api/notebook/execute", json={"code": "del df"})
    response = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": _CMP})
    assert response.status_code == 409
    assert response.get_json()["message"] == "La sesión se reinició, vuelve a subir el archivo."


def test_a_new_main_file_forgets_the_second_file(client):
    _upload_compare(client)
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main()), "octubre.xlsx")},
                content_type="multipart/form-data")
    left = client.post("/api/notebook/execute", json={"code": "'df_corte_2' in globals()"}).get_json()["data"]
    assert left["result_text"] == "False"
    lost = client.post("/api/notebook/compare-cuts", json={"variable": "df", "compare": _CMP})
    assert lost.status_code == 409


def test_comparison_file_without_a_usable_sheet_returns_the_profiler_message(client):
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main()), "octubre.xlsx")},
                content_type="multipart/form-data")
    response = client.post("/api/notebook/comparison-file", data={"file": (_xlsx_of(pd.DataFrame()), "vacio.xlsx")},
                           content_type="multipart/form-data")
    assert response.status_code == 400
    assert response.get_json()["message"]


def test_board_compare_piece_without_rows_says_there_is_no_data(client):
    from openpyxl import load_workbook

    _upload_compare(client)
    # Two periods without data: only the "Total general" row would be left.
    periods = [{"from": "2020-01-01", "to": "2020-01-31"}, {"from": "2020-02-01", "to": "2020-02-29"}]
    dates = {**_CMP, "mode": "dates", "dateColumn": "Fecha", "periods": periods, "labels": []}
    pieces = [{"kind": "compare", "title": "Cortes", "compare": dates}]
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces})
    assert response.status_code == 200, response.get_json()
    rows = [r[0] for r in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows(values_only=True)]
    assert "Sin datos con estos filtros" in rows and "Total general" not in rows


# --- Columnas calculadas (13-6) ----------------------------------------------------


def _cc(name, op, a, b=None, **extra):
    d = {"name": name, "op": op, "a": a, "role": "metrica", "money": False, **extra}
    if b is not None:
        d["b"] = b
    return d


_CC_NETO = {**_cc("Neto", "subtract", "Total", "Kilos"), "money": True}


def _apply_cc(client, columns, variable="df", today="2026-12-02"):
    return client.post(
        "/api/notebook/computed-columns", json={"variable": variable, "columns": columns, "today": today}
    )


def test_computed_column_serves_filters_tables_detail_and_excel(client):
    from openpyxl import load_workbook

    _upload_styled(client)
    response = _apply_cc(client, [_CC_NETO, _cc("Días", "days", "Fecha")])
    assert response.status_code == 200, response.get_json()
    data = response.get_json()["data"]
    assert [c["name"] for c in data["columns"]] == ["Neto", "Días"]
    assert data["columns"][0] == {"name": "Neto", "type": "numerica", "money": True, "computed": True,
                                  "formula": "Total − Kilos"}
    assert data["second"] is None
    # Filtro de rango sobre la calculada (Neto = 999 * (i+1) + 0.5 en las 12 filas).
    filters = [{"column": "Neto", "min": 5000}]
    count = client.post("/api/notebook/filtered-count", json={"variable": "df", "filters": filters}).get_json()
    assert (count["data"]["rows"], count["data"]["total"]) == (7, 12)
    pivot = client.post("/api/notebook/pivot-table", json={
        "variable": "df", "rows": ["Cliente"], "valueColumn": "Neto", "agg": "sum", "filters": filters,
        "moneyColumns": ["Total", "Neto"]}).get_json()["data"]
    assert pivot["error"] is None
    c3 = next(r for r in pivot["result_records"] if r.get("Cliente") == "C3")
    detail = client.post("/api/notebook/detail-rows", json={
        "variable": "df", "valueColumn": "Neto",
        "filters": filters + [{"column": "Cliente", "group": "C3"}]}).get_json()["data"]
    assert detail["error"] is None and detail["sum"] == pytest.approx(7992.5 + 11988.5)
    assert c3["Total general"] == "$ 19.981"  # el total del diálogo coincide con la celda
    assert "Neto" in detail["records"][0]
    excel = client.post("/api/notebook/export-excel", json={
        "variable": "df", "filters": filters, "groupColumns": ["Cliente"], "valueColumn": "Neto", "agg": "sum",
        "moneyColumns": ["Total", "Neto"]})
    assert excel.status_code == 200, excel.get_json()
    wb = load_workbook(io.BytesIO(excel.data))
    assert "Neto" in [c.value for c in wb["Datos"][1]]
    lines = [row[0].value for row in wb["Filtros"].iter_rows()]
    assert "Columna calculada «Neto» = Total − Kilos" in lines
    assert "Columna calculada «Días» = Días desde Fecha hasta hoy (02/12/2026)" in lines
    board = client.post("/api/notebook/export-excel", json={
        "variable": "df", "filters": [], "moneyColumns": ["Total", "Neto"],
        "pieces": [{"kind": "table", "title": "Neto por cliente", "groupColumns": ["Cliente"], "columnsBy": None,
                    "valueColumn": "Neto", "agg": "sum", "showPercent": True, "topN": 20, "chart": None}]})
    assert board.status_code == 200, board.get_json()
    board_lines = [row[0].value for row in load_workbook(io.BytesIO(board.data))["Filtros"].iter_rows()]
    assert "Columna calculada «Neto» = Total − Kilos" in board_lines


def test_computed_columns_are_idempotent_and_replace_the_list(client):
    _upload_styled(client)
    for _ in range(2):
        assert _apply_cc(client, [_CC_NETO]).status_code == 200
    names = client.post("/api/notebook/execute", json={"code": "list(df.columns)"}).get_json()["data"]
    assert names["result_text"] == "['Cliente', 'Total', 'Kilos', 'Fecha', 'Neto']"
    assert _apply_cc(client, [{**_CC_NETO, "name": "Neto final"}]).status_code == 200
    names = client.post("/api/notebook/execute", json={"code": "list(df.columns)"}).get_json()["data"]
    assert names["result_text"] == "['Cliente', 'Total', 'Kilos', 'Fecha', 'Neto final']"
    # La vieja ya no está en el perfil: el constructor la rechaza.
    old = client.post("/api/notebook/pivot-table", json={"variable": "df", "rows": ["Cliente"], "valueColumn": "Neto",
                                                         "agg": "sum"})
    assert old.status_code == 400 and "«Neto»" in old.get_json()["message"]
    assert _apply_cc(client, []).status_code == 200
    names = client.post("/api/notebook/execute", json={"code": "list(df.columns)"}).get_json()["data"]
    assert names["result_text"] == "['Cliente', 'Total', 'Kilos', 'Fecha']"


def test_computed_columns_validation_in_plain_words(client):
    _upload_styled(client)
    for columns, start in [
        ([_cc("", "subtract", "Total", "Kilos")], "Escribe un nombre"),
        ([_cc("Total", "subtract", "Total", "Kilos")], "Ya hay una columna llamada «Total»"),
        ([_cc("total general", "subtract", "Total", "Kilos")], "«Total general» es un nombre"),
        ([_cc("x", "subtract", "Total", "x'); import os #")], "La columna «x'); import os #» no está"),
        ([_cc("x", "eval", "Total", "Kilos")], "La fórmula no es válida"),
    ]:
        response = _apply_cc(client, columns)
        assert response.status_code == 400 and response.get_json()["message"].startswith(start)
    bad_today = _apply_cc(client, [_CC_NETO], today="mañana")
    assert bad_today.status_code == 400
    # Un nombre con comillas y código es solo texto.
    weird = _apply_cc(client, [_cc("x'); import os #", "add", "Total", "Kilos")])
    assert weird.status_code == 200
    left = client.post("/api/notebook/execute", json={"code": "'os' in globals()"}).get_json()["data"]
    assert left["result_text"] == "False"
    # Sin archivo o con otra variable: 409.
    assert _apply_cc(client, [_CC_NETO], variable="otra").status_code == 409


def test_computed_columns_without_a_profile_is_409(client):
    assert _apply_cc(client, [_CC_NETO]).status_code == 409
    assert client.post("/api/notebook/computed-columns/preview",
                       json={"variable": "df", "columns": [_CC_NETO]}).status_code == 409


def test_computed_preview_has_no_effect_and_notes_empty_cells(client):
    _upload_styled(client)
    response = client.post("/api/notebook/computed-columns/preview", json={
        "variable": "df", "today": "2026-12-02",
        "columns": [{**_cc("", "divide", "Total", "Kilos")}]})
    assert response.status_code == 200, response.get_json()
    data = response.get_json()["data"]
    assert data["error"] is None and len(data["records"]) == 10
    assert data["records"][0] == {"a": "1000.5", "b": "1", "resultado": 1000.5}
    assert data["formula"] == "Total ÷ Kilos"
    names = client.post("/api/notebook/execute", json={"code": "list(df.columns)"}).get_json()["data"]
    assert names["result_text"] == "['Cliente', 'Total', 'Kilos', 'Fecha']"
    profile_names = client.post("/api/notebook/pivot-table", json={
        "variable": "df", "rows": ["Cliente"], "valueColumn": "Vista previa", "agg": "sum"})
    assert profile_names.status_code == 400
    bad = client.post("/api/notebook/computed-columns/preview", json={"variable": "df", "columns": [], "index": 0})
    assert bad.status_code == 400


def test_classification_and_auto_analysis_ignore_computed_columns(client):
    _upload_styled(client)
    _apply_cc(client, [_CC_NETO])
    roles = client.post("/api/notebook/classify-columns").get_json()["data"]
    assert "Neto" not in json_names(roles)
    auto = client.post("/api/notebook/auto-analysis", json={"classifications": [
        {"name": "Cliente", "role": "dimension"}, {"name": "Neto", "role": "metrica"}]})
    assert auto.status_code == 400


def json_names(classified):
    return [c["name"] for c in classified.get("classifications") or classified.get("columns") or []]


def test_computed_columns_reach_the_second_cut(client):
    _upload_compare(client)
    # El segundo archivo no trae «Fecha»: la columna no se crea allí.
    response = _apply_cc(client, [_cc("Días", "days", "Fecha")])
    assert response.status_code == 200
    second = response.get_json()["data"]["second"]
    assert second["created"] == [] and "«Días»" in second["notes"][0]
    # Un segundo archivo cargado después recibe las que puede.
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main().assign(Abono=1.0)), "o.xlsx")},
                content_type="multipart/form-data")
    assert _apply_cc(client, [_cc("Neto", "subtract", "Saldo", "Abono"), _cc("Días", "days", "Fecha")]).status_code == 200
    loaded = client.post(
        "/api/notebook/comparison-file",
        data={"file": (_xlsx_of(_compare_second().assign(Abono=2.0)), "nov.xlsx")},
        content_type="multipart/form-data",
    ).get_json()["data"]
    assert "Neto" in loaded["columns"] and "Días" not in loaded["columns"]
    assert any("«Días»" in n for n in loaded["computedNotes"])
    # Las calculadas no cuentan como columnas que le faltan al segundo archivo.
    assert "Neto" not in loaded["solo1"]
    value = client.post("/api/notebook/execute", json={"code": "float(df_corte_2['Neto'].iloc[0])"}).get_json()["data"]
    assert value["result_text"] == "148.0"


def test_computed_preview_while_editing_a_column_a_later_one_uses(client):
    _upload_styled(client)
    columns = [_CC_NETO, _cc("Doble", "add", "Neto", "Total")]
    assert _apply_cc(client, columns).status_code == 200
    # Se edita «Neto» (la usa «Doble»): la vista previa no depende de las de después.
    response = client.post("/api/notebook/computed-columns/preview", json={
        "variable": "df", "today": "2026-12-02", "index": 0,
        "columns": [{**_CC_NETO, "name": "Neto cambiado", "op": "add"}, columns[1]]})
    assert response.status_code == 200, response.get_json()
    data = response.get_json()["data"]
    assert data["error"] is None and data["records"][0]["resultado"] == pytest.approx(1001.5)


def test_computed_failure_is_in_plain_words(client, monkeypatch):
    _upload_styled(client)
    monkeypatch.setattr(computed_columns_module, "build_apply_code", lambda *a, **k: "raise KeyError('Otra')")
    response = _apply_cc(client, [_CC_NETO])
    assert response.status_code == 422
    message = response.get_json()["message"]
    assert "Otra" not in message and message.startswith("No se pudieron crear las columnas calculadas")
    monkeypatch.setattr(computed_columns_module, "build_preview_code", lambda *a, **k: "raise KeyError('Otra')")
    preview = client.post("/api/notebook/computed-columns/preview", json={"variable": "df", "columns": [_CC_NETO]})
    assert preview.status_code == 200
    assert "Otra" not in preview.get_json()["data"]["error"]["message"]
    # Un NameError que no es la tabla del archivo no se confunde con una sesión perdida.
    monkeypatch.setattr(computed_columns_module, "build_apply_code", lambda *a, **k: "otra_cosa + 1")
    assert _apply_cc(client, [_CC_NETO]).status_code == 422
    monkeypatch.setattr(computed_columns_module, "build_apply_code", lambda *a, **k: "del df\ndf")
    assert _apply_cc(client, [_CC_NETO]).status_code == 409


def test_comparison_file_tells_which_computed_columns_it_created(client):
    _upload_compare(client)
    client.post("/api/notebook/upload-excel", data={"file": (_xlsx_of(_compare_main().assign(Abono=1.0)), "o.xlsx")},
                content_type="multipart/form-data")
    assert _apply_cc(client, [_cc("Neto", "subtract", "Saldo", "Abono")]).status_code == 200
    loaded = client.post(
        "/api/notebook/comparison-file",
        data={"file": (_xlsx_of(_compare_second().assign(Abono=2.0)), "nov.xlsx")},
        content_type="multipart/form-data",
    ).get_json()["data"]
    assert loaded["computedCreated"] == ["Neto"]


def test_grouping_by_a_computed_column_shows_whole_numbers(client):
    _upload_styled(client)
    days = _cc("Días", "days", "Fecha", role="dimension")
    assert _apply_cc(client, [days]).status_code == 200
    pivot = client.post("/api/notebook/pivot-table", json={
        "variable": "df", "rows": ["Días"], "valueColumn": "Total", "agg": "sum"}).get_json()["data"]
    assert pivot["error"] is None, pivot
    labels = [str(r.get("Días")) for r in pivot["result_records"]]
    print(labels)
    assert labels and not [x for x in labels if x.endswith(".0")]


# --- Comentario de cada pieza del tablero (historia 13-7) --------------------


def test_export_board_comment_lines_cut_to_500_and_notes_without_comment(client):
    from openpyxl import load_workbook

    _upload_cartera(client, 10)
    base = _board_pieces()[0]
    pieces = [
        {**base, "comment": {"what": "x" * 600, "why": "", "next": "=SUMA(A1)"}},
        {"kind": "note", "title": "Nota", "text": "Para la reunión", "comment": {"what": "ignorado"}},
    ]
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "pieces": pieces, "moneyColumns": ["Saldo"]},
    )
    assert response.status_code == 200
    ws = load_workbook(io.BytesIO(response.data))["Tablero"]
    column_a = [row[0].value for row in ws.iter_rows()]
    what = next(v for v in column_a if isinstance(v, str) and v.startswith("Qué pasó: "))
    assert what == "Qué pasó: " + "x" * 500
    assert "Qué se hará: =SUMA(A1)" in column_a
    assert not any(isinstance(v, str) and v.startswith("Por qué") for v in column_a)
    assert "Qué pasó: ignorado" not in column_a


def test_export_board_comment_that_is_not_text_is_a_plain_400(client):
    _upload_cartera(client, 10)
    base = _board_pieces()[0]
    for bad in ("texto", ["a"], {"what": 3}, {"why": {"a": 1}}):
        response = client.post(
            "/api/notebook/export-excel",
            json={"variable": "df", "pieces": [base, {**base, "comment": bad}]},
        )
        assert response.status_code == 400
        assert response.get_json()["message"] == "El comentario de la pieza 2 no es válido."


def test_export_board_comment_on_a_compare_piece_goes_under_it_even_without_the_second_file(client):
    from openpyxl import load_workbook

    _upload_compare(client)
    pieces = [{"kind": "compare", "title": "Cortes", "compare": _CMP,
               "comment": {"what": "  Subió la zona A  ", "next": "Llamar a los clientes"}}]
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces})
    assert response.status_code == 200
    rows = [r[0] for r in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows(values_only=True)]
    start = rows.index("Cortes")
    assert rows.index("Qué pasó: Subió la zona A") > start
    assert rows.index("Qué se hará: Llamar a los clientes") > rows.index("Qué pasó: Subió la zona A")
    # Sin el segundo archivo la pieza lo dice, y el comentario sigue debajo.
    client.post("/api/notebook/execute", json={"code": "del df_corte_2"})
    response = client.post("/api/notebook/export-excel", json={"variable": "df", "pieces": pieces})
    assert response.status_code == 200
    rows = [r[0] for r in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows(values_only=True)]
    message = rows.index("Vuelve a subir el segundo archivo en Comparar cortes.")
    assert rows.index("Qué pasó: Subió la zona A") > message


def test_export_board_comment_trims_edges_cuts_after_and_drops_half_emojis(client):
    from openpyxl import load_workbook

    _upload_cartera(client, 10)
    base = _board_pieces()[0]
    comment = {"what": "   " + "y" * 600, "why": "\n  hola \ud83d mundo  \n", "next": "   "}
    response = client.post(
        "/api/notebook/export-excel",
        json={"variable": "df", "pieces": [{**base, "comment": comment}]},
    )
    assert response.status_code == 200
    column_a = [row[0].value for row in load_workbook(io.BytesIO(response.data))["Tablero"].iter_rows()]
    assert "Qué pasó: " + "y" * 500 in column_a
    assert "Por qué: hola  mundo" in column_a
    assert not any(isinstance(v, str) and v.startswith("Qué se hará") for v in column_a)
