"""«Explicar este cambio» (historia 13-5): dónde se movió la cifra entre los
dos cortes de una comparación (13-4).

Recibe los dos «lados» de la comparación, cada uno {variable, filters,
label}: dos archivos = dos variables; dos periodos = la misma variable con
filtros de fecha distintos. Para cada columna de agrupación reparte la
diferencia total entre sus valores (cuánto subió o bajó cada uno, qué parte
del cambio representa y qué tan concentrado está el movimiento). No usa IA
ni da causas: describe los datos.

Mismos principios que table_builder.py: el código pandas se arma aquí como
texto y se ejecuta en el worker; columnas, valores, etiquetas y variables
entran solo con repr() (la variable, además, debe ser un identificador). Las
claves de grupo son las de las tablas (_norm, blanco -> «(vacío)»). Nada
queda en la sesión.
"""
import keyword

from app.notebook.table_builder import (
    PIVOT_SCRATCH,
    _KEY_LINE,
    _NORMALIZER_LINE,
    _filter_lines,
    normalize_filters,
    scratch_cleanup_line,
)

EXPLAIN_AGGS = ("sum", "count")
# Columnas que se analizan como máximo (en el orden recibido).
MAX_DIMENSIONS = 15
# Una columna con más valores distintos que esto no se analiza.
MAX_GROUPS = 500
# Subidas y bajadas que se muestran por columna.
TOP_CHANGES = 5
MAX_LABEL = 40
# Largo máximo del valor que concentra el movimiento en el resumen (stdout
# tiene un límite de caracteres; un texto libre largo lo rompería).
MAX_LEADER_TEXT = 120
# Campos de cada subida/bajada (una fila del valor de la celda).
ROW_FIELDS = ("column", "kind", "group", "before", "after", "change", "share", "pct", "state")

# Marcadores de stdout (los saca la ruta).
RESULT_PREFIX = "EXPLICA="
PROBLEM_PREFIX = "EXPLICA_PROBLEMA="

MEAN_MESSAGE = "Con promedio no se puede repartir el cambio; usa Suma o Conteo."
REASON_SINGLE = "tiene un solo valor"
REASON_TOO_MANY = "tiene demasiados valores distintos"
REASON_LIMIT = f"solo se analizan {MAX_DIMENSIONS} columnas"
REASON_NO_ROWS = "no tiene filas en ninguno de los dos cortes"

# Auxiliares que el código deja en la sesión: se borran al final.
EXPLAIN_SCRATCH = (
    "_lado_a", "_lado_b", "_exp_problema", "_exp_faltan", "_exp_valor", "_exp_sin", "_exp_va", "_exp_vb",
    "_exp_sin_a", "_exp_sin_b", "_exp_tot_a", "_exp_tot_b", "_exp_cambio", "_exp_cols", "_exp_omit",
    "_exp_col", "_exp_ka", "_exp_kb", "_exp_n", "_exp_t", "_exp_en_a", "_exp_en_b", "_exp_mov", "_exp_dir",
    "_exp_grupo", "_exp_lider", "_exp_sube", "_exp_baja", "_exp_mostrado", "_exp_balance", "_exp_maxmov",
    "_exp_c", "_exp_filas", "_exp_json", "_exp_math", "_exp_fin", "_exp_r", "_exp_k", "_exp_salida",
    "_exp_num",
)


class ExplainChangeError(ValueError):
    """La petición no se puede explicar (mensaje en español llano)."""


def _side(raw, default_label):
    """{variable, filters (canónicos), label} de un lado, o ExplainChangeError."""
    if not isinstance(raw, dict):
        raise ExplainChangeError("Faltan los dos cortes de la comparación.")
    variable = raw.get("variable")
    if not isinstance(variable, str) or not variable.isidentifier() or keyword.iskeyword(variable):
        raise ExplainChangeError("Falta la variable del DataFrame.")
    try:
        filters = normalize_filters(raw.get("filters") or [])
    except ValueError as exc:
        raise ExplainChangeError("Los filtros no son válidos.") from exc
    label = raw.get("label")
    if label is not None and not isinstance(label, str):
        raise ExplainChangeError("Los nombres de los cortes no son válidos.")
    label = (label or "").strip()[:MAX_LABEL] or default_label
    return {"variable": variable, "filters": filters, "label": label}


def validate_explain(payload):
    """La petición validada: {before, after, values, agg, dimensions,
    skipped (las que pasan de MAX_DIMENSIONS: no viajan por stdout, la ruta
    las añade con assemble)}. ExplainChangeError si no."""
    if not isinstance(payload, dict):
        raise ExplainChangeError("La petición no es válida.")
    agg = payload.get("agg") or "sum"
    if agg == "mean":
        raise ExplainChangeError(MEAN_MESSAGE)
    if agg not in EXPLAIN_AGGS:
        raise ExplainChangeError("Solo se puede explicar una Suma o un Conteo.")
    before = _side(payload.get("before"), "Corte 1")
    after = _side(payload.get("after"), "Corte 2")
    if before["label"] == after["label"]:
        before["label"], after["label"] = f"{before['label']} (1)", f"{after['label']} (2)"
    values = payload.get("valueColumns")
    if values is None:
        values = []
    if not isinstance(values, list) or not all(isinstance(v, str) and v.strip() for v in values):
        raise ExplainChangeError("Las columnas de valor no son válidas.")
    values = list(dict.fromkeys(values))
    if agg == "count":
        values = []
    elif not values:
        raise ExplainChangeError("Falta la columna de valor, o usa Conteo.")
    dimensions = payload.get("dimensions")
    if not isinstance(dimensions, list) or not all(isinstance(d, str) and d.strip() for d in dimensions):
        raise ExplainChangeError("Las columnas para explicar no son válidas.")
    dimensions = [d for d in dict.fromkeys(dimensions) if d not in values]
    if not dimensions:
        raise ExplainChangeError(
            "No hay columnas para explicar el cambio: marca en el paso 2 alguna columna como agrupación."
        )
    skipped = [{"column": d, "reason": REASON_LIMIT} for d in dimensions[MAX_DIMENSIONS:]]
    return {
        "before": before,
        "after": after,
        "values": values,
        "agg": agg,
        "dimensions": dimensions[:MAX_DIMENSIONS],
        "skipped": skipped,
    }


def _indent(lines, prefix="    "):
    return [prefix + line for line in lines]


def _check_lines(request):
    """Deja `_exp_problema`: None, {"tipo": "sin_datos", "variable",
    "etiqueta"} (la variable no está en la sesión) o {"tipo": "columna",
    "columna", "etiqueta"} (una columna de valor o de filtro no está en ese
    corte - nunca se ignora en silencio)."""
    lines = ["_exp_problema = None"]
    for side in (request["before"], request["after"]):
        variable, label = side["variable"], side["label"]
        needed = list(dict.fromkeys(request["values"] + [f["column"] for f in side["filters"]]))
        lines += [
            "if _exp_problema is None:",
            f"    if {variable!r} not in globals():",
            f"        _exp_problema = {{'tipo': 'sin_datos', 'variable': {variable!r}, 'etiqueta': {label!r}}}",
            "    else:",
            f"        _exp_faltan = [_c for _c in {needed!r} if _c not in {variable}.columns]",
            "        if _exp_faltan:",
            f"            _exp_problema = {{'tipo': 'columna', 'columna': _exp_faltan[0], 'etiqueta': {label!r}}}",
        ]
    return lines


def _value_lines(request):
    """`_exp_valor(lado)`: el valor de cada fila (suma de las columnas de
    valor, texto -> no cuenta; 1 por fila en un conteo) y `_exp_sin(lado)`:
    celdas no vacías que no son número (infinito tampoco cuenta: «inf» en
    una celda no es una cifra)."""
    values = request["values"]
    if not values:
        return [
            "_exp_valor = lambda _d: pd.Series(1.0, index=_d.index)",
            "_exp_sin = lambda _d: 0",
        ]
    return [
        "_exp_num = lambda _s: pd.to_numeric(_s, errors='coerce').replace([float('inf'), float('-inf')], float('nan'))",
        f"_exp_valor = lambda _d: _d[{values!r}].apply(_exp_num).sum(axis=1).astype(float)",
        "_exp_sin = lambda _d: int(sum(int((_exp_num(_d[_c]).isna() & _d[_c].notna() "
        f"& _d[_c].astype(str).str.strip().ne('')).sum()) for _c in {values!r}))",
    ]


def _body_lines(request):
    before, after = request["before"], request["after"]
    la, lb = before["label"], after["label"]
    lines_a, source_a = _filter_lines(before["variable"], before["filters"])
    lines_b, source_b = _filter_lines(after["variable"], after["filters"])
    lines = list(lines_a) + [f"_lado_a = {source_a}"] + list(lines_b) + [f"_lado_b = {source_b}"]
    lines += [_NORMALIZER_LINE, _KEY_LINE] + _value_lines(request)
    lines += [
        "import json as _exp_json",
        "import math as _exp_math",
        "_exp_fin = lambda _x: (float(_x) if _exp_math.isfinite(float(_x)) else None) if _x is not None else None",
        "_exp_va = _exp_valor(_lado_a)",
        "_exp_vb = _exp_valor(_lado_b)",
        "_exp_sin_a = _exp_sin(_lado_a)",
        "_exp_sin_b = _exp_sin(_lado_b)",
        "_exp_tot_a = round(float(_exp_va.sum()), 6)",
        "_exp_tot_b = round(float(_exp_vb.sum()), 6)",
        "_exp_cambio = round(_exp_tot_b - _exp_tot_a, 6)",
        "_exp_cols = []",
        "_exp_omit = []",
        f"for _exp_col in {request['dimensions']!r}:",
        "    if _exp_col not in _lado_a.columns or _exp_col not in _lado_b.columns:",
        f"        _exp_omit.append({{'column': _exp_col, 'reason': 'no está en el corte «' + "
        f"({la!r} if _exp_col not in _lado_a.columns else {lb!r}) + '»'}})",
        "        continue",
        # _clave una vez por valor distinto (no por fila): archivos grandes.
        "    _exp_ka = _lado_a[_exp_col].map(_norm)",
        "    _exp_ka = _exp_ka.map({_s: _clave(_s, ()) for _s in set(_exp_ka)})",
        "    _exp_kb = _lado_b[_exp_col].map(_norm)",
        "    _exp_kb = _exp_kb.map({_s: _clave(_s, ()) for _s in set(_exp_kb)})",
        "    _exp_n = len(set(_exp_ka.tolist()) | set(_exp_kb.tolist()))",
        f"    if _exp_n > {MAX_GROUPS}:",
        f"        _exp_omit.append({{'column': _exp_col, 'reason': {REASON_TOO_MANY!r}}})",
        "        continue",
        "    if _exp_n == 0:",
        f"        _exp_omit.append({{'column': _exp_col, 'reason': {REASON_NO_ROWS!r}}})",
        "        continue",
        "    if _exp_n == 1:",
        f"        _exp_omit.append({{'column': _exp_col, 'reason': {REASON_SINGLE!r}}})",
        "        continue",
        "    _exp_t = pd.DataFrame({'a': _exp_va.groupby(_exp_ka, sort=False).sum(), "
        "'b': _exp_vb.groupby(_exp_kb, sort=False).sum()})",
        "    _exp_en_a = _exp_t['a'].notna()",
        "    _exp_en_b = _exp_t['b'].notna()",
        "    _exp_t = _exp_t.fillna(0.0).astype(float)",
        "    _exp_t['d'] = (_exp_t['b'] - _exp_t['a']).round(6)",
        "    _exp_mov = round(float(_exp_t['d'].abs().sum()), 6)",
        "    _exp_cols.append({'column': _exp_col, 't': _exp_t, 'en_a': _exp_en_a, 'en_b': _exp_en_b, "
        "'mov': _exp_mov, 'n': _exp_n})",
        # Movimiento de referencia: el de la columna que más se movió.
        "_exp_maxmov = max([_exp_c['mov'] for _exp_c in _exp_cols], default=0.0)",
        "_exp_balance = abs(_exp_cambio) < 0.5 or abs(_exp_cambio) < 0.01 * _exp_maxmov",
        "_exp_dir = 1.0 if _exp_cambio > 0 else (-1.0 if _exp_cambio < 0 else 0.0)",
        "def _exp_grupo(_c, _k):",
        "    _r = _c['t'].loc[_k]",
        "    return {'group': str(_k), 'before': _exp_fin(_r['a']), 'after': _exp_fin(_r['b']), "
        "'change': _exp_fin(_r['d']), "
        "'share': None if _exp_balance else _exp_fin(_r['d'] / _exp_cambio * 100), "
        "'pct': _exp_fin(_r['d'] / abs(_r['a']) * 100) if round(float(_r['a']), 6) != 0 else None, "
        "'state': 'nuevo' if not bool(_c['en_a'].loc[_k]) else ('ya_no_esta' if not bool(_c['en_b'].loc[_k]) else 'ambos')}",
        "_exp_salida = []",
        "_exp_filas = []",
        "for _exp_c in _exp_cols:",
        "    _exp_t = _exp_c['t']",
        "    _exp_k = sorted(_exp_t.index, key=lambda _x: str(_x))",
        "    _exp_sube = sorted([_x for _x in _exp_k if _exp_t.at[_x, 'd'] > 0], key=lambda _x: -_exp_t.at[_x, 'd'])"
        f"[:{TOP_CHANGES}]",
        "    _exp_baja = sorted([_x for _x in _exp_k if _exp_t.at[_x, 'd'] < 0], key=lambda _x: _exp_t.at[_x, 'd'])"
        f"[:{TOP_CHANGES}]",
        # Concentración: el mayor cambio de un solo valor en el sentido del
        # total sobre la suma de los cambios absolutos (con el total en cero
        # o compensado, el mayor cambio absoluto).
        "    if _exp_c['mov'] == 0:",
        "        _exp_lider, _exp_r = None, None",
        "    else:",
        "        if _exp_dir == 0 or _exp_balance:",
        "            _exp_lider = max(_exp_k, key=lambda _x: abs(_exp_t.at[_x, 'd']))",
        "            _exp_r = abs(_exp_t.at[_exp_lider, 'd']) / _exp_c['mov']",
        "        else:",
        "            _exp_lider = max(_exp_k, key=lambda _x: _exp_dir * _exp_t.at[_x, 'd'])",
        "            _exp_r = max(_exp_dir * _exp_t.at[_exp_lider, 'd'], 0.0) / _exp_c['mov']",
        "    _exp_mostrado = [_exp_grupo(_exp_c, _x) for _x in _exp_sube] + [_exp_grupo(_exp_c, _x) for _x in _exp_baja]",
        "    _exp_filas += [dict(_g, column=_exp_c['column'], kind='up' if _g['change'] > 0 else 'down') "
        "for _g in _exp_mostrado]",
        "    _exp_salida.append({'column': _exp_c['column'], "
        "'concentration': None if _exp_r is None else _exp_fin(round(_exp_r * 100, 6)), "
        "'groups': int(_exp_c['n']), 'movement': _exp_fin(_exp_c['mov']), "
        f"'leader': None if _exp_lider is None else {{'group': str(_exp_lider)[:{MAX_LEADER_TEXT}], "
        "'change': _exp_fin(_exp_t.at[_exp_lider, 'd'])}, "
        "'rest': {'groups': int(len(_exp_k) - len(_exp_mostrado)), "
        "'change': _exp_fin(round(_exp_cambio - sum(_g['change'] for _g in _exp_mostrado), 6))}})",
        "_exp_salida.sort(key=lambda _c: (-(_c['concentration'] if _c['concentration'] is not None else -1.0), "
        "-_c['groups']))",
        f"print({RESULT_PREFIX!r} + _exp_json.dumps({{"
        "'before': _exp_fin(_exp_tot_a), 'after': _exp_fin(_exp_tot_b), 'change': _exp_fin(_exp_cambio), "
        "'changePct': _exp_fin(_exp_cambio / abs(_exp_tot_a) * 100) if _exp_tot_a != 0 else None, "
        "'balanced': bool(_exp_balance and _exp_maxmov > 0), "
        "'noChange': bool(_exp_cambio == 0 and _exp_maxmov == 0 and _exp_cols), "
        "'dimensions': _exp_salida, 'skipped': _exp_omit, "
        f"'labels': {[la, lb]!r}, 'notNumber': [_exp_sin_a, _exp_sin_b]}}, ensure_ascii=False))",
        # Las subidas y bajadas viajan como el valor de la celda (records):
        # en stdout no caben (límite de caracteres).
        f"_exp_vista = pd.DataFrame(_exp_filas, columns={list(ROW_FIELDS)!r})",
    ]
    return lines


def build_explain_change_code(before, after, value_columns, agg, dimensions):
    """Código de «Explicar este cambio». `before`/`after`: {variable,
    filters, label}. Imprime PROBLEM_PREFIX + JSON (falta la variable o una
    columna) o RESULT_PREFIX + JSON con la explicación (no finitos -> null).
    Nada queda en la sesión. ExplainChangeError si la petición no sirve."""
    request = validate_explain({
        "before": before, "after": after, "valueColumns": value_columns, "agg": agg, "dimensions": dimensions,
    })
    return build_code_for(request)


def build_code_for(request):
    """Código de una petición ya validada (validate_explain)."""
    inner = _check_lines(request) + ["if _exp_problema is not None:"] + _indent([
        "import json as _exp_json",
        f"print({PROBLEM_PREFIX!r} + _exp_json.dumps(_exp_problema, ensure_ascii=False))",
    ]) + ["else:"] + _indent(_body_lines(request))
    lines = ["try:"] + _indent(inner) + [
        "except BaseException:",
        "    globals().pop('_exp_vista', None)",
        "    raise",
        "finally:",
        f"    {scratch_cleanup_line(EXPLAIN_SCRATCH + PIVOT_SCRATCH)}",
        # Última expresión: el valor de la celda, que así tampoco queda.
        "globals().pop('_exp_vista', None)",
    ]
    return "\n".join(lines)


def problem_message(problem, second_variable=None):
    """(estado HTTP, mensaje llano) de un `_exp_problema`."""
    kind = (problem or {}).get("tipo")
    label = (problem or {}).get("etiqueta") or ""
    if kind == "sin_datos":
        if second_variable and problem.get("variable") == second_variable:
            return 409, "Vuelve a subir el segundo archivo en Comparar cortes."
        return 409, "La sesión se reinició, vuelve a subir el archivo."
    if kind == "columna":
        return 400, f"La columna «{problem.get('columna')}» no está en el corte «{label}»."
    return 400, "No se pudo explicar el cambio."


def assemble(summary, records, extra_skipped=()):
    """La respuesta de la ruta: el resumen (RESULT_PREFIX) con las subidas y
    bajadas de cada columna (records del valor de la celda) en su sitio, y
    tras las omitidas del código las que pasaron de MAX_DIMENSIONS
    (`extra_skipped`, de validate_explain: así no ocupan stdout)."""
    by_column = {}
    for row in records or []:
        group = {k: row.get(k) for k in ROW_FIELDS if k not in ("column", "kind")}
        side = "ups" if row.get("kind") == "up" else "downs"
        by_column.setdefault(row.get("column"), {"ups": [], "downs": []})[side].append(group)
    dimensions = []
    for dim in summary.get("dimensions") or []:
        found = by_column.get(dim.get("column"), {"ups": [], "downs": []})
        dimensions.append({**dim, "ups": found["ups"], "downs": found["downs"]})
    skipped = list(summary.get("skipped") or []) + [dict(s) for s in extra_skipped or ()]
    return {**summary, "dimensions": dimensions, "skipped": skipped}
