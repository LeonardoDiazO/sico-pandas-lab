---
title: 'Formato condicional en las tablas'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '37befd66ad60dd90568fd5ca866c0e9300f465f5'
route: 'dispatch'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** En una tabla de 20 vendedores o de vendedor × edad de cartera, la contadora no ve de un vistazo dónde está lo grande o lo preocupante, y al pasar la tabla a Excel o PDF pierde cualquier resaltado.

**Approach:** Una opción «Resaltar» por tabla (Ninguno, Barras, Semáforo, Escala de color) en el constructor y en cada pieza tabla del tablero; se guarda con la pieza, se dibuja en el navegador sobre las celdas de valor y viaja al Excel como formato condicional nativo de openpyxl. Nunca toca totales, «Otros», ni columnas de %.

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel (columnas, nombres y tipos desconocidos; nada atado a un archivo). Textos en español llano. Nada se ejecuta con eval de texto del usuario; columnas y valores al código pandas solo con `repr` (esta historia no genera código pandas nuevo). Celdas que se resaltan: solo de valor numérico; fuera quedan la etiqueta de fila, la fila y la columna «Total general», «% del total», «% acumulado», «80/20», filas/columnas «Otros (k)» y «Antes de …», celdas vacías o de texto. Pantalla, lightbox, PDF/imagen y Excel usan las mismas celdas y colores.
- Decisión por defecto: colores fijos y claros con texto oscuro (legibles en modo oscuro). Barras `#5B9BD5`; escala de `#F7FBFF` (mínimo) a `#6BAED6` (máximo), de un solo tono para no sugerir bueno/malo; semáforo con los colores de Excel (rojo `#FFC7CE`/`#9C0006`, amarillo `#FFEB9C`/`#9C5700`, verde `#C6EFCE`/`#006100`).
- Decisión por defecto: tabla cruzada con «Columnas por» → una sola escala/barra para todo el cuerpo (como seleccionar el rango en Excel); resumen y varios valores lado a lado → por columna (son medidas distintas).
- Decisión por defecto: barras desde 0 hasta el máximo; un valor ≤ 0 no lleva barra (Excel: `DataBarRule(start_type='num', start_value=0, end_type='max')`).
- Decisión por defecto: semáforo con dos límites escritos por la usuaria y «Rojo para los valores altos» marcado de inicio (cartera y gastos: alto = alerta); desmarcado invierte. Altos en rojo: valor ≥ alto → rojo, < bajo → verde, resto amarillo. Al elegir Semáforo sin límites se proponen los valores a 1/3 y 2/3 entre el mínimo y el máximo visibles, redondeados a 2 cifras significativas. Bajo > alto se intercambian. El semáforo siempre lleva una línea de leyenda con los límites (no depende solo del color).
- Decisión por defecto: «Otros (k)» y «Antes de …» no se resaltan ni cuentan para mínimo/máximo (aplastarían la escala).

**Never:** Sin IA. No cambiar el cálculo ni el HTML que arma el backend para pantalla (el resaltado es una capa del navegador). No resaltar piezas gráfica/cifra/nota ni la tendencia del paso 3, ni hojas «Datos»/«Detalle». Sin formato condicional por fórmula escrita por la usuaria.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Barras en resumen | Saldo por Vendedor, Top 10 + Otros, % visibles | Barra en las 10 celdas de Saldo; «Otros», % y 80/20 sin barra; Excel hoja «Resumen» con dataBar en esas 10 celdas | N/A |
| Escala en cruzada | Vendedor × Edad, fila y columna «Total general» | Color por celda del cuerpo, un solo rango; totales intactos; Excel colorScale sobre el mismo rango | N/A |
| Semáforo | Altos en rojo, bajo 1.000.000, alto 10.000.000 | 12.000.000 rojo, 500.000 verde, 3.000.000 amarillo; leyenda «Rojo desde $ 10.000.000 · verde por debajo de $ 1.000.000 · amarillo entre ambos» | N/A |
| Semáforo incompleto | Un límite vacío | Tabla sin resaltar y aviso «Escribe los dos límites del semáforo»; no se envía al Excel | N/A |
| Negativos | Barras con −50.000 y 0 | Esas celdas sin barra | N/A |
| Todos iguales / 1 fila | Escala con mín = máx | Todas con el color mínimo; sin división por cero | N/A |
| Varios valores | Saldo y Cantidad lado a lado | Escala por columna, cada una con su mín/máx; Excel una regla por columna | N/A |
| Fecha por mes | Filas por Fecha con «Antes de …» y «(sin fecha)» | «Antes de …» sin resaltar; «(sin fecha)» se resalta | N/A |
| Pieza vieja o dañada | Tablero guardado sin `format` o con `format` inválido | La pieza carga sin resaltado; el tablero no se pierde | Formato descartado en silencio |
| Payload inválido | `format` con kind desconocido, límite texto/NaN/inf | — | 400 «El formato de la tabla no es válido.» (tablero: «… de la pieza N …») |

</frozen-after-approval>

## Code Map

- `frontend/src/app/shared/cell-result/cell-result.component.ts` -- `markTextCells` (l.22), `safeHtml` (l.64, caché por clave: sumar el formato a la clave), `cellAt` (l.126: mismo mapeo td → encabezado de la última fila del thead). Nuevo `@Input() tableFormat`; leyenda bajo la tabla (html). No tocar `onTableClick` (13-1).
- `frontend/src/app/shared/money-format.ts` -- reutilizar `parseMoneyValue` para leer celdas. `piece-data.ts` -- `PERCENT_KEYS` (l.8), `result.totalLabel`.
- `frontend/src/app/shared/manual-builder/manual-builder.component.{ts,html}` -- `pinSelection` (l.788), `pinAs` (l.813), `exportSelection`/`BuilderSelection` (l.80, l.832), `<app-cell-result>` (html l.230). El resaltado no exige «Armar análisis» de nuevo.
- `frontend/src/app/shared/dashboard-board/board.models.ts` -- `PieceSelection`, `exportPiece` (l.105), `isBoardPiece` (no rechazar por `format`). `board-store.service.ts` -- carga con `every(isBoardPiece)` (l.77): limpiar `format` inválido al leer; `update` (l.168) acepta solo title/text.
- `frontend/src/app/shared/dashboard-board/dashboard-board.component.{ts,html}` -- tabla de pieza (html l.177), cabecera con controles `no-capture` ocultos en `presenting || capturing` (html l.77); captura con `html-to-image` (ts l.84, copia estilos en línea).
- `frontend/src/app/no-code/no-code-home/no-code-home.component.ts` -- `downloadExcel` (l.634) arma la petición desde `exportSelection`.
- `backend/app/notebook/excel_export.py` -- libro `write_only`: admite `ws.conditional_formatting.add` con rangos múltiples («B2:B5 B7:B7», probado). `PERCENT_COLUMNS` (l.57), `_pivot_sheet` (l.369), `build_export_workbook` (l.450; «Resumen»: cuerpo filas 2..n+1, luego totales y fuera del ranking), `_board_table` (l.601, ya detecta `has_total`), `build_board_workbook` (l.719).
- `backend/app/notebook/routes.py` -- `_valid_board_pieces` (l.1539), `_board_piece_blocks` (l.1685), `export_excel` (l.1837; `resumen_meta` l.1966, `pivot_meta` l.1977, `info` l.2004).
- Dependencias: ninguna previa obligatoria. 13-2 añadirá una línea de cuadre junto a las tablas: la leyenda va en su propio `<p>` y no debe fundirse con ella. 13-8 compartirá el tablero: `format` vive en `PieceSelection` y viajará solo.

## Tasks & Acceptance

**Execution:**
- [x] `frontend/src/app/shared/table-format/table-format.ts` -- tipo `TableFormat {kind:'bars'|'traffic'|'scale'; low?; high?; highIsRed?}`; `sanitizeTableFormat(v)`; `formatTableHtml(html, format, {totalLabel, crossTable})` con DOMParser (celdas elegibles según Always, mín/máx sin «Otros», estilo en línea por td); `suggestThresholds(values)`; `formatLegend(format, money)`.
- [x] `frontend/src/app/shared/table-format/table-format-picker.component.*` -- select «Resaltar» + (semáforo) «Límite bajo», «Límite alto», casilla «Rojo para los valores altos», aviso si falta un límite; emite `TableFormat | null`. Declarar en `shared-module.ts`.
- [x] `frontend/src/app/shared/cell-result/` -- `@Input() tableFormat`, `@Input() crossTable`; aplicar tras `markTextCells`; leyenda `<p class="tf-legend">`; también en el lightbox.
- [x] `frontend/src/app/shared/manual-builder/` -- estado `tableFormat` (se reinicia al armar otra selección), picker sobre la tabla, `format` en `pinSelection` solo para `pinAs('table')` y en `exportSelection`.
- [x] `frontend/src/app/shared/dashboard-board/` -- `format?: TableFormat|null` en `PieceSelection`; `exportPiece` lo manda en piezas tabla; `isBoardPiece` lo tolera y el store lo limpia; `update` acepta `format`; picker `no-capture` en piezas tabla fuera de Presentar/captura; pasar `tableFormat` a `<app-cell-result>`.
- [x] `frontend/src/app/models/api.models.ts`, `no-code-home.component.ts` -- `format` en `ExcelExportRequest` y `BoardExportPiece`; `downloadExcel` lo envía.
- [x] `backend/app/notebook/routes.py` -- `_table_format(raw)` → `(ok, dict|None)` (kinds válidos, límites finitos obligatorios en semáforo, intercambio bajo/alto, `highIsRed` bool); 400 en `export_excel` y en `_valid_board_pieces`; `format` en `resumen_meta`, `pivot_meta` y bloque de pieza tabla; leyenda del semáforo en `info`.
- [x] `backend/app/notebook/excel_export.py` -- `_conditional_format(ws, fmt, header_row, labels, names, total_label, whole_body)` que calcula rangos contiguos sin totales/%/«Otros»/«Antes de» y añade DataBar/ColorScale/CellIs (rojo con `stopIfTrue` primero); usarlo en `_pivot_sheet`, hoja «Resumen» y `_board_table`; en el tablero, fila de nota con la leyenda bajo la tabla.
- [x] `backend/tests/test_excel_export.py`, `backend/tests/test_notebook_routes.py` -- una prueba por fila de la matriz (reglas y `sqref` leídos con `load_workbook`), 400 por payload inválido, columna con comillas y espacios en el nombre; probar con los dos archivos de prueba.
- [x] `table-format.spec.ts`, `table-format-picker.component.spec.ts`, specs de cell-result, manual-builder y dashboard-board -- cada fila de la matriz en pantalla, pieza guardada vieja/dañada, picker oculto al capturar.
- [x] `GUIA_SIN_CODIGO.md` -- sección «Resaltar una tabla» (tras «Ver las filas de una cifra»): tipos, qué no se resalta y por qué, semáforo y límites, Excel/PDF.

**Acceptance Criteria:**
- Given una pieza tabla con Escala, when se recarga la página o se cambian los filtros, then la pieza conserva Escala y la recalcula con los nuevos valores.
- Given el tablero con Semáforo, when se descarga PDF/imagen, then se ven los colores y la leyenda y no el picker.
- Given el constructor con Barras, when «Descargar Excel», then la hoja «Resumen»/«Tabla cruzada» abre en Excel con barras nativas que cambian si se edita una celda.

## Implementation Notes

- **Pantalla** (`shared/table-format/table-format.ts`): `formatTableHtml` aplica el resaltado con DOMParser después de `markTextCells` y escribe `style` en línea por `td` (así lo copian el lightbox y `html-to-image` en PDF/imagen). Una celda se resalta solo si su texto es un número («$ 1.234», «$ -12.263», «1.234,5»); `%` y texto quedan fuera aunque estén en una columna de valor. Barras = `linear-gradient` de `#5B9BD5` al `valor/máx` del ancho; escala interpolada `#F7FBFF`→`#6BAED6`; texto oscuro fijo `#1F1F1F` en barras/escala y los colores de Excel en el semáforo.
- **Decisión no escrita en el spec, misma regla en pantalla y Excel**: la columna «Total general» se excluye salvo cuando es el *único* valor de la tabla (filas por mes sin «Columnas por»: ahí es la cifra de cada mes; si no, la fila «Fecha por mes» de la matriz no tendría nada que resaltar). La fila «Total general» solo se excluye si es la última (una categoría real con ese nombre en un resumen sigue siendo un grupo).
- **Excel**: `_conditional_format(ws, fmt, header_row, frame, total_label, whole_body)` recibe el *cuerpo* del frame (sin la fila de totales) en lugar de `labels`/`names` sueltos, porque necesita los valores para dejar fuera celdas de texto (una regla `CellIs` de Excel colorea un texto como «mayor» que cualquier número). Los rangos de una sola celda se escriben «B5» (openpyxl los normaliza así al leer). Barras con `minLength=0, maxLength=100`: sin eso Excel dibuja una barra mínima del 10 % en los valores ≤ 0, y la pantalla no lleva barra.
- **Semáforo en Excel**: tres reglas `CellIs` en orden — color de «altos» `≥ alto` con `stopIfTrue`, color de «bajos» `< bajo` con `stopIfTrue`, amarillo `between`. La leyenda va en una fila de nota bajo la tabla de la misma hoja («Resumen», «Tabla cruzada», «Tablero») y, en la descarga del constructor, también en «Filtros» (`info`). Pesos o no en la leyenda: en pantalla, si *todas* las celdas resaltadas traen «$»; en Excel, `money` del meta/bloque (con varios valores, solo si todos son pesos): la misma regla.
- **Límites del semáforo**: campos de texto con el formato de las tablas («10.000.000», «1.234,5», leídos con `parseMoneyValue` y mostrados con `formatLimit`); se aplican al salir del campo o con Enter (no en cada tecla). `formatLimit` (pantalla) y `format_limit` (Excel) redondean igual: mitad hacia arriba, sin «-0», sin notación científica. Los límites propuestos usan más cifras si con dos quedan iguales. Una barra deja el resto de la celda en blanco (texto oscuro legible en modo oscuro); en Excel, un rango sin valores positivos no lleva regla de barras.
- **Estado**: el constructor reinicia `tableFormat` solo cuando «Armar análisis» pide otra selección (o cambia el archivo); un filtro nuevo lo conserva. En el tablero, `store.update(id, {format})` lo guarda en `selection.format` sin recalcular la pieza. Un semáforo incompleto se guarda (para que la usuaria termine de escribir) pero `normalizeTableFormat` devuelve null para dibujar y para el Excel. Al leer un tablero guardado, un `format` dañado se cambia por null en silencio (la pieza no se descarta).
- **Backend**: `_table_format` valida `format` en `export_excel` y en cada pieza (las piezas no tabla lo validan pero lo ignoran); `bool` no cuenta como número; NaN/Infinity del JSON dan 400.
- **Pruebas**: `test_excel_export.py` (12 nuevas: cada fila de la matriz con reglas y `sqref` leídos con `load_workbook`) y `test_notebook_routes.py` (7 nuevas, incluida una parametrizada con los dos reportes reales que se salta si no está la variable `SICO_TEST_FILES` con la carpeta de los archivos). Probado también a mano en Python con `cxc_rptvzd_ADMON.xls` y `est_proveedorvdart_admon.xls` (resumen, cruzada, por mes, varios valores, tablero; rangos correctos y 400 en payload inválido). Frontend: specs nuevos de `table-format`, el picker, cell-result, manual-builder y dashboard-board (pieza vieja/dañada, picker oculto al capturar y al presentar, colores y leyenda en la captura).
- **Riesgo/pendiente**: no se abrió el .xlsx en Excel de escritorio (se verificó con openpyxl); el presupuesto de estilos de `cell-result.component.scss` ya estaba por encima de 4 kB y sube ~0,1 kB (solo aviso del build).

## Spec Change Log

- Revisión 1 (sin cambiar la intención congelada): la línea del semáforo del Excel del constructor iba solo en «Filtros»; ahora también va bajo la tabla de su hoja, porque «el semáforo siempre lleva una línea de leyenda» y quien abre o reenvía solo esa hoja veía colores sin límites. Los límites pasan de `type="number"` a texto con puntos de miles: el campo numérico rechazaba «10.000.000», la forma en que escribe la contadora. La leyenda lleva «$» solo si todas las cifras resaltadas son pesos, en pantalla igual que en el Excel.

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|------|----------|-----------|------------------|
| 1 | blind | Pantalla toma la última fila del thead; una fila de nombre de índice (celdas vacías) haría resaltar %, 80/20 y Total | low → patch | El constructor arma una sola fila de encabezado (`table_builder.py` l.1046/1447), pero un índice de varios niveles la añade; `headerTexts` ahora toma la última fila con nombres (`table-format.ts`), spec nuevo |
| 2 | blind | Un semáforo aplica los mismos límites a medidas distintas y el «$» de la leyenda sale de fuentes distintas | medium → patch (leyenda) + defer (límites por columna) | Pantalla: «$» si alguna celda lo trae; Excel: `_values_money_meta` solo si todos. Ahora ambos «todos» (`analyze` en `table-format.ts`); la guía explica que los límites son comunes; límites por columna → deferred-work |
| 3 | blind+edge | Límites propuestos iguales en un rango estrecho (1.000–1.010) | medium → patch | `roundSignificant` a 2 cifras da 1.000/1.000; `suggestThresholds` sube cifras hasta separarlos |
| 4 | blind | Barras ilegibles en modo oscuro: resto de la celda `transparent` con texto oscuro | medium → patch | `linear-gradient(..., transparent)` + `DARK_TEXT`; ahora el resto es `#FFFFFF` (`BAR_TRACK`) |
| 5 | blind | Los límites `type="number"` rechazan «10.000.000» y se ven sin separadores | medium → patch | Campo de texto con `parseMoneyValue`/`formatLimit` (`table-format-picker.component.*`) |
| 6 | blind | Cada tecla de un límite guarda en el tablero y repinta la tabla | low → patch | `onLimit` emitía en `ngModelChange`; ahora en `(change)` (salir del campo / Enter) y no emite si no cambió |
| 7 | blind+edge | Leyenda distinta en pantalla y Excel (0,125; -0; 1e21) | low → patch | Python `round` (mitad par) frente a JS `Math.round`; `String()` en 1e21. Ambos lados: mitad arriba, sin -0, sin exponente; pruebas en los dos |
| 8 | blind | `totalLabel` distinto entre selector y tabla en «Armar análisis» | false | Ambos leen el mismo objeto: el builder pasa `result.totalLabel` (`manual-builder.component.ts` l.626) y `cell-result` lee `totalLabel` del mismo `result`; el cast es solo de tipo |
| 9 | blind | La guía omite conductas visibles | low → patch | Añadidos: reinicio al armar otro análisis, solo fijar como tabla lo lleva, límites comunes con varios valores, cifra no válida, límites iguales (`GUIA_SIN_CODIGO.md`) |
| 10 | blind | En el Excel del constructor la leyenda queda lejos de los colores (solo en «Filtros») | medium → patch | `_legend_row` bajo la tabla en «Resumen»/«Tabla cruzada» (`excel_export.py`) |
| 11 | blind | Barras de Excel con degradado; columna toda negativa da una regla sin sentido | low → patch parcial | Sin regla si el rango no tiene valores positivos; el relleno sólido necesita la extensión 2010 de dataBar que openpyxl no escribe → rechazado (diferencia cosmética), anotado en deferred-work para la prueba en Excel de escritorio |
| 12 | blind | El back valida límites en barras/escala y el front los ignora | low → patch | `_table_format` solo valida límites si `kind == "traffic"`; prueba de 200 con límite basura en barras |
| 13 | blind | Pruebas débiles o frágiles (reportes reales, `endswith("6")`, semáforo en cruzada, varios valores) | medium → patch | Pruebas reforzadas con `_cf_rows`/`_folded_rows`; nuevas de semáforo en cruzada y de varios valores |
| 14 | edge | Entero JSON enorme en un límite → `OverflowError` → 500 | medium → patch | `math.isfinite(10**400)` lanza; `_finite_number` lo atrapa → 400; prueba |
| 15 | edge | Varios valores con pesos y sin pesos: leyenda distinta pantalla/Excel | medium → patch | Igual que #2 |
| 16 | edge | Límite negativo que redondea a cero da «-0» en pantalla | low → patch | Igual que #7 |
| 17 | edge | Límite ≥ 1e21 sale «1e+21» | low → patch | Igual que #7 |
| 18 | verification-gap | Ninguna prueba comprueba que la página envíe `format` al Excel | high → patch | Spec nuevo en `no-code-home.component.spec.ts` |
| 19 | verification-gap | Sin prueba de la línea del semáforo en «Filtros» para tabla cruzada | high → patch | `test_export_excel_traffic_light_on_a_cross_table_writes_its_legend_under_the_table_too` |

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_excel_export.py -q -p no:cacheprovider --basetemp <scratchpad>\pt\13-3-xl` y `tests/test_notebook_routes.py` en tandas de 30 ids -- expected: verde salvo las fallas ya existentes
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: todo verde, build OK

**Manual checks (if no CLI):**
- Con los dos archivos de prueba: resumen y cruzada con cada tipo; Excel abre con las reglas en «Administrar reglas»; PDF del tablero con colores.
