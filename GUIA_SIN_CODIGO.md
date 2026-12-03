# Guía de uso: «Sin código» en sico-pandas-lab

Guía para quien quiere analizar un Excel **sin escribir código**. El ejemplo es un
informe de cartera por edades (`cxc_rptvzd_ADMON.xls`: 519 filas, una por documento,
con zona, cliente, vendedor, días y saldos por rango de vencimiento). Con cualquier
otro Excel los pasos son los mismos.

Dirección: <https://sico-pandas-lab-frontend.onrender.com> → pestaña **Sin código**.

> La primera vez del día el servidor puede tardar hasta un minuto en despertar.
> Si al subir el archivo no pasa nada, espera y vuelve a intentarlo.

---

## Los 4 pasos de un vistazo

| Paso | Qué haces | Qué obtienes |
|---|---|---|
| 1. Sube tu archivo | Arrastras el Excel | Las columnas encontradas y un informe de calidad |
| 2. Confirma las columnas | Revisas qué es cada columna | Las reglas con las que se resume cada una |
| 3. Explora el tablero | Miras | Análisis automáticos con sus hallazgos |
| 4. Análisis a mano | Filtras y armas tus tablas | Tu propio tablero, en pantalla, Excel, PDF o imagen |

---

## Paso 1 — Sube tu archivo

1. Arrastra el Excel (`.xlsx` o `.xls`) al recuadro, o haz clic para elegirlo.
2. Si el archivo trae títulos o filas de adorno arriba, la app encuentra sola dónde
   empieza la tabla («Encabezado detectado en la fila 5») y te muestra las columnas.
   Desmarca las que no necesites y pulsa **Confirmar y continuar**.
3. Lee el recuadro **Calidad de tus datos**. Ahí verás, por ejemplo:
   - columnas con celdas vacías (en cartera: *Representante legal*);
   - valores negativos en *Saldo* o *Más de 90*. Suelen ser notas crédito o
     devoluciones, y el tablero trabaja con el neto de cada grupo.

Pulsa **Siguiente: confirma las columnas**.

## Paso 2 — Confirma qué es cada columna

Cada columna muestra su tipo (texto, número, fecha), **hasta 3 valores de ejemplo**
(«ej.: COSTA NORTE · ZONA PACIFICA · ZONA ANDINA») y un rol sugerido:

| Rol | Para qué | Ejemplo en cartera |
|---|---|---|
| Dimensión | Agrupar por esto | Zona, Nombre vendedor, Razon Social |
| Métrica | Sumar o promediar | Saldo, Corriente, 1 - 30, Más de 90, Dias |
| Fecha | Ver por mes | Fecha, F.Vencto |
| Identificador | No agrupar (casi un valor por fila) | Documento, Detalle, Direccion |
| Descartar | Ignorar | — |

La sugerencia ya resuelve los casos más comunes:

- **Días, edad y plazo se promedian**, no se suman: sumar los días de mora de 519
  documentos no dice nada; el promedio sí.
- **Los rangos de cartera** (*Corriente*, *1 - 30*, *31 - 60*, *61 - 90*, *Más de 90*)
  se marcan **Es dinero** cuando el archivo ya tiene otra columna de dinero (como
  *Saldo*). Así salen en pesos en tablas, gráficas y Excel.
- **Dirección, detalle, descripción u observación** quedan como *Identificador*:
  casi cada fila dice algo distinto, así que agrupar por ahí no sirve.

Revisa y corrige lo que haga falta. Cuando todo esté bien, pulsa **Generar tablero**.

### Tipo de reporte

Es **opcional**. Funciona con cualquier archivo: se fija en las palabras de los
nombres de las columnas y en si son números, nunca en un archivo concreto.

- Si las columnas lo sugieren, aparece un aviso: «Parece un reporte de cartera
  por edades (por Corriente, 1 - 30, 31 - 60…)». Pulsa **Usar plantilla** o
  **No, gracias**. Nunca se aplica solo.
- También puedes elegirlo en la lista **Tipo de reporte**: *Cartera por edades*,
  *Ventas*, *Gastos* o *Ninguno*.
- Cuándo se sugiere: **cartera** si hay dos o más columnas de rangos de edad
  (*Corriente*, *1 - 30*, *Más de 90*…), sin importar el rol que tengan; **ventas**
  si una columna de números marcada como *Métrica* se llama venta, facturado,
  facturación o ingreso; **gastos** si se llama gasto, egreso, costo o compra. Si
  encajan varios, se sugiere cartera, luego ventas y luego gastos.
- Al usarla, solo cambian roles: los rangos de edad (en cartera) y la columna que
  más parece el valor del reporte pasan a *Métrica · Sumar*. Esa columna es la que
  trae la palabra del tipo (saldo; venta…; gasto…), mejor si además dice total,
  neto o valor, y nunca una de cantidades, unidades, días o porcentajes. Las columnas de texto con descripción, nombre o
  razón social pasan a *Dimensión* (es el nombre que se lee, no el código). Esas
  filas quedan marcadas como cambiadas; revísalas y pulsa **Generar tablero**
  como siempre. **Es dinero** no cambia.
- Si cambias de tipo, la nueva plantilla parte de los roles que había antes de
  elegir cualquier tipo; con *Ninguno* vuelven esos roles. **Volver a la
  sugerencia** quita la plantilla y deja la sugerencia original.
- Si eliges o cambias el tipo después de generar, pulsa otra vez **Generar
  tablero** antes de usar **Tablero listo**: la plantilla se arma con los roles
  confirmados.
- Al recargar la página, el tipo vuelve a quedar elegido y sus roles se aplican
  de nuevo sobre la sugerencia.

## Paso 3 — Explora el tablero

Arriba verás los indicadores (filas analizadas y el total neto de cada métrica que
se suma). Abajo, los análisis por métrica (pestañas Saldo, Valor…), primero los de las columnas con pocos valores
(de 2 a 30), que se leen mejor.

Las notas en lenguaje llano explican lo que el tablero dejó fuera:

- **«Zn repite Zona»**: dos columnas que dicen lo mismo (un código y su nombre)
  se analizan una sola vez, con el nombre. En cartera pasa con Zn/Zona,
  Subz/Subzona, Vd/Nombre vendedor y Codigo/Representante legal con Razon Social.
- **«Detalle es texto libre»**: no se analiza como categoría.
- **Fuera del ranking**: en cada tarjeta, los grupos con saldo neto cero o negativo
  (notas crédito) y las filas sin valor salen del ranking del 80/20 para no
  inflar los porcentajes, pero no se esconden. La tarjeta dice cuántas filas y
  cuánto: «10 (neto ≤ 0, 8 filas): $ -13.877.499 fuera del ranking».

Cada tarjeta trae su gráfica, el hallazgo y la
tabla («3 de 9 categorías concentran el 80% del total»). Los porcentajes usan coma decimal; uno mayor que cero pero muy pequeño se
muestra «<0,1 %».

## Paso 4 — Análisis a mano

### Columnas calculadas

Cuando necesitas una cifra que el archivo no trae (el saldo menos el abono, el
descuento como porcentaje de la venta, los días de vencida), créala aquí en vez de
hacerla en Excel:

1. Pulsa **+ Agregar columna calculada**.
2. Elige la **fórmula**: Restar (A − B), Sumar (A + B), Dividir (A ÷ B),
   Porcentaje (A como % de B) o Días entre fechas.
3. Elige las columnas. Abajo ves una **vista previa** de las primeras 10 filas, que
   se actualiza sola al cambiar algo. Nada se crea hasta que pulsas **Crear columna**.
4. Revisa el **nombre** (se sugiere uno, como «Saldo − Valor»; puedes cambiarlo),
   el **uso** («Para sumar o promediar» o «Para agrupar») y **Es dinero**.

La columna nueva sale en los filtros, en «Armar análisis», en el tablero, en «Ver
las filas» y en el Excel (la hoja **Filtros** dice cómo se calculó: «Columna
calculada «Neto» = Saldo − Valor»). No sale en los pasos 2 y 3.

- **Celdas vacías.** Lo que no se puede calcular queda vacío y una nota dice
  cuántas filas y por qué: una división entre 0, un texto donde iba un número, una
  fecha que no se puede leer o una celda vacía. Cada fila se cuenta una sola vez,
  por el primer motivo. Las vacías no suman.
- **Porcentaje** da puntos (25 = 25 %, sin el signo, en la vista previa y en las
  tablas) y no es dinero.
- **Días entre fechas** cuenta desde una columna de fecha **hasta hoy** (la fecha de
  tu equipo: si abres el análisis otro día, cambia), hasta una fecha que eliges (un
  corte fijo) o hasta otra columna de fecha. Una fecha futura da días negativos.
  Puede no coincidir con la columna «Días» del reporte, que se calculó el día en que
  se sacó. Si tu archivo no tiene fechas, esta fórmula aparece apagada.
- **Es dinero** se propone solo: una resta o suma con alguna columna de dinero lo es;
  una división, si solo A es dinero; porcentaje y días, nunca. Puedes cambiarlo.
- **Editar y borrar.** Puedes cambiar la fórmula cuando quieras. Si un filtro, una
  pieza del tablero, la tabla armada, la comparación de «Comparar cortes» u otra
  columna calculada la usa, no se puede borrar, cambiar de nombre ni cambiar de uso:
  la pantalla dice quién la usa para que la quites de ahí primero.
- **Si recargas la página (F5)**, las columnas calculadas se vuelven a crear solas
  antes de calcular el tablero («Preparando columnas calculadas…»). Si eso falla
  (por ejemplo, sin conexión), un aviso ofrece **Reintentar**. Si subes otro
  archivo (o vuelves a subir el mismo), empiezas sin ellas.
- Con un **segundo corte** cargado en «Comparar cortes», las columnas se crean
  también allí; si al segundo archivo le falta una de las columnas de la fórmula, o
  ya trae una columna con ese mismo nombre, se avisa y la calculada no existe en ese
  corte (la columna propia del archivo se respeta).

Puedes tener hasta 20 columnas calculadas. Una columna calculada puede usar otra
creada antes que ella.

### Filtrar

1. Pulsa **Editar filtros** → **+ Filtrar por columna…** → elige la columna →
   **Agregar filtro**.
2. Marca o desmarca valores (o pon un rango para números y fechas).
3. Arriba se actualiza el conteo: **«386 de 519 filas»** y el filtro activo
   («Zona: COSTA NORTE»). Pulsa **Cerrar**.

Los filtros se aplican a todo lo de este paso: tablas, tablero, presentación, PDF,
imagen y Excel.

**Si recargas la página (F5)**, los filtros y el tablero vuelven solos para el
mismo archivo. Si subes otro archivo, se borran.

### Armar una tabla

| Campo | Qué poner |
|---|---|
| Filas por | La columna que va en las filas (ej.: Nombre vendedor) |
| Columnas por (opcional) | Una segunda columna para cruzar (ej.: Subzona) |
| Valor | La métrica (ej.: Saldo); «Ninguno» cuenta filas |
| Cómo | Sumar, Promediar o Contar filas |
| Mostrar | % del total y % acumulado; cuántas filas ver (5, 10, 20, 50, 100 o Todos) y si el resto se junta en «Otros» |

Pulsa **Armar análisis**.

**Cuántas filas ver.** Con «Los 20 primeros» y **Juntar el resto en «Otros»**
marcado, la fila 21 es «Otros (k)» con lo que suman los demás. Desmarcado, la
tabla y la gráfica muestran solo esas 20 filas, sin «Otros»; un aviso dice
cuántas no salen y la línea de cuadre las cuenta como «Sin mostrar (k)», así el
total del archivo sigue cuadrando. Con **Todos** no se junta nada. La tabla
cruzada muestra como máximo 100 filas (también con «Todos»); si hay más, lo
dice.

En una **tabla cruzada** (con «Columnas por»), los porcentajes se calculan solo
sobre las filas con total mayor que cero. Las filas con neto cero o negativo y las
filas sin valor van al final, sin porcentaje, con un aviso: «1 valor de Nombre
vendedor con Saldo neto ≤ 0 (notas crédito, devoluciones): no entra en los %». Así,
el % acumulado termina en 100,0 %.

### Varios valores: edades de cartera

Para ver la cartera por edades de cada vendedor:

1. **Filas por**: Nombre vendedor. **Columnas por**: Sin columnas.
2. **Valor**: Corriente.
3. Pulsa **+ Agregar valor** y elige *1 - 30*. Repite con *31 - 60*, *61 - 90* y
   *Más de 90* (máximo 6 valores).
4. **Armar análisis**.

Resultado: una columna en pesos por rango y una columna **Total general** por fila
(solo aparece si todos los valores son dinero), con barras agrupadas. No lleva
porcentajes: los rangos no son partes de un mismo total que tenga sentido repartir.

Varios valores no se combinan con «Columnas por»: si eliges uno, el otro se
deshabilita y la pantalla dice por qué. Si repites una columna, la app te pide
elegir otra.

### Mi tablero

Debajo del resultado, **Agregar a Mi tablero: + la gráfica / + la tabla** (y
**+ la cifra total** cuando hay un solo valor), en verde. La pestaña **Mi tablero**
dice cuántas piezas lleva («3 piezas») o «Vacío» si aún no tiene ninguna. En ella:

- arrastra cada pieza por su barra de título y cámbiale el tamaño desde la esquina;
- **Agregar nota** para escribir un comentario;
- **Presentar** (el botón azul) muestra el tablero a pantalla completa (Esc para salir);
- en **Descargar**, **Excel**: hoja *Tablero* con cada pieza (mismos números, en pesos,
  con su gráfica), hoja *Datos* con las filas filtradas y hoja *Filtros*;
- **PDF** e **Imagen**: el tablero tal como se ve, con el encabezado
  «386 de 519 filas · 25 columnas» y los filtros. Las tablas se ajustan al ancho
  de su pieza; si no caben todas las filas, se mantiene la fila *Total general* y
  se avisa «+ N filas más (ver Excel)». Mientras alguna pieza se está calculando
  (o falló), PDF e Imagen esperan y la pantalla dice cuántas faltan.

El tablero queda guardado en tu navegador (no en el servidor). Para llevarlo a
otro navegador o equipo, o guardarlo para el mes siguiente, usa **Guardar tablero**
(ver abajo).

#### Guardar y compartir el tablero

- **Guardar tablero**, en la barra de *Mi tablero*, descarga un archivo
  `tablero-AAAA-MM-DD.json`. Necesita al menos una pieza, y funciona aunque la
  sesión se haya reiniciado (así rescatas el trabajo).
- **Qué lleva**: las piezas con su lugar y tamaño, los filtros del paso 4, lo que
  es cada columna y cómo se resume, las marcas «Es dinero», el tipo de reporte,
  las columnas calculadas, las notas y los comentarios. **No lleva las filas del
  Excel** ni una foto de las cifras, pero sí los nombres de las columnas, los
  valores que elegiste en los filtros y los textos que escribiste: compártelo
  solo con quien pueda verlos.
- **Para abrirlo**, quien lo reciba necesita **su copia del mismo Excel**: lo sube
  en el paso 1 y pulsa **Abrir tablero guardado** (en el paso 1 o en la barra de
  *Mi tablero*). Sin Excel cargado el botón dice «Primero sube tu copia del Excel».
  Las cifras se calculan otra vez con ese Excel.
- **Antes de abrir** aparece un resumen con la fecha en que se guardó (así sabes
  de qué mes es). Si todo cuadra dice «El Excel coincide con el tablero.». Si no:
  - las columnas se comparan por su nombre exacto (no se adivinan parecidos); si
    falta una, se omite lo que la usa (piezas, filtros, columnas calculadas) y el
    resumen lo nombra;
  - las columnas nuevas del Excel quedan con lo que sugiere la aplicación;
  - si cambió el tipo de una columna o el número de filas, solo se avisa, por
    ejemplo «Las cifras pueden ser distintas: el tablero se guardó con 519 filas y
    este archivo tiene 530»; la columna que cambió de tipo queda con lo que sugiere
    la aplicación;
  - si no queda ninguna pieza con cifras (unas notas solas no bastan), dice «Este
    Excel no tiene las columnas que usa el tablero.» y no deja abrir. Si el archivo
    no trae ninguna pieza que sirva, dice «El archivo no trae ninguna pieza que se
    pueda abrir.».
- **Abrir** reemplaza el tablero actual (el resumen avisa cuántas piezas se
  reemplazan); **Cancelar** no cambia nada. Si al abrir se pierde la conexión o
  falla el servidor, tampoco cambia nada: inténtalo otra vez. Al abrir se crean las columnas
  calculadas, se aplican las columnas del paso 2 (se genera el paso 3 como
  siempre), los filtros y las piezas, y quedas en *Mi tablero*.
- Una comparación con un segundo archivo se guarda, pero el segundo archivo no
  viaja: al abrirla pide «Vuelve a subir el segundo archivo en Comparar cortes».
- **No hay enlaces** ni cuentas: el tablero solo viaja como archivo. Un archivo
  dañado, de más de 1 MB o que no es un tablero no abre nada.

#### Tablero listo y comentarios

Todo esto es **opcional** y sirve con cualquier archivo.

- **Tablero listo: {tipo}** aparece en la barra de *Mi tablero* cuando elegiste
  un tipo de reporte en el paso 2. Agrega las piezas de la plantilla con las
  columnas de tu archivo y con los roles que confirmaste (si cambiaste uno a mano,
  se usa el tuyo):
  - *Cartera por edades*: el total del saldo, la tabla «Edades por {cliente}»
    con los rangos (hasta 6), los 10 primeros por cliente y un Pareto por otra
    agrupación;
  - *Ventas*: el total, los 10 primeros, un Pareto y la línea por mes si hay fecha;
  - *Gastos*: el total, un Pareto, la línea por mes si hay fecha y una tabla.
  Nunca quita piezas que ya tienes, y si una pieza de la plantilla ya está en el
  tablero no la repite. Si no caben todas (máximo 12), no agrega
  ninguna y te dice cuántas caben. Si a tu archivo le falta una columna, esa pieza
  se omite; si no queda ninguna, te lo dice. Las piezas se recalculan con los
  filtros como cualquier otra.
- **Comentar**, en cada gráfica, tabla, cifra o comparación, abre tres campos:
  **Qué pasó**, **Por qué** y **Qué se hará** (hasta 500 caracteres cada uno;
  ninguno es obligatorio y nada se rellena solo). La pieza muestra **Con comentario**.
  Las notas no llevan comentario.
- En **Presentar**, el **PDF** y la **Imagen**, los comentarios salen en una
  sección **Comentarios** debajo del tablero, con el título de cada pieza y en
  orden de lectura, para que nada quede recortado. En el **Excel**, debajo de cada
  pieza van las líneas «Qué pasó: …», «Por qué: …» y «Qué se hará: …» (solo las
  que tienen texto).
- Al recargar la página vuelven las piezas, sus comentarios y el tipo de reporte
  elegido. Si subes otro archivo, el tipo se olvida.

### Ver las filas de una cifra

Para mostrar qué documentos forman un número («$ 152 M COSTA NORTE»):

- **En «Armar análisis» y en Mi tablero**: toca una **barra** de la gráfica, una
  **cifra** de la tabla o una **cifra agregada al tablero**. En el paso 3, selecciona una barra o
  una fila de la tarjeta y pulsa **Ver filas**.
- Se abre una ventana con las filas del archivo que forman esa cifra, **con los
  filtros activos**: cuántas son y, si la cifra es una **suma**, su total al peso,
  que es el mismo número que tocaste. Si la cifra es un promedio o un conteo,
  la ventana muestra las filas sin total (sumarlas no daría ese número); si tocas un
  %, el total es el de esa fila, en pesos. Si son más de 100, se muestran las primeras 100 y la ventana dice «Se
  muestran 100 de 5.000; el Excel trae todas».
- **Descargar estas filas en Excel**: hoja *Datos* con todas esas filas y hoja
  *Filtros* con los filtros y el grupo («Zona = COSTA NORTE», «Vendedor: Otros (12)»,
  «Fecha: 2026-03»).

Qué filas trae cada cosa que tocas:

| Tocas | Filas |
|---|---|
| Una categoría (COSTA NORTE) | Las de esa categoría |
| **Otros (12)** o **Antes de …** | Todo lo que la tabla no muestra aparte |
| **(vacío)** o **(sin fecha)** | Las que no tienen valor, o no tienen una fecha que se pueda leer |
| Una celda de la tabla cruzada | Las de esa fila **y** esa columna |
| La fila o la columna **Total general** | Sin esa condición (la columna Total general de un vendedor trae todas sus filas) |
| Una cifra total agregada al tablero | Todas las filas filtradas |

Al contar filas («Contar filas») la ventana muestra cuántas son, sin total. Las
tarjetas de tendencia por mes del paso 3 y las notas no abren filas. Con
**Presentar**, la ventana se abre encima y **Esc** la cierra sin salir de la
presentación.

### Resaltar una tabla

Para ver de un vistazo dónde está lo grande o lo preocupante, encima de la tabla
de «Armar análisis» y de cada tabla agregada a Mi tablero está **Resaltar**:

- **Ninguno**: la tabla como siempre.
- **Barras**: una barra azul en cada cifra, desde 0 hasta la cifra más grande. Una
  cifra en cero o negativa no lleva barra.
- **Escala de color**: de azul muy claro (la cifra más baja) a azul más fuerte (la
  más alta). Es de un solo color a propósito: dice «más» o «menos», no «bueno» o
  «malo».
- **Semáforo**: escribes un **Límite bajo** y un **Límite alto**, como en las
  tablas: con puntos de miles y coma para los decimales (`10.000.000`, `1.234,5`);
  el límite se aplica al salir del campo o con Enter. Con **Rojo para los
  valores altos** marcado (así empieza: en cartera y gastos lo alto es la alerta),
  lo que llega al límite alto o lo pasa sale en rojo, lo que está por debajo del
  límite bajo en verde y lo de en medio en amarillo. Si lo desmarcas, se invierte
  (lo alto en verde, lo bajo en rojo). Al elegir Semáforo se proponen dos límites
  a un tercio y a dos tercios entre la cifra más baja y la más alta que se ven;
  cámbialos por los que uses. Si falta uno, o lo que escribiste no es una cifra,
  la tabla queda sin resaltar y se avisa «Escribe los dos límites del semáforo».
  Si escribes el bajo mayor que el alto, se toman al revés; si los dos son
  iguales no hay amarillo. Debajo de la tabla siempre sale una línea con los
  límites, por ejemplo «Rojo desde $ 10.000.000 · verde por debajo de $ 1.000.000 ·
  amarillo entre ambos», para que no dependa solo del color.

Qué **no** se resalta, y por qué:

- La columna de nombres, la fila y la columna **Total general**: son la suma de
  lo demás y se comerían la escala. (En una tabla por meses sin «Columnas por»,
  la columna Total general es la cifra de cada mes y esa sí se resalta; la fila
  Total general no.)
- **% del total**, **% acumulado** y **80/20**: ya dicen cuánto pesa cada fila.
- **Otros (12)** y **Antes de …**: juntan muchos grupos; tampoco cuentan para la
  cifra más baja o la más alta. **(sin fecha)** sí se resalta.
- Las celdas vacías o con texto.

En una tabla cruzada con «Columnas por» toda la tabla usa una sola escala (como
seleccionar el rango en Excel); con varios valores lado a lado cada columna tiene
la suya, porque son medidas distintas. El **semáforo** es la excepción: sus dos
límites son los mismos para todas las columnas, así que con varios valores úsalo
solo si se miden igual (por ejemplo, todas las edades de la cartera en pesos). La
línea del semáforo lleva «$» solo si todas las cifras resaltadas son pesos.

En «Armar análisis», **Resaltar** se conserva al cambiar los filtros, pero vuelve
a Ninguno cuando armas otro análisis o cambias de archivo. Al agregar la tabla a
Mi tablero el resaltado viaja con ella si la agregas **como tabla**; agregada como
gráfica no lo lleva (las gráficas no se resaltan).

El resaltado se guarda con la pieza del tablero y se recalcula cuando cambias los
filtros. En el **PDF**, la **imagen** y **Presentar** salen los colores y la línea
del semáforo, pero no el selector. En **Excel** va como formato condicional de
Excel (Inicio → Formato condicional → Administrar reglas), sobre las mismas
celdas: si cambias una cifra en Excel, el color o la barra cambian con ella. La
línea del semáforo va debajo de la tabla, en la misma hoja, para que se entienda
aunque solo se abra o se reenvíe esa hoja; en la descarga de «Armar análisis»
también queda en la hoja *Filtros*. Las
hojas *Datos* y *Detalle*, las gráficas, las cifras y las notas no se resaltan.

### Comparar dos cortes

La pestaña **Comparar cortes** pone lado a lado el mismo reporte en dos momentos
(por ejemplo, la cartera de octubre y la de noviembre): qué subió, qué bajó, qué
apareció y qué ya no está.

**¿Con qué comparas?**

- **Con otro archivo del mismo reporte**: sube el segundo archivo con **Subir el
  segundo archivo** (un Excel .xlsx o .xls). Tu archivo principal no cambia: el
  segundo solo se usa aquí. Si el segundo archivo trae filas de título o de totales,
  se limpia solo, igual que el principal pero sin preguntarte. Si el libro tiene
  varias hojas, se usa la que más columnas comparte con el primero, y se dice cuál
  (no se puede elegir otra: si no es la que querías, deja solo esa hoja en el
  archivo y súbelo otra vez). Si subes otro archivo principal o se reinicia el
  servidor, el segundo archivo se olvida y hay que subirlo de nuevo.
- **Dos periodos de una columna de fecha** de tu archivo. Por defecto propone el
  último mes con datos y el mes anterior. Los dos periodos no pueden compartir días.
  Si tu archivo no tiene una columna de fecha, esta opción aparece apagada y dice
  por qué.

**Cómo se emparejan las columnas.** Una columna del segundo archivo se empareja con
la del primero que tenga el mismo nombre. Si no hay una igual, vale el nombre sin
importar mayúsculas, tildes ni espacios de sobra («Razón social» y «RAZON  SOCIAL»
se emparejan). Debajo del archivo se ve el resumen: cuántas se emparejaron, cuáles
están solo en el primero y cuáles solo en el segundo. Si se emparejan menos de la
mitad de las columnas del primer archivo, avisa «Parece otro reporte». Una columna
que no está en el segundo archivo aparece apagada en las listas. Si un filtro usa
una columna que no está en el segundo archivo, la pantalla lo dice por su nombre y
no compara hasta que quites ese filtro; nunca lo ignora sin avisar.

**Qué eliges.** **Comparar por** (una columna de texto o de fecha; una fecha se
agrupa por mes), **Valor** (**Suma de** una columna numérica, o **Contar filas**) y
el nombre de cada corte (hasta 40 letras). Los nombres que propone son el nombre
del archivo, o el periodo («2026-10», o «01/10/2026 a 15/10/2026» cuando no es un
mes completo). Un nombre que escribas no se cambia solo. **Intercambiar** pone el
corte 1 como corte 2, con su nombre. Los filtros de arriba se aplican a los dos
cortes.

**Qué significa cada columna del resultado:**

- una columna por corte, con su nombre: la suma (o la cantidad de filas) de cada uno;
- **Diferencia**: corte 2 menos corte 1;
- **% variación**: esa diferencia sobre el corte 1. Aparece «—» cuando el corte 1 es
  cero o no tiene ese valor, porque no hay sobre qué calcular;
- **Cambio**: «▲ Sube», «▼ Baja» o «= Igual»;
- **Estado**: «Nuevo» (solo está en el corte 2), «Ya no está» (solo está en el
  corte 1) o «En ambos».

Las filas van de la mayor diferencia a la menor, y al final va **Total general**.
Arriba de la tabla, una línea resume lo importante («3 nuevos · 2 ya no están ·
total ▲ $ 1.234.000 (4,5 %)»). Debajo van los avisos: valores que no son número
(cuentan como vacíos) y filas sin fecha que quedaron fuera de los periodos. La
pantalla muestra hasta 199 grupos, más el total; el Excel los trae todos.

**Descargar Excel** trae tres hojas: *Comparación* (la tabla, en pesos cuando la
columna es dinero, con el % como porcentaje y el total en negrita), *Columnas*
(cómo se emparejó cada columna, el nombre del segundo archivo, la hoja usada y el
aviso «Parece otro reporte» si salió) y *Filtros* (los filtros, que se aplicaron a
los dos cortes).

**Agregar a Mi tablero** agrega la comparación a **Mi tablero** como una tabla que se
recalcula con los filtros. En el tablero va solo la tabla (sin la línea de resumen
ni los avisos); para verlos, abre la pestaña Comparar cortes. Si el segundo archivo ya no está (por ejemplo, después
de reiniciar el servidor), la pieza dice «Vuelve a subir el segundo archivo en
Comparar cortes.», y el resto del tablero se sigue descargando.

### Explicar un cambio

Debajo de una comparación hay dos botones:

- **Explicar este cambio**: explica la diferencia del total.
- **Explicar una fila** (eliges la fila en la lista) y **Explicar**: explica solo
  esa fila. Los dos cortes se quedan con las filas de ese valor, y su columna no
  aparece entre las que se explican.

Se explica con las columnas que marcaste como **agrupación** en el paso 2. Si
no confirmaste el paso 2, o no marcaste ninguna, el botón está apagado y dice
«Para explicar el cambio, marca en el paso 2 alguna columna como
«agrupación».». Para explicar una fila hace falta otra columna de agrupación
además de la que usaste en «Comparar por». Si comparas dos periodos por la misma
columna de fecha de los periodos, sus filas no se explican: cada mes está en un
solo periodo y la comparación ya lo dice. Mientras la comparación se recalcula,
los botones esperan.

**Qué muestra.** Arriba, una línea con los dos cortes y el cambio («Antes («Oct»)
$ 300.000 → Después («Nov») $ 200.000: cambio −$ 100.000 (−33,3 %)»). Luego, una
tarjeta por cada columna que marcaste como **agrupación** en el paso 2 (las de
fecha y las de identificador no entran). Cada tarjeta dice qué valor concentra el
movimiento («En Zona, COSTA concentra el 64,3 % del movimiento») y trae una tabla
con las 5 mayores subidas y las 5 mayores bajadas: **Antes**, **Después**,
**Cambio** (con ▲ o ▼) y **% del cambio**. Un valor que solo está en el segundo
corte dice «nuevo»; uno que solo estaba en el primero dice «ya no está». La
última fila, **El resto**, es la suma de los demás valores: las subidas, las
bajadas y el resto suman el cambio total, al peso. Se ven abiertas las 3 columnas
más concentradas; **Ver las demás** muestra el resto. Con **Contar filas** el
cambio se dice en filas («+12 filas»).

**Cómo leer la concentración.** Es qué parte de todo lo que se movió en esa
columna la puso un solo valor, en el mismo sentido del cambio total. Ejemplo: la
cartera bajó $ 100; por Zona, COSTA bajó $ 90, NORTE bajó $ 30 y SUR subió $ 20.
Todo lo que se movió suma $ 140 (90 + 30 + 20), y COSTA puso $ 90: 64,3 %. Las
columnas van de la más concentrada a la menos. Una columna con pocos valores
(por ejemplo, dos) tiende a salir alta; por eso, cuando dos columnas empatan, va
primero la que tiene más valores distintos.

**Cómo leer el % del cambio.** Es el cambio de ese valor sobre el cambio total.
Puede pasar de 100 % cuando otros valores van en contra: en el ejemplo, COSTA es
el 90 % y NORTE el 30 % (juntos 120 %) porque SUR subió y se lleva −20 %. Si el
total casi no cambió (menos de medio peso, o menos del 1 % de lo que se movió),
no se muestra el % del cambio, que saldría de miles por ciento, y la pantalla
avisa «El total casi no cambió: hubo subidas y bajadas que se compensaron». Si
los dos cortes dan lo mismo, dice que no hay nada que explicar.

**Por qué una columna no se analizó.** Debajo, en **No se analizaron**, cada
columna dice su razón: «tiene un solo valor» (no reparte nada), «tiene demasiados
valores distintos» (más de 500, como un número de factura), «no está en el corte
…» (falta en uno de los dos archivos), «no tiene filas en ninguno de los dos
cortes» o «solo se analizan 15 columnas». Si ninguna columna se pudo analizar, la
pantalla lo dice en lugar de dejar el espacio en blanco.

**Lo que no hace.** No dice por qué cambió la cifra: muestra dónde cambió. Por
eso, encima del resultado siempre está el aviso «Esto muestra dónde cambiaron las
cifras entre los dos cortes; no dice por qué. Las causas hay que confirmarlas con
quien conoce la operación.». Solo explica una **Suma** o un **Conteo** (un
promedio no se puede repartir), y por ahora no se agrega al tablero ni va al Excel.

### El cuadre al peso

Debajo de cada tarjeta del paso 3, de cada tabla o gráfica que armes y de cada
pieza del tablero hay una línea que muestra que las cifras suman el total del
archivo, sin que se pierda un peso:

«Total del archivo $ 427.576.949 · 519 filas = Mostrados $ A · a filas + Fuera
del ranking (neto ≤ 0) (3) $ B · b filas + Otros (12) $ C · c filas + Sin Subzona
$ D · d filas»

- **Mostrados**: los grupos que ves uno por uno en la tabla.
- **Fuera del ranking**: los grupos con neto cero o negativo que salieron del 80/20.
  En una tabla cruzada esta parte solo sale cuando la tabla muestra los %.
- **Otros** (o **Antes de …** en una tabla por meses): los grupos que la tabla
  junta en una sola fila.
- El «total» de la tarjeta es lo que muestra su tabla: Mostrados más la fila
  Otros. El botón Top 5 / Top 10 de la tarjeta solo cambia lo que se dibuja; no
  cambia ni el total ni el cuadre.
- **Sin ‹columna›**: las filas que no tienen dato en la columna por la que agrupas.
- Si hay filtros dice «Total del archivo (con los filtros)».
- Si alguna fila no trae un número en la columna de valor, se avisa: «4 filas sin
  número en Saldo (cuentan $ 0)».
- Con **Promedio** la línea solo cuadra filas (un promedio no se suma); con
  **Contar filas** cuadra el conteo, sin $.

Las cifras se redondean una sola vez (pesos sin decimales, otros números con 2) y
las partes se ajustan para que sumen exactamente el total. El resumen de arriba
trae una línea por cada columna que se suma, por ejemplo «Total del archivo
(Saldo) $ 427.576.949 · 519 filas = con los filtros $ 306.378.857 · 386 filas +
quitado por los filtros $ 121.198.092 · 133 filas» (sin filtros solo la primera
parte), y cada tarjeta cuadra contra ese total. Las columnas que se promedian o
se cuentan no tienen esa línea. La misma línea de cada tabla sale en el PDF, la
imagen y **Presentar**; en Excel va un bloque **Cuadre** (Concepto, Filas, Valor)
debajo de cada tabla, con las mismas cifras. No hay cuadre con varios valores
a la vez, en el modo detalle, en la tendencia por mes ni en las cifras o notas
del tablero.

---

## Preguntas frecuentes

**«La sesión se reinició: vuelve a subir el archivo».** El servidor se reinició
(pasa tras un rato sin uso). Sube el mismo archivo: el tablero y los filtros vuelven.

**El total de una tarjeta no coincide con el total de arriba.** Es lo esperado: el
de arriba es el neto de todas las filas filtradas; el de la tarjeta deja fuera lo
que está «fuera del ranking», y la tarjeta dice cuánto es.

**Una columna que quería analizar no aparece en el paso 3.** Puede estar marcada
como repetida, texto libre o con un solo valor (la nota lo dice), o se llegó al
límite de 8 análisis. Márcala como dimensión en el paso 2 y desmarca otras, o
analízala en el paso 4.

**Un número salió sin $ (o con $ y no es dinero).** En el paso 2, marca o desmarca
**Es dinero** en esa columna. Si es una columna calculada, pulsa **Editar** en ella
(paso 4) y marca o desmarca **Es dinero** allí.

**¿Puedo escribir mi propia fórmula?** No: las columnas calculadas se arman con una
de las cinco fórmulas de la lista (restar, sumar, dividir, porcentaje y días entre
fechas). Así siempre se sabe cómo salió la cifra, y el Excel lo dice.

**Una pieza dice «La ejecución superó el límite de tiempo permitido».** El servidor
estaba despertando. Pulsa **Reintentar** en esa pieza. Las piezas se calculan de dos
en dos para no saturarlo; con un tablero grande, la primera carga del día tarda más.
