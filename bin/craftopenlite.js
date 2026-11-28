#!/usr/bin/env node
'use strict';
/**
 * CraftOpenLite launcher.
 *
 * Starts the CraftOpenLite Chromium (a stock Chromium with only its name and
 * logo changed) with the CraftOpenLite extension, then runs the helper next to
 * it. Running it again while CraftOpenLite is open hands the URLs to the open
 * browser, as Chromium does.
 *
 *   craftopenlite [url ...]
 *
 * Environment: CRAFT_CHROMIUM (path to the chrome binary), CRAFT_USER_DATA
 * (profile folder, default ~/.config/craftopenlite), CRAFT_BROWSER_HOME
 * (helper state, default ~/.craftopenlite).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const EXTENSIONS = ['space', 'chat'].map((x) => path.join(ROOT, 'extensions', x));

function chromiumBinary() {
  const candidates = [
    process.env.CRAFT_CHROMIUM,
    path.join(ROOT, 'chromium', process.platform === 'win32' ? 'chrome.exe' : 'chrome'),
    path.join(ROOT, '.chromium', 'chrome'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    console.error('CraftOpenLite Chromium was not found. Run `npm run chromium` first, or set CRAFT_CHROMIUM.');
    process.exit(1);
  }
  return found;
}

function extensionId(dir) {
  const { key } = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const hex = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return hex.replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

/** First start: pin the Space and Chat buttons to the toolbar and put the chat on the right. */
function seedProfile(userData) {
  const prefsFile = path.join(userData, 'Default', 'Preferences');
  if (fs.existsSync(prefsFile)) return;
  fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
  const prefs = {
    extensions: { pinned_extensions: EXTENSIONS.map(extensionId) },
    side_panel: { is_right_aligned: true },
    profile: { name: os.userInfo().username },
  };
  fs.writeFileSync(prefsFile, JSON.stringify(prefs));
}

function isRunning(userData) {
  try {
    const pid = Number(fs.readFileSync(path.join(userData, 'craftopenlite.pid'), 'utf8'));
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForFile(file, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('\n')) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function main() {
  const userData = process.env.CRAFT_USER_DATA || path.join(os.homedir(), '.config', 'craftopenlite');
  process.env.CRAFT_USER_DATA = userData;
  fs.mkdirSync(userData, { recursive: true });
  const chrome = chromiumBinary();
  const urls = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const extra = process.argv.slice(2).filter((a) => a.startsWith('--'));

  const args = [
    `--user-data-dir=${userData}`,
    `--load-extension=${EXTENSIONS.join(',')}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--remote-debugging-port=0',
    '--remote-allow-origins=http://127.0.0.1',
    '--class=CraftOpenLite',
    '--no-first-run',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...extra,
  ];
  if (process.platform === 'linux' && process.getuid && process.getuid() === 0) args.push('--no-sandbox', '--test-type');

  if (isRunning(userData)) {
    // Chromium forwards these to the open window and exits.
    spawn(chrome, [...args, ...urls], { stdio: 'ignore', detached: true }).unref();
    return;
  }

  seedProfile(userData);
  const portFile = path.join(userData, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const browser = spawn(chrome, [...args, ...urls], { stdio: ['ignore', 'ignore', 'pipe'] });
  browser.stderr.on('data', (d) => {
    if (process.env.CRAFT_DEBUG) process.stderr.write(d);
  });
  fs.writeFileSync(path.join(userData, 'craftopenlite.pid'), String(process.pid));
  const cleanup = () => fs.rmSync(path.join(userData, 'craftopenlite.pid'), { force: true });
  browser.on('exit', (code) => {
    cleanup();
    process.exit(code || 0);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => browser.kill(sig));

  if (!(await waitForFile(portFile, 30000))) {
    console.error('CraftOpenLite did not open its debugging port.');
    browser.kill();
    return;
  }
  require('../helper/main.js');
}

main();
