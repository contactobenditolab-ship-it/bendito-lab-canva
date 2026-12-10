// js/nav.js — Menú móvil compartido.
//
// Este es el ÚNICO sitio donde se engancha el menú: abre/cierra con el botón
// hamburguesa y se cierra al pulsar un enlace. Antes el mismo bloque estaba
// copiado en 10 bundles de página, y precisamente por eso uno de ellos se quedó
// sin el guard y tumbó la ficha de producto (ver AUDIT_REPORT.md).
//
// index.html es la excepción: usa otro marcado (#nav-ham) y su propia
// implementación en index-1.js / index-3.js.

function toggleNav() {
  document.body.classList.toggle('nav-open');
}

function initNav() {
  // Al pulsar un enlace del menú, cerrarlo (si no, en móvil se queda abierto
  // encima de la página a la que acabas de navegar... o peor, la tapa).
  document.querySelectorAll('.site-nav a').forEach(function (enlace) {
    enlace.addEventListener('click', function () {
      document.body.classList.remove('nav-open');
    });
  });

  var hamburguesa = document.querySelector('.nav-hamburger');
  if (hamburguesa) hamburguesa.addEventListener('click', toggleNav);
}

// Normalmente este script se carga al final del <body> (el DOM ya está), pero
// si algún día se mueve al <head>, se espera a DOMContentLoaded.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initNav);
} else {
  initNav();
}
