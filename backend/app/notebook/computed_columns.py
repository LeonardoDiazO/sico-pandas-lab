"""Columnas calculadas guiadas (historia 13-6).

La contadora arma cifras que el archivo no trae («Saldo − Abono», «Descuento
como % de Venta», días vencidos) eligiendo una fórmula de una lista cerrada y
sus columnas. Nada se evalúa como texto: `op` elige una plantilla fija y las
columnas, nombres y fechas entran al código pandas solo con repr().

La columna se crea en el DataFrame de la sesión (por eso sirve en filtros,
tablas, tablero, «Ver las filas» y Excel). Aplicar es todo o nada e
idempotente: se recibe siempre la lista completa, todo se calcula en
`_cc_nuevas` y solo al final se reemplazan las calculadas anteriores de una
vez. Lo que no se puede calcular queda vacío (NaN), nunca inf.
"""
import datetime
import re

from app.notebook.compare_builder import SECOND_VARIABLE
from app.notebook.table_builder import (
    COUNT_COLUMN,
    EMPTY_GROUP_LABEL,
    MARGIN_LABEL,
    _DATE_PARSER_LINES,
    scratch_cleanup_line,
)

OPS = ("subtract", "add", "divide", "percent", "days")
UNTIL_KINDS = ("today", "date", "column")
ROLES = ("metrica", "dimension")
MAX_COMPUTED = 20
MAX_NAME = 60
RESERVED_NAMES = (MARGIN_LABEL, COUNT_COLUMN, "Otros", EMPTY_GROUP_LABEL)

# Marcadores de stdout (los quita la ruta).
NOTE_PREFIX = "NOTA="
SECOND_NOTE_PREFIX = "NOTA_SEGUNDO="
SECOND_CREATED_PREFIX = "SEGUNDO_CREADAS="
# En los attrs del segundo corte: las calculadas que se le crearon (solo esas
# se quitan al volver a aplicar; una columna propia del archivo nunca).
CREATED_ATTR = "sico_calculadas"

SCRATCH = (
    "_cc_nuevas", "_cc_nuevas2", "_cc_a", "_cc_b", "_cc_ra", "_cc_rb", "_cc_ini", "_cc_fin", "_cc_r",
    "_cc_n", "_cc_json", "_cc_vista", "_cc_fmt", "_cc_base2", "_cc_previas2",
    "_sin_tz", "_a_fecha", "_a_fecha_crudo",
)

# Saltos de línea, tabulaciones y demás caracteres de control.
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")

_SYMBOLS = {"subtract": "−", "add": "+", "divide": "÷"}


def name_key(name):
    """Dos nombres son el mismo sin importar mayúsculas ni espacios de borde."""
    return str(name).strip().casefold()


def _fecha_texto(iso):
    return datetime.date.fromisoformat(iso).strftime("%d/%m/%Y")


def _valid_iso(value):
    if not isinstance(value, str):
        return False
    try:
        datetime.date.fromisoformat(value)
    except ValueError:
        return False
    return len(value) == 10


def name_problem(name, taken):
    """Por qué `name` no sirve como nombre de una calculada (o None).
    `taken`: los nombres que ya existen (columnas del archivo y las demás
    calculadas). Los mismos textos que muestra la pantalla."""
    if not isinstance(name, str) or not name.strip():
        return "Escribe un nombre para la columna."
    if len(name.strip()) > MAX_NAME:
        return f"El nombre puede tener como máximo {MAX_NAME} caracteres."
    if _CONTROL.search(name):
        return "El nombre no puede tener saltos de línea ni tabulaciones."
    key = name_key(name)
    for reserved in RESERVED_NAMES:
        if key == name_key(reserved):
            return f"«{reserved}» es un nombre que usan las tablas: elige otro."
    for other in taken:
        if key == name_key(other):
            return f"Ya hay una columna llamada «{str(other).strip()}»: elige otro nombre."
    return None


def normalize_definitions(defs, base_columns, today=None):
    """La lista de calculadas validada y en forma canónica, o ValueError con
    un mensaje llano. `base_columns`: nombres de las columnas del archivo.
    Cada definición: {name, op, a, b?, until?: {kind, date?, column?}, role,
    money}. Una calculada puede usar las del archivo y las anteriores de la
    lista (nunca una posterior ni a sí misma). `today` no se usa aquí (la
    ruta ya lo validó); se acepta para no cambiar la firma."""
    if not isinstance(defs, list):
        raise ValueError("La lista de columnas calculadas no es válida.")
    if len(defs) > MAX_COMPUTED:
        raise ValueError(f"Puedes tener como máximo {MAX_COMPUTED} columnas calculadas.")
    base = [str(c) for c in base_columns]
    available = list(base)
    out = []
    for raw in defs:
        if not isinstance(raw, dict):
            raise ValueError("La lista de columnas calculadas no es válida.")
        name = raw.get("name")
        problem = name_problem(name, available)
        if problem:
            raise ValueError(problem)
        name = name.strip()
        op = raw.get("op")
        if op not in OPS:
            raise ValueError("La fórmula no es válida.")
        a = raw.get("a")
        if not isinstance(a, str) or a not in available:
            raise ValueError(f"La columna «{a}» no está en el archivo. Vuelve a elegirla.")
        definition = {"name": name, "op": op, "a": a}
        if op == "days":
            until = raw.get("until") if isinstance(raw.get("until"), dict) else {"kind": "today"}
            kind = until.get("kind")
            if kind not in UNTIL_KINDS:
                raise ValueError("Falta elegir hasta qué fecha se cuentan los días.")
            if kind == "date":
                if not _valid_iso(until.get("date")):
                    raise ValueError("La fecha de corte no es válida.")
                definition["until"] = {"kind": "date", "date": until["date"]}
            elif kind == "column":
                column = until.get("column")
                if not isinstance(column, str) or column not in available:
                    raise ValueError(f"La columna «{column}» no está en el archivo. Vuelve a elegirla.")
                if column == a:
                    raise ValueError("Elige dos columnas de fecha distintas.")
                definition["until"] = {"kind": "column", "column": column}
            else:
                definition["until"] = {"kind": "today"}
        else:
            b = raw.get("b")
            if not isinstance(b, str) or b not in available:
                raise ValueError(f"La columna «{b}» no está en el archivo. Vuelve a elegirla.")
            if b == a:
                raise ValueError("Elige dos columnas distintas.")
            definition["b"] = b
        role = raw.get("role", "metrica")
        if role not in ROLES:
            raise ValueError("El uso de la columna no es válido.")
        money = raw.get("money", False)
        if not isinstance(money, bool):
            raise ValueError("La marca «Es dinero» no es válida.")
        definition["role"] = role
        definition["money"] = money
        out.append(definition)
        available.append(name)
    return out


def operands(definition):
    """Las columnas que usa una calculada (en orden)."""
    if definition["op"] == "days":
        until = definition.get("until") or {}
        return [definition["a"]] + ([until["column"]] if until.get("kind") == "column" else [])
    return [definition["a"], definition["b"]]


def describe_definition(definition, today=None):
    """La fórmula en palabras: «Saldo − Valor», «Valor Descuento como % de
    Valor Gravado», «Días desde F.Vencto hasta hoy (02/12/2026)»."""
    op, a = definition["op"], definition["a"]
    if op in _SYMBOLS:
        return f"{a} {_SYMBOLS[op]} {definition['b']}"
    if op == "percent":
        return f"{a} como % de {definition['b']}"
    until = definition.get("until") or {"kind": "today"}
    if until["kind"] == "column":
        return f"Días desde {a} hasta {until['column']}"
    if until["kind"] == "date":
        return f"Días desde {a} hasta el {_fecha_texto(until['date'])}"
    return f"Días desde {a} hasta hoy" + (f" ({_fecha_texto(today)})" if _valid_iso(today) else "")


def profile_entry(definition, today=None):
    """La columna como la recuerda el perfil de la sesión."""
    return {
        "name": definition["name"],
        "type": "numerica" if definition["role"] == "metrica" else "categorica",
        "money": definition["money"],
        "computed": True,
        "formula": describe_definition(definition, today),
        "definition": definition,
    }


def _src(name, variable, target, earlier):
    """La serie de un operando: una calculada anterior sale de `target`
    (lo recién calculado), una del archivo, de la tabla."""
    return f"{target}[{name!r}]" if name in earlier else f"{variable}[{name!r}]"


def label(text):
    """Un nombre de columna para las notas, en una sola línea (los
    encabezados de Excel pueden traer saltos de línea y partirían el
    marcador NOTA=)."""
    return _CONTROL.sub(" ", str(text))


def _note(prefix, column, mask, why):
    """Imprime «<prefix>«X»: N filas quedan vacías porque ...» cuando N > 0.
    Cada fila se cuenta una sola vez, por el primer motivo que le aplica
    (`_cc_r` lleva las ya contadas), así las notas no suman más filas de
    las que de verdad quedan vacías."""
    return [
        f"_cc_n = int((({mask}) & ~_cc_r).sum())",
        f"_cc_r = _cc_r | ({mask})",
        "if _cc_n:",
        f"    print({prefix!r} + {('«' + label(column) + '»: ')!r} + str(_cc_n) + "
        f"(' fila queda vacía' if _cc_n == 1 else ' filas quedan vacías') + {(' porque ' + label(why))!r})",
    ]


def _definition_lines(definition, variable, target, earlier, today, note_prefix=NOTE_PREFIX, indent=""):
    """Las líneas que dejan `target[name]` = la calculada sobre `variable`."""
    name, op = definition["name"], definition["op"]
    src_a = _src(definition["a"], variable, target, earlier)
    lines = [f"_cc_ra = {src_a}", "_cc_r = pd.Series(False, index=_cc_ra.index)"]
    if op == "days":
        until = definition.get("until") or {"kind": "today"}
        lines.append("_cc_ini = _a_fecha(_cc_ra).dt.normalize()")
        lines += _note(note_prefix, name, "_cc_ra.isna()", f"{definition['a']} está vacía")
        lines += _note(note_prefix, name, "_cc_ini.isna()", f"{definition['a']} no trae una fecha que se pueda leer")
        if until["kind"] == "column":
            src_b = _src(until["column"], variable, target, earlier)
            lines += [
                f"_cc_rb = {src_b}",
                "_cc_fin = _a_fecha(_cc_rb).dt.normalize()",
            ]
            lines += _note(note_prefix, name, "_cc_rb.isna()", f"{until['column']} está vacía")
            lines += _note(note_prefix, name, "_cc_fin.isna()",
                           f"{until['column']} no trae una fecha que se pueda leer")
        else:
            fin = until.get("date") if until["kind"] == "date" else today
            lines.append(f"_cc_fin = pd.Timestamp({fin!r})")
        lines.append(f"{target}[{name!r}] = (_cc_fin - _cc_ini).dt.days.astype('float64')")
    else:
        src_b = _src(definition["b"], variable, target, earlier)
        a_label, b_label = definition["a"], definition["b"]
        lines += [
            f"_cc_rb = {src_b}",
            "_cc_a = pd.to_numeric(_cc_ra, errors='coerce')",
            "_cc_b = pd.to_numeric(_cc_rb, errors='coerce')",
        ]
        lines += _note(note_prefix, name, "_cc_ra.isna() | _cc_rb.isna()", f"{a_label} o {b_label} está vacía")
        lines += _note(note_prefix, name, "_cc_a.isna()", f"{a_label} no trae un número")
        lines += _note(note_prefix, name, "_cc_b.isna()", f"{b_label} no trae un número")
        if op == "subtract":
            expr = "_cc_a - _cc_b"
        elif op == "add":
            expr = "_cc_a + _cc_b"
        else:
            lines += _note(note_prefix, name, "_cc_b == 0", f"{b_label} es 0")
            expr = "_cc_a / _cc_b.where(_cc_b != 0)"
            if op == "percent":
                expr = f"({expr}) * 100"
        lines.append(
            f"{target}[{name!r}] = ({expr}).astype('float64').replace([np.inf, -np.inf], np.nan)"
        )
    return [indent + line for line in lines]


def _main_lines(variable, defs, today):
    lines = ["_cc_nuevas = {}"]
    earlier = set()
    for definition in defs:
        lines += _definition_lines(definition, variable, "_cc_nuevas", earlier, today)
        earlier.add(definition["name"])
    return lines


def _second_compute_lines(defs, today):
    """El segundo corte de «Comparar cortes» (13-4), si está cargado: cada
    calculada se calcula para él en `_cc_nuevas2` sobre `_cc_base2` (el
    segundo archivo sin las calculadas que se le crearon antes, que se
    recuerdan en sus attrs). Si le falta un operando, o el segundo archivo
    ya trae una columna con ese nombre, se avisa y esa calculada no existe
    allí (ni las que dependen de ella). No reasigna nada."""
    second = SECOND_VARIABLE
    lines = [
        f"if {second!r} in globals():",
        f"    _cc_previas2 = [_c for _c in {second}.attrs.get({CREATED_ATTR!r}, []) if _c in {second}.columns]",
        f"    _cc_base2 = {second}.drop(columns=_cc_previas2)",
        "    _cc_nuevas2 = {}",
    ]
    earlier = set()
    for definition in defs:
        name = definition["name"]
        needed = operands(definition)
        checks = " and ".join(
            f"({c!r} in _cc_nuevas2)" if c in earlier else f"({c!r} in _cc_base2.columns)" for c in needed
        )
        missing = ", ".join(label(c) for c in needed)
        lines += [
            f"    if {name!r} in _cc_base2.columns:",
            f"        print({SECOND_NOTE_PREFIX!r} + "
            f"{('En el segundo archivo no se creó «' + name + '»: ese archivo ya trae una columna con ese nombre.')!r})",
            f"    elif {checks}:",
        ]
        lines += _definition_lines(
            definition, "_cc_base2", "_cc_nuevas2", earlier, today, note_prefix=SECOND_NOTE_PREFIX, indent="        "
        )
        lines += [
            "    else:",
            f"        print({SECOND_NOTE_PREFIX!r} + "
            f"{('En el segundo archivo no se creó «' + name + '»: le falta alguna de estas columnas: ' + missing + '.')!r})",
        ]
        earlier.add(name)
    return lines


def _second_assign_lines():
    second = SECOND_VARIABLE
    return [
        f"if {second!r} in globals():",
        f"    {second} = _cc_base2.assign(**_cc_nuevas2)",
        f"    {second}.attrs[{CREATED_ATTR!r}] = list(_cc_nuevas2)",
        "    import json as _cc_json",
        f"    print({SECOND_CREATED_PREFIX!r} + _cc_json.dumps(list(_cc_nuevas2), ensure_ascii=False))",
    ]


def _guarded(body, cleanup):
    """`body` dentro de try/finally: lo auxiliar se borra aunque falle."""
    return ["try:"] + ["    " + line for line in body] + ["finally:", "    " + cleanup]


def build_apply_code(variable, defs, previous, today, second=True):
    """Código que deja en `variable` exactamente las calculadas `defs`
    (normalizadas): todo se calcula primero (en `_cc_nuevas` y, con
    `second`, en `_cc_nuevas2` para el segundo corte) y solo al final se
    quitan las anteriores (`previous`) y se agregan las nuevas en las dos
    tablas. Un error a mitad de camino no cambia ninguna. Imprime una línea
    NOTA= por cada motivo de celdas vacías."""
    body = list(_DATE_PARSER_LINES) + _main_lines(variable, defs, today)
    if second:
        body += _second_compute_lines(defs, today)
    body.append(f"{variable} = {variable}.drop(columns={list(previous)!r}, errors='ignore').assign(**_cc_nuevas)")
    if second:
        body += _second_assign_lines()
    return "\n".join(_guarded(body, scratch_cleanup_line(SCRATCH)))


def build_second_code(defs, today):
    """Solo el segundo corte: lo usa la carga del segundo archivo para crear
    allí las calculadas que ya tiene el principal."""
    body = list(_DATE_PARSER_LINES) + _second_compute_lines(defs, today) + _second_assign_lines()
    return "\n".join(_guarded(body, scratch_cleanup_line(SCRATCH)))


PREVIEW_ROWS = 10


def build_preview_code(variable, defs, index, today):
    """Vista previa de la calculada `defs[index]` sin tocar la sesión: las
    primeras PREVIEW_ROWS filas con sus operandos como texto ('a', 'b') y el
    resultado ('resultado'); las notas (NOTA=) cuentan todas las filas."""
    defs = defs[: index + 1]
    target = defs[index]
    earlier = {d["name"] for d in defs[:index]}
    body = list(_DATE_PARSER_LINES) + _main_lines(variable, defs[:index], today)
    body += _definition_lines(target, variable, "_cc_nuevas", earlier, today)
    ops = operands(target)
    # Los operandos como se leen: sin «.0» en enteros, fechas día/mes/año.
    body.append(
        "_cc_fmt = lambda _s: _s.map(lambda _v: '' if pd.isna(_v) else ("
        "_v.strftime('%d/%m/%Y') if hasattr(_v, 'strftime') else "
        "(str(int(_v)) if isinstance(_v, float) and _v.is_integer() else str(_v))))"
    )
    columns = {"a": f"_cc_fmt({_src(ops[0], variable, '_cc_nuevas', earlier)}.head({PREVIEW_ROWS}))"}
    if len(ops) > 1:
        columns["b"] = f"_cc_fmt({_src(ops[1], variable, '_cc_nuevas', earlier)}.head({PREVIEW_ROWS}))"
    columns["resultado"] = f"_cc_nuevas[{target['name']!r}].head({PREVIEW_ROWS})"
    content = ", ".join(f"{k!r}: {v}" for k, v in columns.items())
    body.append(f"_cc_vista = pd.DataFrame({{{content}}}).reset_index(drop=True)")
    lines = _guarded(body, scratch_cleanup_line(tuple(n for n in SCRATCH if n != "_cc_vista")))
    # Si algo falló, el error sale antes de llegar aquí (y finally ya limpió).
    lines.append("globals().pop('_cc_vista')")
    return "\n".join(lines)


def preview_note_lines(stdout, name):
    """Las notas de la calculada `name` (las de las anteriores se descartan)."""
    head = f"«{label(name)}»: "
    return [line[len(head):] for line in stdout if line.startswith(head)]


def split_markers(stdout):
    """(notas, notas del segundo corte, creadas en el segundo corte o None,
    resto del stdout)."""
    import json

    notes, second_notes, rest = [], [], []
    created = None
    for line in (stdout or "").splitlines():
        stripped = line.strip()
        if stripped.startswith(NOTE_PREFIX):
            notes.append(stripped[len(NOTE_PREFIX):])
        elif stripped.startswith(SECOND_NOTE_PREFIX):
            second_notes.append(stripped[len(SECOND_NOTE_PREFIX):])
        elif stripped.startswith(SECOND_CREATED_PREFIX):
            try:
                created = json.loads(stripped[len(SECOND_CREATED_PREFIX):])
            except ValueError:
                created = None
        elif stripped:
            rest.append(stripped)
    return notes, second_notes, created, rest
