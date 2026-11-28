#!/usr/bin/env node
'use strict';
/**
 * Download a Linux Chromium build and turn it into the CraftOpenLite Chromium.
 *   node browser/fetch-chromium.js [outDir]   (default: .chromium)
 * CHROMIUM_REVISION picks the snapshot (default: the tested one below).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REVISION = process.env.CHROMIUM_REVISION || '1757097'; // Chromium 160.0.8191.0
const ROOT = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(ROOT, '.chromium'));
const url = `https://commondatastorage.googleapis.com/chromium-browser-snapshots/Linux_x64/${REVISION}/chrome-linux.zip`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'craftopenlite-chromium-'));
try {
  console.log(`Downloading Chromium r${REVISION}…`);
  execFileSync('curl', ['-fsSL', '-o', path.join(tmp, 'chrome.zip'), url], { stdio: 'inherit' });
  execFileSync('unzip', ['-q', path.join(tmp, 'chrome.zip'), '-d', tmp], { stdio: 'inherit' });
  execFileSync('python3', [path.join(__dirname, 'rebrand.py'), path.join(tmp, 'chrome-linux'), path.join(__dirname, 'assets', 'logo.png'), out], { stdio: 'inherit' });
  fs.writeFileSync(path.join(out, 'REVISION'), `${REVISION}\n`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
