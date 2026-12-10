# Auditoría del frontend — bendito-lab-canva

**Fecha:** 10/12/2026
**Alcance:** 27 páginas `*.html`, `js/` (19 archivos), `api/` (12 endpoints), `lib/` (13 módulos + 3 tests), `sw.js`, `vercel.json`.
**Motivo:** localizar fallos del mismo tipo que el de la ficha de producto — un script compartido que aborta al cargar y deja funcionalidad sin enganchar, en silencio.

> Este documento sustituye al anterior (25/08/2026), que estaba desactualizado: decía que no había CSP cuando vercel.json ya la define, y no recogía nada del bug del modal.

---

## 1. Resumen

| # | Hallazgo | Severidad | Estado |
|---|----------|-----------|--------|
| 1 | `/producto/:id` no cargaba `js/nav.js` → `catalogo-comun.js` abortaba (✕ de presupuesto, guía de tallas, submit) | **Crítico** | ✅ Corregido y verificado en navegador real |
| 2 | El service worker servía JS viejo después de cada despliegue (cache-first sin invalidación) | **Medio** | ✅ Corregido (v32) |
| 3 | `index.html`: 5 imágenes del carrusel apuntaban a `.jpg` inexistentes (son `.webp`) | Bajo | ✅ Corregido |
| 4 | `unete.html`: `<script>` inline redundante que la CSP bloquea | Bajo | ✅ Corregido |
| 5 | `area-clientes.html` y `link-bio.html` usaban `toggleNav` sin cargar `nav.js` | Bajo (latente) | ✅ Corregido con guard en 9 bundles |
| 6 | Código muerto y duplicación: `js/bl-api.js` (23 páginas) y el bloque del menú copiado en 10 archivos | Info | ✅ `bl-api.js` eliminado; menú unificado en `js/nav.js` |

**Conclusión:** el bug de la ficha de producto era el único de su clase que llegaba al usuario. No hay más páginas que aborten al cargar.

La verificación en producción (3.2) destapó además **tres handlers inline bloqueados por la CSP**, ya corregidos: menú "¿Qué necesitas?" del catálogo, fallback "Sin imagen" y botón de cambiar cookies (§2.7).

---

## 2. Hallazgos

### 2.1 /producto/:id — script compartido abortado (crítico, corregido)

- **Qué pasaba:** `api/producto.js` cargaba `catalogo-comun.js` sin `js/nav.js`. La primera línea de enganches de ese archivo hace `addEventListener('click', toggleNav)` sobre el botón hamburguesa; con `toggleNav` sin definir → `ReferenceError` y el resto del archivo no se ejecuta.
- **Efecto:** el modal de presupuesto abría (sus funciones están izadas), pero el ✕, el clic en el fondo, la guía de tallas (cuyo modal inyecta ese mismo archivo) y el `submit` quedaban sin listener. El usuario se quedaba encerrado.
- **Arreglo:** `api/producto.js` carga `js/nav.js`; `js/catalogo-comun.js` protege el enganche con `typeof toggleNav === 'function'`.
- **Verificado en Chrome real:** 0 errores al cargar; 📏 guía de tallas → modal visible con tabla; *Pedir presupuesto* → abierto; ✕ → cerrado.

### 2.2 Service worker — servía código viejo (medio, corregido)

**Antes** (`sw.js`):

- Cache-first para **todo** `.js|.css|imágenes`, con `STATIC_CACHE = 'bendito-static-v31'` fijo.
- `activate` solo borraba cachés con **otro nombre**, así que la propia `v31` no caducaba nunca: el JS quedaba cacheado indefinidamente.
- La única forma de invalidar era `scripts/bump-sw-version.js` a mano.
- El registro vivía en `lib/sw-updater.js`, un **módulo ES** (`export async function`) que ninguna página importaba → el SW **nunca se registró** por esta vía. Pero quien lo tuviera registrado de antes seguía recibiendo JS viejo.

**Ahora** (`sw.js`, versión `v32`):

| Recurso | Estrategia |
|---------|------------|
| Navegación / HTML | red primero; caché solo como fallback offline |
| **JS y CSS** | **red primero** (el arreglo: nunca se sirve código viejo) |
| Imágenes, fuentes, iconos | stale-while-revalidate (sirve copia y refresca en segundo plano) |
| `/api/*` | nunca se cachea |
| Otros orígenes y métodos ≠ GET | pasan sin tocar |

- `activate` borra **todas** las cachés que no sean de la versión actual y hace `clients.claim()`.
- Se elimina la recarga forzada de todas las pestañas que hacía el `activate` anterior (podía interrumpir un formulario a medias).
- Offline: precache mínimo (`/portada.html`, `/manifest.json`, `/logo-bendito.png`) y una página "Sin conexión" propia en vez de devolver la home bajo otra URL.
- Invalidar en el futuro: `node scripts/bump-sw-version.js` (actualizado al nuevo formato `const VERSION = 'vNN'`).
- **Registro:** `js/sw-updater.js` (script clásico, sin `export`) cargado desde `portada.html`; muestra un aviso "hay versión nueva / recargar" sin forzar nada. `lib/sw-updater.js` queda eliminado.

**Verificado en Chrome real** (servidor local, perfil limpio):

- Al arrancar había dos cachés antiguas → tras activarse, `caches.keys()` = solo `bendito-html-v32`.
- `navigator.serviceWorker.controller` → controlado.
- Dos `fetch('/js/nav.js')` → **2 peticiones al servidor** (con cache-first habría sido 0): network-first confirmado.
- `/api/catalogo` → 1 petición y sin caché.
- Precarga correcta de `manifest.json`, `logo-bendito.png` y `portada.html`.

### 2.3 index.html — 5 imágenes 404 (bajo, corregido)

- Referenciaba `images/carrusel-1.jpg … carrusel-5.jpg`; en disco solo existen `.webp`. Chrome real reportaba `IMG 404` ×5.
- Pasadas a `.webp`. Tras el cambio, `index.html` carga sin errores ni 404.
- **Nota:** `index.html` no se sirve hoy (`/index.html` → 301 a `/` → `portada.html`); el arreglo es para que no explote si se revive.

### 2.4 unete.html — script inline redundante (bajo, corregido)

- La página **ya redirigía** con `<meta http-equiv="refresh">`; el `<script>location.replace(...)</script>` adicional solo generaba una violación de CSP en consola (la CSP no permite inline). Eliminado; el redirect sigue funcionando.

### 2.5 area-clientes.html y link-bio.html — `toggleNav` sin `nav.js` (bajo, corregido)

- Ambas cargan un bundle con `if (navHamburger) navHamburger.addEventListener('click', toggleNav);` sin cargar `nav.js`.
- No rompía porque ninguna tiene `.nav-hamburger` ni `.site-nav`, así que `navHamburger` es `null` y `toggleNav` no se evalúa. Era una mina: el día que se añada el botón hamburguesa se rompe el resto del archivo.
- Arreglo: guard `typeof toggleNav === 'function'` en los **9 bundles** que faltaban. Las **10 copias** del bloque son ahora idénticas.

### 2.6 Código muerto (info, corregido)

- `js/bl-api.js` lo cargaban **23 páginas** con `defer` y nadie usaba su global `BL_API` (0 referencias en el repo y en el editor visual). Eliminado: 24 etiquetas `<script>` menos y el archivo borrado.
  - ⚠️ `apps/leads-bendito-main` tiene **su propio** `js/bl-api.js` con la misma variable global pero otra API; no se ha tocado.
- **Menú unificado**: el bloque (enganche de la hamburguesa + cierre al pulsar un enlace) estaba copiado en 10 bundles, y por esa duplicación uno se quedó sin guard y tumbó la ficha de producto. Ahora vive solo en `js/nav.js`, que se autoinicia en `DOMContentLoaded` si algún día se carga desde el `<head>`. `index.html` mantiene su implementación aparte (`#nav-ham`, en `js/index-1.js` / `js/index-3.js`) porque usa otro marcado.

### 2.7 Handlers inline bloqueados por la CSP (corregido, 10/12/2026)

Salieron al verificar el catálogo con datos reales en producción (ver 3.2). Los tres venían de la misma causa: la CSP (`script-src 'self'`) bloquea cualquier handler inline, y estos seguían en el código.

1. **Menú "¿Qué necesitas?" del catálogo (medio).** No se pintaba nunca: el `fetch` a `app.benditolab.com/api/public/necesidades` lo bloqueaba `connect-src`. Además ese GET **no manda CORS**, así que la llamada directa del navegador tampoco habría funcionado con la CSP abierta, y el código leía `d.necesidades` cuando Bendito OS responde `{ success, data: { necesidades } }`. Arreglo: rewrite same-origin en `vercel.json` (`/api/os-necesidades[/…]` → OS) y `js/catalogo-2.js` pide al proxy y desenvuelve `data`. La CSP no se relaja.
2. **Fallback "Sin imagen" (bajo).** `js/catalogo-comun.js` usaba `onerror="…Sin imagen…"` en las tarjetas y en la ficha; la CSP lo bloquea y la imagen se queda rota. Arreglo: `vigilarImagenRota()` engancha el evento por JS.
3. **Botón "Cambiar mi elección de cookies" (bajo-media).** `onclick` inline en los **10 bundles**; al pulsarlo no pasaba nada. Arreglo: `data-cookie-reset` + listener al abrir el modal (`abrirModal`).

Efecto colateral que desaparece: ~48-100 violaciones de CSP por carga de catálogo/ficha que tapaban errores reales en consola.

Verificado en local con Chrome real y **la CSP de `vercel.json` aplicada a todas las respuestas**: barra con las 8 necesidades, filtro y "Ver todo el catálogo" funcionando; 48 tarjetas sin `onerror`, el evento `error` sustituye la imagen por "Sin imagen"; el botón de cookies borra el consentimiento y devuelve el aviso; **0 violaciones de CSP**; deep-link del detalle intacto. Desplegado en el PR #140.

**Verificado en producción** (10/12/2026, tras el deploy de #140): `/api/os-necesidades` y `…/recomendaciones?necesidad=…` responden **200 JSON** (las 8 necesidades; recomendaciones vacías en OS); la barra aparece, el filtro funciona y "Ver todo el catálogo" vuelve a las 48 tarjetas; el `error` de una imagen la sustituye por "Sin imagen"; el botón de cookies borra el consentimiento y devuelve el aviso; **0 violaciones de CSP y 0 errores de JS** en el catálogo de escritorio (en móvil, ver [#15](#5-mantenimiento--deuda-conocida)). El service worker queda en `v33`.

---

## 3. Verificación

1. **Diff estricto byte a byte** contra la copia de seguridad previa: se reconstruyó cada archivo aplicando solo los cambios esperados → 47/47 idénticos, 0 diferencias inesperadas.
2. **Auditoría estática** (dependencias, ids, assets, inline): errores al cargar **ninguno**, handlers rotos **ninguno**, globales sin cargar **ninguno**, assets 404 **ninguno**, scripts inline **ninguno**. Solo queda `#modal-detalle` en la plantilla de `/producto`, que está guardado a propósito.
3. **26 páginas en Chrome real** (headless, colector de errores con captura + `unhandledrejection` + 404 de recursos): todas `OK`, 0 errores. `unete.html` redirige por `meta refresh` (esperado).
4. **`/producto` en Chrome real**, con clics: guía de tallas abre con tabla de 3 filas; presupuesto abre y el ✕ cierra.
5. **Service worker**: purge de cachés viejas + network-first, medido por peticiones que llegan al servidor (ver 2.2).
6. **Sintaxis**: `node --check` en todos los `.js` y en `api/producto.js` / `sw.js`.

### 3.1 Verificado en producción (tras desplegar, 10/12/2026)

Chrome headless + CDP contra `www.benditolab.com`, en dos fichas reales (una con guía de tallas):

- **Guía de tallas**: el botón abre el modal (`display:flex`) con la tabla, y el ✕ lo cierra.
- **Pedir presupuesto**: abre (`block`), el ✕ lo cierra (`none`) y se restaura el scroll.
- **Service worker**: 1 registro activo y caché `bendito-html-v32` (las `v31` ya no están).
- **0 errores de JS** en la ficha.

Los cambios se desplegaron vía PR #136.

### 3.2 Superficies que faltaban (10/12/2026, producción)

| # | Verificación | Resultado |
|---|--------------|-----------|
| 5 | Presupuesto de punta a punta | ✅ Dos envíos reales: el 10/12 a las 21:26 (`SOL-24D7EB`, email `contacto@benditolab.com`) y el definitivo tras el deploy de la v33 (`SOL-8A6571`, 2,5 s, `200 {ok:true}`) a un buzón temporal. En ambos: pantalla "Todo listo" con la referencia y la insignia "Enviado", formulario oculto, sin recargar. El **email de confirmación llegó** a ese buzón con la referencia en el asunto. Quedan **dos solicitudes de prueba** en Bendito OS (`PRUEBA…`), borrables desde el panel. |
| 6 | Grid del catálogo con datos reales | ✅ `/api/catalogo` → 48 artículos → 48 tarjetas, 48 enlaces únicos a `/producto/…`, 48/48 imágenes cargadas y 0 `onerror` inline. Clic → ficha con el artículo correcto; deep-link `?articulo=<id>` → modal con título e imagen, ✕ lo cierra y limpia el parámetro. La barra "¿Qué necesitas?" pinta las **8** necesidades (proxy `/api/os-necesidades` → 200); "Ver todo el catálogo" vuelve a las 48. El fallback "Sin imagen" se dispara por JS en tarjetas y ficha, y el reset de cookies borra el consentimiento y devuelve el aviso. |
| 7 | Móvil real (< 900 px) | ✅ 390×844 y 899×844 (UA de iPhone, touch): hamburguesa visible, menú a pantalla completa con 7 enlaces y apertura/cierre correctos; los modales de detalle y presupuesto caben sin desborde horizontal (el botón ENVIAR queda dentro del ancho) y el ✕ los cierra. Sin desborde horizontal de página en ninguno de los dos anchos. |
| 8 | Aviso de "versión nueva" del SW | ✅ Verificado en producción: un perfil con la **v32** controlando la portada recibió el deploy de la **v33**; al recargar apareció el banner ("✨ Bendito Lab actualizado · Recargar / Ahora no") y "Recargar" dejó solo las cachés `bendito-html-v33` y `bendito-assets-v33`, sin volver a mostrarlo. Con el mismo `sw.js` no aparece (comprobado antes del deploy: banner `false`). |

Nota del punto 5: la fila "Estimación" no salió porque la solicitud no llevaba técnica en el formulario (se oculta antes que enseñar un precio incompleto). El aviso interno a `contacto@benditolab.com` y el mensaje de Telegram no se pueden comprobar desde aquí (el 200 no los garantiza: sus fallos solo quedan en logs); la confirmación al visitante sí se comprobó.

---

## 4. Pendientes (decisiones, no bugs)

1. **Contenido muerto:** `index.html` + `js/index-1/2/3.js` (~24 KB + ~18 KB) y `unete.html`. Se dejan a propósito: `index.html` está pendiente de revisión por si se quiere recuperar como portada.
2. **Tests**: `lib/precios-lote.test.js` necesita `npm install` (`@supabase/supabase-js`). Los otros dos pasan (10 + 4). Detalle en [#9](#5-mantenimiento--deuda-conocida).
3. **Duplicación restante**: `index.html` es el único que mantiene su propio `toggleNav`; si se reviviera, conviene migrarlo a `js/nav.js`.

---

## 5. Mantenimiento / deuda conocida

Los identificadores (`#9` … `#14`) son **estables**: se citan en conversaciones, issues y PRs, así que no se renumeran al añadir o cerrar filas. Lo que no esté en esta tabla no es deuda: es trabajo con dueño.

| # | Tema | Nota |
|---|------|------|
| 9 | `lib/precios-lote.test.js` | No se puede ejecutar sin `npm install` (`@supabase/supabase-js`): el repo no versiona `node_modules` y el test importa `api/catalogo`. Los otros dos tests pasan (10 + 4). Verificado el 10/12/2026. |
| 10 | `sw.js` → `VERSION` | Con la estrategia red-primero (v32) ya no hace falta invalidar caché a mano. Si algún día hay que forzarlo: `node scripts/bump-sw-version.js` (adaptado al formato `const VERSION = 'vNN'`). |
| 11 | `scripts/analyze-bundle.js` | Umbrales recalibrados el 10/12/2026: hablaban de bundles de 800 KB / 1 MB cuando el mayor real es `catalogo-comun.js` (~51 KB), así que nunca se disparaban. |
| 12 | `AUDIT_REPORT.md` | Este documento. Mantenerlo al día cuando se toque el frontend. Es la única copia que vale: las de `apps/` y `repos/` pueden estar desfasadas. |
| 13 | Copia local `apps/bendito-lab-canva-main/…` | Ya no es la fuente de verdad y puede divergir del remoto (de hecho `api/producto.js` local tiene un comentario distinto al de #135). Para el próximo cambio, trabajar en `_deploy/repo` (clon sincronizado con `main`) o volver a clonar. |
| 14 | `backup-canva-antes-limpieza-20261210-1942.zip` (2,35 MB) | Redundante: sus 170 entradas son el árbol del repo y ya está todo en git. Se conserva por decisión del 10/12/2026; borrar cuando se quiera. |
| 15 | `img-src` de la CSP | Una carga del catálogo a 390 px (10/12/2026) registró 5 violaciones de `img-src` por los *beacons* de imagen de Google Tag Manager (`googletagmanager.com/a?id=…`); en una segunda pasada no se reprodujeron. Si se quiere silenciar: añadir `https://www.googletagmanager.com` a `img-src` en `vercel.json` (GA4 usa `connect-src`, no se ve afectado). |
| 16 | Necesidades sin recomendaciones | Las 8 necesidades devuelven `articulos: []` en Bendito OS, así que el menú "¿Qué necesitas?" siempre acaba en el mensaje de vacío. Es contenido: curar `catalogo_necesidad_articulos` en OS o no pintar el menú cuando no haya resultados (decisión de producto). |

---

## 6. Método

1. **Estático:** grafo de dependencias (qué archivo declara cada global que usan las páginas), `id` usados por el JS vs. presentes en el markup, ids duplicados, handlers inline, `<script>` inline y existencia de assets locales.
2. **Simulación con DOM estricto** (`getElementById` devuelve `null` si el id no existe, como el navegador): los scripts de cada página en un contexto `vm` compartido, cada archivo como un `<script>` independiente (si uno lanza, el siguiente se ejecuta igual).
3. **Navegador real:** Chrome headless sobre un servidor local, con colector de `error` en fase de captura (incluye 404 de imágenes/scripts) y página de prueba del service worker que inspecciona `caches` y cuenta peticiones.
4. **Tests** del backend: `node --test lib/*.test.js`.

## 7. Límites

- El grid del catálogo **sí** se ejercitó con los 48 artículos reales en producción (3.2), deep-link incluido.
- La web **sí** está verificada en producción (3.1 y 3.2).
- Ya verificado: la entrega del email de confirmación al visitante (buzón temporal) y el aviso de versión nueva tras un deploy real (3.2). Sigue sin verificarse desde aquí el aviso interno a `contacto@benditolab.com` y el mensaje de Telegram del punto 5.
- Las **recomendaciones** por necesidad están vacías en Bendito OS (`articulos: []` en las 8 necesidades), así que al filtrar sale el mensaje "Todavía no tenemos artículos destacados…". Es contenido, no código: hasta que se curen en OS, el menú sirve para navegar pero no filtra.
