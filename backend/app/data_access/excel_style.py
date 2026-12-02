"""Reads the visual format of an uploaded Excel so the "Descargar Excel"
export (app/notebook/excel_export.py) can look like the user's own file.

What is captured, per sheet (a plain, picklable dict - see `capture_styles`):

- `header`: font (name, size, bold, italic, color), fill color, border and
  alignment of the header row.
- `data`: font, fill and border of the first data row.
- `widths`: {column name: width in Excel character units}.
- `number_formats`: {column name: number_format of its first data cell}.
- `has_format`: True when the header carries a visible format (a fill or a
  bold font). A header without either means "no format worth copying" and
  the export uses its own fallback style.

OOXML (.xlsx, or an .xlsx renamed .xls) is read with openpyxl; a real
legacy OLE2 .xls with xlrd `formatting_info=True`. Theme colors (with tint)
and indexed colors are resolved to RGB hex; a color that cannot be resolved
is simply left out (the export falls back for that piece).

Never raises: any failure returns {} for that file, so an exotic file can
never break an upload.
"""
import colorsys
import io
import re
import xml.etree.ElementTree as ET

_OLE2_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

# How many rows from the top are scanned for the header row.
_HEADER_SCAN_ROWS = 40
# Above this size openpyxl is loaded in read-only mode (no column widths, but
# bounded memory).
_FULL_LOAD_MAX_BYTES = 15 * 1024 * 1024

# Excel theme color index -> clrScheme element (note the lt/dk swap).
_THEME_ORDER = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4",
                "accent5", "accent6", "hlink", "folHlink"]
_DRAWING_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"

# A number format that shows a currency sign marks the column as money.
# "[$-409]" / "[$-es-CO]" are locale tags (no symbol) and do NOT count;
# "[$COP-240A]" / "[$$-409]" carry a symbol and do.
_BRACKET_TAG = re.compile(r"\[[^\]]*\]")
_CURRENCY_TAG = re.compile(r"\[\$([^\]\-]*)(?:-[^\]]*)?\]")
_CURRENCY_SIGN = re.compile(r"(\$|¤|€|COP|USD)")


def _norm(value):
    return " ".join(str(value).split()).strip().lower() if value is not None else ""


def is_currency_format(number_format):
    """True when an Excel number format displays a currency sign."""
    if not number_format or not isinstance(number_format, str):
        return False
    if any(m.group(1).strip() for m in _CURRENCY_TAG.finditer(number_format)):
        return True
    # Outside bracket tags; text inside quotes ("$ ") also counts - it is
    # what Excel shows.
    return bool(_CURRENCY_SIGN.search(_BRACKET_TAG.sub("", number_format)))


def money_columns_from_style(style):
    """Column names whose cells are formatted as currency in the file."""
    formats = (style or {}).get("number_formats") or {}
    return {name for name, fmt in formats.items() if is_currency_format(fmt)}


# ---------------------------------------------------------------- colors


def _apply_tint(hex_rgb, tint):
    """Excel's tint: darken (tint < 0) or lighten (tint > 0) in HLS space."""
    if not tint:
        return hex_rgb
    r, g, b = (int(hex_rgb[i:i + 2], 16) / 255 for i in (0, 2, 4))
    h, lum, s = colorsys.rgb_to_hls(r, g, b)
    lum = lum * (1 + tint) if tint < 0 else lum * (1 - tint) + tint
    lum = min(1.0, max(0.0, lum))
    r, g, b = colorsys.hls_to_rgb(h, lum, s)
    return "".join(f"{round(c * 255):02X}" for c in (r, g, b))


def _theme_colors(workbook):
    """[RGB hex] in Excel theme-index order, or [] when the theme is absent."""
    raw = getattr(workbook, "loaded_theme", None)
    if not raw:
        return []
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return []
    scheme = root.find(f".//{_DRAWING_NS}clrScheme")
    if scheme is None:
        return []
    found = {}
    for child in scheme:
        name = child.tag.replace(_DRAWING_NS, "")
        srgb = child.find(f"{_DRAWING_NS}srgbClr")
        sys_clr = child.find(f"{_DRAWING_NS}sysClr")
        if srgb is not None and srgb.get("val"):
            found[name] = srgb.get("val").upper()
        elif sys_clr is not None and sys_clr.get("lastClr"):
            found[name] = sys_clr.get("lastClr").upper()
    return [found.get(name) for name in _THEME_ORDER]


def resolve_openpyxl_color(color, theme_colors):
    """openpyxl Color -> 'RRGGBB' or None when it can't be resolved."""
    if color is None:
        return None
    try:
        kind = color.type
        if kind == "rgb":
            value = color.rgb
            if not isinstance(value, str) or len(value) < 6:
                return None
            # ARGB: a fully transparent alpha "00" is how openpyxl reports "no color"
            # only for the default 00000000.
            if value == "00000000":
                return None
            return value[-6:].upper()
        if kind == "theme":
            index = color.theme
            if index is None or index >= len(theme_colors) or not theme_colors[index]:
                return None
            return _apply_tint(theme_colors[index], color.tint or 0)
        if kind == "indexed":
            from openpyxl.styles.colors import COLOR_INDEX

            index = color.indexed
            # 64/65 are "system foreground/background": no real color.
            if index is None or index >= 64 or index >= len(COLOR_INDEX):
                return None
            return COLOR_INDEX[index][-6:].upper()
    except Exception:  # noqa: BLE001 - exotic color definitions
        return None
    return None


# ---------------------------------------------------------------- openpyxl


def _font_dict(font, theme_colors):
    if font is None:
        return None
    return {
        "name": font.name,
        "size": float(font.sz) if font.sz else None,
        "bold": bool(font.b),
        "italic": bool(font.i),
        "color": resolve_openpyxl_color(font.color, theme_colors),
    }


def _fill_color(fill, theme_colors):
    if fill is None or getattr(fill, "fill_type", None) in (None, "none"):
        return None
    return resolve_openpyxl_color(fill.fgColor, theme_colors) or resolve_openpyxl_color(fill.start_color, theme_colors)


def _border_dict(border):
    if border is None:
        return None
    sides = {}
    for side in ("left", "right", "top", "bottom"):
        s = getattr(border, side, None)
        if s is not None and s.style:
            sides[side] = s.style
    return sides or None


def _alignment_dict(alignment):
    if alignment is None:
        return None
    return {
        "horizontal": alignment.horizontal,
        "vertical": alignment.vertical,
        "wrap": bool(alignment.wrap_text),
    }


def _cell_style(cell, theme_colors):
    return {
        "font": _font_dict(cell.font, theme_colors),
        "fill": _fill_color(cell.fill, theme_colors),
        "border": _border_dict(cell.border),
        "alignment": _alignment_dict(cell.alignment),
    }


def _find_header_row(rows, column_names):
    """(row index, {column name: col index}) of the scanned row that matches
    the most column names, or (None, {})."""
    wanted = {_norm(n): n for n in column_names if _norm(n)}
    best = (None, {})
    for r, values in enumerate(rows):
        mapping = {}
        for c, value in enumerate(values):
            key = _norm(value)
            if not key:
                continue
            if key in wanted and wanted[key] not in mapping:
                mapping[wanted[key]] = c
                continue
            # A header spread over several rows is merged by the profiler
            # ("Reporte 2026 Cliente"): its last row ends the merged name.
            for norm_name, name in wanted.items():
                if name not in mapping and norm_name.endswith(" " + key):
                    mapping[name] = c
                    break
        if len(mapping) > len(best[1]):
            best = (r, mapping)
    return best


def _capture_openpyxl(data, targets):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    read_only = len(data) > _FULL_LOAD_MAX_BYTES
    workbook = load_workbook(io.BytesIO(data), read_only=read_only, data_only=True)
    theme_colors = _theme_colors(workbook)
    result = {}
    try:
        for sheet_name, column_names in targets.items():
            if sheet_name not in workbook.sheetnames:
                continue
            ws = workbook[sheet_name]
            scanned = []
            for row in ws.iter_rows(min_row=1, max_row=_HEADER_SCAN_ROWS + 1):
                scanned.append(list(row))
            header_r, mapping = _find_header_row([[c.value for c in row] for row in scanned], column_names)
            if header_r is None:
                continue
            header_cells = [scanned[header_r][c] for c in mapping.values() if c < len(scanned[header_r])]
            data_row = scanned[header_r + 1] if header_r + 1 < len(scanned) else None
            header_style = _cell_style(header_cells[0], theme_colors) if header_cells else {}
            data_style = None
            number_formats = {}
            widths = {}
            for name, c in mapping.items():
                if data_row is not None and c < len(data_row):
                    cell = data_row[c]
                    if data_style is None and getattr(cell, "value", None) is not None:
                        data_style = _cell_style(cell, theme_colors)
                    fmt = getattr(cell, "number_format", None)
                    if fmt and fmt != "General":
                        number_formats[name] = fmt
                if not read_only:
                    dim = ws.column_dimensions.get(get_column_letter(c + 1))
                    if dim is not None and dim.width:
                        widths[name] = float(dim.width)
            font = header_style.get("font") or {}
            result[sheet_name] = {
                "header": header_style,
                "data": data_style or {},
                "widths": widths,
                "number_formats": number_formats,
                "has_format": bool(header_style.get("fill") or font.get("bold")),
            }
    finally:
        if read_only:
            workbook.close()
    return result


# ---------------------------------------------------------------- xlrd


def _xlrd_color(book, index):
    if index is None:
        return None
    rgb = book.colour_map.get(index)
    if not rgb:
        return None
    return "".join(f"{v:02X}" for v in rgb)


def _xlrd_cell_style(book, sheet, r, c):
    xf = book.xf_list[sheet.cell_xf_index(r, c)]
    font = book.font_list[xf.font_index]
    fill = None
    if xf.background.fill_pattern:
        fill = _xlrd_color(book, xf.background.pattern_colour_index)
    border = {}
    for side, attr in (("left", "left_line_style"), ("right", "right_line_style"),
                       ("top", "top_line_style"), ("bottom", "bottom_line_style")):
        if getattr(xf.border, attr, 0):
            border[side] = "thin"
    return {
        "font": {
            "name": font.name,
            "size": font.height / 20 if font.height else None,
            "bold": bool(font.bold),
            "italic": bool(font.italic),
            "color": _xlrd_color(book, font.colour_index),
        },
        "fill": fill,
        "border": border or None,
        "alignment": None,
    }, xf


def _capture_xlrd(data, targets):
    import xlrd

    book = xlrd.open_workbook(file_contents=data, formatting_info=True)
    result = {}
    for sheet_name, column_names in targets.items():
        if sheet_name not in book.sheet_names():
            continue
        sheet = book.sheet_by_name(sheet_name)
        rows = [sheet.row_values(r) for r in range(min(sheet.nrows, _HEADER_SCAN_ROWS + 1))]
        header_r, mapping = _find_header_row(rows, column_names)
        if header_r is None:
            continue
        first_c = next(iter(mapping.values()))
        header_style, _ = _xlrd_cell_style(book, sheet, header_r, first_c)
        data_style = None
        number_formats = {}
        widths = {}
        for name, c in mapping.items():
            if header_r + 1 < sheet.nrows and c < sheet.ncols:
                style, xf = _xlrd_cell_style(book, sheet, header_r + 1, c)
                if data_style is None:
                    data_style = style
                fmt = book.format_map.get(xf.format_key)
                if fmt is not None and fmt.format_str and fmt.format_str != "General":
                    number_formats[name] = fmt.format_str
            info = sheet.colinfo_map.get(c)
            if info is not None and info.width:
                widths[name] = round(info.width / 256, 2)
        font = header_style.get("font") or {}
        result[sheet_name] = {
            "header": header_style,
            "data": data_style or {},
            "widths": widths,
            "number_formats": number_formats,
            "has_format": bool(header_style.get("fill") or font.get("bold")),
        }
    return result


def capture_styles(data, targets):
    """{sheet name: style dict} for each sheet in `targets` ({sheet name:
    [column names]}). `data` is the raw file bytes. Sheets whose header row
    can't be located are left out. Never raises."""
    if not data or not targets:
        return {}
    try:
        if data[:8] == _OLE2_SIGNATURE:
            return _capture_xlrd(data, targets)
        return _capture_openpyxl(data, targets)
    except Exception:  # noqa: BLE001 - styling is best-effort, never blocks an upload
        return {}
