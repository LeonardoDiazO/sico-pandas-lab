"""Builds a short, plain-language explanation of what the no-code table
flow shows (Story 8.1/8.2 follow-up - user feedback: "% del total y %
acumulado, explicación de qué hace referencia esto").

Server-side, template-based - no LLM call, no cost, and it can't
hallucinate: the text is derived directly from the same closed-set inputs
{value_column, columns} that table_builder.py's build_sort_code()/
build_summary_code() already turn into code, so it describes exactly what
the generated code computes - nothing it doesn't know. Same principle
chart_explanation.py already established for charts.
"""


def build_sort_explanation(value_column):
    return (
        f"Cada fila es un registro individual, ordenado por {value_column}. "
        f'"% del total" es qué parte de la suma de todo el {value_column} representa esa fila sola. '
        '"% acumulado" va sumando esos porcentajes en el orden mostrado, para ver rápido cuánto llevas '
        "acumulado hasta llegar a esa fila."
    )


def build_summary_explanation(columns, value_column, agg="sum", show_percent=True, top_n=None):
    """Plain description of the grouped summary. Only describes what is on
    screen: the % columns when they are shown, the "Otros" row when Top N
    folds groups (manual builder, paso 4)."""
    label = " y ".join(columns)
    if agg == "count":
        what = "la cantidad de filas"
    elif agg == "mean":
        what = f"el promedio de {value_column}"
    else:
        what = f"la suma de {value_column}"
    text = f"Cada fila es un valor distinto de {label}, con {what} para ese grupo."
    if show_percent:
        text += (
            f' "% del total" es qué parte del total representa ese grupo. '
            '"% acumulado" va sumando esos porcentajes de mayor a menor, para ver rápido cuántos grupos '
            "concentran la mayoría del total."
        )
    if top_n:
        text += f' Si hay más de {top_n} grupos, el resto aparece junto en la fila "Otros".'
    return text


def build_pivot_explanation(rows, columns_by, value_column, agg="sum", show_percent=True, by_month=False):
    """Plain description of the manual builder's cross table."""
    label = " y ".join(rows) + (" (por mes)" if by_month else "")
    if agg == "count" or not value_column:
        what = "cuántas filas hay"
    elif agg == "mean":
        what = f"el promedio de {value_column}"
    else:
        what = f"la suma de {value_column}"
    if columns_by:
        # The table's header names only the rows: the columns dimension is
        # said here, in words.
        text = (
            f"{what[0].upper() + what[1:]} por {label} (filas) y {columns_by} (columnas). "
            f"Cada fila es un valor de {label} y cada columna un valor de {columns_by}; "
            f"cada celda muestra {what} en ese cruce."
        )
    else:
        text = f"Cada fila es un valor de {label}, con {what}."
    text += ' "Total general" suma (o promedia) todas las filas de la fila o columna.'
    if show_percent and agg != "mean":
        text += ' "% del total" es qué parte del total general representa cada fila.'
    return text


def build_summary_detail_explanation(columns, value_column):
    label = " y ".join(columns)
    return (
        f"Cada grupo de {label} aparece primero con su fila 'TOTAL', seguida de todas sus filas "
        f"individuales ordenadas de mayor a menor {value_column}. "
        'En la fila "TOTAL" de cada grupo, "% del total" y "% acumulado" son sobre el total general '
        '(igual que en el resumen sin detalle), y la columna "80/20" marca ahí qué grupos concentran '
        'el 80% del total. "% de su grupo" (en las filas individuales) es distinto: qué parte del '
        "total de ESE grupo (no del total general) representa esa fila."
    )
