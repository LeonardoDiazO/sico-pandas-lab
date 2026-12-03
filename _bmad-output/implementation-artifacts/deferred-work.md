- source_spec: `_bmad-output/implementation-artifacts/spec-11-2-feedback-distinto-al-superar-un-reto.md`
  summary: Levantar un harness de pruebas para el módulo guiado (`frontend/src/app/guided/**`) — hoy no tiene ni un solo spec.
  evidence: Story 11.2 modificó markup/estado con animación (`.verdict.passed`, reset de `challengeVerdict`) sin ningún test que lo proteja. `GuidedLessonComponent` inyecta 5 servicios (`GuidedService`, `NotebookService`, `UserProfileService`, `TourService`, `ActivatedRoute`) más varios componentes hijo en su plantilla — levantar el harness completo es un esfuerzo desproporcionado al alcance de una historia de CSS/plantilla puntual, pero sigue siendo un hueco real de cobertura para cualquier cambio futuro en este componente.

- source_spec: `_bmad-output/implementation-artifacts/spec-11-1-ver-el-progreso-de-las-6-lecciones-como-un-mapa.md`
  summary: `guided-home` no muestra ningún mensaje cuando `lessons` queda vacío por un error de API (distinto del estado `loading`) — el `<ol>`/mapa se renderiza sin hijos y sin explicación.
  evidence: Preexistente, no introducido por la Story 11.1 — la plantilla anterior (`.lesson-list` + `@for`) tenía exactamente el mismo hueco sobre el mismo arreglo `lessons` vacío. El manejo de error de `guided.listLessons()` ya deja `loading = false` sin poblar `lessons` ni fijar ningún mensaje de error.

- source_spec: `_bmad-output/implementation-artifacts/spec-endurecer-seguridad-analisis-y-aprendizaje.md`
  summary: Con agregación "Promediar", el Pareto calcula % del total, % acumulado y 80/20 sobre la suma de promedios, lo que no tiene lectura estadística; evaluar ocultar esas columnas o ponderar.
  evidence: Revisión pasada 2 #22; la matriz congelada define "Pareto sobre la media por grupo", así que cambiarlo requiere decisión del dueño.
- source_spec: `_bmad-output/implementation-artifacts/spec-endurecer-seguridad-analisis-y-aprendizaje.md`
  summary: backend/app/convatec/routes.py sigue leyendo X-Session-Id del cliente con fallback "anonymous"; migrarlo a app/utils/session.py si se reactiva Convatec.
  evidence: Revisión pasada 2 #32; el blueprint está desconectado en app/__init__.py y la spec prohíbe tocar Convatec.

- source_spec: `epic-13-contadora/stories/13-1-ver-las-filas-detras-de-una-cifra.md`
  summary: test_export_excel_plain_file_uses_fallback_style falla (el encabezado de «Datos» no lleva _FALLBACK_HEADER_FILL en un archivo sin estilo).
  evidence: falla igual en 1b2a76d (anterior a 13-1), corrido solo y en worktree limpio; excel_export.py no cambió en 13-1.

- source_spec: `epic-13-contadora/stories/13-1-ver-las-filas-detras-de-una-cifra.md`
  summary: «Ver las filas» no se alcanza con teclado en celdas de tabla ni en barras (solo cifras fijadas y el botón del paso 3).
  evidence: cell-result con Enter/Espacio sigue abriendo la tabla completa; el canvas no tiene ruta de teclado (medium, accesibilidad).

- source_spec: `epic-13-contadora/stories/13-1-ver-las-filas-detras-de-una-cifra.md`
  summary: En «Armar análisis», si se cambian los filtros sin volver a armar, «Ver filas» usaría los filtros nuevos y no los de la cifra en pantalla (sin verificar).
  evidence: openDetail('step4') usa manualFilters del momento; falta comprobar si el constructor deja el resultado viejo visible tras cambiar filtros (medium si ocurre).

- source_spec: `epic-13-contadora/stories/13-1-ver-las-filas-detras-de-una-cifra.md`
  summary: test_chart_builder (heatmap) falla en local con «'DataFrame' object has no attribute 'map'».
  evidence: chart_builder.py no cambió en 13-1; DataFrame.map existe desde pandas 2.1 y el Python local tiene una versión anterior (revisar requirements vs entorno local).

- source_spec: `epic-13-contadora/stories/13-2-cuadre-visible-al-peso.md`
  summary: El cuadre del resumen del paso 3 («Total del archivo = con los filtros + quitado por los filtros») no sale en ninguna exportación (ni en la hoja «Filtros» del Excel).
  evidence: Revisión 13-2, hallazgo B6; el spec pide el bloque Cuadre bajo cada tabla (resumen, tabla cruzada, tablero), no el del resumen del paso 3.

- source_spec: `epic-13-contadora/stories/13-2-cuadre-visible-al-peso.md`
  summary: Ninguna prueba muestra la línea de cuadre en el PDF ni en la imagen del tablero.
  evidence: Revisión 13-2, hallazgo B8; usan la misma plantilla de pieza que Presentar (sí probado), pero no hay arnés de captura en las pruebas.

- source_spec: `epic-13-contadora/stories/13-2-cuadre-visible-al-peso.md`
  summary: Dejar una carpeta local durable con los .xls reales de prueba y apuntar ahí `SICO_PRUEBA_XLS_DIR`; sin ella `test_cuadre_con_los_archivos_reales` se salta (ahora lo dice).
  evidence: Revisión 13-2, hallazgo V2; los archivos son datos del cliente y no van al repo.

- source_spec: `epic-13-contadora/stories/13-3-formato-condicional-en-las-tablas.md`
  summary: Semáforo con varios valores lado a lado: hoy usa los mismos dos límites para todas las columnas; valorar límites por columna o un aviso cuando las columnas no se miden igual (pesos y cantidades).
  evidence: Revisión 13-3, hallazgo 2; la leyenda ya es coherente (lleva «$» solo si todo es pesos) y la guía lo explica, pero limitar por columna cambia el modelo de `TableFormat`.

- source_spec: `epic-13-contadora/stories/13-3-formato-condicional-en-las-tablas.md`
  summary: Abrir en Excel de escritorio un .xlsx con barras, escala y semáforo y confirmar las reglas en «Administrar reglas» (solo comprobado con openpyxl); las barras de Excel salen con degradado y en pantalla son sólidas.
  evidence: Revisión 13-3, hallazgo 11; el relleno sólido necesita la extensión 2010 de dataBar, que openpyxl no escribe.

- source_spec: `epic-13-contadora/stories/13-4-comparar-dos-cortes-del-mismo-reporte.md`
  summary: La pieza «Comparar cortes» del tablero muestra solo la tabla: sin la línea de resumen, sin avisos (celdas que no son número, filas sin fecha) y recortada a 199 grupos en pantalla sin decirlo (el Excel del tablero trae todos).
  evidence: Revisión 13-4, hallazgo 7; las demás piezas del tablero tampoco muestran avisos. La guía ya dice que en el tablero va solo la tabla.

- source_spec: `epic-13-contadora/stories/13-4-comparar-dos-cortes-del-mismo-reporte.md`
  summary: Avisar cuando casi ninguna clave de un corte aparece en el otro (p. ej. «001» como texto en un archivo y 1 como número en el otro) o cuando un filtro de valores deja el corte 2 vacío: hoy todo sale como «Nuevo»/«Ya no está» sin aviso.
  evidence: Revisión 13-4, hallazgos 18 y 19 (edge); necesita una heurística de aviso (proporción de claves sin pareja) que el spec no fija.

- source_spec: `epic-13-contadora/stories/13-4-comparar-dos-cortes-del-mismo-reporte.md`
  summary: Pruebas de «Comparar cortes» con los .xls reales (`test_real_reports_against_a_derived_second_cut`) se saltan sin `SICO_TEST_FILES`; corrieron en la revisión (19 pasan) pero no en una corrida normal.
  evidence: Revisión 13-4, hallazgo 15; mismo caso que 13-2 V2: los archivos son datos del cliente y no van al repo.

- source_spec: `epic-13-contadora/stories/13-4-comparar-dos-cortes-del-mismo-reporte.md`
  summary: Una prueba que fije el par de constantes de pantalla y servidor de «Comparar cortes» (`MAX_CUT_LABEL`/`MAX_LABEL`, `SECOND_FILE_LOST`, `periodLabel`/`period_label`).
  evidence: Revisión 13-4, hallazgo 13; el backend ya importa sus constantes de `compare_builder`, el frontend no puede leer el módulo Python.

- source_spec: `epic-13-contadora/stories/13-5-explicar-este-cambio.md`
  summary: «Explicar» una fila cuando «Comparar por» es otra columna de fecha (por mes) en modo periodos: la clave del mes se calcula después del filtro del periodo, y la lectura del formato de fecha (`_a_fecha`, día primero o ISO) podría salir distinta que en la comparación de 13-4 sobre un subconjunto raro.
  evidence: Revisión 13-5, hallazgo 22 (edge); `_group_lines` de `table_builder.py` calcula la clave sobre `_filtrado` ya filtrado; arreglarlo es tocar table_builder (fuera de alcance de 13-5).

- source_spec: `epic-13-contadora/stories/13-5-explicar-este-cambio.md`
  summary: La prueba de «Explicar este cambio» con los .xls reales (`test_real_reports_with_their_own_columns`) se salta sin `SICO_TEST_FILES`; corrió en la revisión (2 pasan) pero no en una corrida normal.
  evidence: Revisión 13-5, hallazgo 4; se quitó la ruta personal del scratchpad. Mismo caso que 13-4 hallazgo 15.

- source_spec: `epic-13-contadora/stories/13-6-columnas-calculadas-guiadas.md`
  summary: Una prueba que fije las reglas de nombre de las columnas calculadas en pantalla y servidor (`RESERVED_NAMES` de `computed-columns-store.ts` contra `MARGIN_LABEL`/`COUNT_COLUMN`/`EMPTY_GROUP_LABEL`), y comparar sin mayúsculas igual que `casefold()` de Python (hoy `toLocaleLowerCase('es')`: «ß» y «SS» se distinguen en la pantalla y no en el servidor).
  evidence: Revisión 13-6, hallazgos 11 y 25. Ya se alinearon el largo (60, contado por caracteres) y los caracteres de control. Si difieren, el servidor responde 400 con el mismo texto llano junto al campo.

- source_spec: `epic-13-contadora/stories/13-6-columnas-calculadas-guiadas.md`
  summary: Las pruebas de columnas calculadas con los .xls reales (`test_real_cartera_subtract_divide_and_days`, `test_real_proveedor_percent_and_text_as_number`) se saltan sin `SICO_TEST_FILES`. Corrieron en la revisión (19 pasan), pero no corren en una corrida normal.
  evidence: Revisión 13-6. Es el mismo caso que 13-4 (hallazgo 15) y 13-5: los archivos son datos del cliente y no van al repo.

- source_spec: `epic-13-contadora/stories/13-7-plantillas-por-tipo-de-reporte.md`
  summary: Al recargar (o al cambiar el perfil, p. ej. con una columna calculada), el paso 2 vuelve a pedir la sugerencia y le aplica el tipo guardado; los cambios a mano confirmados antes no se ven en el paso 2, mientras el paso 4 usa los roles guardados. Mostrar en el paso 2 los roles confirmados (no la sugerencia) cuando existen.
  evidence: Revisión 13-7, hallazgo 10 (blind). Ya pasaba antes de 13-7 sin plantilla (`fetchSuggestion` siempre parte de la sugerencia); «Tablero listo» usa `stepRoles`, así que las piezas salen con los roles confirmados.

- source_spec: `epic-13-contadora/stories/13-7-plantillas-por-tipo-de-reporte.md`
  summary: Una prueba con plantilla renderizada (TestBed + host) del camino paso 2 → «Tablero listo»: elegir el tipo en la lista hace aparecer el botón, y el tipo guardado vuelve al hijo por `[reportTypeToRestore]` tras recargar.
  evidence: Revisión 13-7, verification gap 2. Hoy los specs llaman a `onReportTypeChange`/`fetchSuggestion` directamente; ningún spec de estos componentes renderiza plantilla y no hay e2e.

- source_spec: `epic-13-contadora/stories/13-7-plantillas-por-tipo-de-reporte.md`
  summary: En el Excel, un comentario largo (hasta 500 caracteres) va en la columna A con ajuste de texto pero sin alto de fila ni celdas combinadas; puede verse cortado hasta que se agranda la fila.
  evidence: Revisión 13-7, hallazgo 14 (blind, parte de formato). `_board_comment` en `excel_export.py`; el texto completo sí está en la celda.

- source_spec: `epic-13-contadora/stories/13-8-compartir-el-tablero.md`
  summary: Tras recargar (F5), «Guardar tablero» guarda los roles sin el resumen de cada métrica (sumar, promediar, contar) porque el guardado de roles en el navegador (`SavedRoles`) nunca lo ha llevado; al abrir se usa el resumen sugerido. Guardar `agg` en `SavedRoles` (compatible con lo ya guardado).
  evidence: Revisión 13-8, hallazgo 23 (informe de implementación). El spec 13-8 prohíbe cambiar el guardado del navegador; `saveRoles`/`savedRoles` en `no-code-home.component.ts`.
