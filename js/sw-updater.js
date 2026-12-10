// js/sw-updater.js — Registra el service worker y avisa cuando hay versión nueva.
//
// Antes esto vivía en lib/sw-updater.js como módulo ES (`export function`), y
// ninguna página lo importaba: el único intento de registrar el SW nunca se
// ejecutaba. Aquí va como script clásico, sin dependencias.
//
// Ojo: solo se registra en contextos seguros (https o localhost). En producción
// siempre es https.
(function () {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;

  function mostrarAviso() {
    if (document.getElementById('sw-update-banner')) return;

    var banner = document.createElement('div');
    banner.id = 'sw-update-banner';
    banner.setAttribute('role', 'status');
    banner.style.cssText = 'position:fixed;bottom:20px;right:20px;background:#17233F;color:#FBF4E9;' +
      'padding:16px;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.25);font-size:14px;' +
      'max-width:320px;z-index:100002;font-family:system-ui,-apple-system,sans-serif;';

    var titulo = document.createElement('p');
    titulo.textContent = '✨ Bendito Lab actualizado';
    titulo.style.cssText = 'margin:0 0 8px;font-weight:700;';
    banner.appendChild(titulo);

    var texto = document.createElement('p');
    texto.textContent = 'Hay una versión nueva. Recarga para verla.';
    texto.style.cssText = 'margin:0 0 12px;font-size:13px;opacity:.85;';
    banner.appendChild(texto);

    var recargar = document.createElement('button');
    recargar.type = 'button';
    recargar.textContent = 'Recargar';
    recargar.style.cssText = 'background:#FF6B35;border:none;color:#fff;padding:8px 14px;border-radius:6px;' +
      'cursor:pointer;font-size:13px;font-weight:600;margin-right:8px;';
    recargar.addEventListener('click', function () { location.reload(); });
    banner.appendChild(recargar);

    var cerrar = document.createElement('button');
    cerrar.type = 'button';
    cerrar.textContent = 'Ahora no';
    cerrar.style.cssText = 'background:transparent;border:1px solid #5A6470;color:#FBF4E9;' +
      'padding:8px 14px;border-radius:6px;cursor:pointer;font-size:13px;';
    cerrar.addEventListener('click', function () { banner.remove(); });
    banner.appendChild(cerrar);

    document.body.appendChild(banner);
    setTimeout(function () { if (banner.parentNode) banner.remove(); }, 12000);
  }

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(function (registro) {
        registro.addEventListener('updatefound', function () {
          var nuevo = registro.installing;
          if (!nuevo) return;
          nuevo.addEventListener('statechange', function () {
            // Si ya había un SW controlando, esto es una actualización real.
            if (nuevo.state === 'installed' && navigator.serviceWorker.controller) mostrarAviso();
          });
        });
      })
      .catch(function (err) {
        // Sin SW la web funciona igual: no rompemos nada por esto.
        if (window.console && console.warn) console.warn('[SW] no se pudo registrar:', err && err.message);
      });
  });
})();
