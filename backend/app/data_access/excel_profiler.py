"""Profile an uploaded Excel file: detect the real header row, infer a type
per column, and produce a usability verdict.

Wraps excel_loader.py rather than replacing it (reuses its extension/corrupt
-file validation via read_excel_raw()). Runs in the Flask request thread, not
inside the isolated per-session worker, so it stays fast by design instead of
relying on the worker's resource.setrlimit timeout: the header scan is capped
and no O(n^2) work is done over the full row count.
"""
import datetime
import numbers
import re
import unicodedata
import warnings

import pandas as pd

from app.data_access.excel_loader import read_excel_raw, read_excel_raw_sheets

MAX_HEADER_SCAN_ROWS = 30
HEADER_LOOKAHEAD_ROWS = 10
DATA_WIDTH_RATIO = 0.85
WINDOW_DENSE_RATIO = 0.65
NUMERIC_ROW_RATIO = 0.4
JUNK_ROW_WIDTH_RATIO = 0.5
# Real bug found in production: "\bTOTALES?\b" (no grouping parens) matches
# the literal "TOTALE" + an optional trailing "S" - i.e. only "TOTALE" or
# "TOTALES", NEVER bare "TOTAL". A real report's "TOTAL GENERAL --> " row
# (grand-total row, its NETO column holding the sum of the entire file, ~380
# million vs. individual rows in the thousands) slipped through the junk
# filter untouched because of this, landing in the cleaned DataFrame as a row
# with an empty "Vendedor" and a wildly outlying value - corrupting any
# grouping/Pareto by that column. "TOTAL(ES)?" (grouped) matches "TOTAL",
# "TOTAL:", "TOTAL GENERAL", and "TOTALES" alike, without also matching a
# word that merely CONTAINS "total" as a substring (e.g. "ROTOTAL").
# (?:SUB)? and (?:ES)? each independently optional - covers TOTAL, TOTALES,
# SUBTOTAL and SUBTOTALES symmetrically (an earlier version only special-cased
# the singular SUBTOTAL, missing its own plural the same way "TOTAL" alone
# was missing its plural before that bug was found and fixed).
JUNK_TEXT_PATTERN = re.compile(r"\b(?:SUB)?TOTAL(?:ES)?\b|\bTOT\.", re.IGNORECASE)
NUMERIC_MIN_RATIO = 0.9
CARDINALITY_MEASURE_RATIO = 0.5
NEGATIVE_MEASURE_RATIO = 0.01
DATE_MIN_RATIO = 0.9
DATE_YYYYMMDD_PATTERN = re.compile(r"^(19|20)\d{6}$")
DATE_SEPARATOR_PATTERN = re.compile(r"^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$")

VERDICT_USABLE = "usable"
VERDICT_USABLE_CON_LIMPIEZA = "usable_con_limpieza"
VERDICT_NO_USABLE = "no_usable"

TYPE_CATEGORICA = "categorica"
TYPE_NUMERICA = "numerica"
TYPE_FECHA = "fecha"
TYPE_DESCARTABLE = "descartable"


def profile_excel(file_storage):
    """Read, profile and verdict an uploaded Excel file.

    Returns a plain dict:
    {"verdict": str, "header_row_index": int|None, "columns": [{"name", "type"}],
     "detail": str, "dataframe": pd.DataFrame|None}
    "dataframe" is the already-cleaned table (header applied, junk rows dropped) —
    None whenever verdict is "no_usable", since there's nothing usable to bind.
    Internal-only: callers must not leak it verbatim into an HTTP response.
    Raises ValueError (via read_excel_raw) for a missing/wrong-extension/corrupt file.

    Only the FIRST sheet - see profile_workbook() for every sheet.
    """
    return profile_raw(read_excel_raw(file_storage))


def profile_workbook(file_storage):
    """Profiles EVERY sheet of the workbook: [(sheet_name, profile), ...] in
    workbook order, each profile shaped like profile_excel() (auditoria
    2026-11-18: only the first sheet used to be read, silently ignoring the
    rest of a multi-sheet book)."""
    return [(name, profile_raw(raw)) for name, raw in read_excel_raw_sheets(file_storage).items()]


def sheet_summary(name, profile):
    """What the sheet-selection step shows per sheet (API camelCase)."""
    df = profile.get("dataframe")
    return {
        "name": name,
        "rows": int(df.shape[0]) if df is not None else 0,
        "columns": len(profile.get("columns") or []),
        "headerRowIndex": profile.get("header_row_index"),
        "verdict": profile["verdict"],
        "detail": profile["detail"],
        "usable": profile["verdict"] != VERDICT_NO_USABLE,
    }


def stack_sheets(named_profiles):
    """Stacks the chosen sheets into one DataFrame with a leading `Hoja`
    column (which sheet each row came from - a natural dimension). When the
    columns differ between sheets only the columns common to all of them are
    kept, and `warning` says what was left out. Raises ValueError when they
    share no column at all.

    Returns a profile dict like profile_raw() plus "warning" and
    "sheets_used". header_row_index is None (it differs per sheet).
    """
    usable = [(name, p) for name, p in named_profiles if p.get("dataframe") is not None]
    if not usable:
        raise ValueError("Ninguna de las hojas elegidas tiene datos utilizables.")
    first_columns = [str(c) for c in usable[0][1]["dataframe"].columns]
    common = [c for c in first_columns if all(c in map(str, p["dataframe"].columns) for _, p in usable[1:])]
    if not common:
        raise ValueError(
            "Las hojas elegidas no comparten ninguna columna, así que no se pueden apilar. "
            "Quita alguna hoja de la selección."
        )
    left_out = []
    for name, p in usable:
        extra = [str(c) for c in p["dataframe"].columns if str(c) not in common]
        if extra:
            left_out.append(f"{', '.join(extra)} (hoja {name})")
    hoja_name = "Hoja" if "Hoja" not in common else "Hoja_origen"
    frames = []
    for name, p in usable:
        frame = p["dataframe"].copy()
        frame.columns = [str(c) for c in frame.columns]
        frame = frame[common]
        frame.insert(0, hoja_name, name)
        frames.append(frame)
    stacked = pd.concat(frames, ignore_index=True)

    data_columns = _infer_column_types(stacked.drop(columns=[hoja_name]))
    stacked = _coerce_numeric_columns(stacked, data_columns)
    hoja_stats = _column_stats(stacked[hoja_name], stacked[hoja_name].dropna())
    columns = [{"name": hoja_name, "type": TYPE_CATEGORICA, **hoja_stats}] + data_columns

    needs_cleanup = any(p["verdict"] == VERDICT_USABLE_CON_LIMPIEZA for _, p in usable)
    totals = sum((p.get("quality") or {}).get("totalsRowsRemoved", 0) for _, p in usable)
    empties = sum((p.get("quality") or {}).get("emptyRowsRemoved", 0) for _, p in usable)
    warning = None
    if left_out:
        warning = (
            f"Las hojas no tienen las mismas columnas: se usaron solo las {len(common)} comunes. "
            f"Quedaron fuera: {'; '.join(left_out)}. Si una hoja no encaja, quítala de la selección."
        )
    names = [name for name, _ in usable]
    return {
        "verdict": VERDICT_USABLE_CON_LIMPIEZA if needs_cleanup else VERDICT_USABLE,
        "header_row_index": None,
        "columns": columns,
        "detail": f"Se apilaron {len(names)} hojas ({', '.join(names)}) con la columna '{hoja_name}'.",
        "dataframe": stacked,
        "quality": build_quality(stacked, columns, totals, empties),
        "warning": warning,
        "sheets_used": names,
    }


def build_quality(data, columns, totals_removed=0, empty_removed=0):
    """Data-quality summary shown between upload and classification: blanks
    per column, fully duplicated rows, negative values per numeric column,
    and the total/empty rows the cleanup removed."""
    total_rows = int(data.shape[0])
    per_column = []
    for column in columns:
        name = column["name"]
        if name not in data.columns:
            continue
        series = data[name]
        null_count = int(series.isna().sum())
        entry = {
            "name": name,
            "type": column["type"],
            "nullCount": null_count,
            "nullRatio": round(null_count / total_rows, 4) if total_rows else 0.0,
            "negativeCount": None,
            "negativeSum": None,
        }
        if column["type"] == TYPE_NUMERICA:
            numeric = pd.to_numeric(series, errors="coerce")
            negatives = numeric[numeric < 0]
            entry["negativeCount"] = int(negatives.shape[0])
            entry["negativeSum"] = float(negatives.sum()) if len(negatives) else 0.0
        per_column.append(entry)
    try:
        duplicate_rows = int(data.duplicated().sum())
    except TypeError:  # unhashable cells (very rare in Excel data)
        duplicate_rows = int(data.astype(str).duplicated().sum())
    return {
        "rows": total_rows,
        "duplicateRows": duplicate_rows,
        "totalsRowsRemoved": int(totals_removed),
        "emptyRowsRemoved": int(empty_removed),
        "columns": per_column,
    }


def profile_raw(raw):
    """profile_excel() for one already-read raw sheet (header=None)."""
    first_header_row_index, header_row_index = _detect_header_row(raw)
    if header_row_index is None:
        return {
            "verdict": VERDICT_NO_USABLE,
            "header_row_index": None,
            "columns": [],
            "detail": (
                "No se encontró una tabla de datos reconocible en las primeras filas "
                "del archivo. Revisa que el Excel tenga una fila de encabezado y datos debajo."
            ),
            "dataframe": None,
        }

    header = _merge_header_rows(raw.iloc[first_header_row_index : header_row_index + 1])
    data = raw.iloc[header_row_index + 1 :].reset_index(drop=True)
    data.columns = _dedupe_names(
        str(value).strip() if pd.notna(value) and str(value).strip() else f"col_{i}"
        for i, value in enumerate(header)
    )

    junk_mask, totals_mask = _compute_junk_mask(data, with_totals=True)
    clean_rows = data.loc[~junk_mask].reset_index(drop=True)
    totals_removed = int(totals_mask.sum())
    empty_removed = int(junk_mask.sum()) - totals_removed

    columns = _infer_column_types(clean_rows)
    clean_rows = _coerce_numeric_columns(clean_rows, columns)

    if not any(c["type"] in (TYPE_CATEGORICA, TYPE_NUMERICA) for c in columns):
        return {
            "verdict": VERDICT_NO_USABLE,
            "header_row_index": header_row_index,
            "columns": columns,
            "detail": (
                "El archivo tiene una fila de encabezado, pero ninguna columna con datos "
                "de categoría o números reconocibles para graficar."
            ),
            "dataframe": None,
        }

    junk_row_count = int(junk_mask.sum())
    needs_cleanup = header_row_index > 0 or junk_row_count > 0

    if needs_cleanup:
        verdict = VERDICT_USABLE_CON_LIMPIEZA
        detail = (
            f"Se detectó el encabezado en la fila {header_row_index + 1} del archivo "
            f"y se identificaron {junk_row_count} filas que no son datos reales "
            "(metadata, subtotales o filas vacías) — se pueden filtrar antes de graficar."
        )
    else:
        verdict = VERDICT_USABLE
        detail = "El archivo tiene una fila de encabezado clara y todas las filas siguientes son datos."

    return {
        "verdict": verdict,
        "header_row_index": header_row_index,
        "columns": columns,
        "detail": detail,
        "dataframe": clean_rows,
        "quality": build_quality(clean_rows, columns, totals_removed, empty_removed),
    }


def _merge_header_rows(header_rows):
    """When the header spans multiple rows - a broad category row stacked
    directly above the specific field-name row, common in accounting/
    inventory system exports - combine them into one label per column
    instead of keeping only the last, most specific row and silently
    dropping the context above it.

    Real bug found in production: a report had THREE columns whose specific
    row alone all said "Descripcion" (provider's name, vendor's name, item's
    name), indistinguishable after _dedupe_names() suffixed them
    "Descripcion"/"Descripcion_2"/"Descripcion_3" - every chart title,
    AI-suggested classification, and generated insight sentence then talked
    about "Descripcion_2" instead of "Vendedor". Two more columns whose
    specific labels ("I.V.A.") were themselves ambiguous (VAT on the sale vs.
    VAT on a return) resolved identically once merged with their own
    category row ("Venta I.V.A." vs. "Devolucion I.V.A.").

    Cells are joined top-to-bottom, skipping blanks, with a single space - a
    column where only ONE of the rows has a value (the overwhelmingly common
    case: a single-row header, or two header rows that happen to fall in
    different column RANGES rather than stacking on the same columns) is
    left with exactly that value, unchanged from before this function
    existed.

    Each row's cells are first turned into text by _repair_header_cells,
    which also undoes Excel's date/number conversion of range labels.
    """
    n_cols = header_rows.shape[1]
    texts = [_repair_header_cells(list(row)) for _, row in header_rows.iterrows()]
    merged = []
    for col in range(n_cols):
        parts = [row[col] for row in texts if row[col]]
        merged.append(" ".join(parts) if parts else None)
    return pd.Series(merged)


_RANGE_LABEL = re.compile(
    r"^\s*(?:de\s+)?(\d+)\s*(?:[-–—]|a)\s*(\d+)(?:\s*d[ií]as)?\s*$",
    re.IGNORECASE,
)


def _range_bounds(text):
    match = _RANGE_LABEL.match(text or "")
    return (int(match.group(1)), int(match.group(2))) if match else None


def _is_blank(v):
    if v is None:
        return True
    if isinstance(v, str):
        return not v.strip()
    try:
        return bool(pd.isna(v))
    except (TypeError, ValueError):
        return False


def _repair_header_cells(values):
    """Header cells as text, undoing what Excel does to aging-bucket labels.

    Real bug: a receivables report's "1 - 30" header was turned by Excel
    into the date 30-Jan and its "+90" into the number 90, so every screen
    showed columns named "2026-01-30 00:00:00" and "90.0". Repaired by the
    neighbouring range labels ("N - M", "N a M", "N - M días"):
    - a date becomes the range "a - b" when it continues the range on its
      left or leads into the one on its right. Both month/day orders are
      tried, since a day-first locale turns "1 - 10" into 1-Oct; passes
      repeat so a run of converted buckets ("1 - 5", "6 - 10") resolves
      from the one text range next to it.
    - an integer equal to the end of the range on its left (or one more)
      becomes "Más de <end>" - the label the team chose for the open bucket,
      since Excel already dropped the original "+" or ">".
    Without such context a midnight date is shown as a plain date and an
    integral number without ".0".
    """
    n = len(values)
    texts = [v.strip() or None if isinstance(v, str) else None for v in values]
    pending = [i for i in range(n) if texts[i] is None and not _is_blank(values[i])]

    def neighbour(i, step):
        j = i + step
        while 0 <= j < n:
            if not _is_blank(values[j]):
                return _range_bounds(texts[j])
            j += step
        return None

    changed = True
    while changed:
        changed = False
        for i in pending:
            v = values[i]
            if texts[i] is not None or not isinstance(v, (datetime.datetime, datetime.date)):
                continue
            left, right = neighbour(i, -1), neighbour(i, 1)
            for a, b in ((v.month, v.day), (v.day, v.month)):
                if a < b and ((right and right[0] == b + 1) or (left and left[1] == a - 1)):
                    texts[i] = f"{a} - {b}"
                    changed = True
                    break

    for i in pending:
        if texts[i] is not None:
            continue
        v = values[i]
        if isinstance(v, (datetime.datetime, datetime.date)):
            if isinstance(v, datetime.datetime) and v.time() != datetime.time(0):
                texts[i] = str(v)
            else:
                texts[i] = v.strftime("%Y-%m-%d")
        elif isinstance(v, numbers.Real) and not isinstance(v, bool) and float(v).is_integer():
            number = int(v)
            left = neighbour(i, -1)
            if left and number in (left[1], left[1] + 1):
                texts[i] = f"Más de {left[1]}"
            else:
                texts[i] = str(number)
        else:
            texts[i] = str(v).strip() or None
    return texts


def _detect_header_row(raw):
    """Find the row(s) carrying the real column labels.

    Returns (first_header_row_index, last_header_row_index) - the same
    single index twice for the common single-row-header case, or a range
    when the header spans several consecutive text rows (see
    _merge_header_rows) - or (None, None) if no header could be found.

    Two passes, both capped at MAX_HEADER_SCAN_ROWS/HEADER_LOOKAHEAD_ROWS for
    speed:

    1. Find where the dense data block reliably begins: the "typical data
       width" (mode of non-null cell counts across the sheet) approximates
       how many columns a real data row fills; we look for the first row
       after which most of the next several rows are that wide. A plain
       "require every row in the window dense" check breaks on real reports
       where blank/subtotal rows interrupt the data block every few rows
       (e.g. a subtotal line every N invoices) — using a ratio tolerates that.
    2. Reports with a header split across two lines (a broad category row
       or fully blank spacer, then the specific field-name row) mean the
       boundary from step 1 can land one or two rows before the row that
       actually has usable labels. From the boundary, walk forward through
       consecutive "mostly text, not mostly numeric" rows — the last one
       right before a row that's mostly numeric (an actual data row) is the
       real header.
    """
    n_rows = len(raw)
    if n_rows == 0:
        return None, None

    non_null_counts = raw.notna().sum(axis=1)

    # "typical width" is estimated from a LOCAL sample - the same bounded
    # range (MAX_HEADER_SCAN_ROWS + HEADER_LOOKAHEAD_ROWS) the rest of this
    # function already scans - rather than the GLOBAL mode across the whole
    # file. A real report's data body can start out sparser than its
    # steady-state further down (optional fields only populated later);
    # using the global mode as "typical width" required a density the
    # file's own early rows might never reach, wrongly rejecting files with
    # a perfectly valid header and data.
    sample_end = min(MAX_HEADER_SCAN_ROWS + HEADER_LOOKAHEAD_ROWS, n_rows)
    local_counts = non_null_counts.iloc[:sample_end]
    width_counts = local_counts.mode()
    if width_counts.empty or width_counts.max() == 0:
        return None, None
    # On a tie (e.g. a sparse metadata preamble and the real header+data
    # rows evenly splitting the local window), prefer the WIDER candidate:
    # real data rows fill more columns than metadata/label rows, so the
    # wider mode is the more reliable proxy for "typical data width" -
    # mode() sorts ascending, so the narrower (wrong) candidate would win if
    # this just took the first entry.
    typical_width = width_counts.max()
    dense_threshold = typical_width * DATA_WIDTH_RATIO

    scan_limit = min(MAX_HEADER_SCAN_ROWS, n_rows)
    boundary_start = None
    for row_idx in range(scan_limit):
        window_end = min(row_idx + 1 + HEADER_LOOKAHEAD_ROWS, n_rows)
        window = non_null_counts.iloc[row_idx + 1 : window_end]
        if len(window) == 0:
            continue
        if (window >= dense_threshold).mean() >= WINDOW_DENSE_RATIO:
            boundary_start = row_idx
            break
    if boundary_start is None:
        return None, None

    header_row_index = None
    scan_end = min(boundary_start + HEADER_LOOKAHEAD_ROWS + 1, n_rows)

    # A fixed "must be >=40% numeric" floor wrongly treats a file's own first
    # real data row as a second header line whenever most of its columns are
    # descriptive rather than numeric (fecha/vendedor/ciudad/producto + just
    # 1-2 numeric columns) - a common shape for a business report, not an
    # edge case (a real bug: a clean 200-row sales file with 4 text/date
    # columns and 2 numeric ones landed at "usable_con_limpieza" with the
    # header misdetected 10 rows into the data). Calibrate the floor instead
    # from a sample of rows deep in THIS file's own dense block (median of
    # the last few rows of the scan window, not a single row, so one sparse
    # SUBTOTAL-style row in that sample can't skew it) - only ever relaxed
    # DOWNWARD from NUMERIC_ROW_RATIO, never raised, so a file whose real
    # data rows are already comfortably above it (e.g. the Matecol-shaped
    # fixtures) sees no behavior change at all.
    sample_start = max(boundary_start + 1, scan_end - 5)
    sample_fractions = [
        pd.to_numeric(row.dropna(), errors="coerce").notna().mean()
        for _, row in raw.iloc[sample_start:scan_end].iterrows()
        if row.notna().any()
    ]
    data_row_threshold = NUMERIC_ROW_RATIO
    if sample_fractions:
        typical_data_fraction = pd.Series(sample_fractions).median()
        if 0 < typical_data_fraction < NUMERIC_ROW_RATIO:
            data_row_threshold = typical_data_fraction

    for row_idx in range(boundary_start, scan_end):
        non_null = raw.iloc[row_idx].dropna()
        if len(non_null) == 0:
            continue
        numeric_fraction = pd.to_numeric(non_null, errors="coerce").notna().mean()
        if numeric_fraction >= data_row_threshold:
            break  # first row that looks like actual data - stop here
        header_row_index = row_idx
    # If the very first candidate row is already data-like, there was never a
    # text header to find (e.g. a raw numeric dump) - report "no header" rather
    # than silently treating a data row's values as column names.
    if header_row_index is None:
        return None, None

    # Not every text row between boundary_start and header_row_index belongs
    # in the merged header - a loose metadata line above it ("Reporte
    # generado: ...", a single filled cell in an otherwise wide sheet) must
    # never get folded into the real column names, only an actual second
    # header row does (comparably dense to the specific-label row itself,
    # e.g. a category row naming "Vendedor"/"Proveedor" per group of
    # columns). Walk backward from header_row_index and keep including rows
    # only while they're reasonably dense - same JUNK_ROW_WIDTH_RATIO
    # threshold the data body's own junk-row filter already uses. A fully
    # blank spacer row (0 cells) doesn't break the chain, matching the
    # forward walk above, which already tolerates one between two header
    # lines.
    width = raw.shape[1]
    first_header_row_index = header_row_index
    for row_idx in range(header_row_index - 1, boundary_start - 1, -1):
        count = non_null_counts.iloc[row_idx]
        if count == 0:
            continue
        if count < width * JUNK_ROW_WIDTH_RATIO:
            break
        first_header_row_index = row_idx

    return first_header_row_index, header_row_index


def _compute_junk_mask(data, with_totals=False):
    """Vectorized "is this row empty/mostly-empty/a totals marker" check.

    Unlike header detection (capped at MAX_HEADER_SCAN_ROWS), this runs over
    every row of the uploaded file's data body, so a Python-level per-row loop
    here would scale with file size in the request thread - stays vectorized
    (pandas/numpy C-level ops) instead.

    Real bug found in production (a false positive the fix below prevents,
    discovered right after fixing the false negative in JUNK_TEXT_PATTERN
    itself): matching the word "total" in ANY cell of the row, unconditionally,
    would also delete a perfectly legitimate data row whose real text just
    happens to contain that common Spanish word - a product called "ACEITE
    TOTAL 20W50" or a client named "SEGUROS TOTAL SA" would get wiped out
    along with the actual summary rows. A real total/subtotal row has a
    distinctive shape: the id/description columns are empty, ONE cell carries
    the "TOTAL..."/"SUBTOTAL..." label in isolation, and everything else
    filled in that row is a number - never another piece of real text. So the
    text signal only counts when the matching cell is the row's ONLY
    non-numeric content; if some OTHER cell in the same row has real text
    (a vendor code, a product name), the "total" match is coincidental and
    the row is left alone.
    """
    non_null_counts = data.notna().sum(axis=1)
    width_mask = non_null_counts < (data.shape[1] * JUNK_ROW_WIDTH_RATIO)

    str_data = data.astype(str)
    cell_matches = str_data.apply(lambda col: col.str.contains(JUNK_TEXT_PATTERN, na=False))
    has_marker = cell_matches.any(axis=1)

    non_null = data.notna()
    numeric_like = data.apply(lambda col: pd.to_numeric(col, errors="coerce")).notna()
    other_real_text = non_null & ~numeric_like & ~cell_matches
    text_mask = has_marker & ~other_real_text.any(axis=1)

    if with_totals:
        # (rows removed, rows removed because they are total/subtotal lines)
        return width_mask | text_mask, text_mask
    return width_mask | text_mask


def _dedupe_names(names):
    """Real-world reports reuse a label across merged/split header cells
    (e.g. two columns both literally called "Cliente") — suffix repeats so
    every column name is unique, same convention pandas itself uses.
    """
    seen = {}
    result = []
    for name in names:
        if name not in seen:
            seen[name] = 1
            result.append(name)
        else:
            seen[name] += 1
            result.append(f"{name}_{seen[name]}")
    return result


def _coerce_numeric_columns(data, columns):
    """Restore real numeric dtype for columns classified "numerica".

    `read_excel_raw` reads with header=None, so every raw column mixes the
    text header cell with the data cells before this module slices the header
    off - pandas then infers `object` dtype for the whole column instead of
    float64/int64. Left uncorrected, `df.describe()`/`select_dtypes` silently
    stop recognizing these columns as numeric for every bound upload, not
    just messy ones. "fecha" columns are deliberately left as-is: the guided
    lesson has the user convert them with `pd.to_datetime` themselves.
    """
    numeric_names = {c["name"] for c in columns if c["type"] == TYPE_NUMERICA}
    for name in numeric_names:
        data[name] = pd.to_numeric(data[name], errors="coerce")
    return data


_MAX_SAMPLE_VALUES = 5


def _column_stats(full_series, non_null_series):
    """Cheap per-column stats the semantic classifier (and any future
    profiling UI) needs, computed once here rather than re-scanning the
    column again downstream. `sampleValues` stringifies each value
    (JSON-safe regardless of the cell's original Excel type - a Timestamp,
    an int, whatever) and caps at _MAX_SAMPLE_VALUES - enough for a human or
    an LLM to recognize the shape of the data without ever sending the whole
    column. `uniqueRatio`/`nullRatio` expose what _looks_like_numeric_measure
    already computes internally for its own decision, previously discarded.
    """
    total = len(full_series)
    non_null = len(non_null_series)
    unique_ratio = (non_null_series.nunique() / non_null) if non_null else 0.0
    null_ratio = (1 - non_null / total) if total else 0.0
    sample_values = [str(v) for v in non_null_series.unique()[:_MAX_SAMPLE_VALUES]]
    return {
        "sampleValues": sample_values,
        "uniqueRatio": round(unique_ratio, 4),
        "nullRatio": round(null_ratio, 4),
    }


def _infer_column_types(data):
    columns = []
    for position in range(data.shape[1]):
        name = data.columns[position]
        full_series = data.iloc[:, position]
        series = full_series.dropna()
        stats = _column_stats(full_series, series)
        if len(series) == 0:
            columns.append({"name": name, "type": TYPE_DESCARTABLE, **stats})
            continue

        # Date check first: a YYYYMMDD-style date (e.g. 20260701) is also
        # valid numeric data, so numeric alone can't tell them apart - dates
        # are the more specific/useful classification for grouping/plotting.
        if _is_date_like(series):
            columns.append({"name": name, "type": TYPE_FECHA, **stats})
            continue

        numeric = pd.to_numeric(series, errors="coerce")
        if numeric.notna().mean() >= NUMERIC_MIN_RATIO:
            hint = _name_hint(name)
            if hint == _HINT_IDENTIFIER:
                column_type = TYPE_CATEGORICA
            elif hint == _HINT_MEASURE:
                column_type = TYPE_NUMERICA
            else:
                column_type = TYPE_NUMERICA if _looks_like_numeric_measure(numeric) else TYPE_CATEGORICA
            columns.append({"name": name, "type": column_type, **stats})
            continue

        columns.append({"name": name, "type": TYPE_CATEGORICA, **stats})
    return columns


_HINT_MEASURE = "medida"
_HINT_IDENTIFIER = "identificador"
# Real bug (cxc_rptvzd_ADMON.xls, a receivables report): Saldo/Valor/
# Corriente and the aging buckets repeat a lot (many zeros, the same monthly
# fee) so the cardinality rule called them categories, while Documento (the
# invoice number, almost unique per row) became a measure - the automatic
# board then summed invoice numbers. The column NAME settles it before the
# value-shape rule; an identifier word wins over a measure word ("Valor
# Documento" is still a document). Words are compared without accents or case.
_MEASURE_WORDS = frozenset({
    "saldo", "saldos", "valor", "valores", "total", "totales", "monto", "montos",
    "importe", "precio", "costo", "costos", "venta", "ventas", "corriente",
    "vencido", "vencidos", "cartera", "deuda", "pago", "pagos", "abono", "abonos",
    "cantidad", "cantidades", "unidades", "peso", "iva", "descuento", "descuentos",
    "neto", "bruto", "dias",
})
_IDENTIFIER_WORDS = frozenset({
    "documento", "doc", "factura", "nit", "cedula", "codigo", "cod", "id", "nro",
    "numero", "consecutivo", "telefono",
})
# A code's kind: "Forma de Pago", "Tipo Venta", "Medio de Pago" are codes
# even though they contain a measure word.
_QUALIFIER_WORDS = frozenset({"tipo", "forma", "medio", "clase", "estado", "condicion"})
# "Numero de Unidades" is a count, not a number that names something.
_COUNT_OF_WORDS = frozenset({"numero", "nro"})
# "Más de 90", "+90", "> 90", "Mayor a 90" - the open-ended aging bucket that
# _RANGE_LABEL ("1 - 30") does not cover.
_OPEN_RANGE_LABEL = re.compile(
    r"^\s*(?:mas\s+de|mayor\s+(?:a|de)|\+|>)\s*\d+(?:\s*dias)?\s*$"
)


def _plain_words(name):
    text = unicodedata.normalize("NFD", str(name))
    text = "".join(c for c in text if unicodedata.category(c) != "Mn").lower()
    return text, re.findall(r"[a-z0-9]+", text)


def _name_hint(name):
    """_HINT_IDENTIFIER, _HINT_MEASURE or None from the column name alone."""
    text, words = _plain_words(name)
    if not words:
        return None
    # The first word is the head of a Spanish name: "Valor Factura" and
    # "Saldo Documento" are amounts, "Documento" alone is a document.
    if words[0] in _MEASURE_WORDS:
        return _HINT_MEASURE
    if (
        words[0] in _COUNT_OF_WORDS
        and len(words) > 2
        and words[1] == "de"
        and any(w in _MEASURE_WORDS for w in words[2:])
    ):
        return _HINT_MEASURE
    if any(w in _IDENTIFIER_WORDS or w in _QUALIFIER_WORDS for w in words):
        return _HINT_IDENTIFIER
    if any(w in _MEASURE_WORDS for w in words):
        return _HINT_MEASURE
    if _RANGE_LABEL.match(text) or _OPEN_RANGE_LABEL.match(text):
        return _HINT_MEASURE
    return None


def _looks_like_numeric_measure(numeric):
    """A fully-numeric column can still be a category in disguise (vendor
    codes, warehouse codes, NIT numbers - see GUIA_PRACTICA_FACTURAS_MATECOL.md
    section 6, which explicitly casts 'vdor'/'bod' back to text because
    "no tiene sentido sumar códigos de vendedor"). Two signals distinguish a
    real measure from a numeric-looking code: it has decimal values (codes
    are always whole numbers), or its values are mostly distinct (a measure
    varies per row; a code repeats across many rows sharing that group).
    """
    values = numeric.dropna()
    if len(values) == 0:
        return True
    # Codes are never negative; negatives mean a balance/adjustment. More
    # than 1 % of the rows: a lone -1 is a "no code" sentinel, not a measure.
    if (values < 0).mean() > NEGATIVE_MEASURE_RATIO:
        return True
    has_decimals = ((values % 1) != 0).mean() > 0.1
    if has_decimals:
        return True
    cardinality_ratio = values.nunique() / len(values)
    return cardinality_ratio >= CARDINALITY_MEASURE_RATIO


def _is_date_like(series):
    """Cheap YYYYMMDD check first; only fall back to pd.to_datetime (slower,
    dateutil-based) when values actually look date-shaped, so plain short
    codes (e.g. vendor ids like "0", "1") never trigger the slow path.
    """
    # A real bug: a column of genuine Excel dates (openpyxl hands these back
    # as pd.Timestamp objects, not strings) was classified "categorica" --
    # .astype(str) renders a midnight Timestamp as "2026-05-09 00:00:00",
    # and the trailing time-of-day component never matches
    # DATE_SEPARATOR_PATTERN's anchored end. Checking the actual element
    # type first sidesteps string formatting entirely (pd.Timestamp is
    # itself a datetime.date subclass, so this one check covers date,
    # datetime and Timestamp values alike).
    if series.apply(lambda v: isinstance(v, datetime.date)).mean() >= DATE_MIN_RATIO:
        return True

    as_str = series.astype(str).str.strip()
    yyyymmdd_ratio = as_str.str.match(DATE_YYYYMMDD_PATTERN).mean()
    if yyyymmdd_ratio >= DATE_MIN_RATIO:
        return True
    separator_ratio = as_str.str.match(DATE_SEPARATOR_PATTERN).mean()
    if separator_ratio < DATE_MIN_RATIO:
        return False
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        parsed = pd.to_datetime(series, errors="coerce")
    return parsed.notna().mean() >= DATE_MIN_RATIO
