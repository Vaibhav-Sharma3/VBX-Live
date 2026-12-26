import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
fs.mkdirSync(BUILD_DIR, { recursive: true });

// Collect all web assets (flattened by filename to match server.mjs routes)
const assets = {};
function walkWeb(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkWeb(full);
    else assets[entry.name] = fs.readFileSync(full).toString('base64');
  }
}
walkWeb(path.join(ROOT, 'web'));

const licDir = path.join(ROOT, 'licenses');
const licFiles = fs.readdirSync(licDir).sort((a, b) => {
  if (a === 'CHANGES.txt') return -1;
  if (b === 'CHANGES.txt') return 1;
  if (a === 'NOTICE') return -1;
  if (b === 'NOTICE') return 1;
  return a.localeCompare(b);
});
assets['licences.txt'] = Buffer.from(
  licFiles.map((f) => `${f}\n\n${fs.readFileSync(path.join(licDir, f), 'utf8')}`).join('\n\n——————————\n\n'),
  'utf8'
).toString('base64');

const MODULES = [
  'src/config/constants.mjs',
  'src/core/http.mjs',
  'src/core/dpapi.mjs',
  'src/core/store.mjs',
  'src/services/artwork.mjs',
  'src/services/expiry.mjs',
  'src/services/manifest.mjs',
  'src/services/auth.mjs',
  'src/services/plans.mjs',
  'src/services/offers.mjs',
  'src/services/ott.mjs',
  'src/services/channels.mjs',
  'src/services/epg.mjs',
  'src/services/stream.mjs',
  'src/services/downloads.mjs',
  'src/services/search.mjs',
  'src/services/indexer.mjs',
  'src/server.mjs',
  'src/desktop.mjs'
];

const nodeImports = new Map();
const defaultImports = new Map();
const bundledChunks = [];

for (const rel of MODULES) {
  let src = fs.readFileSync(path.join(ROOT, rel), 'utf8');

  // Collect node:* imports (single-line)
  src = src.replace(/^import\s+\{([^}]+)\}\s+from\s+['"](node:[^'"]+)['"];?\s*$/gm, (_, names, spec) => {
    const set = nodeImports.get(spec) || new Set();
    for (const n of names.split(',')) {
      const clean = n.trim();
      if (clean) set.add(clean);
    }
    nodeImports.set(spec, set);
    return '';
  });
  src = src.replace(/^import\s+(\w+)\s+from\s+['"](node:[^'"]+)['"];?\s*$/gm, (_, name, spec) => {
    defaultImports.set(spec, name);
    return '';
  });

  // Strip local relative imports (single or multi-line)
  src = src.replace(/^import\s+[\s\S]*?from\s+['"]\..*?['"];?\s*$/gm, '');

  // Collect exported symbols
  const exports = [...src.matchAll(/^export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/gm)].map((m) => m[1]);
  src = src.replace(/^export\s+/gm, '');

  if (rel === 'src/desktop.mjs') {
    bundledChunks.push(`// --- ${rel} ---\n${src}`);
  } else {
    bundledChunks.push(
      `// --- ${rel} ---\nconst { ${exports.join(', ')} } = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();`
    );
  }
}

const importHeader = [];
for (const [mod, defName] of defaultImports) {
  importHeader.push(`import ${defName} from '${mod}';`);
}
for (const [mod, set] of nodeImports) {
  importHeader.push(`import { ${[...set].join(', ')} } from '${mod}';`);
}

const finalCode =
  importHeader.join('\n') +
  '\n\nconst __VBX_BUNDLED__ = true;\n' +
  `const __VBX_ASSETS__ = Object.fromEntries(Object.entries(${JSON.stringify(assets)}).map(([k, v]) => [k, Buffer.from(v, 'base64')]));\n` +
  'globalThis.__VBX_BUNDLED__ = __VBX_BUNDLED__;\n' +
  'globalThis.__VBX_ASSETS__ = __VBX_ASSETS__;\n\n' +
  bundledChunks.join('\n\n');

fs.writeFileSync(path.join(BUILD_DIR, 'desktop.mjs'), finalCode, 'utf8');
fs.writeFileSync(path.join(BUILD_DIR, 'player.gz'), gzipSync(finalCode, { level: 9 }));
console.log('Bundled build/desktop.mjs and build/player.gz');
