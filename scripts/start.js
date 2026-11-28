'use strict';
/**
 * `npm start`: launch CraftOpenLite with the Electron from node_modules.
 * On Linux, Chromium refuses to run its sandbox as root (containers, CI), so
 * --no-sandbox is added automatically in that case only.
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const electron = require('electron');

const args = [path.join(__dirname, '..'), ...process.argv.slice(2)];
if (process.platform === 'linux' && process.getuid && process.getuid() === 0 && !args.includes('--no-sandbox')) {
  args.push('--no-sandbox');
}
const child = spawn(electron, args, { stdio: 'inherit', env: process.env });
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
