# El Rinconcito del Rock — operación de la tienda

**Abrir tienda:** https://el-rinconcito-del-rock.cl  
**Administración:** https://el-rinconcito-del-rock.cl/admin  
**Código y despliegues:** https://github.com/KaraAliOsman/ELRINCONCITODELROCK

La contraseña está en **ACCESO-PRIVADO.txt**, entregado por separado. Ese archivo es privado; entregarlo únicamente al dueño o personal autorizado; no subirlo al repositorio.

## Trabajar cada día

1. Entrar al panel y revisar **Pedidos**. El resumen de nuevas reservas se actualiza cada 30 segundos. Además, cada reserva nueva hecha en la web envía un correo al dueño (ver **Aviso por correo de pedidos nuevos**). Al cliente no se le envía correo: conserva su enlace privado.
2. Contactar al comprador con los datos del pedido. Confirmar edición/condición, pago y entrega. Para despacho, acordar courier, costo y plazo antes del pago.
3. Marcar **Pago recibido y verificado** solo cuando se haya recibido. Cambiar a **Confirmado**. Para envío, ingresar también el costo de despacho acordado.
4. Marcar **Listo para retiro** o **Enviado** según corresponda; anotar courier y seguimiento. Al entregar, marcar **Entregado**.
5. Registrar cada venta del local en **Caja**. Así el inventario físico y la web usan las mismas cantidades.

La bolsa no aparta stock. Al enviar la reserva, el servidor comprueba stock/precio y descuenta unidades. Repetir un mismo intento no crea un pedido duplicado. La duración inicial es de 24 horas y se puede cambiar en **Configuración**. Las reservas no pagadas vencidas liberan unidades cada 15 minutos y también al consultar pedidos o gestionar nuevas reservas. Cancelar libera stock una sola vez; un pedido pagado exige registrar que se realizó el reembolso.

## Aviso por correo de pedidos nuevos

Cuando un cliente termina una reserva en la web, la tienda envía un correo al dueño con todos los datos:

- **Asunto:** `Nuevo pedido RDR-XXXX - Nombre del comprador`.
- **Remitente:** `pedidos@el-rinconcito-del-rock.cl`. **Responder** al correo le escribe directamente al comprador (su correo va como Reply-To y también en el cuerpo).
- **Contenido** (en HTML y en texto plano): código del pedido, fecha y hora de Chile, estado _Reservado, sin pago_, vencimiento de la reserva, nombre, correo y teléfono del comprador, retiro o despacho con dirección, ciudad, región y notas, tabla de discos (artista, título, formato, cantidad, precio unitario y total por línea), subtotal, despacho, total y un botón al panel `/admin`. Si el despacho aún no tiene costo fijo, aparece como _a coordinar_.
- **No incluye** el enlace ni el token privado de seguimiento del cliente. Todo lo que escribe el cliente se muestra como texto (sin HTML) y el asunto siempre queda en una sola línea.

**Cuándo se envía:** solo para reservas nuevas de la web. No se envía para ventas de **Caja** ni cuando el navegador repite el mismo intento de reserva (no se duplica).

**Si el correo falla:** el pedido se guarda igual y el cliente no ve ningún error. El problema queda en los registros del Worker (Cloudflare → Workers → `el-rinconcito-del-rock` → **Logs**), con uno de estos eventos:

- `order_email_sent`: enviado.
- `order_email_skipped`: no se intentó porque falta `OWNER_EMAIL` (`missing_owner_email`), el binding de correo (`missing_email_binding`) o el destinatario no es válido (`invalid_owner_email`).
- `order_email_failed`: Cloudflare rechazó o no pudo enviar el correo; el detalle va en `error` y `code`.

Si un aviso no llega, revisar siempre **Pedidos** en el panel: es la fuente de verdad.

**Configuración:**

- El correo del dueño **no** está en el código ni en esta documentación (el repositorio es público). Se guarda como secreto `OWNER_EMAIL` del Worker. El flujo de publicación lo copia en cada publicación desde el secreto de GitHub del mismo nombre (repositorio → **Settings → Secrets and variables → Actions**). Para cambiar el destinatario, editar ese secreto de GitHub y volver a publicar.
- El envío usa Cloudflare Email Service con el binding `EMAIL` (`send_email` en `wrangler.jsonc`), limitado al remitente `pedidos@el-rinconcito-del-rock.cl`. El dominio debe estar incorporado y verificado en Email Service de la misma cuenta.
- En pruebas locales no existe `OWNER_EMAIL`: el envío se omite sin error y se registra `order_email_skipped`.

**Prueba recomendada después de cada cambio de configuración:** hacer una reserva de prueba en la web, comprobar que llega el correo, y luego en **Pedidos** abrirla y cambiar su estado a **Cancelado** para devolver el stock.

## Códigos de barras y caja

**Lo más simple:** conecta el lector USB/Bluetooth (modo teclado, sufijo Enter) y escanea en cualquier pantalla del panel, aunque el cursor no esté en un campo. Fuera de **Caja** se abre la ficha del disco con **Vender en caja**, **Editar precio / stock** y **Etiqueta**; dentro de **Caja** se suma directo a la venta. Sin lector, usa **Escanear disco** (arriba en el panel) o **Cámara** en Caja: la cámara del celular o notebook funciona como lector (pide permiso la primera vez; necesita buena luz). Si escaneas un EAN/UPC de fábrica que aún no está en el inventario, la ficha ofrece buscar el disco y **Vincular** el código en dos toques. Si el lector está configurado con otro idioma de teclado y escribe `'` en lugar de `-`, el sistema lo corrige solo.

Todos los títulos tienen un código interno estable **Code 128**. Cada ejemplar del mismo producto usa el mismo código; ediciones diferentes conservan códigos diferentes. Los discos nuevos reciben uno automáticamente.

**Preparar etiquetas:**

1. En **Inventario**, buscar los discos por artista, álbum o código y marcarlos en las casillas. La selección se conserva al cambiar de página.
2. Abrir **Etiquetas** y elegir cuántas imprimir de cada título, o **Una por unidad disponible**. Máximo 300 etiquetas por lote. Se puede incluir o quitar el precio.
3. Elegir A4 para etiquetas de 64 × 38 mm (tres columnas), o rollo de 60 × 40 mm.
4. Imprimir al **100 %**, sin ajuste a página, encabezados ni pies del navegador. El A4 usa márgenes de 7 mm y separación horizontal de 2 mm; comprobar que coincidan con la hoja del local. En impresora térmica seleccionar también el tamaño de papel de 60 × 40 mm en su controlador.
5. Probar una etiqueta con el lector antes de imprimir todo el lote. Pegar la etiqueta en una funda protectora, sin cubrir información del disco.

Si el ejemplar ya tiene un **EAN o UPC de fábrica**, se puede escanear en **Editar disco → EAN / UPC de fábrica** y guardar. Se conserva como texto para respetar los ceros iniciales y se verifica su dígito de control. UPC-A, EAN-13 y GTIN-14 equivalentes se reconocen aunque el lector agregue ceros al inicio; no pueden asignarse a discos distintos. El sistema no identifica automáticamente códigos que aún no fueron vinculados. Si dos ediciones comparten EAN/UPC, usar las etiquetas internas de cada edición: el panel rechaza códigos duplicados.

**Vender con el lector:**

1. Conectar un lector USB o Bluetooth que reconozca Code 128, en **modo teclado / HID**, con sufijo **Enter**. No hace falta instalar un plugin en la web.
2. Abrir **Caja** y dejar el cursor en **Lector de códigos**. Escanear cada disco. Repetir el código suma otra unidad, hasta el stock disponible. También se puede escribir el código y pulsar Enter, o buscar el artista/álbum y añadirlo manualmente.
3. Revisar discos, cantidades y total. Los códigos desconocidos o agotados aparecen como error y deben revisarse con **Entendido** antes de continuar.
4. Elegir el medio de pago y marcar **Pago recibido y verificado** únicamente después de cobrar. Si cambia la selección, se pide verificar nuevamente el pago del total actualizado.
5. Pulsar **Registrar venta**. La venta queda pagada y entregada en **Pedidos**; las unidades se descuentan del inventario compartido con la web. **Escanear solo prepara la venta: no descuenta stock.**
6. Pulsar **Nueva venta** para atender a la siguiente persona. El lector vuelve a quedar listo.

El borrador se conserva al recargar la misma pestaña; no es un apartado de stock. Si se corta la conexión al registrar, pulsar **Comprobar y registrar venta**: se consulta o reintenta el mismo registro sin duplicar el descuento. Mantener la pestaña abierta hasta resolver ese intento y revisar **Pedidos** si se cerró por accidente. Las ventas requieren conexión a internet; no existe caja offline.

**Anular una venta presencial:** en **Pedidos**, abrirla, elegir **Anular venta y devolver stock**, confirmar **Reembolso realizado al cliente** y guardar. Hacerlo solo tras recibir de vuelta todos los discos y reembolsar al cliente. Es una anulación completa; las devoluciones parciales requieren gestión manual. Las unidades vuelven al inventario una sola vez. Se conserva el registro.

En **Editar disco → Movimientos de inventario** se consultan los últimos movimientos: ventas presenciales, reservas web, liberaciones y ajustes. El CSV exportado incluye el código interno y el de fábrica; para modificarlos se usa el editor del panel, no la importación de precios y stock.

El flujo de lector se verificó simulando sus teclas en el navegador. Los códigos se decodificaron digitalmente a tamaños equivalentes a impresión de 203 y 300 dpi. No se conectaron la impresora ni el lector físicos del negocio; la prueba de una etiqueta en el local sigue siendo necesaria para ajustar el papel y el sufijo del equipo.

## Asistente Bloub (pregúntale en palabras simples)

En cualquier pantalla del panel, abajo a la derecha: **Pregúntale a Bloub**. Se le escribe como a una persona:

- «¿Qué discos se están agotando?», «¿Cuánto vendí esta semana?», «¿Qué tengo de Los Bunkers en vinilo?»
- «Sube a $15.990 el CD de Soda Stereo Signos», «Deja en 3 unidades el vinilo de Nirvana», «Agrega el vinilo X de Y a $29.990, 2 unidades»
- «Elimina el CD de …» (lo quita de la web; se guarda su historial)
- «Descárgame el inventario en Excel» (mismo formato de hojas que tu Excel), o adjunta tu Excel con el **clip** para actualizar todo.

**Nada cambia sin tu confirmación:** cada cambio aparece como una tarjeta con **Confirmar**. Puedes descartar lo que no quieras. Los cambios quedan en **Editar disco → Movimientos de inventario** como «Asistente».

Usa los modelos gratuitos de OpenRouter (sin costo). Tienen un límite diario de mensajes y a veces tardan 10–30 segundos; si se alcanza el límite, Bloub lo avisa y vuelve a funcionar al día siguiente. Se configura con el secreto del Worker `OPENROUTER_API_KEY` (`npx wrangler secret put OPENROUTER_API_KEY`). Avatar: [bloub](https://github.com/NorbertBodziony/bloub) (MIT).

## Productos y Excel

**Lo más simple: soltar el Excel.** En **Inventario**, arrastra tu archivo de stock (`.xlsx`, el mismo con las hojas VINILOS / CDS) a **Actualizar con tu Excel de stock**. Antes de cambiar nada verás cuántos precios y cantidades cambian, qué discos son nuevos y cuáles pasan a agotados, con el detalle de cada uno. Pulsa **Aplicar cambios** y listo.

- Los discos se reconocen por artista + álbum + formato: puedes reordenar, insertar o borrar filas.
- La cantidad del Excel es lo que hay en la tienda; lo apartado en pedidos web se descuenta solo.
- Un disco que ya no está en el Excel queda **agotado** (no se borra, se conserva su historial). Los discos creados desde el panel no se tocan.
- Las filas con precio o cantidad inválidos se listan y no se usan. La hoja de cuentas se ignora y no sale del computador.
- Subir el mismo Excel dos veces no cambia nada. Si un disco se vende mientras aplicas, se omite y se avisa: vuelve a subir el Excel.
- Usa `.xlsx`. Un `.xls` antiguo se guarda como `.xlsx` desde Excel (Archivo → Guardar como).

**Opción avanzada (CSV):** sigue disponible para quien prefiera exportar e importar la planilla del panel.

En **Inventario** se pueden crear o editar discos, precio, unidades, descripción, destacados, visibilidad e imagen. Un cambio concurrente de stock bloquea una edición antigua para impedir que sobrescriba una venta.

Para actualizar con Excel:

1. Exportar el inventario CSV desde el panel.
2. Abrirlo en Excel y modificar únicamente **price** y **stock**. Conservar **id** y **version**.
3. Guardar CSV, importarlo y revisar el resultado. Las filas que cambiaron durante la edición se omiten; exportar de nuevo para editarlas con el stock vigente.

El stock inicial proviene del Excel recibido: **3.378 productos**, **2.845 con stock**, **4.431 unidades**. La hoja privada de cuentas quedó excluida. No se corrigieron a mano nombres, precios ni cantidades del original.

Cinco productos no se publicaron porque el precio o cantidad no era válido: Celia Cruz / The Queen of Salsa, Nino Bravo / Mi Tierra, Billie Joe Armstrong / No Fun Mondays, Jhon Coltrane / Now Playing y LCD Soundsystem / New Body Rumba. Pueden agregarse desde el panel cuando el negocio confirme sus datos.

Las 467 carátulas son referencias del álbum. Los demás títulos muestran un marcador neutro sin foto del ejemplar. No se inventaron edición ni condición. Sustituirlas por fotos de los ejemplares cuando estén disponibles: el panel optimiza y guarda imágenes JPG, PNG o WebP.

## Contacto, horario y entregas

Se verificó **Freire 1119, Concepción**, en [Maps](https://maps.app.goo.gl/GPBfSjqsU2NeSdVV8). Horario: lunes a sábado **11:00–13:00 y 13:40–18:30**; domingo cerrado. La pausa figura en la [publicación oficial de Instagram](https://www.instagram.com/elrinconcitodelrock/p/DecBBdVkZd0/).

[Instagram oficial](https://www.instagram.com/elrinconcitodelrock/) anuncia entregas en Concepción/alrededores y envíos a todo Chile. No apareció un WhatsApp ni correo comercial vigente verificable; no se publicó un teléfono de terceros de 2020. Instagram está activo como contacto. Un WhatsApp o correo comercial se agrega en **Configuración**, sin tocar código. Courier, costo y plazo se coordinan antes del pago porque no se encontraron condiciones públicas confirmadas.

## Cobros en línea con Mercado Pago

La tienda cobra en línea con **Mercado Pago Checkout Pro**: tarjetas de crédito, débito y saldo Mercado Pago. El cliente paga en la página de Mercado Pago; el sitio nunca recibe ni guarda datos de tarjetas.

**Cómo funciona para el cliente:** elige retiro o despacho y **Pagar ahora con Mercado Pago** (o **Reservar y pagar después**). Los discos quedan apartados 60 minutos mientras paga. Al aprobarse el pago vuelve a la tienda, ve **¡Pago recibido!** y el pedido pasa a **Confirmado**. Si el pago no se aprueba, puede reintentar desde el enlace de su pedido. Si no paga, los discos se liberan solos.

**Cómo se confirma un pago:** solo cuando la API de Mercado Pago informa el pago **aprobado, en CLP, por el total exacto y para ese pedido**. El regreso del navegador nunca confirma nada. Mercado Pago avisa al instante (webhook) y, como respaldo, el sitio vuelve a consultar al regresar el cliente y cada 15 minutos.

**Qué hace la tienda:**

1. Llega un correo **"Pedido pagado RDR-…"** y el pedido aparece en **Pedidos** como **PAGADO · MERCADO PAGO**. No hace falta marcar el pago a mano.
2. Preparar los discos y seguir como siempre: **Listo para retiro** o **Enviado** → **Entregado**.
3. Despacho con costo "a coordinar": el cliente pagó solo los discos. Acordar y cobrar el despacho aparte, y anotarlo en el pedido.

**Reembolsos:** en tu cuenta de Mercado Pago → **Actividad** → la operación → **Devolver dinero**. El pedido se marca **Reembolsado** automáticamente; después cancélalo en el panel para devolver los discos al stock.

**Casos que el panel avisa en las notas del pedido:** un pago aprobado por un monto distinto (no se confirma el pedido) o un pago que llega después de vencer la reserva (los discos ya se liberaron: confirmar stock con el cliente o devolver el dinero). En ambos casos también llega un correo.

**Modo de pago:** en **Configuración → Cómo pagan los clientes de la web** se elige _Mercado Pago o reservar_, _Solo Mercado Pago_ o _Solo reservas_ (apaga el cobro en línea sin tocar código).

**Credenciales:** el Worker usa los secretos `MP_ACCESS_TOKEN` (Access Token de **producción** de la aplicación de Mercado Pago) y `MP_WEBHOOK_SECRET` (la _firma secreta_ de Webhooks). Se guardan con `npx wrangler secret put MP_ACCESS_TOKEN` y `npx wrangler secret put MP_WEBHOOK_SECRET`; nunca en el código. Si se regeneran en Mercado Pago, hay que actualizarlos aquí. En el panel de Mercado Pago → Webhooks, la URL de producción debe ser `https://el-rinconcito-del-rock.cl/api/payments/mercadopago/webhook` con el evento **Pagos**.

**Probar sin cobrar:** usar las credenciales de **prueba** en un entorno local (`.dev.vars`) y pagar en el checkout iniciando sesión con la **cuenta de prueba compradora** (Mercado Pago → Tus integraciones → Cuentas de prueba) y una tarjeta de prueba de Mercado Pago (titular `APRO` aprueba, `OTHE` rechaza). Mercado Pago no permite pagar a una cuenta de prueba sin iniciar sesión como comprador de prueba.

## Dominio

La dirección oficial es **https://el-rinconcito-del-rock.cl** (sin www). `www.el-rinconcito-del-rock.cl` sigue conectado al Worker (Custom Domains en `wrangler.jsonc`) solo para redirigir: toda página pedida con www responde con una redirección permanente a la misma ruta y parámetros sin www (301 para GET y HEAD, 308 para los demás métodos). Las rutas `/api/` no se redirigen, para que los avisos de pago de Mercado Pago y las pestañas abiertas antes del cambio sigan funcionando. La dirección oficial se configura en `SITE_ORIGIN` (`wrangler.jsonc`).

## SEO y Google

**Qué hace la tienda para Google:**

- **Una sola dirección:** canonical, `og:url`, `robots.txt` y `sitemap.xml` usan siempre `https://el-rinconcito-del-rock.cl`. Las rutas no cambiaron (`/tienda`, `/disco/nombre-del-disco`, etc.).
- **`/robots.txt`:** permite todo menos `/admin`, `/api/` y `/pedido/`, e indica el sitemap.
- **`/sitemap.xml`** (la ruta enviada a Search Console; no cambiarla): portada, tienda, nosotros, ayuda, privacidad, condiciones y cada disco activo con stock. Los discos llevan `lastmod` con su última modificación; portada y tienda, la del cambio más reciente del catálogo. No incluye URLs con parámetros.
- **Títulos y descripciones:** únicos por página, de unos 60 y 155 caracteres. Los fijos están en `src/seo.ts` (`PAGE_META`), compartidos por el servidor y la app. Las fichas de disco se arman solas con artista, álbum, formato, precio y disponibilidad. Para cambiar un texto fijo, editar `src/seo.ts`; las pruebas avisan si queda muy corto, muy largo o repetido.
- **Catálogo con filtros, orden, búsqueda o número de página** (`/tienda?...`): lleva `noindex,follow` y no lleva canonical. Elegido porque esas listas cambian con cada parámetro y no son contenido propio: Google no las indexa, pero sigue sus enlaces hasta las fichas. Un canonical hacia `/tienda` habría sido solo una sugerencia que Google puede ignorar cuando la lista es distinta. `/tienda` sin parámetros sí se indexa.
- **Enlaces sin JavaScript:** el HTML inicial de la portada incluye enlaces a los discos destacados y a las categorías; el de `/tienda` (y cada página del catálogo) enlaza los discos de esa página y la página siguiente/anterior; las fichas enlazan al catálogo y a las categorías. Se ubican debajo de la primera pantalla y desaparecen cuando carga la app, así que el diseño no cambia.
- **Datos estructurados:** en todas las páginas generales, `MusicStore` (dirección, horario lunes a sábado 11:00–13:00 y 13:40–18:30 —el domingo, al no tener horario, figura cerrado—, zona de servicio Chile, Instagram, logo) y `WebSite` con el nombre de la tienda. En cada ficha se mantiene `Product` con precio en CLP y disponibilidad. No se publican valoraciones, reseñas ni políticas que el negocio no haya definido. Si cambia el horario o la dirección, actualizar `storeSchema` en `worker/seo.ts` y esta guía.
- **Cloudflare Web Analytics:** Cloudflare inserta su script de estadísticas en las páginas; la política de seguridad (CSP) ahora lo permite (`static.cloudflareinsights.com` y `cloudflareinsights.com`). Antes quedaba bloqueado y generaba un error en la consola de cada página.
- **Imágenes:** textos alternativos con álbum y artista, `width`/`height` en todas las carátulas, carga diferida fuera de la primera pantalla y prioridad alta para la imagen principal (precargada desde el HTML en portada, tienda y fichas). `og:image` de 1200×630 (`/social-cover.png`) o la carátula del disco. Favicon en `/favicon.ico` (16, 32 y 48 px), `/favicon-96.png` y `/apple-touch-icon.png`.

**Comprobaciones automáticas:**

- `npm run test:ci` prueba el redirect de www, canonical, `noindex`, títulos, `robots.txt`, `sitemap.xml` y datos estructurados.
- Cada publicación desde `cuenta-nueva` termina con el paso **Comprobar SEO en producción**, que revisa en el sitio real `robots.txt`, `sitemap.xml`, el redirect de www y los canonical (falla en rojo si algo se rompe), y mide la velocidad móvil con Lighthouse (informativo, mediana de 3 mediciones de portada, tienda y una ficha). Los resultados se ven en **Actions → Verificar y publicar la tienda → comprobar**.
- El flujo **Auditar SEO y velocidad en producción** hace lo mismo bajo demanda (**Actions → Auditar SEO y velocidad en producción → Run workflow**) y en cada pull request, para medir el sitio antes de fusionar.
- Localmente: `node scripts/check-production-seo.mjs` (sitio real) y `node scripts/lighthouse-summary.mjs <url>`.

**Mantenimiento:** al crear una página pública nueva, agregar su ruta a `PUBLIC_PAGES` (`worker/seo.ts`), su título y descripción a `PAGE_META` (`src/seo.ts`) y su patrón al enrutador de `page()` en `worker/index.ts`. No cambiar la estructura de las URLs existentes ni la ruta del sitemap: Google ya las conoce.

## Respaldos y mantenimiento

El repositorio contiene código, catálogo inicial y migraciones. Su flujo de GitHub Actions verifica y publica los cambios subidos a la rama `cuenta-nueva` (cuenta actual de Cloudflare); los pull requests hacia `cuenta-nueva` solo se verifican. Al terminar, comprueba que la tienda responda en el dominio. No vuelve a reemplazar cantidades del inventario. Revisar la pestaña **Actions** después de un cambio.

La rama `main` quedó congelada como **versión 1** (cuenta antigua de Cloudflare). No se trabaja ni se publica desde ella; sus archivos siguen apuntando a la cuenta antigua, así que nunca publica en la cuenta actual.

Exportar productos y pedidos desde el panel de forma periódica. Para un respaldo completo de D1, el desarrollador puede ejecutar `wrangler d1 export rinconcito-db --remote --output respaldo.sql`. Guardar ese archivo en privado porque contiene datos de clientes y fotos. Cloudflare D1 también ofrece recuperación Time Travel. El ZIP entregado respalda el código; no se actualiza con futuras ventas.

Los secretos administrativos están guardados en Cloudflare, fuera del código público. Para cambiar la contraseña, usar `wrangler secret put ADMIN_PASSWORD`; para cerrar sesiones previas, renovar `SESSION_SECRET`. Las credenciales de despliegue se guardaron como secretos de GitHub Actions. Conviene rotar el token y las credenciales S3 que se compartieron en el chat y actualizar el secreto de GitHub con el nuevo token autorizado; no son necesarios para entrar al panel de la tienda.

Las skills de Cloudflare están instaladas y su MCP registrado. La autorización OAuth del MCP quedó pendiente; se completa con `codex mcp login cloudflare`. La tienda y su despliegue automático funcionan mediante el token API, sin depender de ese OAuth. R2 no estaba habilitado en la cuenta; las fotos se guardan en D1 y el sitio no requiere habilitarlo.

## Verificación realizada

41 pruebas de integración contra Worker y D1 locales (incluye el contenido, la seguridad y los fallos del aviso por correo): acceso privado, origen, precios manipulados, reservas duplicadas, compradores concurrentes de última unidad, rollback de `D1.batch`, cancelación, vencimiento, pago, despacho, CSV, imágenes, solicitudes y ventas presenciales, EAN/UPC, códigos duplicados y simultáneos, historial y anulación de caja. Además: compilación TypeScript/Vite, dry-run de Wrangler y revisión del rediseño con el logo real. Se recorrieron catálogo, filtros, favoritos, ficha, bolsa, validación del formulario, reserva y cancelación locales, teclado y panel de administración. Se revisaron anchos de 320, 390, 768 y 1265 px. Las pruebas móviles fueron emuladas; no se dispuso de un teléfono físico conectado. Se verificaron rutas, SEO, inventario y acceso administrativo en producción. Las pruebas de SEO (redirect de www, canonical, `noindex` del catálogo filtrado, títulos, robots, sitemap y datos estructurados) se suman a la suite local.

No se importaron pedidos ficticios a producción.
