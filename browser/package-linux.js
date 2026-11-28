#!/usr/bin/env node
'use strict';
/**
 * Build the Linux packages: dist/craftopenlite-<version>-linux-x64.tar.gz,
 * dist/craftopenlite_<version>_amd64.deb and dist/CraftOpenLite-<version>-x86_64.AppImage.
 *
 * Each holds the CraftOpenLite Chromium (.chromium, from `npm run chromium`),
 * the Space and Chat extensions, the helper, craft-browser and its skill, and
 * the Node runtime this script runs on, so nothing else has to be installed.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');
const VERSION = pkg.version;
const DIST = path.join(ROOT, 'dist');
const NAME = `craftopenlite-${VERSION}-linux-x64`;
const STAGE = path.join(DIST, NAME);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

function copy(rel, to = rel) {
  fs.cpSync(path.join(ROOT, rel), path.join(STAGE, to), { recursive: true, dereference: false });
}

function icons(dir) {
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const out = path.join(dir, `${size}x${size}`, 'apps');
    fs.mkdirSync(out, { recursive: true });
    run('convert', [path.join(__dirname, 'assets', 'logo.png'), '-resize', `${size}x${size}`, path.join(out, 'craftopenlite.png')]);
  }
}

const DESKTOP = `[Desktop Entry]
Version=1.0
Name=CraftOpenLite
GenericName=Web Browser
Comment=A browser you share with your AI agents
Exec=craftopenlite %U
Terminal=false
Icon=craftopenlite
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
StartupWMClass=CraftOpenLite
Keywords=browser;web;agent;ai;space;
Actions=new-window;

[Desktop Action new-window]
Name=New Window
Exec=craftopenlite --new-window
`;

function stage() {
  if (!fs.existsSync(path.join(ROOT, '.chromium', 'chrome'))) throw new Error('Run `npm run chromium` first.');
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(STAGE, { recursive: true });
  copy('.chromium', 'chromium');
  for (const rel of ['extensions', 'helper', 'bin', 'skills', 'package.json', 'README.md']) copy(rel);
  fs.mkdirSync(path.join(STAGE, 'node_modules'), { recursive: true });
  copy('node_modules/ws');
  fs.mkdirSync(path.join(STAGE, 'node', 'bin'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(STAGE, 'node', 'bin', 'node'));
  fs.chmodSync(path.join(STAGE, 'node', 'bin', 'node'), 0o755);
  const launcher = `#!/bin/sh
# CraftOpenLite: start the browser and its helper.
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/node/bin/node" "$HERE/bin/craftopenlite.js" "$@"
`;
  fs.writeFileSync(path.join(STAGE, 'craftopenlite'), launcher, { mode: 0o755 });
  const cli = `#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/node/bin/node" "$HERE/bin/craft-browser.js" "$@"
`;
  fs.writeFileSync(path.join(STAGE, 'craft-browser'), cli, { mode: 0o755 });
  fs.writeFileSync(path.join(STAGE, 'craftopenlite.desktop'), DESKTOP);
  fs.copyFileSync(path.join(__dirname, 'assets', 'logo.png'), path.join(STAGE, 'craftopenlite.png'));
  // chrome_sandbox needs setuid root to be used; Chromium falls back to user namespaces without it.
  fs.rmSync(path.join(STAGE, 'chromium', 'chrome_sandbox'), { force: true });
}

function tarball() {
  const out = path.join(DIST, `${NAME}.tar.gz`);
  run('tar', ['-C', DIST, '-czf', out, NAME]);
  return out;
}

function deb() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'craftopenlite-deb-'));
  const opt = path.join(root, 'opt', 'craftopenlite');
  fs.mkdirSync(path.dirname(opt), { recursive: true });
  fs.cpSync(STAGE, opt, { recursive: true });
  fs.mkdirSync(path.join(root, 'usr', 'bin'), { recursive: true });
  fs.symlinkSync('/opt/craftopenlite/craftopenlite', path.join(root, 'usr', 'bin', 'craftopenlite'));
  fs.symlinkSync('/opt/craftopenlite/craft-browser', path.join(root, 'usr', 'bin', 'craft-browser'));
  fs.mkdirSync(path.join(root, 'usr', 'share', 'applications'), { recursive: true });
  fs.writeFileSync(path.join(root, 'usr', 'share', 'applications', 'craftopenlite.desktop'), DESKTOP);
  icons(path.join(root, 'usr', 'share', 'icons', 'hicolor'));
  fs.mkdirSync(path.join(root, 'DEBIAN'));
  const size = Number(execFileSync('du', ['-sk', root]).toString().split('\t')[0]);
  fs.writeFileSync(path.join(root, 'DEBIAN', 'control'), [
    'Package: craftopenlite',
    `Version: ${VERSION}`,
    'Section: web',
    'Priority: optional',
    'Architecture: amd64',
    `Installed-Size: ${size}`,
    'Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0 | libatspi2.0-0t64, libgbm1, libasound2 | libasound2t64, libcups2 | libcups2t64',
    'Maintainer: CraftOpenLite contributors <craftopenlite@users.noreply.github.com>',
    `Homepage: ${pkg.homepage}`,
    'Description: Browser you share with your AI agents',
    ' CraftOpenLite is Chromium with Spaces for AI agents, an agent chat',
    ' sidebar for Claude Code, Codex, Antigravity and OpenCode, and the',
    ' craft-browser command agents use to drive it.',
    '',
  ].join('\n'));
  const out = path.join(DIST, `craftopenlite_${VERSION}_amd64.deb`);
  run('dpkg-deb', ['--root-owner-group', '--build', root, out]);
  fs.rmSync(root, { recursive: true, force: true });
  return out;
}

function appimage() {
  const tool = path.join(DIST, '.appimagetool');
  if (!fs.existsSync(tool)) {
    run('curl', ['-fsSL', '-o', tool, 'https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage']);
    fs.chmodSync(tool, 0o755);
  }
  const appdir = path.join(DIST, 'CraftOpenLite.AppDir');
  fs.rmSync(appdir, { recursive: true, force: true });
  fs.cpSync(STAGE, appdir, { recursive: true });
  fs.writeFileSync(path.join(appdir, 'AppRun'), '#!/bin/sh\nHERE="$(dirname "$(readlink -f "$0")")"\nexec "$HERE/node/bin/node" "$HERE/bin/craftopenlite.js" "$@"\n', { mode: 0o755 });
  icons(path.join(appdir, 'usr', 'share', 'icons', 'hicolor'));
  const out = path.join(DIST, `CraftOpenLite-${VERSION}-x86_64.AppImage`);
  run(tool, ['--appimage-extract-and-run', appdir, out], { env: { ...process.env, ARCH: 'x86_64' } });
  fs.rmSync(appdir, { recursive: true, force: true });
  return out;
}

stage();
const outputs = [tarball(), deb()];
try {
  outputs.push(appimage());
} catch (error) {
  console.error(`AppImage skipped: ${error.message}`);
}
console.log(outputs.map((o) => `${path.relative(ROOT, o)}  ${(fs.statSync(o).size / 1048576).toFixed(0)} MB`).join('\n'));
