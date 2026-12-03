---
title: 'Plantillas por tipo de reporte'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '42b695793d992a3a2aad9dbef6bc728a59f11be4'
route: 'dispatch'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Con cada cartera, informe de ventas o de gastos la contadora repite lo mismo: corregir roles y fijar a mano las mismas piezas. Además, al presentar no hay dónde dejar escrito qué pasó con una cifra, por qué y qué se hará.

**Approach:** En el paso 2, reglas fijas leen los nombres y tipos de las columnas y, si encajan, proponen un tipo de reporte («Parece cartera por edades, por las columnas 1 - 30, 31 - 60…»). La contadora también puede elegirlo de una lista. Al aceptarlo, las columnas que coinciden cambian de rol y quedan marcadas como cambiadas. En «Mi tablero», «Tablero listo» fija las piezas de la plantilla con las columnas reales del archivo. Cada pieza tiene un comentario guiado (Qué pasó / Por qué / Qué se hará) que sale en Presentar, PDF, Imagen y Excel. Si no se detecta nada ni se elige nada, todo sigue igual.

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel: la detección y las piezas se arman con columnas, nombres y tipos que no se conocen de antemano. Las reglas trabajan sobre palabras del nombre (`nameTokens`) y sobre los roles. Ninguna regla usa nombres exactos de un archivo concreto. Las plantillas son atajos opcionales sobre el motor genérico: sin tipo, el paso 2, el 3 y el 4 se comportan como hoy. Textos de pantalla en español llano. Nada se ejecuta con eval de texto de la usuaria, y el comentario nunca entra al código pandas. Columnas y valores llegan al código pandas solo con `repr`, por las rutas que ya existen. El tablero tiene un máximo de 12 piezas. Nunca se borran piezas que ya están en el tablero.

**Never:** Sin IA en la detección ni en el comentario, que no se rellena solo. No se cambia el tablero automático del paso 3 (`analysis_catalog.py`). No se cambian las marcas «Es dinero». No se crean rutas nuevas en el backend para la plantilla. Ninguna regla afirma algo normativo (DIAN, NIIF).

- Decisión por defecto: hay tres tipos: «Cartera por edades», «Ventas» y «Gastos», además de «Ninguno».
  - Detección: cartera si hay 2 o más columnas numéricas que parecen tramos de edad (`looksLikeAgingBucket`). Ventas si una métrica tiene en su nombre venta/ventas/facturado/facturación/ingreso(s). Gastos si una métrica tiene gasto(s)/egreso(s)/costo(s)/compra(s).
  - Si encajan varios, se ofrece uno con este orden de prioridad: cartera, luego ventas, luego gastos. Los demás siguen en la lista.
  - Se ofrece, nunca se aplica solo.
- Decisión por defecto: la plantilla solo cambia roles. Tramos de edad y la columna de saldo/valor pasan a «métrica · Sumar». Las columnas categóricas cuyo nombre trae descripción/nombre/razón social y con uniqueRatio < 0,9 pasan a «dimensión» (es el nombre legible, no un código). Una métrica solo se asigna a una columna numérica. La usuaria confirma con el botón de siempre.
- Decisión por defecto: el tipo elegido se guarda junto con los roles del archivo (campo opcional `reportType` en `SavedRoles`). Si se sube otro archivo, la elección se olvida.
- Decisión por defecto: «Tablero listo» agrega piezas y nunca reemplaza las que hay. Si no caben todas (máximo 12), no agrega ninguna y lo explica. Cada pieza se arma con los roles confirmados en ese momento. Una pieza que necesita una columna que no existe se omite.
- Decisión por defecto, piezas de la plantilla:
  - Cartera: cifra total del saldo; tabla «Edades por {dimensión}» con los tramos como varios valores (los 6 primeros en el orden del archivo); ranking del saldo por {dimensión} con los 10 primeros; si hay otra dimensión, un pareto por ella.
  - Ventas: cifra total; ranking de los 10 primeros por {dimensión}; pareto por otra dimensión; tendencia mensual si hay una fecha.
  - Gastos: cifra total; pareto por {dimensión}; tendencia mensual si hay una fecha; tabla por {dimensión}.
  - Saldo o valor: la métrica cuyo nombre trae saldo/total/neto/valor/venta/gasto según el tipo y no trae «cantidad», «días» ni «%». Si ninguna lo trae, la primera métrica marcada como dinero. Si no hay, la primera métrica.
  - {dimensión}: la que tenga en su nombre cliente/tercero/razón social/proveedor/vendedor/zona/cuenta/concepto, en ese orden. Si ninguna lo tiene, la de menor uniqueRatio entre las que tienen más de un valor.
- Decisión por defecto: el comentario va por pieza (gráfica, tabla, cifra, y las piezas de comparación de 13-4 si existen). Las notas no llevan comentario. Son tres campos opcionales de hasta 500 caracteres cada uno.
  - En Presentar, PDF e Imagen se muestran en una sección «Comentarios» debajo del tablero, en orden de lectura y con el título de cada pieza, para que nada quede recortado. La pieza muestra la marca «Con comentario».
  - En el Excel, debajo de cada bloque van las líneas «Qué pasó: …», «Por qué: …» y «Qué se hará: …». Solo se escriben las que tienen texto.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Cartera | cxc_rptvzd_ADMON.xls | Propone «Cartera por edades» (Corriente, 1 - 30 … Más de 90). Tablero listo: cifra de Saldo, tabla de edades con 5 tramos, ranking y pareto | N/A |
| Ventas | est_proveedorvdart_admon.xls (sin fecha) | Propone «Ventas» (Venta Neta). «… Descripcion» pasa a dimensión. No hay tendencia | N/A |
| Gastos | columnas inventadas «Concepto», «Gasto mes», «Fecha» | Propone «Gastos». Pareto y tendencia | N/A |
| Nada | columnas «A», «B», «Medida 1» | Sin aviso, lista en «Ninguno», paso 2 igual que hoy | N/A |
| Elegir a mano | archivo sin detección + elige «Ventas» | Aplica los roles que encajan. Las piezas sin columna se omiten | Si no queda ninguna: «Con estas columnas no se puede armar la plantilla de Ventas.» |
| Varios encajan | tramos + «Venta» | Ofrece cartera. Ventas queda en la lista | N/A |
| No cabe | tablero con 10 piezas, plantilla de 4 | No agrega nada: «Caben 2 piezas; la plantilla trae 4. Quita algunas.» | Sin pérdida |
| Comentario | pieza con «Qué pasó» y «Qué se hará» | Presentar, PDF e Imagen los muestran en «Comentarios». En el Excel van 2 líneas bajo el bloque | N/A |
| Comentario raro | texto «=SUMA(A1)» o de 600 caracteres | En el Excel queda como texto. Se corta a 500 | Comentario que no es texto: 400 «El comentario de la pieza N no es válido.» |
| Recarga | tablero guardado con comentarios | Vuelven las piezas, los comentarios y el tipo elegido | Un comentario dañado se descarta y la pieza se conserva |

</frozen-after-approval>

## Code Map

- `frontend/src/app/shared/money-format.ts` -- `nameTokens` (l.122), `looksLikeAgingBucket` (l.187), `looksLikeMoneyByName` (l.165): reutilizar para leer nombres. No cambiar.
- `frontend/src/app/shared/column-classification/column-classification.component.{ts,html}` -- `classifications`/`suggested` (l.85–87), `isChanged` (l.222), `setRole` (~l.230), `confirmed` (l.76). Agregar aquí el aviso, la lista de tipos y la aplicación de roles. `ROLE_LABELS` (l.13).
- `backend/app/notebook/semantic_classifier.py` -- `_fallback_role` y `_FREE_TEXT_NAME`. No tocar: la plantilla trabaja encima, en el frontend.
- `frontend/src/app/no-code/no-code-home/no-code-home.component.ts` -- `SavedRoles`/`saveRoles`/`savedRoles` (l.44–90), `applyRoles` (l.896), `onPin` (l.412), `downloadBoardExcel` (l.517), `present` (l.448), `downloadBoardFile` (l.552). En el html, `board-bar` (l.232) es donde va «Tablero listo».
- `frontend/src/app/shared/dashboard-board/board.models.ts` -- `BoardPiece` (l.33), `BoardPin`/`PieceSelection` (l.16–52), `exportPiece` (l.105), `isBoardPiece` (l.148). Es estricta: hay que aceptar `comment` opcional, o al recargar se pierde la pieza.
- `frontend/src/app/shared/dashboard-board/board-store.service.ts` -- `add` (l.132), `update` (l.168, ampliar a `comment`). Añadir `addMany(pins)` todo-o-nada.
- `frontend/src/app/shared/dashboard-board/dashboard-board.component.{ts,html}` -- plantilla de pieza (html l.66–140), `presenting`/`capturing`, `.no-capture`, `snapshot` (~l.829). La sección «Comentarios» va dentro de `.board-sheet` para que se capture.
- `frontend/src/app/shared/manual-builder/manual-builder.component.ts` -- `MAX_VALUES=6` (l.57). `isPivot` (l.243) define la ruta de «varios valores».
- `frontend/src/app/models/api.models.ts` -- `ColumnClassification` (l.62), `BoardExportPiece` (l.382). Añadir `comment?`.
- `backend/app/notebook/routes.py` -- `_valid_board_pieces` (l.1539, `_MAX_NOTE_TEXT` l.1517) y `_board_piece_blocks` (l.1685): validar el comentario y pasarlo al bloque.
- `backend/app/notebook/excel_export.py` -- `build_board_workbook` (l.719, bucle de bloques ~l.765), `_text_cell` (l.170, evita fórmulas).
- Dependencias: 13-3 y 13-6 no hacen falta (si 13-6 ya entregó columnas calculadas, salen en el perfil y la detección las ve como cualquier otra). Si 13-4 ya entregó una pieza de comparación, también lleva comentario, porque el comentario se guarda en `BoardPiece`. 13-8 depende de esta historia: guardará `comment` y `reportType` tal como quedan aquí.

## Tasks & Acceptance

**Execution:**
- [x] `frontend/src/app/shared/report-templates/report-templates.ts` -- funciones puras: `detectReportType(columns, classifications)` devuelve `{type, evidence: string[]} | null`; `templateRoles(type, columns, classifications)` devuelve las clasificaciones nuevas; `templatePins(type, profile, classifications, money)` devuelve `BoardPin[]` con los títulos ya en español. Reglas según las decisiones por defecto.
- [x] `frontend/src/app/shared/report-templates/report-templates.spec.ts` -- una prueba por fila de la matriz (con columnas sacadas del perfil real de los dos archivos y con columnas inventadas), la prioridad entre tipos, más de 6 tramos y una métrica no numérica que nunca se asigna.
- [x] `frontend/src/app/shared/column-classification/` -- aviso «Parece un reporte de {tipo} (por {columnas})» con «Usar plantilla» / «No, gracias», lista «Tipo de reporte», `@Output reportTypeChange`. «Volver a la sugerencia» quita la plantilla. Spec del componente.
- [x] `frontend/src/app/no-code/no-code-home/` -- guardar y leer `reportType` en `SavedRoles` (opcional, y se descarta si no es válido). Botón «Tablero listo: {tipo}» en `board-bar`, con el mensaje de no cabe / no se puede. Pasar `comment` en `exportPiece`. Specs.
- [x] `frontend/src/app/shared/dashboard-board/board.models.ts`, `board-store.service.ts` -- `comment?: {what, why, next}` en `BoardPiece` y `BoardExportPiece`. `isBoardPiece` descarta un comentario dañado sin descartar la pieza. `addMany` y `update(comment)`. Specs.
- [x] `frontend/src/app/shared/dashboard-board/dashboard-board.component.*` -- botón «Comentar» (`.no-capture`) que abre los tres campos, guardados con el mismo retardo que las notas. Marca «Con comentario». Sección «Comentarios» solo en Presentar y en la captura. Spec, con captura y comentario vacío.
- [x] `backend/app/notebook/routes.py` -- validar `comment` (dict de textos opcionales, cada uno recortado a 500; otra cosa → 400 en español llano) y pasarlo a `_board_piece_blocks`.
- [x] `backend/app/notebook/excel_export.py` -- escribir las líneas del comentario con `_text_cell` debajo del bloque, después del relleno de la gráfica.
- [x] `backend/tests/test_excel_export.py`, `backend/tests/test_notebook_routes.py` -- comentario en el Excel (solo las líneas con texto, «=SUMA» queda como texto), recorte a 500, 400 por comentario inválido, nota sin comentario.
- [x] `GUIA_SIN_CODIGO.md` -- en el paso 2, un apartado «Tipo de reporte»; en Mi tablero, un apartado «Tablero listo y comentarios», donde se diga que todo es opcional y que funciona con cualquier archivo.

**Acceptance Criteria:**
- Given un archivo sin tipo detectado y la lista en «Ninguno», when se confirma el paso 2 y se usa el paso 4, then los roles, el tablero del paso 3 y Mi tablero son idénticos a hoy.
- Given la plantilla aceptada en el paso 2, when la usuaria cambia a mano el rol de una columna y luego pulsa «Tablero listo», then las piezas usan los roles confirmados y no los de la plantilla.
- Given un tablero de plantilla con filtros activos, when se cambia un filtro, then las piezas se recalculan como cualquier pieza fijada a mano.

## Implementation Notes

- **Reglas (frontend, `report-templates.ts`)**: todo sale de `nameTokens`, del tipo del perfil y del rol; ninguna regla mira un nombre exacto. «El valor» se elige por puntaje: 2 si trae la palabra del tipo (saldo / venta… / gasto…), +1 si trae saldo/total/neto/neta/valor; nunca si trae cantidad, días o «%». Empate: la primera en el archivo. Sorpresa: «Venta Neta» se parte en `neta`, no `neto`; se agregó `neta` a las palabras de valor (sin eso ganaba «Venta I.V.A.»).
- **Detección**: cartera mira columnas numéricas del perfil con forma de tramo; ventas/gastos miran métricas numéricas (rol `metrica`). La evidencia de ventas/gastos va ordenada por ese puntaje («Venta Neta» primero).
- **Dimensión**: entre dos columnas con la misma palabra preferida gana la legible (descripción/nombre), así «Proveedor Descripcion» le gana a «proveedor Codigo». La segunda dimensión nunca repite la palabra de la primera ni, en el respaldo por `uniqueRatio`, su mismo número de distintos (código y nombre de lo mismo, p. ej. Zn/Zona). «Más de un valor» = `uniqueRatio × filas ≥ 2`.
- **Piezas**: la cifra total agrupa por la dimensión (o la fecha) con `group: null`; títulos «Total de X», «Edades por D», «X por D: 10 primeros», «Pareto de X por D2», «X por mes», «X por D». Pareto con `topN` 20 (el del armador); ranking y tablas 10.
- **Paso 2**: `templateRoles` se aplica sobre los roles que había antes de elegir cualquier tipo (`beforeTemplate`); cambiar de tipo parte de ellos y «Ninguno» los devuelve (revisión). El «Es dinero» no se toca. `reportTypeToRestore` (nuevo `@Input`) vuelve a seleccionar el tipo guardado y aplica sus roles sin emitir. «Volver a la sugerencia» quita la plantilla.
- **Guardado**: `reportType` va en `SavedRoles` (solo si no es «ninguno») y se guarda al confirmar, junto con los roles que lo llevan; «Ninguno» se guarda en el acto con los roles confirmados. `savedReportType` lo descarta si no es válido o es de otro archivo. Otro archivo lo olvida.
- **«Tablero listo»**: exige roles confirmados, y si el tipo se eligió después de confirmar, una nueva confirmación («Confirma las columnas en el paso 2 (Generar tablero) para usar la plantilla.»). No repite piezas que ya están (mismo tipo y misma selección, sin contar «Resaltar» ni el título). `addMany` es todo-o-nada y nunca reemplaza. Singular: «Cabe 1 pieza; …» y «Se agregó 1 pieza…».
- **Reglas, tras la revisión**: «unidad(es)»/«und» tampoco son el valor; una dimensión con un solo valor nunca agrupa; la cifra total sale aunque no haya dimensión ni fecha (agrupa por la primera columna no descartada); en cartera un tramo nunca hace de saldo (sin otra métrica solo queda la tabla de edades).
- **Comentario, tras la revisión**: al exportar y al mostrar se quitan los espacios de los bordes (mientras se escribe no); el corte a 500 cuenta caracteres y nunca parte un emoji; el backend quita mitades sueltas de emoji (rompían el .xlsx) y los espacios de los bordes.
- **Comentario**: `isBoardPiece` sigue siendo un guardián de tipo puro (no puede limpiar); el comentario dañado se descarta en `BoardStoreService.saved()` (`cleanPieceComment`) y la pieza se conserva. `cleanComment` guarda solo los campos con texto, cortados a 500; vacío = sin comentario. Las notas ignoran el comentario en el front y en el back (no es error). En el Excel cada línea empieza por su etiqueta y pasa por `_text_cell`, así que nunca es fórmula.
- **Pruebas**: `report-templates.spec.ts` usa los perfiles reales (tipo, `uniqueRatio`, roles de las reglas fijas) de `cxc_rptvzd_ADMON.xls` y `est_proveedorvdart_admon.xls`, sacados con `profile_excel` + `_fallback_classification`, además de columnas inventadas (gastos, «A/B/Medida 1»).
- **Aviso de build**: `dashboard-board.component.scss` pasa el presupuesto de aviso de 4 kB (5,19 kB), como ya pasaba con otros componentes; no es error.

## Spec Change Log

- Revisión 1 (tarea, no la intención congelada): la tarea decía que `isBoardPiece` descarta un comentario dañado; `isBoardPiece` es un guardián de tipo que solo acepta o rechaza la pieza entera, así que la limpieza quedó en `BoardStoreService.saved()` (`cleanPieceComment`). Se cumple la fila «Recarga» de la matriz (el comentario dañado se descarta y la pieza se conserva); `isBoardPiece` no tiene otros llamadores.
- Revisión 1: la nota de implementación «"Ninguno" no deshace roles» contradecía la guía («Con Ninguno, todo funciona como antes») y el «sin tipo, todo como hoy» de la intención. Se corrigió el código: «Ninguno» devuelve los roles de antes de elegir un tipo, y cambiar de tipo no apila plantillas.

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|------|----------|-----------|------------------|
| 1 | blind | «Tablero listo» se ve y arma piezas con roles viejos si el tipo se elige después de confirmar | high | `onReportTypeChange` guardaba `stepRoles` viejos con el tipo nuevo y `addTemplateBoard` los usaba. Arreglado: `templateNeedsConfirm`; el tipo se guarda al confirmar. Prueba en `no-code-home.component.spec.ts` |
| 2 | blind+edge | Cambiar de tipo apila plantillas; «Ninguno» no deshace | medium | `applyReportType` aplicaba `templateRoles` sobre `classifications`. Arreglado con `beforeTemplate`. Prueba en `column-classification.component.spec.ts` |
| 3 | blind+edge | Pulsar «Tablero listo» dos veces duplica piezas | medium | Nada comparaba con el tablero. Arreglado: `pinKey` filtra las piezas que ya están; mensaje si están todas. Prueba nueva |
| 4 | blind+edge | Toast «Se agregaron 1 piezas» | low | Plural fijo en `addTemplateBoard`. Arreglado (singular). Prueba nueva |
| 5 | blind | `NOT_VALUE_WORDS` sin unidades | medium | «Venta unidades» puntuaba 2 y podía ser el valor. Arreglado (`unidad(es)`, `und(s)`). Prueba en `report-templates.spec.ts` |
| 6 | blind+edge | La dimensión por palabra puede tener un solo valor | low | El filtro `uniqueRatio×filas≥2` solo estaba en el respaldo. Arreglado en ambos. Prueba nueva |
| 7 | blind | La cifra total exige dimensión o fecha | low | `total()` descartaba la cifra sin `dim`/`date`. Arreglado: agrupa por la primera columna no descartada. Prueba nueva |
| 8 | blind+edge | Código y nombre por `uniqueRatio` exacto es frágil | low | El bucle por palabra ya impide repetir palabra («Vendedor»/«Nombre vendedor» comparten índice); el respaldo es una pista. Documentado en `pickDimensions`; sin más cambio |
| 9 | blind | La guía no coincide con el código en tres puntos | medium | Guía decía «saldo o valor», no decía que cartera ignora el rol ni lo de recargar. Arreglado en `GUIA_SIN_CODIGO.md` |
| 10 | blind | Tipo restaurado sobre sugerencia nueva; paso 2 y paso 4 pueden diferir | low | Ya pasaba sin plantilla (`fetchSuggestion` parte de la sugerencia); las piezas usan `stepRoles`. Diferido en `deferred-work.md` |
| 11 | blind+gap | Sin pruebas de comentario en pieza «Comparar cortes» (back y front) | medium | Verificado por el revisor. Pruebas nuevas en `test_notebook_routes.py` (con y sin segundo archivo) y `dashboard-board.component.spec.ts` |
| 12 | blind | Sin prueba de recorte con espacios + texto | low | Prueba nueva `test_export_board_comment_trims_edges_cuts_after_and_drops_half_emojis` |
| 13 | blind | «Usar plantilla» reaparece tras recargar; falta prueba del título de Gastos por dinero | low | El aviso solo sale con «Ninguno» y no es dañino: rechazado. Título de Gastos: prueba ampliada en `report-templates.spec.ts` |
| 14 | blind | Espacios de los bordes del comentario; filas del Excel | low | Arreglado el recorte de bordes al exportar/mostrar y en el back. Alto de fila en el Excel: diferido |
| 15 | edge | Emoji partido en el carácter 500 (front) | medium | `slice(0,500)` podía dejar una mitad suelta. Arreglado: `cutCommentText` corta por caracteres y quita mitades. Prueba nueva |
| 16 | edge | Mitad de emoji llega al back y rompe el .xlsx | medium | Arreglado en `_piece_comment` (utf-16 surrogatepass/ignore). Prueba nueva |
| 17 | edge | Cartera solo con tramos: «Total de Corriente» | medium | El valor caía en un tramo marcado como dinero. Arreglado: en cartera un tramo nunca es el valor. Prueba nueva |
| 18 | edge | Si falla la sugerencia, el paso 2 muestra «Ninguno» con «Tablero listo» activo | low | Arreglado: el error deja `reportType = reportTypeToRestore`. Prueba nueva |
| 19 | edge | `isBoardPiece` no limpia el comentario para otros llamadores | false | `isBoardPiece` solo lo usa `BoardStoreService.saved()`, que limpia con `cleanPieceComment`. Anotado en Spec Change Log |
| 20 | gap | Cableado paso 2 → padre solo probado llamando métodos | medium | Verificado por el revisor; requiere specs renderizados que no existen. Diferido en `deferred-work.md` |

## Design Notes

La detección y el armado viven en el frontend, porque los roles confirmados y el tablero viven allí. Las piezas de la plantilla son `BoardPin` normales, así que se recalculan con `/summary-table`, `/pivot-table` y `/generate-chart`, que ya usan `repr`. El backend solo cambia para el comentario en el Excel. Ejemplo de pin de cartera:

```ts
{ kind: 'table', title: 'Edades por Razon Social', selection: { rows: 'Razon Social', columnsBy: null,
  valueColumn: 'Corriente', values: ['Corriente','1 - 30','31 - 60','61 - 90','Más de 90'],
  agg: 'sum', showPercent: false, topN: 10, dateColumns: [], chart: 'agrupadas', scatterX: null } }
```

## Verification

**Commands:**
- `cd backend && python -m pytest tests/test_excel_export.py -q -p no:cacheprovider --basetemp <scratchpad>/pt/13-7-xl` -- expected: verde (salvo las fallas ya existentes)
- `cd backend && python -m pytest tests/test_notebook_routes.py -q -p no:cacheprovider --basetemp <scratchpad>/pt/13-7-rt-N` en tandas de 30 ids -- expected: verde salvo `test_export_excel_plain_file_uses_fallback_style`
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: verde y build OK (nunca a la vez que pytest)

**Manual checks (if no CLI):**
- Con cxc_rptvzd_ADMON.xls y est_proveedorvdart_admon.xls: aviso correcto en cada uno, Tablero listo, comentario en Presentar, en el PDF y en el Excel, y recarga sin perder nada.
