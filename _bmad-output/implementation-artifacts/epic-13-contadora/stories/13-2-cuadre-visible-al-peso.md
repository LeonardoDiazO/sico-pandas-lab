---
title: 'Cuadre visible al peso'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '4ba826a22cbb6d38cde6373503972d61d6fae339'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** La contadora no puede mostrar que las cifras de una tarjeta suman el total del archivo: lo que queda fuera del ranking, en «Otros» o sin valor no se ve junto, y la tarjeta Subzona dice $ 427.576.950 cuando el neto es $ 427.576.949 porque el navegador suma valores ya redondeados (pasa también en otros archivos y columnas).

**Approach:** El backend calcula, en el mismo código pandas de cada tabla, un «cuadre» exacto (partes con filas y valor) y lo devuelve; la pantalla y el Excel solo lo muestran. Una línea bajo cada tarjeta del paso 3, tabla/gráfica del constructor y pieza del tablero, y en el resumen: «Total del archivo (con los filtros) $ X · N filas = Mostrados $ A · a filas + Fuera del ranking (neto ≤ 0) $ B · b filas + Otros (k) $ C · c filas + Sin ‹dimensión› $ D · d filas».

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel (nombres, tipos y columnas desconocidos; nada atado a cxc_rptvzd). Textos en español llano. Nada se ejecuta con eval de texto del usuario; columnas y valores entran al código pandas solo con `repr`. El total del cuadre se calcula con la misma expresión que `filtered_totals` (`pd.to_numeric(src[m], errors='coerce').sum()`) sobre las mismas filas filtradas, así la tarjeta y el resumen dan el mismo peso. Filas: la suma de las partes = filas filtradas, siempre. Valor: se redondea una sola vez (dinero a 0 decimales, otros a 2) y las partes se ajustan por mayor residuo para que sumen exactamente el total redondeado. Partes con 0 filas no se muestran. Ningún helper queda en la sesión.

**Never:** Cambiar el valor de un grupo en la tabla ni los % / 80/20 existentes. Sumar en el navegador para el total de una tarjeta cuando hay cuadre. Cuadre en «Varios valores», en el modo detalle (`detail`), en la tendencia mensual del paso 3, en piezas cifra (KPI) o nota. IA.

**Decisión por defecto:** «Sin valor» = el grupo «(vacío)»/«(sin fecha)» (filas sin dato en la columna de la dimensión), igual que el motivo ya mostrado «sin valor en la columna». Las filas cuya métrica no es número cuentan en su grupo con $ 0 y, si hay, se añade la nota «N filas sin número en ‹métrica› (cuentan $ 0)».
**Decisión por defecto:** Promedio → la línea solo cuadra filas (un promedio no se suma). Conteo → cuadra filas y la cifra es el conteo (sin $).
**Decisión por defecto:** «Mostrados» = grupos de la tabla del backend; el Top 5/10 visual de la tarjeta no cambia el cuadre. En la tabla cruzada el cuadre va sobre «Filas por»; «Antes de … (n meses)» cuenta como Otros; «neto ≤ 0» solo aparece como parte propia cuando la tabla calculó % (si no, esas filas van en Mostrados).
**Decisión por defecto:** El total de la tarjeta («total $ X» del encabezado) pasa a ser la parte «Mostrados» del cuadre; el total por métrica del resumen sigue siendo `totales`.
**Decisión por defecto:** Resumen: «Total del archivo $ X · 519 filas = con los filtros $ Y · 386 filas + quitado por los filtros $ Z · 133 filas»; sin filtros solo «Total del archivo $ X · 519 filas», con la frase «Cada tarjeta cuadra contra este total».
**Decisión por defecto:** La línea sale también en PDF/imagen del tablero y en Presentar (es lo que se presenta). En Excel va un bloque «Cuadre» (Concepto, Filas, Valor) con los valores ya ajustados, debajo de la tabla y de «Fuera del ranking».

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Redondeo | cxc_rptvzd, Saldo por Subzona, sin filtros | Tarjeta y resumen $ 427.576.949; la línea cierra al peso | N/A |
| Neto ≤ 0 | «31 - 60» por Subzona (3 grupos ≤ 0) | Parte «Fuera del ranking (neto ≤ 0) (3)» con filas y valor negativo; cierra | N/A |
| Vacío | Dimensión con celdas en blanco | Parte «Sin ‹dimensión›» con sus filas | N/A |
| Otros | est_proveedorvdart, N E T O por Proveedor, Top 10 | Parte «Otros (k)»; N E T O 381.544.535 cierra | N/A |
| Filtro | Filtro Zona = X | «Total del archivo (con los filtros)», filas = conteo filtrado | N/A |
| No dinero | Cantidad Venta por Proveedor | 2 decimales, cierra (10.207) | N/A |
| Promedio / conteo | agg mean / count | Solo filas / conteo sin $ | N/A |
| Cruzada con fecha | Filas por Fecha (> top meses, con «(sin fecha)») | Partes «Antes de …» y «Sin Fecha» | N/A |
| Métrica vacía | Columna de valor sin ningún número | Total $ 0, nota de filas sin número; sin NaN/inf | `None` en JSON → línea sin valor |
| Sin marcador | Respuesta sin `cuadre` | No se muestra línea; tarjeta usa la suma anterior | Sin error |
| Excel | Exportar resumen, tabla cruzada y tablero | Bloque «Cuadre» igual al de pantalla | N/A |

</frozen-after-approval>

## Code Map

- `backend/app/notebook/table_builder.py` -- `_pareto_marker_lines` (l.586: `_t`, `_filas_g`, `_fuera`, `_fuera_vacio`), `_top_n_lines` (l.689), `build_summary_code` (l.784), `_axis_lines` (l.997: `_otros`, `_etq`), `_pivot_percent_lines` (l.1041: `_fuera_f`), `pivot_lines` (l.1105), `build_pivot_code` (l.1190), `PIVOT_SCRATCH`, `scratch_cleanup_line`, `EMPTY_GROUP_LABEL`/`NO_DATE_LABEL`/`MARGIN_LABEL`, `_looks_like_money`. Aquí van los helpers nuevos.
- `backend/app/notebook/analysis_catalog.py` -- `filtered_totals` (l.263, marcador `TOTALES=`), `_split_stdout` (l.285), `build_catalog` (l.374, bloque pareto l.433).
- `backend/app/notebook/routes.py` -- `summary_table` (l.615), `pivot_table_route` (l.864), `_pop_marker` (l.996), `auto_analysis_route` (`resumen` ~l.1240), `_export_code` (l.1403), `_summary_export_lines` (l.1482), `_SUMMARY_SCRATCH` (l.1527), `_board_code` (l.1634), `_board_piece_blocks` (l.1685), `export_excel` (l.1837, `_EXPORT_OBJECTS`).
- `backend/app/notebook/excel_export.py` -- `_out_of_ranking_rows` (l.296, patrón a copiar), `build_export_workbook` (l.450), `_pivot_sheet` (l.369), `_board_table` (l.601), `build_board_workbook` (l.719).
- `frontend/src/app/models/api.models.ts` -- `AnalysisBlock` (l.93), resumen `totales` (l.126), `TableResult` (l.257).
- `frontend/src/app/shared/analysis-block/` -- getter `total` (ts l.188, suma en navegador: causa del peso), html l.10–16 (total + `outOfRankingNotes`).
- `frontend/src/app/shared/analysis-dashboard/` -- `metricTotal` (ts l.88), html l.17–20.
- `frontend/src/app/shared/manual-builder/manual-builder.component.html` -- `notices` l.171; tabla `<app-cell-result>` ~l.220.
- `frontend/src/app/shared/dashboard-board/` -- html chart ~l.152, tabla ~l.167; estado `st.result`.
- `frontend/src/app/shared/pareto-data.ts` -- `formatValue` (reutilizar).
- No tocar: `detail-rows/*`, `group-filters.ts`, cálculo de `_pct`/`_acum`/`_marca`. Historia independiente (13-1 ya en master); 13-3 (formato condicional) no debe colorear la línea de cuadre.

## Tasks & Acceptance

**Execution:**
- [x] `backend/app/notebook/table_builder.py` -- `CUADRE_PREFIX = "CUADRE="`; `_cuadre_summary_lines(source, value_column, agg, top_n)` tras `_pareto_marker_lines` (antes de `_top_n_lines`) y `_cuadre_pivot_lines(source, agg, rows_are_dates, show_percent)` al final de `pivot_lines`; ambas dejan `_cuadre` = dict `{total, filas, dinero, decimales, sinNumero, partes:[{tipo:'mostrados'|'neto'|'otros'|'vacio', etiqueta, grupos, filas, valor}]}` con ajuste por mayor residuo, valores no finitos → None; `build_summary_code`/`build_pivot_code` lo imprimen con `json.dumps`; nombres nuevos en `PIVOT_SCRATCH`/`DISPLAY_SCRATCH`.
- [x] `backend/app/notebook/routes.py` -- `summary_table` y `pivot_table_route`: `_pop_marker(result, CUADRE_PREFIX)` → `data["cuadre"]` (no en `values` ni `detail`); `_summary_export_lines` y la rama pivot de `_export_code`/`_board_code` dejan `_xl_cuadre` (DataFrame Concepto/Filas/Valor) y se recolecta; `auto_analysis_route` añade `resumen["cuadre"]`.
- [x] `backend/app/notebook/analysis_catalog.py` -- leer y quitar `CUADRE=` del stdout antes de `_split_stdout`; `block["cuadre"]`; `filtered_totals` devuelve también filas y totales del archivo sin filtrar (mismo marcador, campos `filasArchivo`, `totalesArchivo`).
- [x] `backend/app/notebook/excel_export.py` -- `_cuadre_rows(ws, cuadre, styles, money)` («Cuadre» + filas «Total del archivo…», partes) en Resumen, hoja de tabla cruzada y cada bloque del tablero.
- [x] `backend/tests/test_table_builder.py`, `test_analysis_catalog.py`, `test_excel_export.py`, `test_notebook_routes.py` -- cada fila de la matriz con DataFrames sintéticos de nombres raros (comillas, espacios, «Total general» como dato), suma de partes = total y filas = len, caso 0,4+0,4+0,4 que obliga al ajuste, y prueba con los dos .xls del scratchpad si existen (skip si no).
- [x] `frontend/src/app/models/api.models.ts` -- `Cuadre`, `CuadreParte`; `cuadre?` en `AnalysisBlock`, `TableResult`, resumen.
- [x] `frontend/src/app/shared/cuadre/cuadre-line.component.*` -- componente de una línea (`@Input cuadre`, `@Input dimension`, `@Input valueKey`): texto llano, «(con los filtros)» si hay filtros, nota de filas sin número; `role="note"`.
- [x] `frontend/src/app/shared/analysis-block/`, `analysis-dashboard/`, `manual-builder/`, `dashboard-board/` -- usar la línea; `total` = parte mostrados si hay cuadre; resumen con archivo/filtrado/quitado.
- [x] specs de cada componente tocado (línea presente, ausente sin cuadre, promedio sin $, total de tarjeta = backend) + `GUIA_SIN_CODIGO.md` sección «El cuadre al peso».

**Acceptance Criteria:**
- Given cxc_rptvzd sin filtros, when la contadora mira la tarjeta Saldo por Subzona, then el total dice $ 427.576.949 igual que el resumen y la línea cuadra al peso.
- Given el tablero con una tabla y una gráfica fijadas, when descarga Excel o PDF, then cada pieza trae el mismo cuadre que en pantalla.

## Spec Change Log

- **Total de la tarjeta = Mostrados + Otros** (hallazgo B4 de la revisión). La decisión «el total de la tarjeta pasa a ser la parte Mostrados» chocaba con la otra decisión «Mostrados = grupos de la tabla del backend»: con `top_n` el backend dobla la cola en la fila «Otros (k)», que sigue a la vista en la tarjeta, y el total dejaba de ser la suma de lo que se ve (49.955 → 40.951 en la prueba). La intención congelada es que la cifra de la tarjeta sea exacta al peso, no cambiar qué suma. El total ahora suma las partes «mostrados» y «otros» del cuadre (ya ajustadas, sin sumar valores redondeados de la tabla). La línea de cuadre sigue mostrando «Otros (k)» como parte propia. La guía lo explica.
- **Nota de Excel con las mismas palabras que la pantalla**: «(cuentan $ 0)» cuando es dinero (antes «(cuentan 0)» siempre).

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|------|----------|-----------|------------------|
| B1 | blind | Ruta personal del scratchpad como valor por defecto de `_SCRATCH_XLS`; la prueba con .xls reales se salta sin avisar | medium | Arreglado: solo `SICO_PRUEBA_XLS_DIR`; sin variable el skip lo dice, y con variable pero sin archivo falla (`tests/test_table_builder.py`). |
| B2 | blind | `_pop_cuadre` (rutas) y `_pop_cuadre_line` (catálogo) repiten el mismo análisis de la línea | low | Arreglado: una sola `pop_cuadre_line` junto a `CUADRE_PREFIX` en `table_builder.py`, usada por los dos. |
| B3 | blind | En la tabla cruzada la etiqueta «Fuera del ranking (n)» cuenta un «Otros» con neto ≤ 0 | medium | Confirmado: `_fuera_f` incluye la llave doblada; `_cu_neto` ahora excluye `_cu_otro`. Prueba `test_cuadre_cruzada_otros_negativo_no_cuenta_como_fuera_del_ranking`. |
| B4 | blind | El total de la tarjeta (solo Mostrados) deja de coincidir con la tabla que muestra «Otros (k)»; la guía dice lo contrario | medium | Confirmado: `_top_n_lines` dobla después del cuadre y la fila Otros queda visible. Arreglado: total = mostrados + otros (ver Spec Change Log), guía corregida. |
| B5 | blind | La guía no coincide con el resumen en pantalla (sin cifras ni métrica; no dice que Promedio/Contar no tienen línea ni lo de los % en la cruzada) | low | Arreglado en `GUIA_SIN_CODIGO.md`. |
| B6 | blind | Excel dice «(cuentan 0)» y la pantalla «(cuentan $ 0)»; el cuadre del resumen (archivo = filtros + quitado) no va a ninguna exportación | low | Nota arreglada en `excel_export._cuadre_rows`. Exportar el cuadre del resumen queda diferido: el spec pide el bloque bajo cada tabla, no en el resumen del paso 3. |
| B7 | blind | `formatCuadreValue` recorta ceros finales (10.206,5 / 1) | medium | Confirmado: `minimumFractionDigits: 0`. Arreglado a decimales fijos; prueba en `cuadre-line.component.spec.ts`. |
| B8 | blind | PDF e imagen del tablero no tienen prueba de la línea | low | Diferido: usan la misma plantilla de pieza que Presentar (probado); no hay arnés de captura en las pruebas. |
| B9 | blind | Faltan pruebas de cruzada con Contar filas sin valor, llave compuesta, Columnas por + filtros, y de piezas sin cuadre en el Excel del tablero | low | Arreglado: `test_cuadre_cruzada_contar_filas_llave_compuesta_y_columnas_con_filtros`; la prueba del tablero suma una pieza con varios valores (la cifra ya estaba). |
| B10 | blind | `filtered_totals` recorre el archivo dos veces sin filtros; `_cu_mostr` no se usa | low | Arreglado: sin filtros reutiliza `_tt`; `_cu_mostr` quitado de las líneas y de `CUADRE_SCRATCH`. |
| B11 | blind | `metricTotal` devuelve `filtrado` null sin buscar respaldo | low | Arreglado: con `filtrado` null sigue a `totales`/tarjeta; prueba nueva en `analysis-dashboard.component.spec.ts`. |
| E1 | edge | `_pop_cuadre` deja la línea CUADRE cruda en stdout cuando la celda falla después de imprimirla | low | Arreglado: la línea se quita siempre; con error devuelve None. Prueba `test_pop_cuadre_strips_the_line_even_with_an_error_and_rounds_half_up`. |
| E2 | edge | En el catálogo, con error, la línea CUADRE queda en el stdout de la tarjeta | low | Arreglado en `build_catalog`; prueba `test_block_with_error_drops_the_raw_cuadre_line`. |
| E3 | edge | Una línea CUADRE con JSON roto queda en stdout | low | Arreglado: `pop_cuadre_line` quita toda línea CUADRE; prueba `test_pop_cuadre_line_quita_toda_linea_cuadre`. |
| E4 | edge | «Otros» con total ≤ 0 contado en `_cu_neto` | medium | Duplicado de B3 (arreglado). |
| E5 | edge | El formato del bloque Cuadre en Excel usa la marca de dinero del llamador y no la del worker | low | Poco probable (las rutas construyen con `money_columns`); arreglo directo: manda `cuadre['dinero']`. Prueba `test_cuadre_format_follows_the_worker_flag_not_the_caller`. |
| E6 | edge | `round()` de Python redondea la mitad al par (2,5 → 2) | low | Arreglado: mitad hacia arriba en `_cu_armar` y `_round_once`; pruebas `test_cuadre_redondea_la_mitad_hacia_arriba` y la de rutas. |
| E7 | edge | `formatCuadreValue` sin decimales fijos | medium | Duplicado de B7 (arreglado). |
| E8 | edge | Ruta del scratchpad por defecto | medium | Duplicado de B1 (arreglado). |
| E9 | edge | `_xl_cuadre` es dict y el spec dice DataFrame | false | Desviación documentada en Implementation Notes; el único consumidor (`cuadre_table_rows`) lee el dict. |
| E10 | edge | El total de la tarjeta Subzona podría no igualar al resumen | low | Con cxc_rptvzd da 427.576.949 en tarjeta y resumen (prueba con .xls reales). Con vacíos o neto ≤ 0 la diferencia es la esperada y la línea la muestra; ver B4. |
| V1 | verification-gap | La exportación de la tabla cruzada por la ruta no se prueba con su bloque Cuadre | high | Arreglado: `test_export_excel_cross_table_matches_screen` compara el bloque con el `cuadre` de `/pivot-table`. |
| V2 | verification-gap | La prueba con .xls reales depende del scratchpad de la sesión | medium | Arreglado en parte (B1); diferido: dejar una carpeta local durable para `SICO_PRUEBA_XLS_DIR` (datos del cliente, no van al repo). |
| O1 | verification-gap | Ruta absoluta personal en el código de pruebas | medium | Duplicado de B1 (arreglado). |
| O2 | verification-gap | Análisis de la línea CUADRE repetido | low | Duplicado de B2 (arreglado). |

## Implementation Notes

- Se implementó en dos intentos; el segundo (reanudación) encontró backend, frontend y pruebas ya escritos, verificó todo y completó la sección «El cuadre al peso» de `GUIA_SIN_CODIGO.md`.
- Las firmas reales llevan más parámetros que el Code Map: `_cuadre_summary_lines(source, grouping, value_column, agg, top_n, dimension, filtered, money)` y `_cuadre_pivot_lines(source, value, agg, rows_are_dates, show_percent, row_label, filtered, money)`; el ajuste por mayor residuo vive en un helper del worker `_cu_armar`, compartido por las dos. Los nombres auxiliares están en `CUADRE_SCRATCH` (sumado a `PIVOT_SCRATCH` y a la limpieza del resumen), así nada queda en la sesión.
- El cuadre solo se arma con `negatives='separate'` (el modo de las tarjetas, el constructor y la exportación); con varios valores o en el modo detalle no se imprime ni se devuelve.
- `_xl_cuadre` / `_xl_c{i}` son un dict (no un DataFrame): el pickle del worker los transporta igual y `excel_export.cuadre_table_rows` arma Concepto/Filas/Valor con los valores ya ajustados, sin volver a sumar.
- `_pop_cuadre` (rutas) y `_pop_cuadre_line` (catálogo) leen el JSON con `json.loads` en vez de `_pop_marker`, que devuelve texto.
- Resumen: `filtered_totals` calcula en la misma celda los totales del archivo entero (`filasArchivo`, `totalesArchivo`); `_summary_cuadre` redondea una vez y «quitado» = archivo − con filtros ya redondeados, así cierra al peso. La cifra del resumen por métrica toma `cuadre.metricas[].filtrado` cuando existe.
- En la tabla cruzada las fechas toman «Antes de …» como Otros vía `_cu_otro`, capturado antes de que «Columnas por» reutilice `_etq`/`_otros`.
- Verificado con los dos .xls: Saldo por Subzona = 427.576.949 (cierra con 519 filas); N E T O por Proveedor (Top 10) = 381.544.535 con Otros; Cantidad Venta = 10.206,57 con 2 decimales y «Sin Proveedor Descripcion» (5 filas); «31 - 60» por Subzona saca 3 grupos «Fuera del ranking (neto ≤ 0)» (25 filas, valor 0 en ese archivo).
- Tras la revisión: helper único `pop_cuadre_line`, redondeo mitad hacia arriba, total de tarjeta = Mostrados + Otros, decimales fijos en pantalla y pruebas nuevas (ver Review Triage Log).
- Sin cambios en `detail-rows/*`, `group-filters.ts` ni en `_pct`/`_acum`/`_marca`.

## Design Notes

Ajuste por mayor residuo (dentro del worker, en pandas/Python puro): `exactas = [p.valor for p in partes]`; `r = round(total, d)`; `base = [floor(x·10^d)/10^d]`; repartir `round((r − Σbase)·10^d)` unidades a las partes de mayor residuo (orden estable). Vale con negativos (floor con signo).

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_table_builder.py -q -p no:cacheprovider --basetemp <scratchpad>/pt/13-2-tb` (y `test_analysis_catalog.py`, `test_excel_export.py` por separado; `test_notebook_routes.py` en tandas de 30 ids) -- expected: verde salvo las fallas ya conocidas
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: verde, build OK

**Manual checks (if no CLI):**
- Con los dos .xls: Saldo por Subzona = $ 427.576.949 en tarjeta, resumen y Excel; N E T O por Proveedor cierra con Otros; un filtro cambia «con los filtros».
