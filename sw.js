// Service Worker — Bendito Lab
//
// Estrategia (rev. v32):
//   · Navegación / HTML  → red primero, caché solo como red de seguridad offline.
//   · JS y CSS           → red primero. ANTES era cache-first, y eso servía
//                          código viejo después de cada despliegue sin forma de
//                          invalidarlo (un `bump` manual era lo único que lo
//                          arreglaba, y nadie se acordaba de hacerlo).
//   · Imágenes y fuentes → stale-while-revalidate (se sirve la copia y se
//                          refresca en segundo plano).
//   · /api/*             → nunca se cachea.
//   · Peticiones que no son GET y orígenes de terceros → pasan sin tocar.
//
// Al activarse se borran TODAS las cachés de versiones anteriores. Para
// invalidar a mano en el futuro: subir VERSION (scripts/bump-sw-version.js
// sustituye las constantes por ti).

const VERSION = 'v32';
const HTML_CACHE = 'bendito-html-' + VERSION;
const ASSET_CACHE = 'bendito-assets-' + VERSION;
const CACHES_ACTUALES = [HTML_CACHE, ASSET_CACHE];

// Lo mínimo para que la home se pueda ver sin conexión.
const PRECACHE = ['/portada.html', '/manifest.json', '/logo-bendito.png'];

const OFFLINE_HTML =
  '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Sin conexión · Bendito Lab</title>' +
  '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#FBF4E9;color:#17233F;' +
  'display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:24px}' +
  'h1{font-size:22px;margin:0 0 12px}p{font-size:15px;line-height:1.6;margin:0;opacity:.8}</style>' +
  '</head><body><div><h1>Sin conexión</h1>' +
  '<p>No hemos podido cargar la página. Revisa tu conexión y vuelve a intentarlo.</p></div></body></html>';

self.addEventListener('install', event => {
  // Activar en cuanto esté listo: con red-primero no hay riesgo de servir código
  // viejo, así que no hace falta esperar a que el usuario cierre las pestañas.
  self.skipWaiting();
  event.waitUntil(
    caches.open(HTML_CACHE)
      .then(cache => cache.addAll(PRECACHE))
      .catch(() => { /* si falla el precache, el SW sigue siendo válido */ })
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => CACHES_ACTUALES.indexOf(k) === -1).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// ── Estrategias ───────────────────────────────────────────
async function redPrimeroHtml(request, url) {
  const esHome = url.pathname === '/' || url.pathname === '/portada.html' || url.pathname === '/index.html';
  try {
    const respuesta = await fetch(request);
    if (esHome && respuesta && respuesta.ok) {
      const cache = await caches.open(HTML_CACHE);
      cache.put('/portada.html', respuesta.clone());
    }
    return respuesta;
  } catch (error) {
    const cache = await caches.open(HTML_CACHE);
    if (esHome) {
      const guardada = await cache.match('/portada.html');
      if (guardada) return guardada;
    }
    return new Response(OFFLINE_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }
}

async function redPrimero(request, nombreCache) {
  const cache = await caches.open(nombreCache);
  try {
    const respuesta = await fetch(request);
    if (respuesta && respuesta.ok) cache.put(request, respuesta.clone());
    return respuesta;
  } catch (error) {
    const guardada = await cache.match(request);
    if (guardada) return guardada;
    throw error;
  }
}

async function cacheYRefresca(request, nombreCache) {
  const cache = await caches.open(nombreCache);
  const guardada = await cache.match(request);
  const desdeRed = fetch(request)
    .then(respuesta => {
      if (respuesta && respuesta.ok) cache.put(request, respuesta.clone());
      return respuesta;
    })
    .catch(() => null);
  return guardada || (await desdeRed) || Response.error();
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;      // terceros: sin tocar
  if (url.pathname.indexOf('/api/') === 0) return;      // API: nunca cachear

  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    event.respondWith(redPrimeroHtml(request, url));
    return;
  }

  // El arreglo: el código se pide siempre a la red (la caché del navegador
  // sigue aplicando, así que en la práctica es una revalidación).
  if (/\.(js|css)$/.test(url.pathname)) {
    event.respondWith(redPrimero(request, ASSET_CACHE));
    return;
  }

  if (/\.(png|jpe?g|webp|gif|avif|svg|ico|woff2?|ttf)$/.test(url.pathname)) {
    event.respondWith(cacheYRefresca(request, ASSET_CACHE));
    return;
  }

  // Cualquier otra cosa: red, sin cachear.
});
