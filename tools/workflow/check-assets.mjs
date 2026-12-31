import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const BUDGETS = {
  modelsJsonGzipBytes: 50 * 1024,
  iconRawBytes: 5 * 1024,
  landingTotalGzipBytes: 60 * 1024,
};

function gzipSize(filePath) {
  return zlib.gzipSync(fs.readFileSync(filePath)).length;
}

export function checkSiteAssets(rootDir) {
  const errors = [];
  const report = {};

  // 1. models.json gzip budget (<= 50 KB)
  const modelsPath = path.join(rootDir, 'models.json');
  if (!fs.existsSync(modelsPath)) {
    errors.push('Missing models.json. Run "npm run recipe:sync".');
  } else {
    const gz = gzipSize(modelsPath);
    report.modelsJsonGzipBytes = gz;
    if (gz > BUDGETS.modelsJsonGzipBytes) {
      errors.push(`models.json gzip (${gz} B) exceeds 50 KB budget`);
    }
    const index = JSON.parse(fs.readFileSync(modelsPath, 'utf8'));
    for (const r of index.recipes ?? []) {
      if (r.recipe_api && !fs.existsSync(path.join(rootDir, r.recipe_api))) {
        errors.push(`Missing recipe API shard referenced in models.json: ${r.recipe_api}`);
      }
      if (r.verification_api && !fs.existsSync(path.join(rootDir, r.verification_api))) {
        errors.push(`Missing verification API shard referenced in models.json: ${r.verification_api}`);
      }
    }
  }

  // 2. Icons referenced in index.html must each be <= 5 KB (eliminates 90 KB PNG logo)
  const indexHtmlPath = path.join(rootDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    const iconRefs = [...html.matchAll(/(?:src|href)=["'](icons\/[^"'?]+)/g)].map((m) => m[1]);
    for (const rel of new Set(iconRefs)) {
      const full = path.join(rootDir, rel);
      if (!fs.existsSync(full)) {
        errors.push(`Missing icon referenced in index.html: ${rel}`);
        continue;
      }
      const size = fs.statSync(full).size;
      if (size > BUDGETS.iconRawBytes) {
        errors.push(`Icon "${rel}" is ${size} B, exceeding 5 KB budget (${BUDGETS.iconRawBytes} B)`);
      }
    }

    // 3. Landing critical payload estimate (HTML + CSS + entry JS + motor.svg, gzipped <= 60 KB)
    const landingFiles = [
      'index.html',
      'style.css',
      'glass.css',
      'glass.js',
      'app.js',
      'verification.js',
      'catalog.js',
      'ui-icons.js',
      'icons/motor.svg',
    ].filter((f) => fs.existsSync(path.join(rootDir, f)));
    const landingGzip = landingFiles.reduce((sum, f) => sum + gzipSize(path.join(rootDir, f)), 0);
    report.landingTotalGzipBytes = landingGzip;
    if (landingGzip > BUDGETS.landingTotalGzipBytes) {
      errors.push(
        `Landing critical payload (${(landingGzip / 1024).toFixed(1)} KB gzip) exceeds 60 KB budget`
      );
    }
  }

  return { ok: errors.length === 0, errors, report };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = checkSiteAssets(process.cwd());
  if (!res.ok) {
    console.error(`Asset budget check FAILED (${res.errors.length} error(s)):`);
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(
    `Asset budget PASSED: landing=${(res.report.landingTotalGzipBytes / 1024).toFixed(1)} KB gzip (<=60 KB), models.json=${res.report.modelsJsonGzipBytes} B gzip (<=50 KB)`
  );
}
