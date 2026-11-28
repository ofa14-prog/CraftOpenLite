'use strict';
/**
 * CraftOpenLite helper: runs next to the CraftOpenLite Chromium.
 *
 *   - connects to Chromium over CDP (DevToolsActivePort in the profile)
 *   - keeps the Spaces and draws the agent control pill in agent pages
 *   - serves the control API for `craft-browser` (endpoint.json)
 *   - runs Claude Code, Codex, Antigravity and OpenCode for the chat side panel
 *   - stores chat history
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { Cdp } = require('./cdp');
const { Spaces } = require('./spaces');
const { ControlApi } = require('./control-api');
const { UiBridge } = require('./ui-bridge');
const backends = require('./agents/backends');
const { AgentRun } = require('./agents/runner');
const { ChatStore } = require('./agents/chats');
const mentions = require('./agents/mentions');
const actions = require('./automation/page-actions');

const ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;

function extensionId(manifestPath) {
  const { key } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const hex = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return hex.replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

function skillDir() {
  return path.join(ROOT, 'skills', 'craft-browser');
}

/** Put `craft-browser` on PATH for agent runs. */
function writeShim(stateDir) {
  const dir = path.join(stateDir, 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const cli = path.join(ROOT, 'bin', 'craft-browser.js');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'craft-browser.cmd'), `@"${process.execPath}" "${cli}" %*\r\n`);
  } else {
    const file = path.join(dir, 'craft-browser');
    fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`);
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

function expandSlashCommand(backend, text, cwd) {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(String(text || '').trim());
  if (!m) return { text };
  const [, name, rest = ''] = m;
  if (backend === 'codex' && name.startsWith('prompts:')) {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'prompts', `${name.slice(8)}.md`);
    try {
      const body = fs.readFileSync(file, 'utf8').replace(/^---[\s\S]*?\n---\s*\n/, '');
      const words = rest.split(/\s+/).filter(Boolean);
      return { text: body.replace(/\$ARGUMENTS/g, rest).replace(/\$([1-9])/g, (_, k) => words[Number(k) - 1] || '') };
    } catch {
      return { text };
    }
  }
  if (backend === 'opencode' && backends.slashCommands('opencode', cwd).some((c) => c.name === name && !c.local)) return { text, command: name, args: rest };
  return { text };
}

async function main() {
  const userData = process.env.CRAFT_USER_DATA || path.join(os.homedir(), '.config', 'craftopenlite');
  const stateDir = process.env.CRAFT_BROWSER_HOME || path.join(os.homedir(), '.craftopenlite');
  const { port: cdpPort, url } = Cdp.endpointFromUserData(userData);
  const cdp = await new Cdp(url).connect();
  const chats = new ChatStore(path.join(stateDir));
  const runs = new Map();

  const control = new ControlApi({
    browser: null,
    version: VERSION,
    getCdpPort: () => cdpPort,
    skillText: () => fs.readFileSync(path.join(skillDir(), 'SKILL.md'), 'utf8'),
  });
  await control.start();
  const bridge = new UiBridge(control.server, ['space', 'chat'].map((x) => extensionId(path.join(ROOT, 'extensions', x, 'manifest.json'))));
  const spaces = new Spaces(cdp, { bridge });
  control.browser = spaces;
  await spaces.start();
  const shimDir = writeShim(stateDir);

  spaces.on('changed', (list) => bridge.broadcast('spaces', { list, agents: spaces.agentCount() }));
  spaces.on('toast', (t) => bridge.broadcast('toast', t));
  spaces.on('space-stopped', ({ runId }) => runId && runs.get(runId) && runs.get(runId).stop());
  bridge.on('background', () => bridge.broadcast('spaces', { list: spaces.listSpaces(), agents: spaces.agentCount() }));

  async function buildPrompt({ text, mentions: list = [], cwd }) {
    const blocks = [];
    for (const m of list) {
      if (m.kind === 'file') {
        const content = mentions.readFileForPrompt(cwd, m.path);
        if (content) blocks.push(content);
      } else if (m.kind === 'tab') {
        const tab = spaces.personTab();
        if (tab) {
          let pageText = '';
          try {
            await tab.view.webContents.attach();
            pageText = await actions.pageText(tab.view.webContents, 30000);
          } catch {
            pageText = '(the page text could not be read)';
          }
          blocks.push(`<tab title=${JSON.stringify(tab.title)} url=${JSON.stringify(tab.url)}>\n${pageText}\n</tab>`);
        }
      } else if (m.kind === 'space') {
        const lines = spaces.listSpaces().map((s) => `- Space ${s.id} “${s.name}” (${s.ownership}${s.agent ? `, ${s.agent}` : ''}, ${s.status}) tabs: ${s.recentTabTitles.join(' | ')}`);
        blocks.push(`<spaces>\n${lines.join('\n')}\n</spaces>`);
      }
    }
    const context = blocks.length ? `Context the person attached:\n${blocks.join('\n\n')}\n\n` : '';
    return `${context}${text}`;
  }

  async function startAgentRun(payload) {
    const detected = (await backends.detectBackends()).find((b) => b.id === payload.backend);
    if (!detected || !detected.installed) {
      throw new Error(`${payload.backend} is not installed. Install it with: ${backends.BACKENDS[payload.backend] ? backends.BACKENDS[payload.backend].install : 'its installer'}`);
    }
    const cwd = payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : os.homedir();
    const slash = expandSlashCommand(payload.backend, payload.text, cwd);
    const prompt = slash.command ? slash.args : await buildPrompt({ text: slash.text, mentions: payload.mentions, cwd });
    const run = new AgentRun({
      backend: payload.backend,
      bin: detected.path,
      prompt,
      model: payload.model,
      sessionId: payload.sessionId,
      cwd,
      mode: payload.mode || 'safe',
      fork: Boolean(payload.fork),
      command: slash.command,
      systemPrompt: backends.systemPrompt(),
      env: { PATH: `${shimDir}${path.delimiter}${process.env.PATH || ''}`, CRAFT_AGENT: detected.name, CRAFT_BROWSER_HOME: stateDir },
    });
    run.o.env.CRAFT_AGENT_RUN_ID = run.id;
    runs.set(run.id, run);
    run.on('event', (ev) => {
      bridge.broadcast('agent-event', { ...ev, chatId: payload.chatId });
      if (ev.type === 'done') runs.delete(run.id);
    });
    run.start();
    return { runId: run.id };
  }

  const pickFolder = (current) => new Promise((resolve) => {
    execFile('zenity', ['--file-selection', '--directory', `--filename=${(current || os.homedir()).replace(/\/?$/, '/')}`, '--title=Working folder for the agent'], (err, out) => resolve(err ? null : out.trim() || null));
  });

  const h = (name, fn) => bridge.handle(name, fn);
  const profileName = () => {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(userData, 'Local State'), 'utf8'));
      const info = state.profile && state.profile.info_cache && state.profile.info_cache.Default;
      if (info && info.gaia_name) return info.gaia_name;
      if (info && info.name && !/^(Person 1|Your CraftOpenLite)$/.test(info.name)) return info.name;
    } catch {
      /* no Local State yet */
    }
    const user = os.userInfo().username;
    return user.charAt(0).toUpperCase() + user.slice(1);
  };
  h('ui:info', () => ({ version: VERSION, platform: process.platform, home: os.homedir(), apiUrl: control.url(), cdpPort, profileName: profileName() }));
  h('agent:backends', (force) => backends.detectBackends(force));
  h('agent:models', (id, force) => backends.listModels(id, force));
  h('agent:commands', (id, cwd) => backends.slashCommands(id, cwd || os.homedir()));
  h('agent:send', (payload) => startAgentRun(payload));
  h('agent:stop', (runId) => {
    const run = runs.get(runId);
    if (run) run.stop();
    return Boolean(run);
  });
  h('agent:pick-folder', (current) => pickFolder(current));
  h('chats:list', (q) => chats.list(q));
  h('chats:get', (id) => chats.get(id));
  h('chats:create', (opts) => chats.create(opts));
  h('chats:save', (chat) => chats.save(chat));
  h('chats:rename', (id, title) => chats.rename(id, title));
  h('chats:delete', (id) => chats.delete(id));
  h('mentions:files', (cwd, q) => mentions.searchFiles(cwd || os.homedir(), q));
  h('mentions:tab', () => {
    const tab = spaces.personTab();
    return tab ? { title: tab.title, url: tab.url } : null;
  });
  h('spaces:list', () => ({ list: spaces.listSpaces(), agents: spaces.agentCount() }));
  h('spaces:thumb', (id) => spaces.thumbnail(id));
  h('spaces:switch', (id) => spaces.switchSpace(id));
  h('spaces:new', () => spaces.createUserSpace());
  h('spaces:takeover', (id) => spaces.takeOverByUser(id));
  h('spaces:handback', (id) => spaces.handBackToAgent(id));
  h('spaces:stop', (id) => spaces.stopSpace(id));
  h('spaces:close', (id) => spaces.closeSpace(id));
  h('spaces:person-tab', (targetId) => spaces.setPersonActiveTab(targetId));

  const shutdown = () => {
    for (const run of runs.values()) run.stop();
    control.stop();
    process.exit(0);
  };
  cdp.on('close', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  backends.detectBackends().catch(() => {});
  console.log(`[craftopenlite-helper] control API ${control.url()}, CDP ${cdpPort}`);
}

main().catch((error) => {
  console.error('[craftopenlite-helper]', error);
  process.exit(1);
});
