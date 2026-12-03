---
title: 'Columnas calculadas guiadas'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '17948fd5f239f97b38bc96b63d34e802e1166ba7'
route: 'dispatch'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** La contadora necesita cifras que el archivo no trae («Saldo − Abono», «Descuento como % de Venta», días vencidos) y hoy las hace en Excel, fuera de la herramienta, sin poder filtrarlas ni presentarlas.

**Approach:** En el paso 4, «Agregar columna calculada» abre un diálogo guiado (fórmula de una lista, columnas, vista previa de 10 filas, nombre, rol, «Es dinero»). La columna se crea en el DataFrame de la sesión con plantillas pandas, por eso sirve en filtros, constructor, tablero, Ver filas y Excel; la definición se guarda en el navegador y se reaplica tras F5.

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel (columnas, nombres y tipos desconocidos). Español llano en pantalla. Nada se ejecuta con eval de texto del usuario: `op` es de la lista cerrada `subtract|add|divide|percent|days` y elige una plantilla fija. Columnas, nombres, fechas y valores entran al código pandas solo con `repr`. Números con `pd.to_numeric(errors='coerce')`; fechas con `_a_fecha`. Lo que no se puede calcular queda vacío (NaN), nunca `inf`. Aplicar es todo o nada e idempotente (se envía siempre la lista completa).

**Never:** Sin IA ni fórmulas escritas a mano. Las calculadas no salen en pasos 2 y 3. No tocar el cálculo de tablas, filtros ni Ver filas. Nada persiste en el servidor fuera de la sesión.

- Decisión por defecto (fórmulas): A − B, A + B, A ÷ B, «A como % de B» = A ÷ B × 100 en puntos, «Días entre fechas» = fin − inicio en días enteros. A ≠ B.
- Decisión por defecto (fin de «Días»): «Hoy» (preseleccionada; fecha del navegador, cambia al recargar otro día), «Una fecha que eliges» (corte fijo) u «Otra columna de fecha». Futuro → días negativos.
- Decisión por defecto (operandos): columnas número (o fecha) según roles del paso 2 y calculadas anteriores; máximo 20.
- Decisión por defecto (rol): «Para sumar o promediar» sugerido; puede pasar a «Para agrupar».
- Decisión por defecto («Es dinero»): resta/suma si A o B es dinero; división si A es dinero y B no; % y días nunca. Editable.
- Decisión por defecto (nombre): sugerido («A − B», «A como % de B», «Días desde A hasta hoy») mientras no se edite; 1–60 caracteres; distinto (sin mayúsculas ni espacios de borde) de toda columna y de «Total general», «Cantidad de filas», «Otros», «(vacío)».
- Decisión por defecto (en uso): borrar o renombrar se bloquea si la usa un filtro, pieza, el constructor u otra calculada, diciendo cuáles; editar la fórmula sí se permite.
- Decisión por defecto (persistencia): localStorage por `fileKeyOf` del perfil base, como roles y filtros; otro archivo (o volver a subirlo) empieza sin calculadas.
- Decisión por defecto (13-4, va antes): si hay segundo corte cargado, se aplican también a él; si le falta un operando, se avisa y esa columna no existe allí.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Resta | cxc: Saldo − Valor | Columna de 519 filas, dinero marcado | N/A |
| División por cero | cxc: Saldo ÷ Valor (10 con Valor 0) | 10 vacías; nota «10 filas quedan vacías porque Valor es 0» | Sin inf |
| Porcentaje | proveedor: Valor Descuento como % de Valor Gravado | Puntos %, no dinero, nombre con «%» | N/A |
| Texto como número | proveedor: Devolucion Neta (texto) + Venta Neta | Convierte; no numéricas vacías y contadas en nota | N/A |
| Días a hoy | cxc: F.Vencto → 2026-12-02 | 198, 167…; puede diferir de «Dias» del reporte | N/A |
| Fecha ilegible | celda «abc» | Vacía, con nota | N/A |
| Sin fechas | archivo sin fecha | «Días entre fechas» deshabilitada con motivo | N/A |
| Nombre inválido | vacío / «Saldo» / «total general» | No guarda; mensaje junto al campo | 400 mismo texto |
| Inyección | nombre `x'); import os #` | Es solo texto (repr) | 400 si columna no existe |
| En uso | borrar calculada usada en filtro y pieza | Bloqueado, nombra filtro y pieza | N/A |
| F5 | pieza sobre calculada | Se reaplica antes de calcular piezas; filtros y piezas vuelven | Sesión perdida: aviso existente, definiciones se conservan |
| Excel | análisis o tablero | Hoja Datos con la columna; línea «Columna calculada «X» = Saldo − Valor» | N/A |

</frozen-after-approval>

## Code Map

- `backend/app/notebook/routes.py` -- `remember_profile` en `_bind_or_stage` (l.138) y `confirm_excel_cleanup` (l.335); `_builder_columns_problem` (l.788) valida contra el perfil recordado (las calculadas deben estar ahí); `_pop_marker` (l.996); `/detail-rows` (l.1044) como patrón; `classify_columns_route` (l.1135) debe ignorar `computed`; `info` del Excel (l.1986) y de `_export_board` (l.1788).
- `backend/app/notebook/worker_manager.py` -- `remember_profile`/`get_known_profile` (l.381–405). No cambiar firmas.
- `backend/app/notebook/table_builder.py` -- reutilizar `_DATE_PARSER_LINES` (l.115), `scratch_cleanup_line` (l.992), etiquetas l.31–45. No tocar.
- `frontend/src/app/no-code/no-code-home/no-code-home.component.ts` -- `profileWithRoles` (l.179), patrón storage `saveRoles` (l.53), `resumeBoard` (l.331), `applyExcel` (l.855), `applyRoles` (l.896), `resetAll`. `excelProfile` sigue siendo base (llave del archivo).
- `.../no-code-home.component.html` -- paso 4 (l.155), panel antes de `<app-manual-filters>`.
- `frontend/src/app/shared/manual-filters/manual-filters.component.ts` -- `ngOnChanges` (l.290) limpia y restaura `savedFilters` al cambiar perfil.
- `frontend/src/app/shared/manual-builder/manual-builder.component.ts` -- `ngOnChanges` (l.172) resetea.
- `frontend/src/app/shared/dashboard-board/` -- recalcula con perfil nuevo (l.231); `fileKeyOf` (`board.models.ts` l.99) incluye nombres de columnas: usar perfil base.
- `frontend/src/app/shared/money-format.ts` -- registro único (l.70); `column-classification` (l.180) lo pisa.
- `frontend/src/app/shared/detail-rows/detail-rows-dialog.component.*` -- patrón `<dialog>`.

## Tasks & Acceptance

**Execution:**
- [x] `backend/app/notebook/computed_columns.py` -- nuevo: `normalize_definitions(defs, base_columns)` (forma `{name, op, a, b?, until?:{kind:today|date|column, date?, column?}, role, money}`, reglas de nombre/operandos/orden/20; `ValueError` llano), `build_apply_code(variable, defs, previous, today)` (todo en `_cc_nuevas`, luego `var = var.drop(columns=previous, errors='ignore').assign(**_cc_nuevas)`, `NOTA=` por columna, limpia scratch), `build_preview_code` (10 filas, sin tocar la sesión), `describe_definition`.
- [x] `backend/app/notebook/routes.py` -- `POST /computed-columns/preview` y `POST /computed-columns` {variable, columns, today}: 409 si el perfil recordado es de otra variable; tras éxito `remember_profile` con base + `{name, type, computed, formula}`; líneas del Excel; excluir `computed` en classify/auto-analysis.
- [x] `backend/tests/test_computed_columns.py`, `backend/tests/test_notebook_routes.py` -- cada fila de la matriz con los dos .xls (vía profiler) y un DataFrame de nombres raros; idempotencia, todo o nada, preview sin efecto, builder/detalle/Excel con calculada.
- [x] `frontend/src/app/models/api.models.ts`, `notebook.service.ts` -- `ComputedColumnDef`, `previewComputedColumn()`, `applyComputedColumns()`.
- [x] `frontend/src/app/shared/money-format.ts` -- `setComputedMoney(marked, all)`: enviado = (marcas paso 2, o sugeridas al subir) − calculadas no marcadas ∪ marcadas.
- [x] `frontend/src/app/shared/computed-columns/` -- panel (lista legible, agregar, editar, borrar con bloqueo «en uso» como input), `<dialog>` (vista previa con espera 300 ms, solo vale la última, error con Reintentar), `computed-columns-store.ts`.
- [x] `frontend/src/app/no-code/no-code-home/` -- `effectiveProfile` = base + calculadas + roles; restaurar en `resumeBoard`/`applyExcel(first)` antes de exponer el perfil (tablero bloqueado «Preparando columnas calculadas…»); olvidar en archivo nuevo/`resetAll`; pasar filtros vivos a `filtersToRestore` antes de cambiar perfil; calcular «en uso»; segundo corte de 13-4.
- [x] `manual-builder.component.ts` -- mismo archivo con columnas cambiadas: conservar lo armado si sus columnas existen y recalcular.
- [x] specs de panel, store, money-format, no-code-home y builder cubriendo la matriz en pantalla.
- [x] `GUIA_SIN_CODIGO.md` -- sección «Columnas calculadas» en el paso 4 (fórmulas, vacías, «hoy», dinero, en uso, F5) y pregunta frecuente.

**Acceptance Criteria:**
- Given una calculada, when la usa en filtro de rango, «Valor», una pieza y Ver filas, then todos la muestran y el total del diálogo coincide con la celda.
- Given el diálogo abierto, when cambia la fórmula, then la vista previa se actualiza y nada se crea hasta «Crear columna».

## Implementation Notes

- **Backend.** `computed_columns.py` arma el código como texto (todo con `repr`): `normalize_definitions` (nombres con los mismos textos que la pantalla, operandos que existen en el archivo o en una calculada anterior, `op` de la lista cerrada, máximo 20), `build_apply_code` (todo en `_cc_nuevas`, luego un solo `drop(previous).assign(**_cc_nuevas)`; un error a mitad no cambia nada), `build_preview_code` (columnas genéricas `a`, `b`, `resultado`; la sesión no se toca), `build_second_code` y `describe_definition`. Los resultados son `float64` con `inf → NaN` (no `Int64`: `pd.NA` complicaba JSON/Excel). Notas por motivo: división entre 0, texto donde iba número, fecha ilegible y celda vacía (««X»: N filas quedan vacías porque …»).
- **Rutas.** `POST /computed-columns/preview` y `POST /computed-columns` (409 sin perfil u otra variable / sesión perdida; 400 con el texto llano; 422 si falla al ejecutar). El perfil recordado pasa a ser base + `{name, type, money, computed, formula, definition, today}`; la respuesta no incluye `definition`/`today`. La vista previa reemplaza el nombre en edición por «Vista previa» (único) para no fallar mientras se escribe. Classify y auto-analysis ignoran las calculadas; las líneas «Columna calculada «X» = …» van en la hoja Filtros del Excel de análisis y del tablero.
- **Segundo corte (13-4).** `/computed-columns` las aplica también a `df_corte_2` si existe (con aviso por columna a la que le falta un operando, y las dependientes tampoco se crean). Sorpresa: `/comparison-file` emparejaba contra todas las columnas del perfil, así que las calculadas habrían salido como «solo en el primero»; ahora empareja solo las del archivo y crea allí las calculadas guardadas en el perfil (`computedNotes` en la respuesta, se muestran en Comparar cortes). La pantalla actualiza `second.columns` con `computedApplied()`.
- **`fileKeyOf`** ignora las columnas `computed`: sin eso, Comparar cortes olvidaba el segundo archivo al crear una calculada (usa el perfil del paso 4 como llave).
- **Pantalla.** `effectiveProfile` = roles(base) + calculadas; tras guardar siempre es un objeto nuevo (otra fórmula con el mismo nombre y tipo también debe recalcular). Los filtros vivos pasan a `filtersToRestore` antes. F5/mismo archivo: `computedPending` oculta el paso 4 («Preparando columnas calculadas…») hasta reaplicarlas, y los filtros guardados se validan contra el perfil completo; con 409 se muestra el aviso y las definiciones se conservan. Con el tablero de otra sesión (`sessionLost`) no se pide nada.
- **«En uso»** se calcula en la pantalla (filtros, piezas incluida la de comparar, formulario/armado del constructor, otras calculadas) y se pasa al panel como función estable (no un objeto por ciclo).
- **Dinero.** `setComputedMoney(marked, all, suggested?)`: el tercer argumento (sugeridas al subir) se usa solo mientras el paso 2 no ha publicado sus marcas. El paso 2 vuelve a publicar solo las del archivo sin borrar las calculadas.
- **Constructor.** Mismo archivo (variable, filas y columnas no calculadas) y lo armado sigue sirviendo → se conserva y se recalcula; si no, se reinicia como antes.
- Pruebas: `test_computed_columns.py` usa los dos .xls con `SICO_TEST_FILES` (como 13-4/13-5; sin la variable se saltan). Verificado: cxc Saldo ÷ Valor deja 10 vacías con su nota; F.Vencto → 198, 167 a 2026-12-02.

## Spec Change Log

- **Revisión 13-6 — «en uso» también bloquea cambiar «Uso».** La decisión congelada solo nombraba borrar y renombrar. Pero pasar de «Para sumar o promediar» a «Para agrupar» cambia el tipo (número ↔ grupo), y eso rompe el filtro de rango, la pieza o la calculada que la usan. Se bloquea con el mismo texto («No se puede cambiar el uso: la usa …»). Editar la fórmula se sigue permitiendo, como dice el spec.
- **Revisión 13-6 — segundo corte.** La decisión «se aplican también a él» no decía qué hacer si el segundo archivo ya trae una columna con el mismo nombre. Se respeta la columna del archivo y se avisa. Al volver a aplicar solo se quitan las calculadas que se le crearon (quedan en `attrs['sico_calculadas']`).
- **Revisión 13-6 — «todo o nada» en las dos tablas.** El código primero calcula todo, en `_cc_nuevas` y `_cc_nuevas2`. Solo al final reasigna la tabla principal y el segundo corte, dentro de un `try/finally` que borra lo auxiliar. Así cumple la frase congelada «Aplicar es todo o nada» también cuando el segundo corte falla.

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|------|----------|-----------|------------------|
| 1 | blind | Fecha final vacía en «Días entre dos columnas» no tiene nota | medium → patch | `_definition_lines` agrega «X está vacía» para la columna final; `test_each_empty_row_is_counted_once_and_empty_end_dates_have_a_note`. |
| 2 | blind | El segundo corte puede perder o pisar una columna propia con el mismo nombre | high → patch | `_second_compute_lines` salta y avisa si el nombre está en `_cc_base2`; solo quita lo creado antes (`attrs`); `test_the_second_file_keeps_its_own_column_with_the_same_name`. |
| 3 | blind | «Todo o nada» se rompe si falla el segundo corte (huérfanas en `df`) | high → patch | Primero se calcula todo y al final se reasignan las dos tablas, con `try/finally`; `test_a_failure_in_the_second_cut_changes_neither_table`. |
| 4 | blind | Nombres con salto de línea parten el marcador NOTA= | medium → patch | `label()` pasa los nombres a una sola línea; `name_problem` y `nameProblem` rechazan caracteres de control; `test_line_breaks_in_column_names_do_not_split_the_notes`. |
| 5 | blind | Cambiar «Uso» de una calculada en uso no se bloquea | medium → patch | `roleError` en `computed-columns.component.ts` (ver Spec Change Log); spec «cambiar «Uso» … se bloquea». |
| 6 | blind | Vista previa con «%» y tablas sin «%» | low → patch | `resultText` ya no agrega «%» (puntos, como las tablas); la guía lo dice; spec «la vista previa muestra el resultado como las tablas». |
| 7 | blind | Sin «Reintentar» si falla la restauración tras F5 | medium → patch | `computedRestoreFailed` y `retryComputedRestore()` (no en 409); aviso en `no-code-home.component.html`; specs de no-code-home. |
| 8 | blind | El backend no valida el tipo de los operandos | low → rechazado | El perfil del servidor tiene los tipos de la subida, no los roles del paso 2 (p. ej. «Devolucion Neta», texto, usada como número). Validar contra él rechazaría casos válidos. La pantalla filtra por rol y `to_numeric`/`_a_fecha` dejan vacío lo que no sirve. |
| 9 | blind | Errores crudos de pandas en pantalla; cualquier NameError = sesión perdida | medium → patch | Mensajes llanos fijos en las dos rutas; `_session_lost(result, variable)` solo con la variable del archivo; `test_computed_failure_is_in_plain_words`. |
| 10 | blind | Las notas cuentan una fila dos veces | medium → patch | `_note` lleva `_cc_r` (ya contadas) y cuenta cada fila por el primer motivo; prueba #1 comprueba suma = vacías. En los dos .xls también da igual. |
| 11 | blind | Reglas de nombre copiadas en el front sin prueba de sincronía | low → patch parcial / diferido | Se alinean `maxlength` (60), el conteo por caracteres (`Array.from`) y los de control. La prueba cruzada de `RESERVED_NAMES` y la diferencia entre `casefold` y `toLocaleLowerCase` (ß) quedan en deferred-work: el servidor igual responde 400 con el texto llano. |
| 12 | blind | Faltan pruebas front del segundo corte y del rol «Para agrupar» | medium → patch | `compare-cuts.component.spec.ts` (`computedApplied`, `computedNotes`), spec de no-code-home con `second` y `test_grouping_by_a_computed_column_shows_whole_numbers`. |
| 13 | blind | `computedUsage` ignora la selección de «Comparar cortes» | medium → patch | `CompareCutsComponent.usesColumn` y la rama en `computedUsage`; spec «en uso: también «Armar análisis» y la comparación». |
| 14 | blind | Comentario contradictorio, `today` muerto, `savedComputed` > 20 | low → patch / rechazado | Se corrige el comentario de `first` y se quita el chequeo muerto de `today`. Lo de más de 20 no puede pasar: guardar ya limita a 20, y si una definición no es válida descartar la lista entera es a propósito, porque hay dependencias. |
| 15 | edge | Vista previa falla al editar una columna que otra posterior usa | high → patch | La ruta recorta `raw[:index+1]`; `test_computed_preview_while_editing_a_column_a_later_one_uses`. |
| 16 | edge | Segundo corte reasignado antes de fallar (claim «todo o nada») | high → patch | Igual que #3. |
| 17 | edge | Columna propia del segundo archivo pisada (backend) | high → patch | Igual que #2. |
| 18 | edge | `computedApplied` quita del menú una columna propia del segundo archivo | medium → patch | Solo quita lo que guarda `second.computedCreated`; la ruta devuelve `computedCreated`; spec de compare-cuts. |
| 19 | edge | Saltos de línea en operandos o nombre | medium → patch | Igual que #4. |
| 20 | edge | Caracteres de control en el nombre vía API | medium → patch | Igual que #4 (400 «El nombre no puede tener saltos de línea ni tabulaciones.»). |
| 21 | edge | Vista previa o aplicar que fallan dejan `_cc_*` en la sesión | medium → patch | `_guarded` (try/finally con `scratch_cleanup_line`); `test_a_failed_preview_leaves_nothing_in_the_session`. |
| 22 | edge | Cambio de rol u operación en uso | medium → patch | Igual que #5. Cambiar la fórmula está permitido por el spec. |
| 23 | edge | La restauración falla y el panel queda sin salida | medium → patch | Igual que #7. |
| 24 | edge | Registro de dinero vacío apaga la heurística por nombre | low → rechazado | Solo pasa si `baseMoney` es null y la subida no sugirió ninguna columna de dinero. Esa sugerencia sale de la misma regla por nombre, así que el conjunto vacío dice lo mismo, y el paso 2 publica sus marcas enseguida. |
| 25 | edge | ß/SS: la pantalla acepta y el servidor rechaza | low → diferido | Igual que #11; el 400 llega con el texto llano junto al campo. |
| 26 | edge | Notas con filas solapadas | medium → patch | Igual que #10. |
| 27 | edge | Claim: 422 sin cambios, pero sesión y perfil divergen | high → patch | Igual que #3. |
| 28 | edge | Claim: la vista previa no se actualiza en cadenas | high → patch | Igual que #15. |
| 29 | edge | Claim: la vista previa fallida deja variables | medium → patch | Igual que #21. |
| 30 | gap | `computedApplied` sin prueba | verificado → patch | Caso nuevo en `compare-cuts.component.spec.ts` y en no-code-home con `second` no nulo. |
| 31 | gap | «Armar análisis» en «en uso» sin prueba | verificado → patch | Spec de no-code-home con `builder` falso cuyo `usesColumn('Neto')` es true. |
| 32 | gap | «Siempre un perfil nuevo» sin prueba | verificado → patch | Spec «guardar otra fórmula con el mismo nombre y tipo da un perfil nuevo» (`not.toBe(before)`). |
| 33 | gap | `paramsFit` mira `scatterX` del formulario | false | El recálculo también arma la dispersión con `this.scatterX` del formulario (`manual-builder.component.ts`, `[this.scatterX!, p.valueColumn]`), así que revisar el mismo valor es coherente. |

## Design Notes

Plantilla `subtract` (todo con `!r`): `_cc_a = pd.to_numeric(df['Saldo'], errors='coerce')`, igual `_cc_b`, `_cc_nuevas['Saldo neto'] = _cc_a - _cc_b`. División: `_cc_a / _cc_b.where(_cc_b != 0)`. Días: `(pd.Timestamp('2026-12-02') - _a_fecha(df['F.Vencto'])).dt.days.astype('Int64')`. 13-7 y 13-8 reutilizarán `ComputedColumnDef` (JSON) tal cual.

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_computed_columns.py -q -p no:cacheprovider --basetemp <scratchpad>\pt\cc` (y cada archivo tocado aparte; `test_notebook_routes.py` en tandas de 30) -- expected: verde salvo las dos fallas ya existentes
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: verde

**Manual checks (if no CLI):**
- Render con `cxc_rptvzd_ADMON.xls` y `est_proveedorvdart_admon.xls`: las cinco fórmulas en filtro, tabla, tablero, Ver filas, Excel y F5.
