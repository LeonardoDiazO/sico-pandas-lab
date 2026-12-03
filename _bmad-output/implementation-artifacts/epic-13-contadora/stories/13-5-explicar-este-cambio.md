---
title: 'Explicar este cambio'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '6bd86f8b9d54abc276ea93f85eec08e250f3f903'
route: 'dispatch'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Con la comparación de dos cortes o dos periodos (13-4) la contadora ve que la cartera bajó $ 40 M, pero tiene que armar a mano tabla por tabla para saber en qué zona, vendedor o cliente se movió la cifra.

**Approach:** Botón «Explicar este cambio» sobre el total de la comparación o sobre una de sus filas. El backend genera código pandas (sin IA) que, para cada columna de agrupación, reparte la diferencia entre sus valores: cuánto subió o bajó cada uno, qué parte del cambio representa y qué tan concentrado está el movimiento. La pantalla ordena las columnas de la más a la menos concentrada, muestra las mayores subidas y bajadas, y un aviso fijo de que describe los datos y no da causas.

**Depende de 13-4:** debe estar en master. Se usa lo que ella entrega: dos «lados» de la comparación, cada uno `{variable, filters}` (dos archivos = dos variables; dos fechas de corte o dos periodos = la misma variable con filtros de fecha distintos), la columna de valor y su resumen. 13-5 no construye su propio selector de cortes.

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel: las columnas a explicar salen de los roles del paso 2 (rol `dimension`), nunca de nombres fijos. Textos en español llano. Nada se ejecuta con `eval` de texto de la usuaria; columnas, valores y etiquetas entran al código pandas solo con `repr`. La suma de los cambios de todos los valores de una columna cuadra al peso con el cambio total. Las claves de grupo son las mismas de las tablas (`_norm`, blanco → «(vacío)»). El aviso «Esto muestra dónde cambiaron las cifras entre los dos cortes; no dice por qué. Las causas hay que confirmarlas con quien conoce la operación.» siempre visible encima del resultado. Nada queda en la sesión del worker.

**Never:** Sin IA ni frases causales («porque», «debido a»). No se tocan el cálculo de las tablas ni el de la comparación de 13-4. No se explica un promedio. No se agrega a Mi tablero, al Excel ni al PDF en esta historia. No hay «Ver filas» desde la explicación.

**Decisión por defecto (resumen):** solo Suma y Conteo; con varias columnas de valor (edades de cartera) se suman por fila, igual que la tabla.
**Decisión por defecto (columnas):** se analizan hasta 15 columnas con rol `dimension`, en el orden del perfil; se omiten, con su razón, las de un solo valor en ambos cortes, las de más de 500 valores distintos y las que faltan en un corte. Las de fecha e identificador no entran.
**Decisión por defecto (medida):** «concentración» de una columna = el mayor cambio de un solo valor en el sentido del cambio total ÷ la suma de los cambios absolutos de todos sus valores (0–100 %). Se ordena por concentración y, a igualdad, por más valores distintos.
**Decisión por defecto (cuánto mostrar):** por columna, hasta 5 subidas y 5 bajadas; en pantalla las 3 columnas más concentradas abiertas y «Ver las demás (n)».
**Decisión por defecto (cambio compensado):** si |cambio| < 0,5 o < 1 % del movimiento total, no se muestran porcentajes del cambio (se mostrarían de miles por ciento) y se avisa «El total casi no cambió: hubo subidas y bajadas que se compensaron».
**Decisión por defecto (una fila):** «Explicar» en una fila de la comparación añade a los dos lados el filtro de grupo de 13-1 (`{column, group}`) y quita esa columna de las que se explican.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Dos archivos | `cxc_rptvzd_ADMON` en dos variables con saldos distintos, Suma de Saldo | Antes, Después, cambio y %; columnas ordenadas; Σ cambios por columna = cambio total | N/A |
| Dos periodos | Misma variable, lado A Fecha ene, lado B Fecha feb | Igual que arriba sobre las filas de cada periodo | N/A |
| Valor nuevo / que sale | Vendedor solo en B (o solo en A) | Antes 0 (o Después 0), marca «nuevo» / «ya no está» | N/A |
| Compensado | Total igual, A sube 10 y B baja 10 | Sin % del cambio; aviso de compensación; subidas/bajadas visibles | N/A |
| Sin cambio | Ambos lados idénticos | «Los dos cortes dan lo mismo en las columnas elegidas; no hay nada que explicar.» | N/A |
| Columna omitida | 1 solo valor / >500 valores / falta en un lado | En «No se analizaron»: «tiene un solo valor», «tiene demasiados valores distintos», «no está en el corte …» | N/A |
| Conteo | agg `count`, sin columna de valor | Cambio en filas («+12 filas») | N/A |
| Varios valores | Corriente, 1-30, …, Más de 90 | Valor por fila = suma de esas columnas | N/A |
| Promedio | agg `mean` | 400 «Con promedio no se puede repartir el cambio; usa Suma o Conteo.» | Mensaje en el panel |
| Datos sucios | Valor con texto/vacíos; dimensión con vacíos; nombre con comillas | Texto → no cuenta (coerce); vacío → «(vacío)»; nombre con `'` funciona | N/A |
| Base cero | Antes = 0 | % del total «sin base» (null) | N/A |
| Una fila | Explicar «COSTA NORTE» de la comparación por Zona | Ambos lados filtrados a esa zona; Zona no aparece entre las columnas | N/A |
| Falla | Worker con error/timeout; valor ausente en un lado | Mensaje claro + «Reintentar» | No cierra el panel |

</frozen-after-approval>

## Code Map

- `backend/app/notebook/table_builder.py` -- REUTILIZAR sin cambios: `_filter_lines` (l.330, devuelve líneas + fuente `_filtrado`; con filtros de grupo l.301), `_NORMALIZER_LINE` (l.53), `normalize_filters` (l.147), `scratch_cleanup_line` + `PIVOT_SCRATCH` (l.978–994), suma por fila de varias columnas como `pivot_lines` (l.1154). 13-4 también tocará este archivo: no editarlo.
- `backend/app/notebook/analysis_catalog.py` -- patrón a copiar: marcador JSON en stdout (`TOTALS_PREFIX` l.74, `filtered_totals` l.263 con `import json as _json` y limpieza) y `_read_marker` (l.202).
- `backend/app/notebook/routes.py` -- patrón de ruta `/detail-rows` (l.1043: validación, `_valid_filters_list` l.389, `_manager().execute`, respuesta con `error`). Añadir `/explain-change` cerca de ella.
- `frontend/src/app/models/api.models.ts` -- `ManualFilter`/`GroupFilter` (l.315–322), `ColumnRole` (l.60).
- `frontend/src/app/notebook/services/notebook.service.ts` -- patrón `detailRows` (l.165).
- `frontend/src/app/shared/detail-rows/` -- patrón de panel con error + Reintentar; `group-filters.ts` arma `GroupFilter`.
- Vista de comparación de 13-4 (ubicarla con `grep -rn "Comparar" frontend/src/app/shared frontend/src/app/no-code`) -- punto de entrada; solo se le agregan los botones.

## Tasks & Acceptance

**Execution:**
- [x] `backend/app/notebook/change_explainer.py` (nuevo) -- `build_explain_change_code(before, after, value_columns, agg, dimensions)`: `_filter_lines` de cada lado guardado en `_lado_a`/`_lado_b`; valor por fila (`pd.to_numeric(errors='coerce')`, suma de varias columnas, 1 por fila en conteo); por dimensión, claves `_norm` (blanco → «(vacío)»), `groupby` en ambos lados, unión externa con 0, cambio, concentración, top 5/5, marca nuevo/ya no está; omitidas con razón; imprime `EXPLICA=` + JSON (no finitos → null) y limpia `PIVOT_SCRATCH` + sus nombres. `ExplainChangeError` para promedio, sin dimensiones o lados mal formados.
- [x] `backend/app/notebook/routes.py` -- `POST /explain-change` {before:{variable,filters,label}, after:{…}, valueColumns:[str], agg:"sum"|"count", dimensions:[str]}: valida (400 con mensaje llano), ejecuta, lee el marcador, devuelve `{before, after, change, changePct, balanced, dimensions:[{column, concentration, groups, ups, downs}], skipped:[{column, reason}], notes, error}`.
- [x] `backend/tests/test_change_explainer.py` (nuevo) -- una prueba por fila de la matriz I/O ejecutando el código con `build_namespace`/`execute_code` (como `_run_cell` de `test_table_builder.py` l.1038), más: Σ cambios = cambio total al peso, nada queda en el namespace, nombre de columna con comillas, filtro de grupo en ambos lados; prueba con los dos archivos reales (`cxc_rptvzd_ADMON.xls` y `est_proveedorvdart_admon.xls`) marcada `skipif` si no existen; rutas con el `client` de Flask (400 promedio, 400 filtros inválidos, error del worker).
- [x] `frontend/src/app/models/api.models.ts`, `notebook.service.ts` -- tipos `ExplainChangeRequest`/`ExplainChangeResult` y `explainChange()`.
- [x] `frontend/src/app/shared/explain-change/explain-change.component.*` (nuevo, declarado en `shared-module.ts`) -- recibe la petición; muestra aviso fijo, encabezado «Antes $ X → Después $ Y: cambio $ Z (+N %)», tarjetas por columna con frase «En {columna}, {valor} concentra el N % del movimiento», tabla Antes/Después/Cambio/% del cambio con flecha y marca nuevo/ya no está, «Ver las demás (n)», «No se analizaron», carga, error + Reintentar. Pesos con `shared/money-format.ts`; conteo en filas.
- [x] Vista de comparación de 13-4 -- «Explicar este cambio» en el total y «Explicar» por fila (filtro de grupo + quita esa columna); dimensiones = columnas con rol `dimension` del perfil efectivo.
- [x] Specs: `explain-change.component.spec.ts` (aviso siempre visible, compensado sin %, omitidas, error/Reintentar, conteo) y el spec de la vista de 13-4 (botones arman la petición correcta).
- [x] `GUIA_SIN_CODIGO.md` -- sección «Explicar un cambio» tras la de comparar cortes: qué muestra, cómo leer la concentración y el % del cambio (puede pasar de 100 % si otros van en contra), por qué una columna no se analizó, y el aviso de que no da causas.

**Acceptance Criteria:**
- Given una comparación de dos cortes con Suma de Saldo, when la usuaria pulsa «Explicar este cambio», then ve las columnas ordenadas por concentración y, en cada una, la suma de los cambios mostrados más «el resto» cuadra con el cambio total al peso.
- Given un archivo con columnas de nombres desconocidos (p. ej. `est_proveedorvdart_admon.xls`), when se explica un cambio, then se usan las columnas que el paso 2 marcó como agrupación, sin nombres fijos en el código.
- Given el resultado en pantalla, when se lee cualquier texto, then no hay palabras de causa y el aviso de que describe los datos está visible.

## Implementation Notes

- **Lados desde 13-4.** 13-4 no entrega «lados» sino su selección (`mode`, `swap`, `periods`, `dateColumn`). La vista los arma: dos archivos = `df` y `df_corte_2` (en el orden de «Intercambiar»); dos periodos = la misma variable con los filtros de arriba más un filtro de fecha `{column, from, to}` por periodo. El filtro de fecha de `_filter_lines` usa la misma regla que el periodo de 13-4 (`>= desde`, `normalize() <= hasta`, sin fecha fuera); verificado con `cxc_rptvzd_ADMON.xls` (sep vs oct 2026): totales idénticos a la comparación de 13-4 ($ 23.402.715,1 → $ 79.531.305,8).
- **Subidas y bajadas por el valor de la celda, no por stdout.** Con 15 columnas el JSON pasaba el límite de 20.000 caracteres de stdout (se cortaba). El resumen va en `EXPLICA=`; las filas (máx. 15×10 = 150 < 200) van como el DataFrame de la celda (`globals().pop('_exp_vista')`, mismo truco de 13-4 para no dejarlo en la sesión) y `change_explainer.assemble()` las reparte por columna.
- **«El resto».** Cada columna trae `rest: {groups, change}` = cambio total − lo mostrado, así subidas + bajadas + resto cuadran exacto con el cambio (prueba `_cuadra`).
- **Concentración.** Como dice el spec; si el total es 0 o está compensado se usa el mayor cambio absoluto. «Movimiento total» para la regla de compensado = el de la columna que más se movió.
- **Roles en la vista.** El perfil efectivo convierte `dimension` e `identificador` en `categorica`, así que no se pueden distinguir. Se añadió `stepRoles` en `no-code-home` (lo mismo que se guarda con `saveRoles`) y el input `roles` en `compare-cuts`. Sin roles confirmados no hay columnas para explicar y el botón dice cómo conseguirlas (tras la revisión; ver Spec Change Log).
- **«Explicar» por fila** es una lista «Explicar una fila» + botón, no un botón dentro de cada fila: la tabla la pinta `app-cell-result` con HTML del backend y meter botones ahí habría tocado el cálculo/HTML de 13-4. Para una dimensión de fecha el filtro de grupo lleva `month: true`.
- **Sin colores de bueno/malo** en subidas y bajadas (subir no siempre es bueno: una cartera); la flecha y el signo bastan.
- **Pesos.** `shared/money-format.ts` no tiene un formateador (solo `looksLikeMoney`); el componente formatea «$ 1.234» como `compare-cuts` y decide pesos con `money` del backend (que respeta `moneyColumns` del paso 2).
- **Variable validada** como identificador de Python en el backend (entra sin repr en `_filter_lines`).
- Pruebas: `test_change_explainer.py` 19 verdes (incluye los dos archivos reales); `test_table_builder.py`, `test_compare_builder.py` verdes; `test_notebook_routes.py` en 5 tandas: solo la falla conocida `test_export_excel_plain_file_uses_fallback_style`. Front: 318 verdes, build OK.

## Spec Change Log

- **Revisión 1 — sin roles confirmados ya no se explica con las columnas `categorica`.** La implementación usaba todas las columnas de texto del perfil cuando el paso 2 no estaba confirmado; eso dejaba entrar identificadores (Nit, Código), contra «Las de fecha e identificador no entran» y «las columnas a explicar salen de los roles del paso 2». El código ahora sigue la intención congelada: sin roles `dimension` confirmados el botón queda apagado con `NO_EXPLAIN_COLUMNS`. La intención no cambia.
- **Revisión 1 — las columnas que pasan de 15 no viajan por stdout.** Con un archivo muy ancho la lista de omitidas por el límite podía pasar los 20.000 caracteres de stdout; ahora la ruta las añade con `assemble(..., extra_skipped)`. Mismo resultado en pantalla.

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|------|----------|-----------|------------------|
| 1 | blind | Explicar una fila de la propia columna de fecha de los periodos deja vacío el lado «después» | low → patch | 13-4 permite `dimension == dateColumn`; la explicación cuadra con la fila pero no aporta. `explainRowBlockedReason` lo bloquea y `explainRow` respeta el bloqueo (`compare-cuts.component.ts`). |
| 2 | blind | `explainRows` supone que el último registro es «Total general» | false | `compare_lines` siempre agrega «Total general» al final y `_display_lines` lo conserva (199 + 1); no hay «Otros» y las claves son las crudas de `_clave`. |
| 3 | blind | Umbral fijo de medio peso para «compensado» en valores que no son dinero | low → rechazado | Es la «Decisión por defecto (cambio compensado)» del spec congelado; caso raro (cambios totales < 0,5 en cantidades con decimales). |
| 4 | blind | Ruta personal del scratchpad en `test_change_explainer.py` | medium → patch | Se quitó `_SCRATCHPAD`; la prueba real usa solo `SICO_TEST_FILES`, como `test_compare_builder.py`. |
| 5 | blind | La guía no dice qué pasa sin roles ni los mensajes de bloqueo | medium → patch | Se quitó el respaldo a `categorica` (ver Spec Change Log) y la guía explica el botón apagado, la fila sin otra agrupación, la fila de la columna de periodos y la espera. |
| 6 | blind | Ejemplo «64 %» en la guía vs «64,3 %» en pantalla | low → patch | `percentText` deja un decimal; la guía dice 64,3 %. |
| 7 | blind | Sin mensaje cuando todas las columnas se omiten y el total cambió | medium → patch | `NOTHING_ANALYSED_TEXT` en `explain-change`; backend `noChange` exige columnas analizadas. |
| 8 | blind | `pct` se calcula y no se muestra | low → rechazado | Lo pide la fila «Base cero» de la matriz (null = sin base); la tabla sigue las columnas del spec. Campo inofensivo. |
| 9 | blind | `SECOND_VARIABLE` copiado a mano en el frontend | low → patch | `test_frontend_uses_the_same_second_variable` compara la constante TS con `compare_builder.SECOND_VARIABLE`. |
| 10 | blind | «Reintentar» no arregla un 409 | medium → patch | En 409 `explain-change` oculta Reintentar y emite `lost`; `compare-cuts.onExplainLost` olvida el segundo archivo como `compare()`. |
| 11 | blind | La explicación abierta queda vieja si cambian roles o filtros | medium → patch | `ngOnChanges` cierra la explicación con `roles`/`filters` nuevos. |
| 12 | blind | Huecos de pruebas backend (1 %, desempate, 500/501, límite de 15) | medium → patch | Pruebas nuevas en `test_change_explainer.py`; se quitó `Factura` sin uso. |
| 13 | blind | Huecos de pruebas frontend (bloqueo por fila, sin roles, swap) | medium → patch | 5 casos nuevos en `compare-cuts.component.spec.ts`. |
| 14 | blind | Archivos grandes: dos `.map` en Python por fila y columna | low → patch | `_clave` se calcula una vez por valor distinto (`map` con dict). |
| 15 | edge | Celda «inf» hace `change` None y `None > 0` revienta | low → patch | `_exp_num` cambia ±inf por NaN (no cuenta, y suma en «no son número»); prueba `test_infinite_cells_do_not_count`. |
| 16 | edge | Sin filas en ambos lados: «tiene un solo valor» y «dan lo mismo» | low → patch | Nueva razón `REASON_NO_ROWS`; `noChange` falso sin columnas analizadas. |
| 17 | edge | `noChange` con todas las columnas omitidas | low → patch | Igual que #7/#16: `noChange` exige `_exp_cols`. |
| 18 | edge | Omitidas por el límite de 15 llenan stdout | medium → patch | Viajan fuera de stdout (`assemble(..., extra_skipped)`); prueba `test_columns_past_the_limit_are_listed_after_the_others`. |
| 19 | edge | Valor líder de texto largo rompe stdout | low → patch | `MAX_LEADER_TEXT = 120` en el resumen; las filas llevan el texto completo. |
| 20 | edge | 409 no avisa a Comparar cortes | medium → patch | Igual que #10. |
| 21 | edge | Explicar mientras la comparación se recalcula usa filtros nuevos contra tabla vieja | medium → patch | `explainBlockedReason` = `EXPLAIN_WAIT` mientras `loading`; filtros nuevos cierran la explicación. |
| 22 | edge | Clave de mes calculada tras el filtro del periodo | maybe-false/low → diferido | `_group_lines` (table_builder, fuera de alcance) calcula `_a_fecha` sobre el subconjunto; solo pesa con otra columna de fecha como «Comparar por» en modo periodos. En deferred-work. |
| 23 | edge | Clave `index` si la etiqueta del corte = la de la dimensión | false | `_labels` de 13-4 renombra `dim_label` hasta que no choca con etiquetas ni columnas fijas. |
| 24 | edge | Cambio de menos de medio peso se ve «+$ 0» con ▲ | low → patch | `shownValue` decide signo y flecha por el valor redondeado. |
| 25 | edge | El spec pide `money-format.ts` y no se usa | low → rechazado | `money-format.ts` no tiene formateador (solo `looksLikeMoney`); anotado en Implementation Notes. |
| 26 | edge | Sin roles entran identificadores | medium → patch | Igual que #5. |
| 27 | edge | Redondeo por fila en pantalla puede no cuadrar al peso visible | low → rechazado | El backend cuadra exacto (prueba `_cuadra`); la pantalla muestra pesos enteros como el resto de la app. |
| 28 | vgap | Regla «casi no cambió» sin prueba | high (verificado) → patch | `test_almost_balanced_change_has_no_share_of_the_change` (0,3 y 5 de 1.005, y el caso sí-%). |
| 29 | vgap | Desempate por más valores sin prueba | high (verificado) → patch | `test_a_tie_puts_first_the_column_with_more_values`. |
| 30 | vgap | Explicar con cortes intercambiados sin prueba | high (verificado) → patch | `with the cuts swapped, the sides are swapped too`. |
| 31 | vgap | `stepRoles` → Comparar cortes sin prueba | high (verificado) → patch | Spec en `no-code-home.component.spec.ts` y caso `roles = null` en compare-cuts. |

## Design Notes

Concentración con ejemplo: Zona, cambio total −100. COSTA −90, NORTE −30, SUR +20 → movimiento 140; mayor en el sentido del total = 90 → 64 %. «% del cambio» por valor = cambio ÷ total: COSTA 90 %, NORTE 30 %, SUR −20 %. Una columna de 2 valores tiende a salir alta; por eso el desempate favorece más valores y la guía lo explica.

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_change_explainer.py -q -p no:cacheprovider --basetemp "<scratchpad>\pt\explica"` -- expected: verde
- `cd backend && python -m pytest tests/test_table_builder.py -q -p no:cacheprovider --basetemp "<scratchpad>\pt\tb135"` -- expected: verde (solo la falla ya conocida, si aplica)
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: verde, build OK (nunca a la vez que pytest)

**Manual checks (if no CLI):**
- Render con `cxc_rptvzd_ADMON.xls` en dos periodos (columna Fecha) y en dos cortes (dos archivos), y con `est_proveedorvdart_admon.xls` en dos cortes (no tiene fecha; Articulo, 363 valores, sí se analiza): el orden de columnas tiene sentido, los totales cuadran con la comparación de 13-4 y el aviso se ve.
