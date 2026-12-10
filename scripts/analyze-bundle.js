#!/usr/bin/env node

/**
 * Analyze bundle sizes in bendito-lab-canva
 * Identifica archivos grandes y oportunidades de optimización.
 *
 * Los umbrales están calibrados con el estado real del repo (12/2026): el
 * mayor bundle es catalogo-comun.js (~51 KB). Los valores anteriores
 * (800 KB / 1 MB) no se alcanzaban nunca, así que el script decía siempre
 * "todo bien" y no servía de nada. Si el repo crece, subir UMBRALES_KB con
 * criterio, no para silenciar el aviso.
 */

const fs = require("fs");
const path = require("path");

const JS_DIR = path.join(__dirname, "../js");

// Umbrales en KB. Por encima de 100 KB un script clásico ya pesa en el LCP de
// cada página que lo carga; a partir de 30 KB conviene mirar qué sobra.
const UMBRALES_KB = {
  critical: 100,
  high: 60,
  medium: 30,
};

const CONSEJOS = {
  critical: "dividir por secciones o cargarlo bajo demanda",
  high: "revisar si hay código muerto y cargarlo solo donde se usa",
  medium: "comprobar que no se sirve en páginas que no lo necesitan",
};

function getFileSize(filePath) {
  try {
    const stats = fs.statSync(filePath);
    return stats.size;
  } catch (e) {
    return 0;
  }
}

function classifyPriority(sizeKb) {
  if (sizeKb >= UMBRALES_KB.critical) return "critical";
  if (sizeKb >= UMBRALES_KB.high) return "high";
  if (sizeKb >= UMBRALES_KB.medium) return "medium";
  return "low";
}

function analyze() {
  console.log("\n📊 BUNDLE SIZE ANALYSIS — bendito-lab-canva\n");

  if (!fs.existsSync(JS_DIR)) {
    console.log("❌ js/ directory not found");
    return;
  }

  const files = fs
    .readdirSync(JS_DIR)
    .filter((f) => f.endsWith(".js"))
    .map((name) => ({
      name,
      size: getFileSize(path.join(JS_DIR, name)),
    }))
    .map((f) => ({
      ...f,
      sizeKb: f.size / 1024,
      priority: classifyPriority(f.size / 1024),
    }))
    .sort((a, b) => b.size - a.size);

  // Mostrar tabla
  console.log("File                                 Size      Priority");
  console.log("-".repeat(70));

  files.forEach((f) => {
    const icon =
      f.priority === "critical"
        ? "🔴"
        : f.priority === "high"
          ? "🟠"
          : f.priority === "medium"
            ? "🟡"
            : "🟢";
    console.log(
      `${icon} ${f.name.padEnd(35)} ${(f.sizeKb.toFixed(1) + "KB").padEnd(10)} ${f.priority}`
    );
  });

  const totalSize = files.reduce((sum, f) => sum + f.size, 0);
  const totalSizeMb = totalSize / (1024 * 1024);

  console.log("-".repeat(70));
  console.log(`Total: ${totalSizeMb.toFixed(2)}MB`);
  console.log(
    `Umbrales: ≥${UMBRALES_KB.critical}KB crítico · ≥${UMBRALES_KB.high}KB alto · ≥${UMBRALES_KB.medium}KB medio\n`
  );

  // Recomendaciones: solo por lo que realmente cruza un umbral.
  const grandes = files.filter((f) => f.priority !== "low");

  if (grandes.length > 0) {
    console.log("⚠️  BUNDLES POR ENCIMA DEL UMBRAL:\n");
    grandes.forEach((f) => {
      console.log(`  • ${f.name} — ${f.sizeKb.toFixed(1)}KB (${f.priority})`);
      console.log(`    → ${CONSEJOS[f.priority]}\n`);
    });
  } else {
    console.log(
      `✅ Ningún bundle supera ${UMBRALES_KB.medium}KB (el mayor: ${files[0].name}, ${files[0].sizeKb.toFixed(1)}KB)\n`
    );
  }

  console.log("📈 Next steps:");
  console.log("  1. Run webpack/esbuild analyzer if available");
  console.log("  2. Identify unused dependencies with npm audit");
  console.log("  3. Test Core Web Vitals (LCP, FID, CLS)\n");
}

analyze();
