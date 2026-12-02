---
title: 'Ver las filas detrás de una cifra'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '1b2a76d0c71262c2d9c5a16471ea4b9c03c7117c'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** La contadora ve «$ 152 M COSTA NORTE» pero no puede mostrar qué documentos forman esa cifra; al presentar, nadie puede justificar un número.

**Approach:** Clic en una barra o celda (constructor, Mi tablero) o «Ver filas» en el paso 3 abre un diálogo con las filas del archivo que forman ese grupo (con los filtros activos), cuántas son y su total al peso, y un botón para bajarlas a Excel. El grupo viaja como un filtro nuevo que repite las mismas claves que la tabla.

## Boundaries & Constraints

**Always:** El total del diálogo (Sumar) coincide al peso con la cifra clicada. «Otros (k)» y «Antes de …» abren el resto (todo lo no mostrado). «(vacío)» y «(sin fecha)» abren sus filas. «Total general» quita la condición de ese eje. Columnas y valores entran al código solo con `repr`. Español llano en pantalla.

**Never:** Sin IA. No tocar el cálculo de las tablas existentes. No abrir filas en la tendencia del paso 3 (su parser de fechas es distinto) ni en piezas de nota. Sin clic durante la captura PDF/imagen.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Categoría | Clic barra «COSTA NORTE», filtro Vendedor=X | 386 filas (las de X), total = cifra | N/A |
| Resto | Clic «Otros (12)» | Filas cuyo valor no está entre los mostrados | N/A |
| Celda cruzada | Vendedor A × Subzona B | Filas A∧B; celda «Total general» de A → solo A | N/A |
| Mes | Filas por Fecha (mes 2026-03) / «(sin fecha)» | Filas de ese mes / sin fecha reconocible | N/A |
| Muchas filas | 5.000 filas | Muestra 100 y «Se muestran 100 de 5.000; el Excel trae todas» | N/A |
| Servidor lento | Error/timeout | Mensaje en el diálogo + «Reintentar» | No se cierra |

</frozen-after-approval>

## Code Map

- `backend/app/notebook/table_builder.py` -- `normalize_filters` (l.145), `describe_filter` (l.216), `_filter_lines` (l.241), `_NORMALIZER_LINE` (l.53), `_KEY_LINE`/`_clave` (l.862), `_axis_lines` (l.873, clave de mes `_a_fecha(...).dt.strftime('%Y-%m').fillna('(sin fecha)')`), `_DATE_PARSER_LINES`. Añadir aquí la forma de filtro «grupo».
- `backend/app/notebook/routes.py` -- `/filtered-count` (~1007, patrón de marcador `FILAS=` + `_pop_marker` ~991), `_valid_filters_list` (~386), `/export-excel` (~1779: con solo `filters` exporta «Datos» + «Filtros»). Nueva ruta `/detail-rows`.
- `backend/app/notebook/execution.py` -- `result_records` limitados a `MAX_RESULT_ROWS=200`.
- `frontend/src/app/notebook/services/notebook.service.ts` -- `filteredCount` (l.155), `exportExcel` (l.173, blob).
- `frontend/src/app/models/api.models.ts` -- `ManualFilter` (l.309), `TableResult` (l.257).
- `frontend/src/app/shared/chart-canvas/chart-canvas.component.ts` -- ya emite `selectedIndexChange` (l.130); «Otros» sintético de la dona da null.
- `frontend/src/app/shared/cell-result/` -- tabla por `innerHTML` de `result_html`: requiere delegación de clic (td → índice de fila en tbody + encabezado de columna).
- `frontend/src/app/shared/analysis-block/` -- barra de detalle (html l.110–125, `canFilter`, `filterRequested`), patrón `<dialog>` (html l.216, `onDialogClick`).
- `frontend/src/app/shared/manual-builder/manual-builder.component.html` -- `<app-chart-canvas>` l.204, `<app-cell-result>` l.220.
- `frontend/src/app/shared/dashboard-board/dashboard-board.component.html` -- chart l.152, tabla l.167; `piece-data.ts`.
- `frontend/src/app/no-code/no-code-home/no-code-home.component.ts` -- `saveBlob` (~653), `readBlobMessage`; dueño de `manualFilters` y del perfil.

## Tasks & Acceptance

**Execution:**
- [x] `backend/app/notebook/table_builder.py` -- forma `{"column","group":str,"month"?:bool,"rest"?:[str]}`: clave = `_clave(_norm(v))` (o clave de mes); sin `rest` → clave == group (blanco → «(vacío)»); con `rest` → clave ∉ rest. Validar, `filter_kind`→"group", `describe_filter` («Zona = COSTA NORTE», «Vendedor: Otros (12)», «Fecha: 2026-03»).
- [x] `backend/app/notebook/routes.py` -- `POST /detail-rows` {variable, filters, valueColumn?}: filtra, imprime `FILAS=n/total` y `SUMA=` (solo columna numérica), devuelve 100 primeras filas en `result_records`. 400 si filtros inválidos.
- [x] `backend/tests/test_table_builder.py`, `backend/tests/test_notebook_routes.py` -- matriz I/O (grupo, rest, vacío, mes, sin fecha, celda), suma = pivot, columna con comillas, Excel con filtro grupo.
- [x] `frontend/src/app/models/api.models.ts`, `notebook.service.ts` -- `GroupFilter` en `ManualFilter`, `detailRows()`.
- [x] `frontend/src/app/shared/save-blob.ts` -- mover `saveBlob`/`readBlobMessage` desde no-code-home y reutilizar.
- [x] `frontend/src/app/shared/detail-rows/detail-rows-dialog.component.*` -- `<dialog>`: título, «N filas · Total $ X», tabla de 100 filas (dinero con formato), aviso de recorte, «Descargar estas filas en Excel», error con Reintentar, Esc/backdrop cierra.
- [x] `frontend/src/app/shared/cell-result/` -- `@Input clickable`, `@Output cellClick {row: record, column: string}` por delegación (ignora encabezados).
- [x] `frontend/src/app/shared/detail-rows/group-filters.ts` -- de (selección, registro, columna) a `GroupFilter[]` (fila/columna, mes si eje fecha, `rest` con las claves mostradas, sin condición para «Total general» y columnas de %).
- [x] `frontend/src/app/shared/manual-builder/`, `dashboard-board/`, `analysis-block/` -- emitir `detailRequested {title, groups, valueColumn}` desde barra/celda/«Ver filas»; KPI → todas las filas filtradas; nada durante captura.
- [x] `frontend/src/app/no-code/no-code-home/` -- un solo diálogo; une `manualFilters` (paso 4) o filtros del paso 3 + grupos.
- [x] specs de cada componente tocado + `GUIA_SIN_CODIGO.md` (sección «Ver las filas de una cifra»).

**Acceptance Criteria:**
- Given el tablero con filtro Zona, when clic en una celda de la tabla cruzada, then el diálogo muestra el total igual a la celda y el Excel trae esas filas con hoja «Filtros» que incluye el grupo.
- Given modo Presentar, when clic en una barra, then se abre el diálogo encima y Esc lo cierra sin salir de Presentar.

## Implementation Notes

- Filtro «grupo»: las condiciones de grupo se aplican al final, sobre las filas que dejaron los demás filtros, y todas las claves se calculan sobre ese mismo conjunto (el lector de fechas decide por la columna entera, igual que el eje de la tabla). Una etiqueta «X (dato)» (renombrada por la tabla cruzada) también abre el valor real «X»; «3.0» abre la clave «3».
- `/detail-rows` no devuelve `result_html` (solo `records`) y no deja nada en la sesión.
- «Otros» de un resumen (no cruzada) excluye también los grupos «Fuera del ranking» (leídos del stdout o de `fueraDelRanking` en el paso 3), para que el total coincida con la barra.
- Presentar con pantalla completa real: si el Esc que cierra el diálogo también saca al navegador de pantalla completa, la presentación sigue en la vista ampliada.

## Spec Change Log

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|---|---|---|---|
| 1 | verif+edge+blind | Clave de grupo distinta a la del resumen (paso 3, constructor sin cruce): «  » abría vacío+nulos ($6 vs $4) | medium | Reproducido por el revisor; patch: claves `_norm` + `_g_blanco`; prueba `test_group_filter_matches_every_row_of_a_summary_table` |
| 2 | blind+edge | Promedio: el diálogo mostraba «Total» = suma de filas | medium | `sumColumn` solo con agg sum; paso 3 igual; spec + guía. patch |
| 3 | blind+edge | Suma de columna de texto si una celda parecía número | low | patch: solo dtype numérico no booleano; prueba nueva |
| 4 | edge | `inf` en la suma rompía el JSON | low | patch `math.isfinite` |
| 5 | edge | «3.0» guardado como texto no se encontraba | low | patch: claves etiqueta + normalizada; prueba |
| 6 | blind+edge | Encabezado vacío (dos filas de thead) o con espacios: el clic no abría | low | patch: manda la clave del registro; spec nuevo |
| 7 | edge | Notas del backend (fechas ilegibles) no se mostraban | low | patch: el diálogo las lista |
| 8 | verif | Sin prueba de clic en barras agrupadas (serie) | medium | patch: spec con `getElementsAtEventForMode` |
| 9 | blind | Sin pruebas de error (columna inexistente, valueColumn ausente) | low | patch: prueba de ruta |
| 10 | blind | Docstring de `_valid_filters_list` sin la forma «group» | low | patch docstring (aceptarla en otras rutas es inocuo) |
| 11 | blind | Excel del diálogo sin moneyColumns | false | `notebook.service.exportExcel` ya añade `moneyColumns()` (l.191) |
| 12 | blind | Paso 4 usa los filtros vivos, no los de la cifra | maybe-false | El tablero recalcula al cambiar filtros; en «Armar» habría que ver si queda un resultado viejo en pantalla. Diferido |
| 13 | blind | Celdas/barras no alcanzables con teclado | medium | Accesibilidad; requiere diseño (foco en celdas o «Ver filas» de la barra seleccionada). Diferido |
| 14 | blind+edge | Esc con ventana de 600 ms | low | Raro (doble Esc <0,6 s); arreglo añade estado. Rechazado |
| 15 | edge | Etiqueta real «X (dato)» abre también «X» | low | Muy raro; rechazado |
| 16 | edge | rowspan/MultiIndex | false | Las tablas llegan con índice reiniciado (una fila de encabezado por defecto) |
| 17 | edge | Cambio de archivo con el diálogo abierto | false | El diálogo es modal; no se puede subir otro archivo con él abierto |
| 18 | edge | Conteo con valueColumn cuenta no nulos; el diálogo cuenta filas | low | Solo con celdas vacías en la columna de valor; rechazado |
| 19 | edge | «Total general» con varios valores no muestra total | low | Muestra filas; rechazado |
| 20 | blind | Celda de % muestra total en pesos | low | Guía aclarada (patch de texto) |
| 21 | blind | Valor real «Otros (3)» chocaría con la etiqueta | low | Preexistente en las tablas; rechazado |
| 22 | blind | Campos sin usar (`total`, `maxRows`) y «100» repetido | low | Rechazado |
| 23 | blind | Fechas con hora sin formato; números como texto sin alinear | low | Rechazado (cosmético) |
| 24 | blind | SCSS duplicado y envoltorios en no-code-home | low | Rechazado (sin daño nombrado) |
| 25 | blind | Falla `test_export_excel_plain_file_uses_fallback_style` | defer | Falla igual en 1b2a76d |

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_table_builder.py -q` (y cada archivo tocado por separado; `test_notebook_routes.py` en tandas con `--basetemp` del scratchpad) -- expected: verde
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: todo verde, build OK

**Manual checks (if no CLI):**
- Render con `cxc_rptvzd_ADMON.xls`: clic en «COSTA NORTE», en «Otros», en celda Vendedor×Subzona; totales al peso y Excel abre.
