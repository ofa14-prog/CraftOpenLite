'use strict';
/**
 * Make `craft-browser` reachable for agents:
 *   - a small launcher ("shim") that runs bin/craft-browser.js with this
 *     app's own Electron in Node mode, so no separate Node is needed;
 *   - the skill folder copied into each agent's skills directory.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isWin = process.platform === 'win32';

/** Folder holding bin/ and skills/ (resources when packaged, app/ in development). */
function resourceRoot(app) {
  return app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..');
}

function cliScript(app) {
  return path.join(resourceRoot(app), 'bin', 'craft-browser.js');
}

function skillSource(app) {
  return path.join(resourceRoot(app), 'skills', 'craft-browser');
}

/** Write launchers into userData/bin and return that folder. */
function writeShims(app) {
  const dir = path.join(app.getPath('userData'), 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const exe = process.execPath;
  const script = cliScript(app);
  if (isWin) {
    fs.writeFileSync(path.join(dir, 'craft-browser.cmd'), `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe}" "${script}" %*\r\n`);
  } else {
    const file = path.join(dir, 'craft-browser');
    fs.writeFileSync(file, `#!/bin/sh\n# CraftOpenLite agent CLI launcher\nELECTRON_RUN_AS_NODE=1 exec "${exe}" "${script}" "$@"\n`);
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

function skillTargets() {
  const home = os.homedir();
  return [
    { agent: 'Claude Code', dir: path.join(home, '.claude', 'skills', 'craft-browser') },
    { agent: 'Codex', dir: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'skills', 'craft-browser') },
    { agent: 'OpenCode', dir: path.join(home, '.config', 'opencode', 'skills', 'craft-browser') },
    { agent: 'Antigravity', dir: path.join(home, '.gemini', 'antigravity', 'skills', 'craft-browser') },
    { agent: 'Shared (.agents)', dir: path.join(home, '.agents', 'skills', 'craft-browser') },
  ];
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** Copy the skill to every agent and put the CLI launcher on PATH. */
function installSkill(app) {
  const shimDir = writeShims(app);
  const src = skillSource(app);
  const installed = [];
  const failed = [];
  for (const t of skillTargets()) {
    try {
      copyDir(src, t.dir);
      installed.push(t);
    } catch (error) {
      failed.push({ ...t, error: error.message });
    }
  }
  let linked = null;
  if (!isWin) {
    const binDir = path.join(os.homedir(), '.local', 'bin');
    try {
      fs.mkdirSync(binDir, { recursive: true });
      const link = path.join(binDir, 'craft-browser');
      fs.rmSync(link, { force: true });
      fs.copyFileSync(path.join(shimDir, 'craft-browser'), link);
      fs.chmodSync(link, 0o755);
      linked = link;
    } catch {
      linked = null;
    }
  }
  return { installed, failed, shimDir, linked };
}

module.exports = { installSkill, writeShims, skillSource, cliScript, skillTargets, resourceRoot };
