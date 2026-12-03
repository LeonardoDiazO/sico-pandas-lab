---
title: 'Comparar dos cortes del mismo reporte'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: 'eb126cba67e6b1257eaeef48cf91bf985a96742a'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** La contadora recibe el mismo reporte cada mes (o un archivo con varias fechas) y hoy no puede ver qué cambió entre un corte y otro: tiene que cruzar dos Excel a mano para saber qué zona subió, cuál bajó y qué clientes aparecieron o se fueron.

**Approach:** Una pestaña nueva «Comparar cortes» en el paso 4. Corte 1 es el archivo del paso 1; corte 2 es un segundo archivo que sube ahí (sus columnas se emparejan por nombre) o, si el archivo tiene una columna de fecha, dos periodos de esa columna. Por una dimensión muestra: valor de cada corte, diferencia, % de variación, «▲ Sube / ▼ Baja / = Igual» y el estado «Nuevo / Ya no está / En ambos», con fila «Total general». Se descarga a Excel y se fija a Mi tablero (pieza recalculable).

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel: columnas, nombres y tipos desconocidos; nada se programa para un archivo concreto. Textos en pantalla en español llano, sin jerga. Nada se ejecuta con eval de texto del usuario: el código pandas se arma en el servidor y columnas, valores, etiquetas y fechas entran solo con `repr`. Los filtros del paso 4 se aplican a los dos cortes. Diferencia = corte 2 − corte 1, calculada sobre los valores exactos (el «Total general» cuadra al peso: diferencia total = total 2 − total 1). Las claves de grupo usan las mismas `_norm`/`_clave` que la tabla cruzada (blanco → «(vacío)», fecha → mes `AAAA-MM`). Subir el segundo archivo no reemplaza el archivo principal ni su perfil ni su formato. Nada de la comparación queda en la sesión salvo el segundo archivo.

**Never:** Sin IA, sin causas («explicar el cambio» es 13-5). No clic a filas de detalle en la tabla de comparación. No cambiar el cálculo de las tablas existentes. No unir más de dos cortes. No emparejar columnas por posición ni por parecido difuso.

**Decisión por defecto (emparejar columnas):** primero nombre exacto; si no, nombre normalizado (sin espacios al borde, espacios repetidos como uno, sin mayúsculas ni tildes). La columna del segundo archivo se renombra al nombre del primero al subirla. Se informa: «Emparejadas», «Solo en el primer archivo», «Solo en el segundo archivo». Si coinciden menos de la mitad de las columnas del primero: aviso «Parece otro reporte», pero se deja comparar.
**Decisión por defecto (segundo archivo):** se guarda en la sesión como `df_corte_2`; si necesita limpieza se aplica la limpieza propuesta sin preguntar; si tiene varias hojas usables se toma la de más columnas emparejadas (empate: la primera) y se dice cuál. Subir otro archivo principal olvida el segundo en pantalla.
**Decisión por defecto (orden y etiquetas):** corte 1 = archivo del paso 1 o periodo más antiguo; botón «Intercambiar». Etiquetas editables (máx. 40 caracteres): por defecto el nombre del archivo sin extensión, o el periodo (`2026-10` si es un mes entero, si no `01/10/2026 a 15/10/2026`). Etiquetas iguales → « (1)»/« (2)». Columnas fijas: «Diferencia», «% variación», «Cambio», «Estado».
**Decisión por defecto (periodos):** dos rangos desde/hasta sobre una columna tipo fecha; por omisión el último mes con datos y el anterior. Periodos que se cruzan → no se compara. Filas sin fecha reconocible quedan fuera y se avisa cuántas.
**Decisión por defecto (resumir):** solo «Suma» o «Contar filas» (sin promedio). % variación = diferencia / |corte 1|; vacío («—») si corte 1 es 0. Orden por |diferencia| de mayor a menor; en pantalla 200 grupos como máximo con aviso, el Excel trae todos.
**Decisión por defecto (filtros):** un filtro sobre una columna que no existe en el segundo archivo bloquea la comparación con el nombre del filtro; no se ignora en silencio.
**Decisión por defecto (tablero):** pieza tipo tabla `compare`; en modo archivo, si el segundo archivo ya no está en la sesión, la pieza dice «Vuelve a subir el segundo archivo en Comparar cortes».

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Grupo en ambos | Zona A: 100 → 150 | 100 · 150 · 50 · 50 % · ▲ Sube · En ambos | N/A |
| Nuevo | Grupo solo en corte 2 (80) | 0 · 80 · 80 · — · ▲ Sube · Nuevo | N/A |
| Ya no está | Grupo solo en corte 1 (40) | 40 · 0 · −40 · −100 % · ▼ Baja · Ya no está | N/A |
| Base negativa / cero / igual | −100→−50; 0→30 (ambos); 70→70 | +50 / 50 % ▲; +30 / — ▲; 0 / 0 % = Igual | N/A |
| Nombres distintos | « Saldo» vs «saldo», «Razón» vs «Razon» | Emparejadas y listadas | N/A |
| Falta columna clave | Dimensión o valor no está en el 2.º archivo | No compara | 400 «La columna «X» no está en el segundo archivo» |
| Otro reporte | < 50 % de columnas emparejadas | Aviso «Parece otro reporte», compara si hay dimensión y valor | N/A |
| Filtro sin columna | Filtro sobre columna ausente en el 2.º | Bloqueo con el nombre del filtro | 400 |
| Valor como texto | En el 2.º, «Saldo» con «N/D» | Se cuentan como vacías, aviso «3 celdas no son número» | N/A |
| Periodos | «Fecha»: oct vs nov | Mismo cálculo sobre las filas de cada periodo | N/A |
| Sin fecha / cruce | Archivo sin columna fecha; periodos que se cruzan | Opción desactivada con motivo; 400 «Los periodos se cruzan» | N/A |
| Varias hojas / inservible | 2.º archivo con 2 hojas; o sin tabla | Toma la mejor y la nombra; mensaje del perfilador | 400 |
| Muchos grupos | 600 grupos | 200 en pantalla + aviso; Excel 600 | N/A |
| Sesión perdida | `df_corte_2` no existe | «Vuelve a subir el segundo archivo…» | 409 |
| Nombres raros | Columnas con comillas, `{}`, saltos | Funciona (repr) | N/A |

</frozen-after-approval>

## Code Map

- `backend/app/notebook/routes.py` -- `upload_excel` (l.189) y `_bind_or_stage` (l.138): llaman `remember_profile`/`remember_style`, que pisan el perfil y formato del principal → la ruta nueva NO debe usarlos. `profile_workbook` (import l.13); `profile["dataframe"]` ya viene limpio aunque el veredicto sea `usable_con_limpieza`. `_valid_filters_list` (l.389), `_money_list` (l.407), `_pop_notices` (l.759), `_pop_marker` (l.996), `_table_response_data` (l.566). Tablero: `MAX_BOARD_PIECES`/`BOARD_PIECE_KINDS` (l.1514), `_valid_board_pieces` (l.1539), `_board_code` (l.1634, deja `_filtrado` como fuente de las piezas siguientes), `_board_piece_blocks` (l.1685), `_export_board` (l.1739). `/export-excel` (l.1836) como modelo de manejo de errores 409/422/504.
- `backend/app/notebook/table_builder.py` -- reutilizar `_filter_lines` (l.330, siempre escribe `_filtrado`), `_NORMALIZER_LINE` (l.53), `_KEY_LINE` (l.986), `_DATE_PARSER_LINES` (l.115), `NO_DATE_LABEL`, `MARGIN_LABEL`, `NOTICE_PREFIX`, `DISPLAY_HELPER_LINES` (l.475), `_money_format_expr` (l.453), `scratch_cleanup_line`, patrón final `_vista` de `build_pivot_code` (l.1190). No tocar.
- `backend/app/notebook/execution.py` -- `MAX_RESULT_ROWS=200`, records = celdas ya formateadas.
- `backend/app/notebook/excel_export.py` -- `_write_frame` (l.235), `_header_row`, `build_board_workbook` (l.719), `_board_table` (l.601). 13-3 añade formato condicional aquí antes: no romperlo.
- `frontend/src/app/shared/data-source-panel/data-source-panel.component.ts` -- `uploadFile` (l.150) sube como `'df'` y registra en `DatasetService` (que reinicia Sin código): el segundo archivo NO pasa por aquí.
- `frontend/src/app/notebook/services/notebook.service.ts` -- `pivotTable` (l.136), `exportExcel` (l.188); `frontend/src/app/models/api.models.ts` -- `TableResult`, `ManualFilter`, `BoardExportPiece`.
- `frontend/src/app/no-code/no-code-home/no-code-home.component.{html,ts}` -- pestañas del paso 4 (html l.169–196, `step4Tab`/`Step4Tab` l.301, `onStep4TabKey` l.387, `onPin` l.412); `effectiveProfile`, `manualFilters`; `saveBlob` en `shared/save-blob.ts`.
- `frontend/src/app/shared/dashboard-board/board.models.ts` (`PieceKind`, `PieceSelection`, `exportPiece`, `isBoardPiece`, `DEFAULT_SIZES`), `piece-data.ts` (`pieceErrorMessage`), `dashboard-board.component.ts` (`request` l.403, `onResult` l.428).
- `frontend/src/app/shared/cell-result/` -- muestra la tabla (`result_html`).
- Dependencias: 13-5 se apoya en esta historia (reutilizará `compare_builder` y `CompareSelection`): dejar las líneas de cada corte en funciones separadas. 13-8 serializará la pieza `compare`. Las columnas calculadas de 13-6 no existen en el segundo archivo: saldrán como «Solo en el primer archivo».

## Tasks & Acceptance

**Execution:**
- [x] `backend/app/notebook/compare_builder.py` (nuevo) -- `name_key(nombre)`, `match_columns(cols_1, cols_2)` → `{renombres, emparejadas, solo_1, solo_2, pocas}`; `validate_compare(payload)` (dimensión, valor o contar, agg sum|count, modo `file`|`dates` con periodos válidos y sin cruce, etiquetas); `compare_lines(fuente_1_lineas, fuente_2_lineas, ...)` y `build_compare_code(...)`: filtra cada corte con `_filter_lines` (guarda y restaura `_filtrado`), claves `_norm`/`_clave`, agrega, une, calcula columnas, ordena, «Total general», imprime `AVISO:` (nuevos, ya no están, celdas no numéricas, filas sin fecha, recorte) y deja `_vista` formateada (pesos si el valor es dinero, % con el helper existente, «—» en vacío). Sin restos en la sesión.
- [x] `backend/app/notebook/routes.py` -- `POST /comparison-file` (multipart): perfila, elige hoja, renombra, `bind` como `df_corte_2` sin `remember_*`; responde `{rows, sheet, emparejadas, solo1, solo2, pocas}`; 400 sin columnas/sin perfil principal. `POST /compare-cuts`: valida, 400 por columna/filtro ausente en el 2.º (comprobado en el worker con marcador), 409 si falta `df_corte_2`, respuesta como `/pivot-table` + `notices`. `POST /export-comparison`: hojas «Comparación» (numérica, pesos y %), «Columnas» (modo archivo), «Filtros». Tablero: `"compare"` en `BOARD_PIECE_KINDS`, validación en `_valid_board_pieces`, frame en `_board_code`, bloque tabla en `_board_piece_blocks`.
- [x] `backend/app/notebook/excel_export.py` -- `build_compare_workbook(...)` reutilizando `_write_frame`/`_header_row`.
- [x] `backend/tests/test_compare_builder.py` (nuevo), `backend/tests/test_notebook_routes.py`, `backend/tests/test_excel_export.py` -- una prueba por fila de la matriz; total cuadra; repr con nombres raros; nada queda en la sesión; `_filtrado` intacto en el tablero; corrida con `cxc_rptvzd_ADMON.xls` y `est_proveedorvdart_admon.xls` (corte 2 derivado: filas quitadas, valores cambiados, encabezados con otra capitalización).
- [x] `frontend/src/app/models/api.models.ts`, `notebook.service.ts` -- `CompareSelection`, `ComparisonFileResult`, `uploadComparison`, `compareCuts`, `exportComparison` (blob).
- [x] `frontend/src/app/shared/compare-cuts/compare-cuts.component.*` (nuevo, en `shared-module.ts`) -- modo, carga y reporte de columnas, dimensión, valor/«Contar filas», periodos, etiquetas, «Intercambiar», «Comparar», resumen («3 nuevos · 2 ya no están · total ▲ $ X»), tabla con `app-cell-result`, «Descargar Excel», «Fijar al tablero», errores con «Reintentar».
- [x] `frontend/src/app/no-code/no-code-home/` -- tercera pestaña «Comparar cortes» (ARIA y flechas), pasa perfil y filtros, olvida el 2.º archivo al cambiar el principal, fija vía `onPin`.
- [x] `frontend/src/app/shared/dashboard-board/` -- `PieceKind` `'compare'`, `PieceSelection.compare`, `isBoardPiece`, `exportPiece`, `DEFAULT_SIZES`, `request`/`onResult` y mensaje de segundo archivo perdido.
- [x] specs de cada componente/servicio tocado (incluido `compare-cuts.component.spec.ts`) y `GUIA_SIN_CODIGO.md` -- sección «Comparar dos cortes» (cómo emparejar, qué significa cada columna, periodos, Excel, tablero).

**Acceptance Criteria:**
- Given el principal cargado y filtro Zona activo, when sube el segundo archivo y compara por Vendedor, then ambos cortes se filtran por Zona y el Total general de cada corte coincide con «Armar análisis» de su archivo con los mismos filtros.
- Given el segundo archivo cargado, when vuelve a «Armar análisis» y descarga Excel, then el archivo principal, su formato y sus filas no cambiaron.
- Given una pieza de comparación fijada, when cambia los filtros o descarga el Excel del tablero, then la pieza se recalcula y sale como tabla en la hoja «Tablero».

## Implementation Notes

- **Límite de 199 grupos en pantalla.** La ejecución captura como máximo 200 filas (`MAX_RESULT_ROWS`). Si no se recorta antes, se perdería la fila «Total general». Por eso la pantalla muestra hasta 199 grupos (los de mayor diferencia) más el total, con un `AVISO:` que lo dice. El Excel trae todos los grupos.
- **`build_compare_workbook` no usa `_write_frame`.** La spec pedía reutilizarlo, pero la hoja *Comparación* necesita la fila de total en negrita con borde superior, la columna «% variación» como fracción con formato `0.0%` y «—» cuando no hay base, y eso `_write_frame` no lo permite sin cambiarle el contrato. Se reutiliza `_header_row` y el mismo estilo del archivo. `_board_table` y `_column_number_formats` sí aprendieron `percent_columns` por bloque, para que la pieza del tablero muestre el % con formato de porcentaje.
- **El reporte de columnas viaja en `df_corte_2.attrs['sico_columnas']`.** Así la hoja *Columnas* del Excel sale del mismo emparejamiento que vio la pantalla sin guardar nada más en la sesión. `attrs` sobrevive al envío al worker. El segundo archivo se liga con `bind` sin `remember_*`, así que el perfil, el formato y las filas del principal no cambian (lo verifica una prueba).
- **Los problemas se detectan en el worker, sin excepciones.** Falta `df_corte_2` → 409 «Vuelve a subir el segundo archivo en Comparar cortes.». Columna o filtro ausente en el 2.º → 400 con el nombre. El código de comparación deja `_cmp_problema` y la ruta lo convierte con `problem_message`. En el tablero, una pieza de comparación sin segundo archivo muestra ese mensaje en su celda (pantalla y hoja *Tablero*) y las demás piezas se siguen calculando y descargando.
- **`_filtrado` intacto.** La comparación filtra cada corte con `_filter_lines`, que escribe `_filtrado`; se guarda antes y se restaura después (centinela `_cmp_nada`), porque las piezas del tablero que vienen después lo usan.
- **Contrato de Intercambiar y nombres.** En modo archivo, `swap: true` hace que el segundo archivo sea el corte 1 (el servidor intercambia las fuentes). En modo fechas, el frontend intercambia los periodos y manda `swap: false`. En los dos casos los nombres se mueven con su corte. Un nombre escrito por el usuario no se cambia por uno por defecto. Si los dos nombres quedan iguales, el servidor agrega (1)/(2). Si chocan con una columna fija («Diferencia»…), agrega « (corte)». Si chocan con la dimensión, esta pasa a «X (grupo)».
- **Nombre por defecto del corte 1.** `ExcelDataset` ahora guarda `fileName` (opcional). Lo pasa `data-source-panel` a `registerLoad`, para que el corte 1 se llame como el archivo principal (sin extensión). Sin nombre, se usa «Archivo principal».
- **El segundo archivo se olvida en el frontend** cuando cambia `fileKeyOf(perfil)` y cuando el servidor responde 409. En el servidor, `df_corte_2` queda en la sesión del worker hasta que se sube otro segundo archivo, otro archivo principal (`/upload-excel` lo quita; revisión 13-4) o se reinicia el kernel. Una pieza fijada que dependía de él muestra el mensaje de volver a subirlo.
- **Periodos por defecto:** el mes de la última fecha con datos (vía `/column-range`) y el anterior. Si ese pedido falla, el usuario escribe las fechas.
- La hoja del segundo libro se elige por la mayor cantidad de columnas emparejadas con el principal.
- El SCSS del componente queda cerca del presupuesto de 4 kB (hoy por debajo; muchos otros componentes ya lo superan con aviso).

## Spec Change Log

- **Revisión 13-4: `build_compare_workbook` no reutiliza `_write_frame`.** La tarea pedía «reutilizando `_write_frame`/`_header_row`». Se acepta la desviación: la hoja *Comparación* necesita el total en negrita con borde, «% variación» como fracción con `0.0%` y «—» sin base, y `_write_frame` no lo permite sin cambiar su contrato, que usan las otras hojas (riesgo de romper 13-3). Se reutilizan `_header_row`, `_Styles`, `_value_format` y `PERCENT_FORMAT`/`MONEY_FORMAT`. Las constantes de columna («Diferencia», «% variación», «—») ahora se importan de `compare_builder`.
- **Revisión 13-4: «olvida el 2.º archivo al cambiar el principal» también en el servidor.** La intención congelada («Subir otro archivo principal olvida el segundo») solo se cumplía en pantalla: `df_corte_2` seguía en la sesión, renombrado contra el principal anterior. Ahora `/upload-excel` lo quita de la sesión (`_forget_second_file`) antes de perfilar el nuevo principal.
- **Revisión 13-4: el aviso «muestro los 199» no va al Excel.** El aviso es cierto en pantalla, pero el Excel trae todos los grupos; `compare_lines(..., row_cap_notice=False)` en la exportación.

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|---|---|---|---|
| 1 | blind+edge | Nombre de corte igual al encabezado renombrado de la dimensión («Zona (grupo)», «Zona») → `reset_index` falla en Excel y tablero | high | Reproducido: `dim_label == labels[0]`. patch: `_labels` repite « (grupo)» hasta que no choque; prueba `test_label_equal_to_the_renamed_dimension_never_clashes` |
| 2 | blind | El Excel dice «muestro los 199… El Excel trae todos» en la hoja *Filtros* | medium | `build_compare_export_code` → `compare_lines(notices=True)` → `_compare_info_lines`. patch: `row_cap_notice=False`; aserción en `test_many_groups_cap_on_screen_but_not_in_excel` |
| 3 | blind | «1 fila … quedaron fuera» (verbo en plural) y la prueba lo fijaba | low | patch: «quedó»/«quedaron»; pruebas singular y plural |
| 4 | blind+edge | `/compare-cuts` sin `df` (sesión reiniciada) devolvía 200 con «name 'df' is not defined» | medium | `compare_cuts` no mapeaba NameError/`session_restarted`. patch: 409 «La sesión se reinició, vuelve a subir el archivo.»; prueba de ruta |
| 5 | blind+edge(×2) | `df_corte_2` nunca se libera y queda viejo al cambiar el principal | medium | Nada lo quitaba en el servidor. patch: `_forget_second_file` en `/upload-excel`; prueba `test_a_new_main_file_forgets_the_second_file` |
| 6 | blind+edge | Hoja *Tablero*: «% variación» sin base salía en blanco, no «—» | medium | `_board_table` dejaba None. patch: `blank_text` por bloque; pruebas en excel_export y en ruta |
| 7 | blind | La pieza del tablero no muestra avisos ni resumen; recorta a 199 sin decirlo | low | Igual que las otras piezas del tablero (solo tabla). Guía lo dice ahora; resto diferido |
| 8 | blind | 2.º archivo limpiado sin avisar; guía sin .xlsx/.xls, reinicio ni hoja | low | La limpieza sin preguntar es decisión del spec. patch: guía ampliada |
| 9 | blind | No hay selector de hoja en el 2.º archivo | false | Decisión por defecto del spec: «se toma la de más columnas emparejadas … y se dice cuál». Guía explica qué hacer |
| 10 | blind | Hoja *Columnas* no dice qué archivo es el corte 2 ni «Parece otro reporte» | low | `attrs` traía `archivo`/`pocas` sin usar. patch: dos líneas nuevas; aserción en `test_export_comparison_sheets_and_formats` |
| 11 | blind | Tras 409 el corte 2 conserva el nombre del archivo perdido; la descarga con 409 no olvida el archivo | low | patch: `forgetSecond()` (vuelve a nombres por defecto) en `compare()` y `downloadExcel()`; specs |
| 12 | blind | `lastFileName` de una carga anterior podría nombrar el corte 1 | false | `registerLoad` solo usa `fileName` cuando hay `profile` (carga de Excel, que siempre pasa por `uploadFile`); las tablas sico no traen perfil |
| 13 | blind | Constantes duplicadas (excel_export / compare_builder / front) | low | patch parcial: excel_export importa `DIFF_LABEL`/`PCT_LABEL`/`NO_BASE` de `compare_builder`; el par front/back queda (front sin acceso al módulo Python) |
| 14 | blind | Faltan pruebas (hora en el día final, choque de nombres, hoja inservible) y código muerto | low | patch: pruebas nuevas; quitados `_r, namespace = result, _ns` y `lost = None` |
| 15 | blind+verif | Pruebas con archivos reales se saltan sin `SICO_TEST_FILES` | low | Los archivos son del cliente y no van al repo; corridas aquí con la variable (19 pasan). Diferido (mismo caso que 13-2 V2) |
| 16 | edge | Base con ruido de coma flotante (1e-14) daba un % enorme | medium | `where(_cmp_t['_1'] != 0)`. patch: `round(6) != 0` (grupo y total); prueba `test_a_base_that_is_zero_with_float_noise_has_no_percentage` |
| 17 | edge | Nombre de 40 letras + « (corte)»/« (1)» pasa de 40 | low | patch: `_with_suffix` recorta antes del sufijo; prueba |
| 18 | edge | Misma clave como texto en un archivo y número en otro («001» vs 1) → todo Nuevo/Ya no está sin aviso | low | Diferido: requiere heurística de aviso |
| 19 | edge | Filtro de valores del principal deja el corte 2 vacío sin aviso | low | Diferido: mismo aviso que #18 |
| 20 | edge | Tablero: solo la fila «Total general» → tabla de ceros en Excel | low | Solo posible en modo periodos sin datos (el tablero rechaza filtros sin filas). patch: «Sin datos con estos filtros»; prueba de ruta |
| 21 | edge | Encabezados duplicados en el 2.º archivo | false | `excel_profiler._dedupe_names` los vuelve únicos y el renombre nunca apunta a un nombre ya presente (el exacto se empareja primero) |
| 22 | edge | Periodos escritos antes de que llegue `/column-range` se pisan | low | patch: `periodsEdited`; spec |
| 23 | edge | Nombre borrado → el servidor usaba «Archivo principal» | low | patch: se manda el nombre por defecto visible; spec |
| 24 | edge | Mismo archivo re-perfilado: selección vieja se seguía enviando | low | patch: `dropStaleChoices()`; spec |
| 25 | edge | Intercambiar estando bloqueado dejaba el resultado sin intercambiar | low | patch: `swapCuts` usa `rerun()`; spec |
| 26 | edge(claim) | `build_compare_workbook` no reutiliza `_write_frame` | low | Desviación aceptada y anotada en Spec Change Log |
| 27 | verif | Formatos de la pieza «compare» en *Tablero* solo probados con un bloque a mano | medium | patch: la prueba de ruta comprueba `"$ "#,##0`, `0.0%` (0.2) y «—» |
| 28 | verif | El nombre del archivo principal hasta `DatasetService` sin prueba | medium | patch: caso en `data-source-panel.component.spec.ts` |

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_compare_builder.py -q -p no:cacheprovider --basetemp <scratchpad>\pt\c134` (y `test_excel_export.py`, `test_table_builder.py` por separado; `test_notebook_routes.py` en tandas de 30 ids) -- expected: verde salvo las dos fallas ya existentes
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: verde, build OK

**Manual checks (if no CLI):**
- Render: `cxc_rptvzd_ADMON.xls` contra una copia con filas quitadas y un saldo cambiado (por Zona y por mes con «Fecha»); `est_proveedorvdart_admon.xls` contra copia con encabezados en minúsculas; Excel abre con pesos y %.
