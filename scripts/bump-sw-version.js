#!/usr/bin/env node

/**
 * Incrementa la versión del service worker.
 * Uso: node scripts/bump-sw-version.js
 *
 * sw.js deriva los nombres de caché de `const VERSION = 'vNN'`, así que basta
 * con subir esa constante: al activarse, el SW borra todas las cachés de
 * versiones anteriores.
 *
 * (Antes buscaba `bendito-lab-vNN` / `bendito-static-vNN`; esa nomenclatura
 * desapareció en la revisión v32 — de ahí que ahora solo se toque VERSION.)
 */

const fs = require('fs');
const path = require('path');

const swPath = path.join(__dirname, '../sw.js');

try {
  const content = fs.readFileSync(swPath, 'utf-8');

  const match = content.match(/const VERSION = 'v(\d+)'/);
  if (!match) {
    console.error('❌ No se encontró `const VERSION = \'vNN\'` en sw.js');
    process.exit(1);
  }

  const currentVersion = parseInt(match[1], 10);
  const newVersion = currentVersion + 1;

  const updated = content.replace(
    /const VERSION = 'v\d+'/,
    `const VERSION = 'v${newVersion}'`
  );

  fs.writeFileSync(swPath, updated);
  console.log(`✅ SW versionado: v${currentVersion} → v${newVersion}`);
} catch (err) {
  console.error('❌ Error:', err.message);
  process.exit(1);
}
