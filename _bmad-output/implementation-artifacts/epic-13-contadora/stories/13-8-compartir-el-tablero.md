---
title: 'Compartir el tablero'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_commit: '445393180ab2515245230d3b020b9172a2826e9a'
route: 'dispatch'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Mi tablero vive solo en el navegador donde se armó (localStorage). Un colega con su copia del mismo Excel no puede ver el mismo tablero, y la contadora tampoco puede guardarlo para el mes siguiente ni rescatarlo si se borra el navegador.

**Approach:** En Mi tablero, «Guardar tablero» descarga un archivo `.json` con versión. Lleva las piezas con sus posiciones, los filtros del paso 4, los roles y el resumen de cada métrica, las marcas «Es dinero», el tipo de reporte, las columnas calculadas, las notas y los comentarios. Quien tenga su copia del Excel lo sube en el paso 1 y luego usa «Abrir tablero guardado». Se comparan las columnas del archivo guardado con las del Excel cargado y un diálogo muestra las diferencias antes de abrir. Al aceptar, se aplica todo en orden y se abre Mi tablero.

## Boundaries & Constraints

**Always:** Funciona con cualquier Excel. Las columnas se comparan por su nombre exacto, sin nombres conocidos de antemano. Textos de pantalla en español llano. Nada se ejecuta con eval de texto del usuario. El `.json` se lee con `JSON.parse` y se trata como datos que no son de confianza: cada parte se valida con las mismas guardas que ya usa el almacenamiento local (`isBoardPiece`, `validSavedFilters`, roles, dinero) y lo que no pasa se descarta. Columnas y valores llegan al código pandas solo con `repr`, por las rutas que ya existen. Las piezas se recalculan con el Excel del colega. Nunca se guarda una foto de las cifras. Máximo 12 piezas.
- Decisión por defecto: solo archivo, sin enlace, porque el disco del servidor en Render se borra al reiniciar. Nada del tablero se guarda en el servidor.
- Decisión por defecto, contenido del archivo: `{formato:'sico-pandas-lab-tablero', version:1, guardado:<fecha ISO>, archivo:{filas, columnas:[{name,type}]}, roles:[{name,role,agg?}], dinero:[nombres], tipoReporte?, calculadas:[…], filtros:[…], piezas:[…]}`. No lleva filas del Excel. Sí lleva nombres de columnas, valores elegidos en los filtros y textos. Nombre del archivo: `tablero-AAAA-MM-DD.json`.
- Decisión por defecto: «Abrir tablero guardado» aparece en el paso 1 (cuando ya hay archivo) y en la barra de Mi tablero. Sin Excel cargado, el botón se desactiva y dice «Primero sube tu copia del Excel». Se lee un archivo de hasta 1 MB.
- Decisión por defecto: siempre se muestra un diálogo de resumen antes de abrir, con los botones «Abrir» y «Cancelar». El tablero abierto reemplaza al actual, sin mezclarlos. Si había piezas, el diálogo lo dice: «Se reemplazarán las 5 piezas de tu tablero actual».
- Decisión por defecto, diferencias:
  - Si una columna del guardado falta en el Excel, se omite todo lo que la usa (piezas, filtros, roles, columnas calculadas y lo que dependa de ellas) y el diálogo lo nombra.
  - Las columnas que sobran en el Excel conservan el rol sugerido.
  - Si una columna cambió de tipo o el número de filas es distinto, solo se avisa. Para las filas: «Las cifras pueden ser distintas: el tablero se guardó con 519 filas y este archivo tiene 530».
  - Si no queda ninguna pieza, «Abrir» se desactiva y el diálogo dice «Este Excel no tiene las columnas que usa el tablero».
- Decisión por defecto, orden al abrir: 1) se vuelven a crear las columnas calculadas con la ruta de 13-6; 2) se aplican roles, resumen, dinero y tipo, y se confirma el paso 2, lo que genera el paso 3 como siempre; 3) filtros; 4) piezas con ids nuevos; 5) se va a Mi tablero. Si una columna calculada falla, se omite junto con lo que dependa de ella y se avisa.
- Decisión por defecto: los textos se recortan como en pantalla (título 200, nota 4000, comentario 500). Un valor de filtro que no existe en el Excel del colega se conserva: la cabecera mostrará las filas que quedan, aunque sean 0.
- Decisión por defecto: «Guardar tablero» funciona aunque la sesión se haya reiniciado, porque así se rescata el trabajo. Necesita al menos 1 pieza.
- Decisión por defecto: la pieza de comparación (13-4) se guarda, pero el segundo archivo no viaja. Al abrirla, muestra el aviso de 13-4 «Vuelve a subir el segundo archivo en Comparar cortes».

**Never:** Sin enlaces, sin cuentas y sin guardar en el servidor. Sin rutas nuevas en el backend. No se cambia el modo en que el tablero se guarda hoy en el navegador. No se renombran columnas por parecido. No se guarda el filtro cruzado del paso 3. Sin IA.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Mismo archivo | Se guarda el tablero de cxc_rptvzd_ADMON.xls (5 piezas, filtro Zona, «Saldo» como dinero, nota y comentario) y se abre con la misma copia en otro navegador | «El Excel coincide con el tablero.» Mismas piezas, posiciones, filtros, cifras, roles, notas y comentarios | N/A |
| Otro reporte | Tablero de cxc abierto sobre est_proveedorvdart_admon.xls | Ninguna columna coincide. «Abrir» desactivado | «Este Excel no tiene las columnas que usa el tablero.» |
| Falta una columna | Al Excel le falta «Subzona», que usan 1 pieza y 1 filtro | Abre las otras piezas y el diálogo lista «Sin la columna Subzona: se omiten la pieza «…» y el filtro Subzona» | N/A |
| Columnas extra / otras filas | El Excel trae una columna más y 530 filas | Abre todo, la columna nueva queda con su sugerencia y se avisa de las filas | N/A |
| Columna calculada | Tablero con una columna calculada de 13-6 | Se vuelve a crear antes de las piezas y la pieza que la usa abre | Si su origen falta o la ruta falla, se omite junto con lo que depende de ella |
| Nombres raros | Columnas con comillas, `{}`, saltos de línea o tildes | Coinciden por nombre exacto y calculan (repr) | N/A |
| Archivo dañado | Un .json que no se puede leer, uno sin `formato`, uno de más de 1 MB o un .xlsx | No abre nada | «Este archivo no es un tablero guardado.» / «El archivo es muy grande.» |
| Versión nueva | `version: 2` | No abre nada | «Este tablero se guardó con una versión más nueva de la aplicación.» |
| Piezas dañadas | 14 piezas, o una con `agg:'eval'` o con texto de 10.000 caracteres | Se toman las 12 primeras válidas, el texto se recorta y el diálogo dice cuántas se descartaron | N/A |
| Tablero vacío / sin Excel | 0 piezas; o ningún Excel cargado | «Guardar tablero» y «Abrir tablero guardado» se desactivan y dicen por qué | N/A |
| Cancelar | Diálogo abierto y se pulsa Cancelar | Tablero, roles y filtros quedan igual | N/A |

</frozen-after-approval>

## Code Map

- `frontend/src/app/shared/dashboard-board/board.models.ts` -- `BoardPiece` (l.33), `PieceSelection` (l.16), `isBoardPiece` (l.148), `isBoardProfile` (l.136), `MAX_BOARD_PIECES` (l.8). Se reutilizan las guardas. Las columnas de una pieza son `rows`, `columnsBy`, `valueColumn`, `values`, `dateColumns` y `scatterX`, más lo que añadan 13-3 (`format`), 13-4 (`compare`) y 13-7 (`comment`).
- `frontend/src/app/shared/dashboard-board/board-store.service.ts` -- `SavedBoard`, `saved()` (l.64), `start`/`resume`, `add` (l.132), `persist` (l.~212). Añadir `replaceAll(pieces)`, que regenera los ids y persiste. No cambiar la clave ni la forma guardada.
- `frontend/src/app/no-code/no-code-home/no-code-home.component.ts` -- `SavedRoles`/`saveRoles`/`savedRoles` (l.49–83, con `reportType` de 13-7), `saveFilters`/`savedFilters` (l.95–134), `profileWithRoles` (l.179), `resumeBoard` (l.331), `applyRoles` (l.896), `onManualFilters` (l.356), `saveBlob`/`localDate` (l.678–685). `excelProfile` guarda los tipos del perfilador, que son los que se comparan. Html: paso 1 `own-analysis` (l.82), `board-bar` (l.232).
- `frontend/src/app/shared/column-classification/column-classification.component.ts` -- `fetchSuggestion` (asíncrono, l.~100), `classifications`, `money`/`publishMoney`, `setRole`/`setAgg`, `confirm()` (l.251). Añadir `applyShared(roles, money, reportType?)`: espera a que termine la sugerencia, aplica sobre las columnas existentes y confirma.
- `frontend/src/app/shared/manual-filters/manual-filters.component.ts` -- `validSavedFilters` (l.130). Se reutiliza tal cual.
- `frontend/src/app/shared/money-format.ts` -- `getMoneyColumns`/`setMoneyColumns` (l.70–81).
- `frontend/src/app/shared/save-blob.ts` -- `saveBlob`, `localDate`.
- `backend/app/notebook/routes.py` -- `_MAX_NOTE_TEXT=4000` (l.1517). Solo como referencia de límites. No tocar.
- Dependencias: esta es la última historia. Serializa lo que entregan 13-3 (`format` de la pieza), 13-4 (pieza `compare`), 13-6 (definiciones de columnas calculadas y la ruta que las crea) y 13-7 (`comment`, `reportType`). Usa sus guardas y su ruta sin redefinirlas. Si alguna no se entregó, ese campo simplemente no se escribe.

## Tasks & Acceptance

**Execution:**
- [x] `frontend/src/app/shared/dashboard-board/board-file.ts` -- funciones puras. `buildBoardFile(estado)` devuelve el objeto versionado. `readBoardFile(texto, perfil)` devuelve un error en español o un plan `{calculadas, roles, dinero, tipoReporte, filtros, piezas, diferencias:{faltan, sobran, tipo, filas}, omitidas:[texto], descartadas:n}`. Columnas usadas por pieza con `pieceColumns(p)`. Límite de 1 MB y de versión.
- [x] `frontend/src/app/shared/dashboard-board/board-file.spec.ts` -- una prueba por fila de la matriz, con los perfiles reales de los dos archivos de prueba (columnas de arriba) y con columnas inventadas raras. Ida y vuelta: build → JSON → read da lo mismo.
- [x] `frontend/src/app/shared/dashboard-board/board-store.service.ts` (+spec) -- `replaceAll`: valida, toma 12 como máximo, regenera ids y persiste.
- [x] `frontend/src/app/shared/column-classification/` (+spec) -- `applyShared`, que espera a la sugerencia, ignora las columnas que no existen y confirma.
- [x] `frontend/src/app/shared/board-file-dialog/board-file-dialog.component.*` (+spec) -- `<dialog>` con el resumen («coincide» o la lista de diferencias y de lo omitido), el aviso de reemplazo, «Abrir»/«Cancelar», cierre con Esc y error con el texto de la matriz.
- [x] `frontend/src/app/no-code/no-code-home/` (+spec) -- botones «Guardar tablero» y «Abrir tablero guardado» (`<input type=file accept=".json">`) con sus motivos de desactivado. Aplica el plan en el orden decidido; las columnas calculadas pasan por el servicio de 13-6. Toast «Tablero abierto (N piezas)».
- [x] `GUIA_SIN_CODIGO.md` -- en Mi tablero, añadir el apartado «Guardar y compartir el tablero»: qué lleva el archivo (sin filas, pero sí valores de filtros y textos), que el colega necesita su copia del mismo Excel, las diferencias y que no hay enlaces. Cambiar la frase «En otro navegador o equipo empezarás de cero».

**Acceptance Criteria:**
- Given un tablero abierto desde archivo, when se recarga la página, then vuelve como cualquier tablero guardado en el navegador.
- Given el tablero abierto, when se descarga el Excel o el PDF, then salen con las mismas piezas, filtros y comentarios que en la pantalla de quien lo guardó.
- Given un archivo guardado sin `calculadas`, `tipoReporte` o `format`, when se abre, then funciona igual y esos campos quedan vacíos.

## Implementation Notes

- **Archivos nuevos:** `shared/dashboard-board/board-file.ts` (+spec), `shared/dashboard-board/board-store.service.spec.ts`, `shared/board-file-dialog/` (componente, html, scss, spec; declarado en `shared-module.ts`). **Cambiados:** `board-store.service.ts` (`replaceAll`), `column-classification.component.ts` (+spec) (`applyShared`), `no-code-home.component.ts/html/scss` (+spec) y `GUIA_SIN_CODIGO.md`. Backend sin cambios (ni rutas nuevas ni pruebas que correr).
- **Lectura en dos partes:** `parseBoardFile` (1 MB, `JSON.parse`, `formato`, `version`) y `planBoard(file, excel, failedComputed)`, que es pura. `readBoardFile` las une. La pantalla guarda el objeto leído para volver a planear si el servidor no pudo crear alguna calculada.
- **`dateColumns` no tumba piezas:** esa lista son todas las fechas del perfil al fijar la pieza, no las que usa la pieza. Por eso `pieceColumns` no la cuenta, y al abrir se recorta a las columnas que existen. Si no, faltar una fecha que no se usa omitiría todas las piezas.
- **Calculadas:** la ruta de 13-6 es «todo o nada». Al abrir se envía la lista entera. Si responde 422, se prueban una a una en orden: la que falla se omite junto con las que dependen de ella, y se vuelve a planear. Un 409 (sesión perdida) o un fallo de red no abren nada. Si el Excel ya trae una columna con el nombre de una calculada, esa calculada no se crea y se omite lo que depende de ella. El tablero abierto también reemplaza las calculadas que había.
- **Filtros:** en el plan, la forma se valida con `validSavedFilters`, usando el tipo que pide cada forma. Al aplicar se valida otra vez contra el perfil ya con roles y calculadas. Si alguno se cae por cambio de tipo, el toast lo dice. El panel solo trae filtros cuando cambia el perfil, así que al abrir se le pasa una copia nueva del perfil.
- **Roles y tipo:** `applyShared` toma los roles guardados tal cual, que ya incluyen la plantilla, y solo marca el tipo en la lista. No se vuelve a aplicar la plantilla. Confirma aunque `busy` siga activo, porque el análisis en curso se reemplaza. Si falta una Dimensión o una Métrica no confirma: el paso 4 sigue los roles guardados y el toast pide revisar el paso 2. «Es dinero» se toma del archivo solo para las columnas que estaban en el guardado. Las nuevas conservan la sugerencia.
- **Bloqueo:** «Abrir» se desactiva si no queda ninguna pieza, y también si el tablero tenía piezas con columnas y solo quedan notas. Así, un tablero de cartera abierto sobre el reporte de proveedores se bloquea aunque tenga una nota.
- **Botón del paso 1:** se muestra siempre en el paso 1. Sin Excel aparece desactivado con «Primero sube tu copia del Excel» (fila «sin Excel» de la matriz). También se desactiva si la sesión se perdió, mientras se abre o mientras se preparan las calculadas.
- **Límite conocido:** el almacenamiento local de roles (`SavedRoles`) no guarda el resumen (`agg`), y por pedido del spec no se cambió. Tras un F5, «Guardar tablero» guarda los roles sin su resumen, y al abrir se usa el resumen sugerido.
- **Revisión 1:** ver Spec Change Log y Review Triage Log. `yarn test` 460 de 460, `yarn build` bien (solo avisos de presupuesto y un NG8102 de `detail-rows` que ya había). Comprobado en Python con `excel_profiler` sobre los dos Excel (25 y 19 columnas): mismo archivo coincide, quitar una columna usada omite sus piezas y roles, y cada reporte sobre el otro queda bloqueado, eligiendo las columnas por tipo, sin nombres fijos.
- **Pruebas:** la matriz usa los perfiles reales de `cxc_rptvzd_ADMON.xls` (25 columnas, 519 filas) y `est_proveedorvdart_admon.xls` (19 columnas, 607 filas), sacados con `excel_profiler.profile_workbook`, más columnas inventadas con comillas, `{}`, salto de línea y tildes. `yarn test` da 443 de 443 en verde y `yarn build` termina bien (solo los avisos de presupuesto que ya había).

## Spec Change Log

- **Revisión 1 — «Abrir» es todo o nada también con el servidor.** La intención («Cancelar» no deja rastro, el tablero abierto reemplaza al actual) no cubría qué pasa si «Abrir» se corta después de cambiar las calculadas en el servidor. Ahora: el plan se rehace y se revisa (`piezas`, `bloqueado`) antes de tocar la pantalla; si no queda tablero, o si se pierde la conexión o falla el servidor a mitad de la prueba una a una, se vuelven a poner en el servidor las calculadas de antes y nada cambia en pantalla (si tampoco se puede, aparece «Reintentar»). Solo un 4xx distinto de 409 se toma como «esta columna no se puede crear con este Excel»; un 5xx es falla del servidor.
- **Revisión 1 — bloqueo con mensaje según la causa.** Un archivo sin ninguna pieza válida dice «El archivo no trae ninguna pieza que se pueda abrir.»; el texto de la matriz («Este Excel no tiene las columnas que usa el tablero.») queda para cuando las piezas con cifras se omiten por columnas (unas notas solas no bastan). La guía lo dice.
- **Revisión 1 — una columna que cambió de tipo vuelve a la sugerencia.** La matriz dice «solo se avisa»; el rol guardado era para el tipo anterior (p. ej. Métrica sobre una columna que ahora es texto), así que no se aplica y el resumen lo dice. Las piezas y filtros siguen la regla de antes.
- **Revisión 1 — el diálogo muestra la fecha del guardado** («Guardado el 3 de diciembre de 2026.»), para saber de qué mes es el tablero.

## Review Triage Log

| # | Capa | Hallazgo | Veredicto | Evidencia / ruta |
|---|------|----------|-----------|------------------|
| 1 | blind + edge | Abrir deja el estado a medias si tras rehacer el plan no queda ninguna pieza (calculadas ya reemplazadas) | high — patch | `openSharedBoard` guardaba `computedDefs`/`saveComputed`/`onComputedApplied` antes de revisar `plan.piezas`; ahora revisa antes y `restoreServerComputed` vuelve a las de antes. Prueba «when no piece is left…» |
| 2 | blind + edge + gap | 409/0 a mitad de la prueba una a una deja el servidor con otra lista | high — patch | `applySharedComputed` devuelve `touched`; en 'error' con `touched` se reaplican las de antes. Pruebas «a lost session (409)…», «a lost connection in the middle…» |
| 3 | blind + edge | Un 5xx se reporta como «no se pudo crear con este Excel» y borra las calculadas | medium — patch | Solo 4xx≠409 entra al bucle; 0 y ≥500 → 'error'. Prueba «a server failure (503)…» (1 sola llamada) |
| 4 | blind + edge + gap | `applyShared` puede esperar para siempre (sub cancelada o componente destruido) | medium — patch | `suggestionDone` se emite al reemplazar la sugerencia en curso y en `ngOnDestroy`; devuelve null si cambió el perfil o se destruyó. Sin timeout: la petición HTTP ya termina sola. Pruebas en `column-classification.component.spec.ts` |
| 5 | blind | El camino sin paso 2 no aplica «Es dinero» ni el tipo | low — patch | El paso 2 siempre está montado con Excel (`@if (excelProfile)`), así que es raro; el tipo sí llega (`applyRoles` → `saveRoles(..., this.reportType)`). Ahora se publica el dinero del archivo si no hay sugerencia. |
| 6 | blind | `bloqueado` usa el texto de columnas para piezas dañadas | low — patch | `planBoard`: `NO_PIECES_LEFT` si no hay piezas válidas; guía ajustada. Prueba en `board-file.spec.ts` |
| 7 | blind | La fecha de guardado no se muestra | low — patch | `savedOnText` + línea en el diálogo. Pruebas en `board-file.spec.ts` y el diálogo |
| 8 | blind | Se aplica el rol guardado aunque la columna cambió de tipo | medium — patch | `planBoard` descarta roles de columnas en `diferencias.tipo`; el resumen lo dice. Pruebas con cxc y proveedores |
| 9 | blind | «Abrir» no revisa otra vez si hay calculadas guardándose | low — patch | El diálogo es modal, pero se revisa `openBoardBlockedReason` al pulsar y se cancela `computedSub`. Prueba ««Abrir» checks again…» |
| 10 | blind | Faltan pruebas de `onBoardFileChosen` y del cableado | low — patch (parcial) | Prueba de `onBoardFileChosen` (input vacío, sin archivo). El cableado de plantilla sin TestBed, como el resto del spec |
| 11 | blind | La guía promete «Vuelve a subir el segundo archivo…» sin código nuevo | false | El backend responde 409 con `SECOND_FILE_LOST` y la pieza lo muestra (`dashboard-board.component.spec.ts:376`) |
| 12 | blind | Guardar tras recargar puede decir «Primero sube…» | false | `resumeBoard` repone `excelProfile` desde lo guardado antes de cualquier botón |
| 13 | blind | Foco inicial en la X del diálogo | low — patch | `focusAction` tras abrir: «Abrir» o «Cancelar/Cerrar». Prueba en el diálogo |
| 14 | blind | Selección que termina en el fondo cierra el diálogo | low — patch | Se recuerda dónde empezó el clic (`mousedown`). Prueba en el diálogo |
| 15 | blind | La barra muestra siempre el motivo de «Abrir» | low — patch | Solo queda en el `title`; la barra muestra «Abriendo el tablero…» mientras abre |
| 16 | edge | Otro Excel mientras se lee el .json | low — patch | `readSharedBoard` y `openSharedBoard` revisan `excelProfile !== profile` tras cada espera. Prueba «another Excel loaded…» |
| 17 | edge | `getMoneyColumns()` null al guardar marca todo como no dinero | low — patch | Se guarda la sugerencia de la subida (`column.money`) |
| 18 | edge | `applied.failed` con `pendingBoardFile` null | low — patch | Sin archivo no se puede replanear: se trata como sin piezas (vuelve atrás) |
| 19 | edge + gap | Sin confirmar el paso 2, el paso 3 sigue con el análisis anterior | medium — patch | Se limpia `bloques`/`resumen`. Prueba «when step 2 confirms nothing…» |
| 20 | edge | Guía: columnas nuevas con la sugerencia aunque no haya sugerencia | low — reject | Solo pasa si la sugerencia del servidor falla; el toast ya pide revisar el paso 2 |
| 21 | gap | Sin prueba del borrado de calculadas al abrir un tablero sin ellas | patch | Prueba «a board without computed columns removes the ones on screen» |
| 22 | gap | Sin prueba del filtro que cae por cambio de tipo | patch | Prueba «a filter whose column changed type…» |
| 23 | informe | El resumen (`agg`) se pierde tras F5 porque `SavedRoles` no lo guarda | defer | El spec prohíbe cambiar el guardado del navegador; anotado en `deferred-work.md` |

## Design Notes

Todo ocurre en el frontend porque el tablero, los roles y los filtros ya viven allí. Así, al abrir no se ejecuta nada nuevo en el servidor, salvo la ruta de 13-6, que ya usa `repr`. El plan se calcula sin efectos secundarios y solo se aplica al pulsar «Abrir». Por eso «Cancelar» no deja rastro. Las columnas calculadas van primero porque los roles, los filtros y las piezas pueden usarlas. Los roles van antes que los filtros porque `applyRoles` borra los filtros si cambia un tipo.

## Verification

**Commands:**
- `cd frontend && yarn test --watch=false --browsers=ChromeHeadless && yarn build` -- expected: verde y build OK
- Si 13-6 tocó el backend para esta historia: cada archivo de pruebas por separado con `--basetemp <scratchpad>/pt/13-8-…` -- expected: verde salvo las fallas ya existentes

**Manual checks (if no CLI):**
- Guardar el tablero con cxc_rptvzd_ADMON.xls, abrirlo en una ventana privada con el mismo archivo (mismas cifras) y luego con est_proveedorvdart_admon.xls (se bloquea con el mensaje). Probar también quitando una columna del Excel.
