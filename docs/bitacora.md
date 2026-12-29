# Bitácora de Mi Fiestashop

Registro de lo esencial: qué se hizo, por qué, y qué queda pendiente. Lo más nuevo va arriba.

**Producción:** https://mifiestashop.vercel.app · **Repo:** `iovany03-dotcom/Mifiestashop` (rama `main` despliega sola en Vercel)
**Vercel:** proyecto `prj_cQ074XhG9byErEH1yd6ABC7KHngW`, equipo `team_zSNK72pvKViOUhFytG6KzAOv` · **Supabase:** `iuoirslxjcyarvmrqyjd`

## Reglas y cuidados que conviene recordar

- **Las páginas CMS (`cms-pages/`, `data/cms-runtime.json`) están publicadas a mano encima de una construcción vieja.** No correr `scripts/build-cms.cjs` completo sin revisar el diff: la fuente actual ya no genera cosas que sí traen las páginas publicadas (por ejemplo el aviso de mantenimiento) y reescribiría todo. Los cambios recientes se aplicaron con parches de una línea por página y también se dejaron en la plantilla del generador.
- Al cambiar `assets/cms.css` hay que actualizar el `?v=` de `cms.css` en todas las páginas (hash sha256 de 12 caracteres del archivo con saltos de línea LF).
- Archivos con saltos de línea CRLF en Windows: los reemplazos masivos con `node -e` fallan; usar la herramienta de edición o comparar con `git diff --ignore-space-at-eol`.
- La tabla `ps_inventory_movements` y `ps_inventory_documents` son privadas: solo escribe la llave `service_role` (`SUPABASE_SERVICE_ROLE_KEY`).
- Variables de entorno en Vercel (solo nombres): `MP_ACCESS_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`, `META_CAPI_TOKEN` (solo Production), `SKYDROPX_API_KEY`, `SKYDROPX_API_SECRET`, `SMTP_*`, `OPENAI_API_KEY` u `ANTHROPIC_API_KEY` (lectura de notas en Recepción de mercancía). Las variables nuevas solo aplican a despliegues nuevos.

## 2026-11-14

- **Check-in en HR PRO obligatorio para usar el panel.** Quien trabaja en HR (personal con correo + PIN/contraseña cuyo correo está en HR, o en sus "correos en otros sistemas") y no ha registrado hoy su **entrada** en HR solo ve la pantalla "Registra tu entrada": la registra ahí con su GPS (se guarda en HR, con la geocerca de HR) o en la app de HR / por WhatsApp; el panel revisa cada minuto y se desbloquea en cuanto HR la detecta. El administrador (contraseña de admin) y los exentos que marca HR (Giovany, Lucía, Montse) no se bloquean; si HR no responde, nadie se bloquea. Código: `api/hr-checkin.js` (+ `tests/hr-checkin.test.cjs`) y `hrCheckinRevisar` en `index.html` (al abrir el panel). Llave de HR en la tabla privada `hr_bridge_config` (`docs/supabase-hr-bridge.sql`, solo `service_role`) o la variable `HR_CHECKIN_KEY`.

## 2026-10-16

- **Facturación: tickets del POS con IVA no se podían facturar** ("los productos suman $895.20 pero su total es $1,038.43"). Con "Aplicar IVA" el POS suma el 16% encima de los precios de los productos (subtotal + IVA = total), pero `api/facturama.js` comparaba esos precios, sin IVA, contra el total con IVA. Ahora, si el ticket trae IVA agregado y su subtotal + IVA cuadra con el total, los precios se pasan a "con IVA" antes de desglosar: el CFDI sale con el subtotal de los productos, el IVA del ticket y el total cobrado. Los tickets sin IVA (396 de 413) facturan igual que antes, y uno con IVA que no cuadra sigue bloqueado. Probado con el ticket real #POS-12278 (`tests/facturama.test.cjs`).

## 2026-10-13

- **PrestaShop desconectado por completo:** se quitaron el interruptor `PRESTASHOP_CONECTADO` y todos los caminos en vivo (productos, categorías, inventario, stock por sucursal, proveedores, ventas, ventas por producto, paquetes, páginas CMS, sitemap, checkout y API pública v1), la copia automática (`lib/sync-prestashop.js`, `api/cron-sync-prestashop.js`), el envío de ventas del POS (`api/pos-sync-prestashop.js`), el diagnóstico (`api/ps-diagnostico.js`) y la conexión directa al servidor (`lib/ps-http.js`). `lib/prestashop.js` pasó a `lib/catalogo-supabase.js` (solo lecturas de Supabase) y `lib/prestashop-pages.js` a `lib/paginas-respaldo.js` (solo textos de respaldo). Las tablas `ps_*` quedan como histórico. Las variables `PS_API_KEY`, `PS_BASE_URL`, `PS_ORIGIN_IP`, `PS_ORIGIN_CERT_NAME` y `PRESTASHOP_CONECTADO` de Vercel ya no las usa nada.

## 2026-10-20

- **Módulo SEO** (Parámetros de la tienda → "SEO: análisis y ranking", reemplaza la vista de muestra "Tráfico & SEO"). Pestañas: **Resumen** (puntaje global = páginas 40% + productos 35% + técnico 25%, qué arreglar primero, revisión técnica, Google 28 días vs. anteriores), **Páginas** (auditoría de cada URL como Googlebot: título, meta descripción, canónica, noindex, H1, contenido, alt, JSON-LD, Open Graph, viewport, peso y tiempo; `lib/seo-auditor.js`), **Productos** (puntaje SEO del catálogo y optimización con IA de título SEO, meta descripción y descripción, con vista previa como en Google; se guarda solo al presionar Guardar), **Google: palabras clave** (Search Console: búsquedas y páginas con comparación, palabras clave seguidas con evolución diaria, oportunidades "casi primera página" y "CTR bajo", inspección de indexación y envío de sitemap), **Velocidad** (PageSpeed Insights) y **Configuración**. Cron `api/cron-seo.js` cada hora: audita 70 URLs del sitemap (todo el sitio ~1 vez al día) y guarda la foto diaria (`seo_historial`, `seo_gsc_diario`). SQL en `docs/supabase-seo.sql`. **Variables:** `GSC_SERVICE_ACCOUNT_JSON` (+ `GSC_SITE` si la propiedad no es `sc-domain:mifiestashop.com`), `PAGESPEED_API_KEY` (opcional, recomendable).
- **Correcciones SEO del sitio:** el JSON-LD de producto (middleware) ahora trae `offers` (precio MXN, disponibilidad), `brand`, `gtin13` y `BreadcrumbList`; el bloque `ldJsonProduct` vacío del inicio (error de sintaxis para Google) ahora es JSON válido; el sitemap incluye las categorías activas con productos.
- **Pendiente detectado:** el HTML de la tienda pesa 1.2 MB porque incluye todo el panel de administración (Google ve ese texto y hay 8 H1). Separar el panel de la tienda es la mejora de SEO y velocidad más grande que queda.

## 2026-10-09

- **Recepción Inteligente de Mercancía** (Catálogo & Stock → Recepción de mercancía). Regla: **ninguna compra entra al inventario sin nota escaneada, procesada y vinculada a una recepción**. Flujo: proveedor + sucursal → foto/PDF de la nota → Claude (`lib/recepcion-ia.js`, modelo `claude-opus-5-5`, salida JSON con esquema) extrae código, cantidad, precio, importe, folio, fecha y total → los códigos conocidos se reconocen solos (tabla `equivalencias_proveedor`: proveedor + código = producto, con presentación y piezas por unidad) y los desconocidos se vinculan a mano (o con foto del producto, o dando de alta un producto nuevo oculto) → conteo físico por cajas/piezas, dañadas y evidencia → diferencias (faltantes, sobrantes, no documentada) las resuelve un supervisor → el supervisor autoriza y solo entra lo contado menos lo dañado (`pos_stock_moves` con motivo `compra:` y `recepcion_linea_id` único: no se puede duplicar). Entradas parciales permitidas. Pestañas de equivalencias (con historial; solo el admin corrige), proveedores (`proveedores_compra`) y reportes. SQL en `docs/supabase-recepcion.sql`; servidor en `api/recepcion.js` (lectura con IA y archivos en el bucket privado `recepciones`). **Requiere `OPENAI_API_KEY` (ChatGPT, modelo en `OPENAI_MODEL`, por defecto gpt-5) o `ANTHROPIC_API_KEY` (Claude) en Vercel; si están las dos se usa OpenAI.**
- **Bloqueo en la base de datos:** el trigger `pos_stock_moves_regla_ingreso` rechaza toda fila con cantidad positiva que no venga de la recepción, de un traspaso, de un ajuste de entrada aprobado, de una reversa o de una cancelación de pedido (llave de servicio). El modal "Movimientos & Traspasos" ya no registra compras: "Entrada" pasó a ser **Ajuste de entrada** (devolución / corrección / conteo, con justificación y aprobación; folio `AJE-`), y "Ajustar" en Bodegas solo puede bajar existencias.
- **Etiquetas de precio** en su propia sección (diseño 5 × 5 cm, vista previa, código de barras, solo productos activos).

## 2026-10-02

- **Ya no se depende solo de PrestaShop para las ventas** (segunda parte): (1) "Productos más vendidos" (`api/ventas-productos.js`) suma `pos_tickets` con la vista privada `pos_ventas_producto_mes` (se lee con la llave de servicio; si falta o falla, la respuesta trae `posIncluido:false` y `posError`); (2) los tickets del POS ahora guardan `product_id` en cada línea, y a los 83 anteriores se les recuperó cruzando con sus movimientos `venta_pos` (coincidían en orden y cantidad; unidades e ingresos cuadran); (3) "Ventas Mensuales Históricas" dejó la tabla fija (`HIST`, congelada en septiembre) y se calcula en vivo con `/api/ventas` desde marzo; (4) se corrigió que un mismo producto/mes en PrestaShop y POS se pisaba en vez de sumarse. **Siguen dependiendo de PrestaShop:** "Estados de pedidos confirmados" y "Stock por sucursal" (tablas fijas en `HIST`), y la lista de Pedidos ya mezcla tickets y pedidos de la tienda.
- **Ventas nuevas no aparecían en el Informe de Ventas ni en Estadísticas:** las ventas del POS propio se guardan en `pos_tickets`, pero esos dos lugares leían solo pedidos de PrestaShop (`ps_pedidos`), que dejaron de llegar a fines de septiembre (Puebla: último pedido 26-sep, con 25 tickets propios después). Ahora ambos suman `pos_tickets` (sin duplicar los que tengan `ps_order_id`): el informe en el navegador y `api/ventas.js` en el servidor (fechas en hora de México). **Pendiente conocido:** los tickets del POS no llegan a PrestaShop; los 83 tickets desde el 21-sep tienen `ps_sync_status='error'` (`POST /api/orders -> 500`), así que PrestaShop no descuenta su stock ni registra esas ventas.

- **Movimientos de inventario con borrador y aprobación** (modal "Movimientos & Traspasos"): el histórico ahora es el botón **Historial** (muestra "N por aprobar") y lista solo entradas, salidas y traspasos; las ventas y pedidos manuales se ven en "Movimientos de inventario" (Kardex). Cada movimiento se guarda como **borrador** (no toca el inventario; se puede editar o descartar) y debe **aprobarse**: al aprobar se aplica a `pos_stock_moves` y queda "Aprobado por X · fecha". Solo el administrador, o quien tenga el permiso nuevo "Aprobar movimientos de inventario", puede aprobar; la existencia se vuelve a comprobar al aprobar. Cada movimiento (también borradores y los anteriores) se descarga en **PDF** con firmas Elaboró/Aprobó. Corregir/Revertir siguen disponibles en los aprobados; "Corregir" ahora genera un borrador nuevo. Base de datos: tabla `mov_documentos` y funciones `rpc_mov_*` (SQL en `docs/supabase-movimientos-aprobacion.sql`); el nombre de quien captura y aprueba lo pone el servidor desde la sesión. Los movimientos hechos antes de este cambio aparecen sin registro de aprobación.
- **Informe de Ventas (admin):** tarjetas nuevas Total, Efectivo, Tarjeta y Salidas arriba de las gráficas. Las ventas siguen todos los filtros; las salidas de caja solo fechas y tienda/punto de venta (no tienen método de pago ni empleado de venta). Tarjeta suma "Débito / Crédito" con y sin acentos; la nota del Total avisa cuánto es transferencia/otros para que cuadre.
- **Estadísticas:** tarjeta "Ventas por tienda" (api/ventas.js devuelve `byStore`; la tienda es la caja/empleado del pedido: 225 CDMX Rumania, 226 Querétaro, 230 Puebla, 227 Atizapán; sin empleado = tienda en línea). (`81fd126`)
- **POS:** botón "Sacar como cotización" (PDF con jsPDF desde cdnjs; no genera ticket ni mueve inventario/caja). (`281899d`)
- **Páginas CMS:** tarjetas de producto como las de la tienda (SKU, precio en vivo con `/api/productos?ids=`, "Ver producto"). (`01c451d`)
- **Paquetes de batucada** (Estándar 83553 y **Promo Batucada VIP** id 10790464092173, $1,700 = $2,000 con 15% de descuento, 30 productos más vendidos) en las 94 páginas que no son boda/XV/neón/informativas/VIP; el VIP vive en `catalogo_productos` y las APIs lo completan cuando PrestaShop no lo tiene. Bloque en `scripts/batucada-packages.cjs`. (`d2a1ddc`)

## 2026-09-26

- **Redirección por nombre en páginas CMS:** como hacía PrestaShop, `/content/<id>-<slug>` con un id que no existe redirige (301) a la primera página con ese slug; si el slug tampoco existe, 404. Los ids reales no se tocan (rutas exactas en `vercel.json`; la regla va al final). Función `api/cms-redirect.js`; pruebas en `tests/cms.test.cjs`. Auditoría previa: en la tienda vieja las 139 páginas redirigen por nombre, y 12 (slugs repetidos: 327, 328, 354, 367, 369, 370, 385, 395, 396, 397, 408, 409) mandan a otra página; en Vercel esas 12 abren su propia página.
- **Página 288:** el título decía "pata" y ahora dice "Articulos para batucada en CDMX" (h1, title, og, JSON-LD, enlaces relacionados y datos). La dirección se dejó `/content/288-articulos-pata-batucada-en-cdmx` porque `articulos-para-batucada-en-cdmx` ya es el slug de la página 308.
- **Pruebas:** se corrigió la prueba del sitemap (faltaba el encabezado `host` desde el cambio de dominio dinámico); 19 pruebas de CMS y 7 de la API pasan.
- **POS:** no se puede cobrar sin caja abierta (aviso al abrir el cobro y al confirmar; la caja es por sucursal). Botón propio rojo "Cerrar Caja". (`9d92a72`, `e5011d0`)
- **Portal de clientes:** se quitó el botón "Acceso POS / Admin" y los iconos de los botones. El botón de notificaciones del admin ya no sale vacío. (`327b98b`, `8564636`)
- **Skydropx:** se bloquean Estafeta, Ninetynineminutes/99minutos y Paquetexpress "Nacional Sin Recolección". El filtro compara nombres sin acentos ni guiones (`api/skydropx-cotizar.js`). (`c9ff317`, `fc6b4c1`)
- **Formulario de producto:** se puede subir una foto desde el equipo; va al bucket público `assets/productos/` de Supabase y llena el campo de imagen. Una sola foto por producto. (`0465983`)
- **Páginas CMS:**
  - Botón "Ver más opiniones" bajo las reseñas, con enlace de Google Maps por sede: CDMX/general `t9gun227wXwa26Ff6`, Querétaro `ZKjUHHA1SSNaemxv8`, Puebla `Bs3YzM5CA2e39Guw9`. (`0d5aaa6`)
  - XV años: la foto del hero se ve completa (era vertical y se recortaba) y hay una galería de 10 fotos al final, con visor ampliable; el bloque vive en `scripts/xv-gallery.cjs`. (`e31e755`, `9d78e86`)
  - Mayoreo: la imagen de la máscara se cambió por la foto de fiesta (`img/cms/mayoreo-fiesta.webp`), páginas 291, 354 y 403. (`0ef57a7`)
  - Organizadores (283, 285, 286, 287, 291): la sección de promociones muestra el paquete escrito "Promo Batucada Estandar" (id 83553, $599); bloque en `scripts/organizer-packages.cjs`. (`d0ffe6f`)

## 2026-09-23 / 09-24

- **Meta Pixel:** revisión completa. PageView también al navegar dentro de la tienda, cola de eventos antes de cargar la configuración, AddToCart sin duplicados, y eventos Search, Contact y CompleteRegistration. (`e199135`)
- **Meta Conversions API:** las compras con Mercado Pago se reportan también desde el servidor (`lib/meta-capi.js`, `api/mp-webhook.js`), con el folio como `event_id` para que Meta deduplique con el navegador. Token validado con un evento de prueba (respuesta 200). Falta ver una compra real en Events Manager. (`dfe7206`, `28c6ce8`)
- **Movimientos de inventario:** se importan a `ps_inventory_movements` (modos `movimientos`, `movimientos_recientes` y `movimientos_desde` del cron). PrestaShop devuelve la clave `stock_mvts`, no acepta filtrar por almacén (se filtra en el código) y ~96 % de los movimientos son de otras tiendas. (`def93cb` a `67469e7`)
- **Emergencia PrestaShop:** se preserva el catálogo y se re-hospedan las fotos antes de apagarlo. (`f3a64a1`, `d60b94a`, `3ebfe55`)

## 2026-09-22

- **SEO:** middleware que reescribe el `<head>` real de productos y categorías, dominio dinámico en sitemap/robots/canonical, 404 real para ids inexistentes y JSON-LD de producto. Problemas resueltos por el camino: cuelgues, bucle 508, caché cruzada, `Content-Length` y `Content-Encoding` heredados. (`eff9849` a `c16315f`)
- **Stock:** el sync retoma donde se quedó; tarjeta "Stock Bajo por Sucursal" en el Dashboard.

## Pendientes y problemas conocidos

1. **Seguridad:** la llave del webservice de PrestaShop llegó a publicarse en URLs de imágenes; aunque el código ya no la usa, conviene desactivarla en PrestaShop.
2. **Dirección de la página 288** conserva el error "pata" (`/content/288-articulos-pata-batucada-en-cdmx`). Corregirla exige elegir un slug que no choque con la 308 y redirigir el viejo.
3. **Paquetes de batucada:** solo existe el Estándar; no hay Jr ni VIP en el catálogo.
4. **Meta:** con transferencia o efectivo, Purchase se reporta al crear el pedido, antes de confirmar el pago. Solo Mercado Pago se reporta desde el servidor.
5. Fotos de la galería de XV años: miden 736 px de ancho; con originales más grandes se verían mejor en el visor.
6. Las páginas de boda y batucada siguen recortando la foto del hero (solo se corrigió XV años y mayoreo).
7. "Acceso Administrativo" sigue como enlace de texto en el pie de página de la tienda.

## 28 dic 2026 · SEO: páginas repetidas y productos en lugares 4 a 10
- 54 páginas CMS casi idénticas mandan (301) a una por tema y ciudad: `scripts/consolidar-paginas.cjs` (quitar el id y correr `node scripts/build-cms.cjs` para deshacer).
- Middleware: la descripción para Google lleva el precio de hoy (y quita los viejos) y la ficha liga a 10 productos parecidos.
- 161 títulos según las búsquedas reales y 30 fichas con preguntas frecuentes. Copia de lo anterior en `seo_respaldo_contenido` (motivo "Antes de mejorar productos en lugares 4 a 10 (2026-12-28)").

## 29 dic 2026 · Metas de ventas por tienda
- Sección nueva en Vender → Metas de ventas: cuánto vender para no perder, cuánto para que sea rentable, metas con bono y resultado de cada mes. Pide la clave de edición.
- **Para contestar "¿este mes fue rentable?"**: `select metas_ventas_resumen(4)` en Supabase. Rentable = la venta del mes llega a la Meta 1 de las dos quincenas; "gano_poco" = cubre gastos; "perdio" = no los cubre. El mes en curso lleva `en_curso: true`: no dar veredicto final.
- Los gastos salen de `gastos_generales` y las metas de `metas_ventas` (`docs/supabase-metas-ventas.sql`). Este repositorio es público: no escribir aquí sueldos, márgenes ni metas.
