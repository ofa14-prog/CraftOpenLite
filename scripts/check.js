'use strict';
/**
 * `npm run build`: syntax-check every JavaScript file (plain JS, no bundler),
 * make sure the icons exist, and exit. Never opens a window.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src', 'bin', 'scripts', 'test'];
let files = 0;
const failures = [];

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith('.js') || e.name.endsWith('.mjs')) {
      files += 1;
      try {
        execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      } catch (error) {
        failures.push(`${path.relative(ROOT, full)}\n${String(error.stderr || error.message)}`);
      }
    }
  }
}

for (const d of DIRS) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));

if (!fs.existsSync(path.join(ROOT, 'build', 'icons', '512x512.png'))) {
  execFileSync(process.execPath, [path.join(__dirname, 'make-icons.js')], { stdio: 'inherit' });
}

for (const f of ['src/main/main.js', 'src/renderer/index.html', 'skills/craft-browser/SKILL.md', 'build/craftopenlite.desktop']) {
  if (!fs.existsSync(path.join(ROOT, f))) failures.push(`missing ${f}`);
}

if (failures.length) {
  console.error(`build failed:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`build ok: ${files} JavaScript files checked`);
