"""«Comparar cortes» (historia 13-4): the same report at two moments.

Corte 1 is the main file (or the older period of a date column); corte 2 is
a second file uploaded for the comparison (bound as SECOND_VARIABLE, its
columns renamed to the main file's names) or the other period. For one
dimension it shows the value of each cut, the difference (corte 2 - corte
1), the % change, "▲ Sube / ▼ Baja / = Igual" and "Nuevo / Ya no está / En
ambos", with a "Total general" row.

Same principles as table_builder.py: the pandas code is built here as text
and run in the worker; columns, values, labels and dates only enter through
repr(). Group keys use the cross table's own _norm/_clave (blank ->
"(vacío)", a date dimension -> month "AAAA-MM"). Nothing of the comparison
stays in the session (only the second file itself).

Each cut's lines come from cut_lines() (one call per cut), so a later story
can reuse them (13-5 "explicar el cambio").
"""
import datetime
import unicodedata

from app.notebook.chart_builder import _looks_like_money
from app.notebook.table_builder import (
    DISPLAY_HELPER_LINES,
    DISPLAY_SCRATCH,
    MARGIN_LABEL,
    NO_DATE_LABEL,
    NOTICE_PREFIX,
    PIVOT_SCRATCH,
    _DATE_PARSER_LINES,
    _KEY_LINE,
    _NORMALIZER_LINE,
    _filter_lines,
    _money_format_expr,
    normalize_filters,
    scratch_cleanup_line,
)

# Name of the second file in the session (never the main file's `df`).
SECOND_VARIABLE = "df_corte_2"
MODES = ("file", "dates")
COMPARE_AGGS = ("sum", "count")
MAX_LABEL = 40
# On screen: groups shown (+ the "Total general" row = execution's 200-row cap).
COMPARE_MAX_ROWS = 199

DIFF_LABEL = "Diferencia"
PCT_LABEL = "% variación"
CHANGE_LABEL = "Cambio"
STATE_LABEL = "Estado"
FIXED_COLUMNS = (DIFF_LABEL, PCT_LABEL, CHANGE_LABEL, STATE_LABEL)
UP, DOWN, SAME = "▲ Sube", "▼ Baja", "= Igual"
NEW, GONE, BOTH = "Nuevo", "Ya no está", "En ambos"
NO_BASE = "—"

# stdout markers (taken out by the route).
SUMMARY_PREFIX = "COMPARACION="
PROBLEM_PREFIX = "COMPARAR_PROBLEMA="
SECOND_FILE_LOST = "Vuelve a subir el segundo archivo en Comparar cortes."
# What the Excel code leaves for run_and_collect.
EXPORT_OBJECTS = ("_xl_cmp", "_xl_cmp_problema", "_xl_cmp_columnas")

# Helpers the comparison leaves in the session: removed at the end.
COMPARE_SCRATCH = (
    "_cmp_problema", "_cmp_xl", "_cmp_faltan", "_cmp_faltan_f", "_cmp_nada", "_cmp_antes", "_cmp_src",
    "_cmp_fecha", "_cmp_ok", "_cmp_sinf", "_cmp_k", "_cmp_crudo", "_cmp_v", "_cmp_g1", "_cmp_g2",
    "_cmp_sin1", "_cmp_sin2", "_cmp_t", "_cmp_est", "_cmp_d", "_cmp_p", "_cmp_cambio", "_cmp_signo",
    "_cmp_orden", "_cmp_tot1", "_cmp_tot2", "_cmp_totd", "_cmp_totp", "_cmp_n", "_cmp_json", "_cmp_math",
    "_cmp_fin", "_cmp_cols",
)


# --- Emparejar columnas -------------------------------------------------------


def name_key(name):
    """A column name without the differences a re-exported report brings:
    spaces at the edges, repeated spaces (one), capitals and accents."""
    text = " ".join(str(name).split()).lower()
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn")


def match_columns(cols_1, cols_2):
    """Pairs the second file's columns with the first one's: exact name
    first, then the normalized name (name_key). Never by position nor by a
    fuzzy likeness. Returns {"renombres": {col_2: col_1} (only the ones whose
    name changes), "emparejadas": [{"primero", "segundo"}] in the first
    file's order, "solo_1", "solo_2", "pocas": fewer than half of the first
    file's columns matched}."""
    cols_1 = [str(c) for c in cols_1]
    free = [str(c) for c in cols_2]
    pairs = {}
    for c1 in cols_1:
        if c1 in free and c1 not in pairs:
            pairs[c1] = c1
            free.remove(c1)
    for c1 in cols_1:
        if c1 in pairs:
            continue
        key = name_key(c1)
        for c2 in free:
            if name_key(c2) == key:
                pairs[c1] = c2
                free.remove(c2)
                break
    emparejadas = [{"primero": c1, "segundo": pairs[c1]} for c1 in cols_1 if c1 in pairs]
    return {
        "renombres": {c2: c1 for c1, c2 in pairs.items() if c1 != c2},
        "emparejadas": emparejadas,
        "solo_1": [c for c in cols_1 if c not in pairs],
        "solo_2": free,
        "pocas": len(emparejadas) * 2 < len(cols_1),
    }


# --- Validar la selección -----------------------------------------------------


def period_label(start, end):
    """"2026-10" for a whole month, else "01/10/2026 a 15/10/2026"."""
    a, b = datetime.date.fromisoformat(start), datetime.date.fromisoformat(end)
    next_day = b + datetime.timedelta(days=1)
    if a.day == 1 and a.year == b.year and a.month == b.month and next_day.month != b.month:
        return f"{a:%Y-%m}"
    return f"{a:%d/%m/%Y} a {b:%d/%m/%Y}"


def _periods(raw):
    """[(from, to), (from, to)] ISO dates, or a message."""
    if not isinstance(raw, list) or len(raw) != 2 or not all(isinstance(p, dict) for p in raw):
        return None, "Elige los dos periodos a comparar."
    out = []
    for p in raw:
        start, end = p.get("from"), p.get("to")
        if not isinstance(start, str) or not isinstance(end, str) or not start or not end:
            return None, "Cada periodo necesita una fecha desde y una hasta."
        try:
            a, b = datetime.date.fromisoformat(start[:10]), datetime.date.fromisoformat(end[:10])
        except ValueError:
            return None, "Las fechas de los periodos no son válidas."
        if a > b:
            a, b = b, a
        out.append((a.isoformat(), b.isoformat()))
    (a1, b1), (a2, b2) = out
    if a1 <= b2 and a2 <= b1:
        return None, "Los periodos se cruzan: elige dos periodos que no compartan días."
    return out, None


def _labels(raw, defaults, dimension):
    """The two labels (max. MAX_LABEL characters, suffixes included; blank ->
    the default). A label equal to a fixed column gets " (corte)"; two equal
    labels get " (1)" / " (2)". The dimension's header gets " (grupo)" until
    it clashes with no label nor fixed column. Returns (labels, the
    dimension's own header)."""
    raw = raw if isinstance(raw, list) else []
    labels = []
    for i in range(2):
        value = raw[i] if i < len(raw) else None
        text = value.strip()[:MAX_LABEL] if isinstance(value, str) else ""
        text = (text or defaults[i])[:MAX_LABEL]
        if text in FIXED_COLUMNS:
            text = _with_suffix(text, " (corte)")
        labels.append(text)
    if labels[0] == labels[1]:
        labels = [_with_suffix(labels[0], " (1)"), _with_suffix(labels[1], " (2)")]
    dim_label = dimension
    while dim_label in FIXED_COLUMNS or dim_label in labels:
        dim_label = f"{dim_label} (grupo)"
    return labels, dim_label


def _with_suffix(text, suffix):
    """`text` + `suffix` within MAX_LABEL characters (the text is cut)."""
    return text[: MAX_LABEL - len(suffix)].rstrip() + suffix


def validate_compare(payload):
    """(selection, None) or (None, message in plain Spanish).

    payload: {"mode": "file"|"dates", "dimension", "valueColumn" (None =
    count rows), "agg": "sum"|"count", "labels": [l1, l2] (final order),
    "swap" (file mode: corte 1 = the second file), "dateColumn" and
    "periods": [{"from", "to"}, {"from", "to"}] (dates mode, final order)}."""
    if not isinstance(payload, dict):
        return None, "La comparación no es válida."
    mode = payload.get("mode") or "file"
    if mode not in MODES:
        return None, "La forma de comparar no es válida."
    dimension = payload.get("dimension")
    if not isinstance(dimension, str) or not dimension.strip():
        return None, "Falta elegir la columna para comparar («Comparar por»)."
    agg = payload.get("agg") or "sum"
    if agg not in COMPARE_AGGS:
        return None, "Solo se puede comparar con «Suma» o «Contar filas»."
    value = payload.get("valueColumn") or None
    if value is not None and not isinstance(value, str):
        return None, "La columna de valor no es válida."
    if agg == "count":
        value = None
    elif value is None:
        return None, "Falta elegir el valor a comparar, o usa «Contar filas»."
    if value is not None and value == dimension:
        return None, "El valor y «Comparar por» deben ser columnas distintas."
    swap = payload.get("swap", False)
    if not isinstance(swap, bool):
        return None, "«Intercambiar» no es válido."
    raw_labels = payload.get("labels")
    if raw_labels is not None and (
        not isinstance(raw_labels, list) or len(raw_labels) > 2
        or not all(v is None or isinstance(v, str) for v in raw_labels)
    ):
        return None, "Los nombres de los cortes no son válidos."
    selection = {"mode": mode, "dimension": dimension, "value": value, "agg": agg, "swap": False,
                 "date_column": None, "periods": None}
    if mode == "dates":
        date_column = payload.get("dateColumn")
        if not isinstance(date_column, str) or not date_column.strip():
            return None, "Falta elegir la columna de fecha de los periodos."
        periods, problem = _periods(payload.get("periods"))
        if problem:
            return None, problem
        selection.update(date_column=date_column, periods=periods)
        defaults = [period_label(*p) for p in periods]
    else:
        selection["swap"] = swap
        defaults = ["Segundo archivo", "Archivo principal"] if swap else ["Archivo principal", "Segundo archivo"]
    selection["labels"], selection["dim_label"] = _labels(raw_labels, defaults, dimension)
    return selection, None


def needed_columns(selection):
    """Columns the comparison reads from each cut (dimension, value)."""
    return [selection["dimension"]] + ([selection["value"]] if selection["value"] else [])


def is_money(selection):
    """The values are pesos (sum of a money column; never a count)."""
    return selection["value"] is not None and selection["agg"] == "sum" and _looks_like_money(selection["value"])


# --- Código -------------------------------------------------------------------


def _indent(lines, prefix="    "):
    return [prefix + line for line in lines]


def _say(*parts):
    """print() of a NOTICE line: str parts are literals (repr), tuples are
    expressions ("expr",)."""
    pieces = [repr(NOTICE_PREFIX)] + [p[0] if isinstance(p, tuple) else repr(p) for p in parts]
    return "print(" + " + ".join(pieces) + ")"


def cut_lines(n, source_variable, filters, selection, date_columns=()):
    """Lines that leave the value per group of cut `n` (1 or 2) in
    `_cmp_g<n>` and its cells that are not a number in `_cmp_sin<n>` (and,
    for a period, the rows without a recognizable date in `_cmp_sinf`). The
    filters are applied first (_filter_lines); the key is computed over the
    filtered rows (a date column is read as a whole) and then the period
    keeps its rows."""
    filter_lines, source = _filter_lines(source_variable, filters)
    dimension = selection["dimension"]
    value = selection["value"]
    by_month = dimension in set(date_columns or ())
    dates = selection["mode"] == "dates"
    lines = list(filter_lines) + [_NORMALIZER_LINE, _KEY_LINE]
    if by_month or dates:
        lines += _DATE_PARSER_LINES
    lines.append(f"_cmp_src = {source}")
    if by_month:
        lines.append(f"_cmp_k = _a_fecha(_cmp_src[{dimension!r}]).dt.strftime('%Y-%m').fillna({NO_DATE_LABEL!r})")
    else:
        lines.append(f"_cmp_k = _cmp_src[{dimension!r}].map(_norm).map(lambda _s: _clave(_s, {(MARGIN_LABEL,)!r}))")
    if dates:
        start, end = selection["periods"][n - 1]
        date_column = selection["date_column"]
        lines += [
            f"_cmp_fecha = _a_fecha(_cmp_src[{date_column!r}])",
            "_cmp_sinf = int(_cmp_fecha.isna().sum())",
            f"_cmp_ok = ((_cmp_fecha >= pd.Timestamp({start!r})) & (_cmp_fecha.dt.normalize() <= pd.Timestamp({end!r}))).to_numpy()",
            "_cmp_src = _cmp_src[_cmp_ok]",
            "_cmp_k = _cmp_k[_cmp_ok]",
        ]
    if value is None:
        lines += ["_cmp_v = pd.Series(1.0, index=_cmp_src.index)", f"_cmp_sin{n} = 0"]
    else:
        lines += [
            f"_cmp_crudo = _cmp_src[{value!r}]",
            "_cmp_v = pd.to_numeric(_cmp_crudo, errors='coerce')",
            f"_cmp_sin{n} = int((_cmp_v.isna() & _cmp_crudo.notna() & _cmp_crudo.astype(str).str.strip().ne('')).sum())",
        ]
    lines.append(f"_cmp_g{n} = _cmp_v.groupby(_cmp_k, sort=False).sum()")
    return lines


def _check_lines(selection, filters):
    """Leaves `_cmp_problema`: None, or {"tipo": "sin_corte_2"} (the second
    file is not in the session), {"tipo": "columna", "columna"} (the
    dimension or value is not in it) or {"tipo": "filtro", "columna"} (a
    filter's column is not in it - never ignored in silence)."""
    lines = ["_cmp_problema = None"]
    if selection["mode"] != "file":
        return lines
    filter_columns = list(dict.fromkeys(f["column"] for f in normalize_filters(filters)))
    second = SECOND_VARIABLE
    return lines + [
        f"if {second!r} not in globals():",
        "    _cmp_problema = {'tipo': 'sin_corte_2'}",
        "else:",
        f"    _cmp_faltan = [_c for _c in {needed_columns(selection)!r} if _c not in {second}.columns]",
        f"    _cmp_faltan_f = [_c for _c in {filter_columns!r} if _c not in {second}.columns]",
        "    if _cmp_faltan:",
        "        _cmp_problema = {'tipo': 'columna', 'columna': _cmp_faltan[0]}",
        "    elif _cmp_faltan_f:",
        "        _cmp_problema = {'tipo': 'filtro', 'columna': _cmp_faltan_f[0]}",
    ]


def compare_lines(variable, filters, selection, date_columns=(), notices=True, row_cap_notice=True):
    """Lines that leave `_cmp_problema` (see _check_lines) and `_cmp_xl`: the
    NUMERIC comparison (None when there is a problem) - the dimension as
    index (named the dimension's header), columns [label 1, label 2,
    Diferencia, % variación (0-100, NaN without a base), Cambio, Estado],
    every group ordered by |Diferencia| (largest first) and the "Total
    general" row last. `_filtrado` (the board's filtered rows) is kept as it
    was. Notices with NOTICE_PREFIX when `notices` (the "muestro los 199"
    one only with `row_cap_notice`: the Excel brings every group)."""
    l1, l2 = selection["labels"]
    dim_label = selection["dim_label"]
    dimension = selection["dimension"]
    sources = [variable, variable]
    if selection["mode"] == "file":
        sources = [SECOND_VARIABLE, variable] if selection["swap"] else [variable, SECOND_VARIABLE]
    body = [
        "_cmp_nada = object()",
        "_cmp_antes = globals().get('_filtrado', _cmp_nada)",
        *cut_lines(1, sources[0], filters, selection, date_columns),
        *cut_lines(2, sources[1], filters, selection, date_columns),
        "if _cmp_antes is _cmp_nada:",
        "    globals().pop('_filtrado', None)",
        "else:",
        "    _filtrado = _cmp_antes",
        "_cmp_t = pd.DataFrame({'_1': _cmp_g1, '_2': _cmp_g2})",
        f"_cmp_est = pd.Series(np.where(_cmp_t['_1'].isna(), {NEW!r}, np.where(_cmp_t['_2'].isna(), {GONE!r}, {BOTH!r})), "
        "index=_cmp_t.index, dtype=object)",
        "_cmp_t = _cmp_t.fillna(0.0).astype(float)",
        # Exact values: 6 decimals only drop the float noise (0.1 + 0.2).
        "_cmp_d = (_cmp_t['_2'] - _cmp_t['_1']).round(6)",
        # A base that is 0 after dropping the float noise has no % ("—").
        "_cmp_p = (_cmp_d / _cmp_t['_1'].abs() * 100).where(_cmp_t['_1'].round(6) != 0)",
        f"_cmp_signo = lambda _x: {UP!r} if _x > 0 else ({DOWN!r} if _x < 0 else {SAME!r})",
        "_cmp_cambio = _cmp_d.map(_cmp_signo).astype(object)",
        "_cmp_orden = sorted(_cmp_t.index, key=lambda _k: (-abs(float(_cmp_d[_k])), str(_k)))",
        "_cmp_tot1 = float(_cmp_t['_1'].sum())",
        "_cmp_tot2 = float(_cmp_t['_2'].sum())",
        "_cmp_totd = round(_cmp_tot2 - _cmp_tot1, 6)",
        "_cmp_totp = _cmp_totd / abs(_cmp_tot1) * 100 if round(_cmp_tot1, 6) != 0 else float('nan')",
        f"_cmp_cols = {[l1, l2, *FIXED_COLUMNS]!r}",
        "_cmp_xl = pd.DataFrame({_cmp_cols[0]: _cmp_t['_1'], _cmp_cols[1]: _cmp_t['_2'], _cmp_cols[2]: _cmp_d, "
        "_cmp_cols[3]: _cmp_p, _cmp_cols[4]: _cmp_cambio, _cmp_cols[5]: _cmp_est}, columns=_cmp_cols).reindex(_cmp_orden)",
        "_cmp_xl = pd.concat([_cmp_xl, pd.DataFrame([[_cmp_tot1, _cmp_tot2, _cmp_totd, _cmp_totp, _cmp_signo(_cmp_totd), '']], "
        f"columns=_cmp_cols, index=[{MARGIN_LABEL!r}])])",
        f"_cmp_xl.index.name = {dim_label!r}",
    ]
    for col in (l1, l2, DIFF_LABEL, PCT_LABEL):
        body.append(f"_cmp_xl[{col!r}] = _cmp_xl[{col!r}].astype(float)")
    if notices:
        value = selection["value"]
        body += [
            f"_cmp_n = int((_cmp_est == {NEW!r}).sum())",
            "if _cmp_n:",
            "    " + _say(("str(_cmp_n)",), ("(' valor de ' if _cmp_n == 1 else ' valores de ')",),
                          f"{dimension} ", ("('solo está' if _cmp_n == 1 else 'solo están')",), f" en «{l2}» ({NEW})."),
            f"_cmp_n = int((_cmp_est == {GONE!r}).sum())",
            "if _cmp_n:",
            "    " + _say(("str(_cmp_n)",), ("(' valor de ' if _cmp_n == 1 else ' valores de ')",),
                          f"{dimension} ", ("('solo está' if _cmp_n == 1 else 'solo están')",), f" en «{l1}» ({GONE})."),
        ]
        if value is not None:
            for n, label in ((1, l1), (2, l2)):
                body += [
                    f"if _cmp_sin{n}:",
                    "    " + _say(f"En «{label}», ", (f"str(_cmp_sin{n})",),
                                  (f"(' celda' if _cmp_sin{n} == 1 else ' celdas')",), f" de «{value}» ",
                                  (f"('no es número: cuenta como vacía.' if _cmp_sin{n} == 1 "
                                   "else 'no son número: cuentan como vacías.')",)),
                ]
        if selection["mode"] == "dates":
            body += [
                "if _cmp_sinf:",
                "    " + _say(("str(_cmp_sinf)",), ("(' fila' if _cmp_sinf == 1 else ' filas')",),
                              f" sin fecha reconocible en «{selection['date_column']}» ",
                              ("('quedó' if _cmp_sinf == 1 else 'quedaron')",), " fuera de los dos periodos."),
            ]
        if row_cap_notice:
            body += [
                f"if len(_cmp_t) > {COMPARE_MAX_ROWS}:",
                "    " + _say("Hay ", ("str(len(_cmp_t))",), f" valores de {dimension}; muestro los {COMPARE_MAX_ROWS} "
                              "que más cambiaron. El Excel trae todos."),
            ]
    return ["_cmp_xl = None"] + _check_lines(selection, filters) + ["if _cmp_problema is None:"] + _indent(body)


def _summary_lines(selection):
    """Prints SUMMARY_PREFIX + JSON: how many groups are new / gone / in
    both, the totals and their difference (None when not finite)."""
    return [
        "import json as _cmp_json",
        "import math as _cmp_math",
        "_cmp_fin = lambda _x: float(_x) if _cmp_math.isfinite(float(_x)) else None",
        f"print({SUMMARY_PREFIX!r} + _cmp_json.dumps({{"
        f"'nuevos': int((_cmp_est == {NEW!r}).sum()), 'yaNoEstan': int((_cmp_est == {GONE!r}).sum()), "
        f"'enAmbos': int((_cmp_est == {BOTH!r}).sum()), 'grupos': int(len(_cmp_t)), "
        "'total1': _cmp_fin(_cmp_tot1), 'total2': _cmp_fin(_cmp_tot2), 'diferencia': _cmp_fin(_cmp_totd), "
        f"'variacion': _cmp_fin(_cmp_totp), 'dinero': {is_money(selection)!r}, 'etiquetas': {selection['labels']!r}, "
        f"'mostrados': min(int(len(_cmp_t)), {COMPARE_MAX_ROWS})}}, ensure_ascii=False))",
    ]


def _display_lines(selection):
    """`_vista`: the first COMPARE_MAX_ROWS groups + "Total general", values
    in pesos (money) or Spanish numbers, % with the tables' helper and "—"
    without a base. One header row (the dimension in its first cell)."""
    l1, l2 = selection["labels"]
    money = is_money(selection)
    lines = DISPLAY_HELPER_LINES + [
        f"_vista = pd.concat([_cmp_xl.iloc[:-1].iloc[:{COMPARE_MAX_ROWS}], _cmp_xl.iloc[-1:]]).astype(object)",
    ]
    for col in (l1, l2, DIFF_LABEL):
        expr = _money_format_expr(f"_vista[{col!r}]") if money else f"_vista[{col!r}].map(_num_es)"
        lines.append(f"_vista[{col!r}] = {expr}")
    lines += [
        f"_vista[{PCT_LABEL!r}] = _vista[{PCT_LABEL!r}].map(lambda _x: {NO_BASE!r} if _vacia(_x) or _x is None else _pct_es(_x))",
        "_vista.columns.name = _vista.index.name",
        "_vista.index.name = None",
    ]
    return lines


def _scratch():
    return COMPARE_SCRATCH + tuple(n for n in PIVOT_SCRATCH if n != "_vista") + DISPLAY_SCRATCH


def build_compare_code(variable, filters, selection, date_columns=()):
    """Screen code of «Comparar cortes»: the problem marker (PROBLEM_PREFIX
    + JSON) or the comparison (`_vista`, the cell's value), its notices and
    the SUMMARY_PREFIX line. Nothing stays in the session."""
    inner = compare_lines(variable, filters, selection, date_columns)
    inner += ["if _cmp_problema is not None:"] + _indent(
        ["import json as _cmp_json", f"print({PROBLEM_PREFIX!r} + _cmp_json.dumps(_cmp_problema, ensure_ascii=False))"]
    )
    inner += ["else:"] + _indent(_summary_lines(selection) + _display_lines(selection))
    lines = ["try:"] + _indent(inner) + [
        "except BaseException:",
        "    globals().pop('_vista', None)",
        "    raise",
        "finally:",
        f"    {scratch_cleanup_line(_scratch())}",
        "globals().pop('_vista', None)",
    ]
    return "\n".join(lines)


def build_compare_export_code(variable, filters, selection, date_columns=()):
    """Excel code: leaves `_xl_cmp` (the numeric comparison with every
    group), `_xl_cmp_problema` and `_xl_cmp_columnas` (how the second
    file's columns were matched, file mode) for run_and_collect."""
    inner = compare_lines(variable, filters, selection, date_columns, row_cap_notice=False) + [
        "_xl_cmp = None if _cmp_xl is None else _cmp_xl.reset_index()",
        "_xl_cmp_problema = _cmp_problema",
        "_xl_cmp_columnas = None",
    ]
    if selection["mode"] == "file":
        inner += [
            f"if {SECOND_VARIABLE!r} in globals():",
            f"    _xl_cmp_columnas = dict({SECOND_VARIABLE}.attrs.get('sico_columnas') or {{}})",
        ]
    lines = ["try:"] + _indent(inner) + [
        "except BaseException:",
        f"    {scratch_cleanup_line(EXPORT_OBJECTS)}",
        "    raise",
        "finally:",
        f"    {scratch_cleanup_line(_scratch() + ('_vista',))}",
        "_xl_cmp_problema",
    ]
    return "\n".join(lines)



def board_compare_lines(variable, filters, selection, frame_name, problem_name, date_columns=()):
    """Lines for one «Mi tablero» piece: `frame_name` = the numeric
    comparison (reset index, dimension first) or None, `problem_name` =
    `_cmp_problema`. No notices; helpers are removed by the board."""
    return compare_lines(variable, filters, selection, date_columns, notices=False) + [
        f"{frame_name} = None if _cmp_xl is None else _cmp_xl.reset_index()",
        f"{problem_name} = _cmp_problema",
    ]


def problem_message(problem):
    """(HTTP status, plain message) of a `_cmp_problema`."""
    kind = (problem or {}).get("tipo")
    column = (problem or {}).get("columna")
    if kind == "sin_corte_2":
        return 409, SECOND_FILE_LOST
    if kind == "columna":
        return 400, f"La columna «{column}» no está en el segundo archivo."
    if kind == "filtro":
        return 400, f"El filtro de «{column}» usa una columna que no está en el segundo archivo: quítalo para comparar."
    return 400, "No se pudo comparar."



def explain(selection):
    """Plain words under the table."""
    l1, l2 = selection["labels"]
    what = "la cantidad de filas" if selection["value"] is None else f"la suma de {selection['value']}"
    return (
        f"Cada fila es un valor de {selection['dimension']}: {what} en «{l1}» y en «{l2}». "
        f"«{DIFF_LABEL}» es «{l2}» menos «{l1}»; «{PCT_LABEL}» es esa diferencia sobre «{l1}» "
        f"(«{NO_BASE}» si en «{l1}» era cero). «{NEW}»: solo está en «{l2}»; «{GONE}»: solo estaba en «{l1}». "
        f"La última fila, «{MARGIN_LABEL}», es la de todas las filas."
    )
