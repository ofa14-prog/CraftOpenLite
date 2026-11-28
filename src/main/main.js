'use strict';
/**
 * CraftOpenLite – main process.
 *
 *   npm start                      open the browser
 *   electron . --screenshot a.png  open without focus, save a picture, exit
 *
 * The browser starts Chromium with a remote-debugging port on 127.0.0.1 and a
 * local control API for agents (see control-api.js and bin/craft-browser.js).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, clipboard, nativeImage, nativeTheme } = require('electron');

const { registerSchemes } = require('./internal-pages');
const { Library, SEARCH_ENGINES } = require('./library');
const { Browser, NEW_TAB_URL } = require('./browser');
const { ControlApi, endpointFile } = require('./control-api');
const { importChrome, candidateProfiles } = require('./chrome-import');
const { installSkill, writeShims, skillSource } = require('./skill-install');
const backends = require('./agents/backends');
const { AgentRun } = require('./agents/runner');
const { ChatStore } = require('./agents/chats');
const mentions = require('./agents/mentions');
const actions = require('./automation/page-actions');

// ------------------------------------------------------------------ arguments

function argValue(name) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

const SCREENSHOT = argValue('--screenshot');
const screenshotMode = Boolean(SCREENSHOT);

app.setName('CraftOpenLite');
if (screenshotMode) {
  // Never touch the person's real profile while taking a check picture.
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'craftopenlite-shot-')));
} else {
  if (process.env.CRAFT_USER_DATA) app.setPath('userData', path.resolve(process.env.CRAFT_USER_DATA));
  const cdpPort = process.env.CRAFT_BROWSER_CDP_PORT || '0'; // 0 = Chromium picks a free port
  app.commandLine.appendSwitch('remote-debugging-port', cdpPort);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}
// Chromium refuses to start its sandbox as root (common in containers/CI).
if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
  app.commandLine.appendSwitch('no-sandbox');
}
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
registerSchemes();

if (!screenshotMode && !app.requestSingleInstanceLock()) {
  app.quit();
}

const ROOT = path.join(__dirname, '..');
const VERSION = require('../../package.json').version;

let library;
let browser;
let control;
let chats;
let shimDir = null;
const runs = new Map();

function readCdpPort() {
  try {
    const text = fs.readFileSync(path.join(app.getPath('userData'), 'DevToolsActivePort'), 'utf8');
    const port = Number(text.split('\n')[0]);
    return Number.isFinite(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

function send(channel, payload) {
  if (browser && browser.win && !browser.win.isDestroyed()) browser.win.webContents.send(channel, payload);
}

// ------------------------------------------------------------------ menu

function buildMenu() {
  const cmd = (c) => () => send('ui-command', c);
  const tab = () => browser.displayedTab();
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => browser.newUserTab() },
        { label: 'New Space', accelerator: 'CmdOrCtrl+Shift+N', click: cmd('new-space') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => tab() && browser.closeTab(tab().id) },
        { type: 'separator' },
        { label: 'Open Location', accelerator: 'CmdOrCtrl+L', click: cmd('focus-address') },
        { label: 'Find in Page', accelerator: 'CmdOrCtrl+F', click: cmd('find') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => tab() && tab().view.webContents.print() },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => tab() && tab().view.webContents.reload() },
        { label: 'Reload', accelerator: 'F5', visible: false, click: () => tab() && tab().view.webContents.reload() },
        { label: 'Back', accelerator: process.platform === 'darwin' ? 'Cmd+[' : 'Alt+Left', click: () => tab() && tab().view.webContents.navigationHistory.goBack() },
        { label: 'Forward', accelerator: process.platform === 'darwin' ? 'Cmd+]' : 'Alt+Right', click: () => tab() && tab().view.webContents.navigationHistory.goForward() },
        { type: 'separator' },
        { label: 'AI Agent Panel', accelerator: 'CmdOrCtrl+Shift+A', click: cmd('toggle-panel') },
        { label: 'Bookmarks Bar', accelerator: 'CmdOrCtrl+Shift+B', click: () => library.setSettings({ showBookmarksBar: !library.getSettings().showBookmarksBar }) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => tab() && tab().view.webContents.setZoomLevel(tab().view.webContents.getZoomLevel() + 0.5) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => tab() && tab().view.webContents.setZoomLevel(tab().view.webContents.getZoomLevel() - 0.5) },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => tab() && tab().view.webContents.setZoomLevel(0) },
        { type: 'separator' },
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => browser.cycleTab(1) },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => browser.cycleTab(-1) },
        { type: 'separator' },
        { label: 'Developer Tools (page)', accelerator: 'F12', click: () => tab() && tab().view.webContents.toggleDevTools() },
        { label: 'Developer Tools (browser UI)', accelerator: 'CmdOrCtrl+Alt+Shift+I', click: () => browser.win.webContents.toggleDevTools() },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        { label: 'History', accelerator: 'CmdOrCtrl+H', click: () => browser.newUserTab('craft://history') },
        { label: 'Bookmarks', accelerator: 'CmdOrCtrl+Shift+O', click: () => browser.newUserTab('craft://bookmarks') },
        { label: 'Downloads', accelerator: 'CmdOrCtrl+J', click: () => browser.newUserTab('craft://downloads') },
        { label: 'Spaces', click: () => browser.newUserTab('craft://spaces') },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => browser.newUserTab('craft://settings') },
        { type: 'separator' },
        { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: () => tab() && library.toggleBookmark(tab().url, tab().title) },
        ...Array.from({ length: 9 }, (_, i) => ({
          label: `Tab ${i + 1}`,
          accelerator: `CmdOrCtrl+${i + 1}`,
          visible: false,
          click: () => {
            const space = browser.spaces.get(browser.activeSpaceId);
            const id = i === 8 ? space.tabOrder[space.tabOrder.length - 1] : space.tabOrder[i];
            if (id) browser.activateTab(id);
          },
        })),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'About CraftOpenLite', click: () => dialog.showMessageBox({ message: `CraftOpenLite ${VERSION}`, detail: `Control API: ${control ? control.url() : 'off'}\nChromium debugging port: ${readCdpPort() || 'off'}` }) }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ agent turns

function agentPreamble() {
  return [
    '(Context from CraftOpenLite: you run inside a browser the person shares with AI agents.',
    'Only when the task needs a web page, run `craft-browser skill` once and follow its guide; your browsing then happens in your own Space, never in the person\'s tabs.',
    'Answer other requests directly.)',
    '',
  ].join('\n');
}

async function buildPrompt({ text, mentions: list = [], cwd, firstTurn }) {
  const blocks = [];
  for (const m of list) {
    if (m.kind === 'file') {
      const content = mentions.readFileForPrompt(cwd, m.path);
      if (content) blocks.push(content);
    } else if (m.kind === 'tab') {
      const tab = browser.displayedTab();
      if (tab) {
        let pageText = '';
        try {
          pageText = await actions.pageText(tab.view.webContents, 30000);
        } catch {
          pageText = '(the page text could not be read)';
        }
        blocks.push(`<tab title=${JSON.stringify(tab.title)} url=${JSON.stringify(tab.url)}>\n${pageText}\n</tab>`);
      }
    } else if (m.kind === 'space') {
      const lines = browser.listSpaces().map((s) => `- Space ${s.id} “${s.name}” (${s.ownership}${s.agent ? `, ${s.agent}` : ''}, ${s.status}) tabs: ${s.recentTabTitles.join(' | ')}`);
      blocks.push(`<spaces>\n${lines.join('\n')}\n</spaces>`);
    }
  }
  const context = blocks.length ? `Context the person attached:\n${blocks.join('\n\n')}\n\n` : '';
  return `${firstTurn ? agentPreamble() : ''}${context}${text}`;
}

/**
 * A "/name args" message for a CLI that can't expand it in headless mode:
 * Codex prompts (~/.codex/prompts/name.md) are expanded here, and OpenCode
 * gets its command through `opencode run --command`. Claude Code and
 * Antigravity expand their own commands, so their text is sent unchanged.
 */
function expandSlashCommand(backend, text, cwd) {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(String(text || '').trim());
  if (!m) return { text };
  const [, name, rest = ''] = m;
  if (backend === 'codex' && name.startsWith('prompts:')) {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'prompts', `${name.slice(8)}.md`);
    try {
      const body = fs.readFileSync(file, 'utf8').replace(/^---[\s\S]*?\n---\s*\n/, '');
      const words = rest.split(/\s+/).filter(Boolean);
      const expanded = body.replace(/\$ARGUMENTS/g, rest).replace(/\$([1-9])/g, (_, n) => words[Number(n) - 1] || '');
      return { text: expanded };
    } catch {
      return { text };
    }
  }
  if (backend === 'opencode') {
    const known = backends.slashCommands('opencode', cwd).some((c) => c.name === name && !c.local);
    if (known) return { text, command: name, args: rest };
  }
  return { text };
}

async function startAgentRun(payload) {
  const detected = (await backends.detectBackends()).find((b) => b.id === payload.backend);
  if (!detected || !detected.installed) {
    throw new Error(`${payload.backend} is not installed. Install it with: ${backends.BACKENDS[payload.backend] ? backends.BACKENDS[payload.backend].install : 'its installer'}`);
  }
  const cwd = payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : os.homedir();
  const slash = expandSlashCommand(payload.backend, payload.text, cwd);
  const prompt = slash.command ? slash.args : await buildPrompt({ text: slash.text, mentions: payload.mentions, cwd, firstTurn: !payload.sessionId });
  if (!shimDir) shimDir = writeShims(app);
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
    env: {
      PATH: `${shimDir}${path.delimiter}${process.env.PATH || ''}`,
      CRAFT_AGENT: detected.name,
      CRAFT_AGENT_RUN_ID: '',
    },
  });
  run.o.env.CRAFT_AGENT_RUN_ID = run.id;
  runs.set(run.id, run);
  run.on('event', (ev) => {
    send('agent-event', { ...ev, chatId: payload.chatId });
    if (ev.type === 'done') runs.delete(run.id);
  });
  run.start();
  return { runId: run.id };
}

// ------------------------------------------------------------------ IPC

function fromChrome(event) {
  return browser && browser.win && event.sender === browser.win.webContents;
}

function fromInternalPage(event) {
  try {
    return event.senderFrame && event.senderFrame.url.startsWith('craft://');
  } catch {
    return false;
  }
}

function handle(channel, fn, guard = fromChrome) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!guard(event)) throw new Error('not allowed');
    return fn(...args);
  });
}

function registerIpc() {
  const either = (e) => fromChrome(e) || fromInternalPage(e);

  handle('ui:ready', () => ({
    state: browser.snapshotState(),
    platform: process.platform,
    version: VERSION,
    screenshotMode,
    home: os.homedir(),
    apiUrl: control ? control.url() : null,
    cdpPort: readCdpPort(),
    searchEngines: SEARCH_ENGINES,
    chromeFound: candidateProfiles().map((p) => p.browser),
    dark: nativeTheme.shouldUseDarkColors,
  }));
  handle('ui:layout', (bounds) => browser.setContentBounds(bounds));
  handle('ui:overlay', (on) => browser.setOverlay(on));

  handle('nav:go', (text, newTab) => {
    browser.openUrl(text, { newTab });
  });
  handle('nav:suggest', (text) => library.suggest(text));
  handle('nav:back', () => browser.displayedTab()?.view.webContents.navigationHistory.goBack());
  handle('nav:forward', () => browser.displayedTab()?.view.webContents.navigationHistory.goForward());
  handle('nav:reload', () => browser.displayedTab()?.view.webContents.reload());
  handle('nav:stop', () => browser.displayedTab()?.view.webContents.stop());

  handle('tab:new', (url) => browser.newUserTab(url || NEW_TAB_URL) && true);
  handle('tab:close', (id) => browser.closeTab(id));
  handle('tab:activate', (id) => browser.activateTab(id));
  handle('tab:move', (id, index) => browser.moveTab(id, index));

  handle('space:switch', (id) => browser.switchSpace(id));
  handle('space:create', (name) => browser.createUserSpace(name));
  handle('space:takeover', (id) => browser.takeOverByUser(id));
  handle('space:handback', (id) => browser.handBackToAgent(id));
  handle('space:stop', (id) => browser.stopSpace(id));
  handle('space:close', (id) => browser.closeSpace(id));
  handle('space:rename', (id, name) => browser.renameSpace(id, name));

  handle('find:start', (text, opts = {}) => {
    const tab = browser.displayedTab();
    if (tab && text) tab.view.webContents.findInPage(text, { forward: opts.forward !== false, findNext: Boolean(opts.findNext) });
  });
  handle('find:stop', () => browser.displayedTab()?.view.webContents.stopFindInPage('clearSelection'));

  handle('bookmark:toggle', () => {
    const tab = browser.displayedTab();
    return tab ? library.toggleBookmark(tab.url, tab.title) : false;
  });

  // Library (chrome UI and craft:// pages)
  handle('lib:settings', () => library.getSettings(), either);
  handle('lib:set-settings', (patch) => library.setSettings(patch), either);
  handle('lib:history', (q) => library.searchHistory(q), either);
  handle('lib:history-delete', (id) => library.deleteHistory(id), either);
  handle('lib:history-clear', () => library.clearHistory(), either);
  handle('lib:bookmarks', () => library.listBookmarks(), either);
  handle('lib:bookmark-add', (b) => library.addBookmark(b), either);
  handle('lib:bookmark-remove', (id) => library.removeBookmark(id), either);
  handle('lib:bookmark-rename', (id, t) => library.renameBookmark(id, t), either);
  handle('lib:downloads', () => library.listDownloads(), either);
  handle('lib:download-cancel', (id) => library.cancelDownload(id), either);
  handle('lib:downloads-clear', () => library.clearDownloads(), either);
  handle('lib:download-open', (p) => shell.openPath(p), either);
  handle('lib:download-show', (p) => shell.showItemInFolder(p), either);
  handle('lib:top-sites', () => library.topSites(), either);
  handle('lib:open', (url, newTab) => browser.openUrl(url, { newTab }) && true, either);
  handle('lib:spaces', () => browser.listSpaces(), either);
  handle('lib:space-switch', (id) => browser.switchSpace(id), either);
  handle('lib:import-chrome', () => importChrome(library), either);
  handle('lib:install-skill', () => {
    const res = installSkill(app);
    library.setSettings({ skillInstalled: true });
    return { installed: res.installed.map((t) => t.agent), failed: res.failed.map((f) => `${f.agent}: ${f.error}`), linked: res.linked, shimDir: res.shimDir };
  }, either);
  handle('lib:app-info', () => ({ version: VERSION, apiUrl: control ? control.url() : null, cdpPort: readCdpPort(), endpointFile: endpointFile(), userData: app.getPath('userData'), skillSource: skillSource(app), platform: process.platform }), either);

  // AI panel
  handle('agent:backends', (force) => backends.detectBackends(force));
  handle('agent:models', (id, force) => backends.listModels(id, force));
  handle('agent:commands', (id, cwd) => backends.slashCommands(id, cwd || os.homedir()));
  handle('agent:send', (payload) => startAgentRun(payload));
  handle('agent:stop', (runId) => {
    const run = runs.get(runId);
    if (run) run.stop();
    return Boolean(run);
  });
  handle('agent:pick-folder', async (current) => {
    const res = await dialog.showOpenDialog(browser.win, { title: 'Working folder for the agent', defaultPath: current || os.homedir(), properties: ['openDirectory', 'createDirectory'] });
    return res.canceled ? null : res.filePaths[0];
  });
  handle('chats:list', (q) => chats.list(q));
  handle('chats:get', (id) => chats.get(id));
  handle('chats:create', (opts) => chats.create(opts));
  handle('chats:save', (chat) => chats.save(chat));
  handle('chats:rename', (id, title) => chats.rename(id, title));
  handle('chats:delete', (id) => chats.delete(id));
  handle('mentions:files', (cwd, q) => mentions.searchFiles(cwd || os.homedir(), q));
  handle('mentions:tab', () => {
    const tab = browser.displayedTab();
    return tab ? { title: tab.title, url: tab.url } : null;
  });
  handle('clipboard:write', (text) => clipboard.writeText(String(text)));
  handle('shell:open', (url) => /^https?:/i.test(url) && browser.openUrl(url, { newTab: true }) && true);
}

// ------------------------------------------------------------------ screenshot

async function takeScreenshot(win) {
  const out = path.resolve(process.cwd(), SCREENSHOT);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await wait(2500);
    const tab = browser.displayedTab();
    if (tab) {
      const deadline = Date.now() + 8000;
      while (tab.view.webContents.isLoading() && Date.now() < deadline) await wait(100);
    }
    await wait(1500);
    if (process.env.CRAFT_DEBUG) console.log('[debug]', await win.webContents.executeJavaScript(`Promise.resolve(window.__renderError).then((r)=>JSON.stringify({r, panel: typeof window.Panel, cls: document.body.className, kids: document.getElementById('panel').children.length, info: !!(window.App && window.App.info)}))`));
    const base = await win.webContents.capturePage();
    let image = base;
    if (tab && tab.host === 'main') {
      const page = await tab.view.webContents.capturePage();
      image = composite(base, page, browser.contentBounds, win.getContentBounds());
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, image.toPNG());
    console.log(`[craftopenlite] screenshot saved to ${out}`);
  } catch (error) {
    console.error('[craftopenlite] screenshot failed:', error);
    process.exitCode = 1;
  } finally {
    app.exit(process.exitCode || 0);
  }
}

/** Paint the page picture into the window picture at the content area. */
function composite(base, page, bounds, winBounds) {
  const bs = base.getSize();
  const scale = bs.width / winBounds.width || 1;
  const baseBuf = Buffer.from(base.toBitmap());
  const pageSized = page.resize({ width: Math.round(bounds.width * scale), height: Math.round(bounds.height * scale) });
  const ps = pageSized.getSize();
  const pageBuf = pageSized.toBitmap();
  const ox = Math.round(bounds.x * scale);
  const oy = Math.round(bounds.y * scale);
  for (let y = 0; y < ps.height; y += 1) {
    const ty = oy + y;
    if (ty < 0 || ty >= bs.height) continue;
    const w = Math.min(ps.width, bs.width - ox);
    if (w <= 0) continue;
    pageBuf.copy(baseBuf, (ty * bs.width + ox) * 4, y * ps.width * 4, (y * ps.width + w) * 4);
  }
  return nativeImage.createFromBitmap(baseBuf, { width: bs.width, height: bs.height, scaleFactor: scale });
}

/** A sample agent Space and chat so the check picture shows the features. */
function seedScreenshotDemo() {
  const space = browser.createAgentSpace('Compare laptop prices', { agent: 'Claude Code' });
  const s = browser.spaces.get(space.id);
  browser.handOff(space.id, 'Please sign in to the shop, then hand it back.');
  s.status = 'needsYou';
  const space2 = browser.createAgentSpace('Summarise open issues', { agent: 'Codex' });
  browser.touch(browser.spaces.get(space2.id), 'Reading the issue list…');
  library.addBookmark({ url: 'https://developer.mozilla.org/', title: 'MDN Web Docs' });
  library.addBookmark({ url: 'https://github.com/', title: 'GitHub' });
  library.addBookmark({ url: 'https://news.ycombinator.com/', title: 'Hacker News' });
  library.addBookmark({ url: 'https://en.wikipedia.org/', title: 'Wikipedia' });
  library.setSettings({ firstRunDone: true, panelOpen: true });
}

// ------------------------------------------------------------------ lifecycle

app.on('second-instance', (_e, argv) => {
  if (!browser || !browser.win) return;
  if (browser.win.isMinimized()) browser.win.restore();
  browser.win.focus();
  const url = argv.find((a) => /^https?:\/\//i.test(a));
  if (url) browser.openUrl(url, { newTab: true });
});

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  library = new Library(userData);
  chats = new ChatStore(userData);
  if (library.getSettings().theme !== 'system') nativeTheme.themeSource = library.getSettings().theme;

  browser = new Browser({
    library,
    preloads: { chrome: path.join(ROOT, 'preload', 'chrome-preload.js'), internal: path.join(ROOT, 'preload', 'internal-preload.js') },
    rendererFile: path.join(ROOT, 'renderer', 'index.html'),
    screenshotMode,
    appVersion: VERSION,
  });
  browser.on('toast', (t) => send('toast', t));
  browser.on('ui-command', (c) => send('ui-command', c));
  browser.on('found-in-page', (r) => send('found-in-page', r));
  browser.on('space-stopped', ({ runId }) => runId && runs.get(runId)?.stop());
  library.on('changed', (what) => {
    if (what === 'settings') {
      const theme = library.getSettings().theme;
      nativeTheme.themeSource = theme === 'system' ? 'system' : theme;
    }
  });

  registerIpc();
  buildMenu();
  const win = browser.createWindow();
  win.on('closed', () => app.quit());

  if (screenshotMode) {
    seedScreenshotDemo();
    browser.switchSpace(0);
    browser.newUserTab(NEW_TAB_URL);
    const first = browser.spaces.get(0).tabOrder[0];
    if (first && browser.spaces.get(0).tabOrder.length > 1) browser.closeTab(first);
    win.webContents.on('console-message', (e, level, message, line, source) => {
      const lv = e.level !== undefined ? e.level : level;
      if (process.env.CRAFT_DEBUG || lv === 'error' || lv === 3) console.log(`[ui:${lv}] ${e.message || message} (${e.sourceId || source}:${e.lineNumber || line})`);
    });
    win.once('ready-to-show', () => {
      win.showInactive();
      takeScreenshot(win);
    });
    return;
  }

  // Restore the person's tabs, or open a new tab.
  const last = library.getSettings().lastSession || [];
  const startUrls = process.argv.filter((a) => /^https?:\/\//i.test(a));
  const urls = [...last, ...startUrls];
  const space0 = browser.spaces.get(0);
  if (urls.length) for (const u of urls.slice(0, 30)) browser.createTab(space0, { url: u, openedBy: 'user', activate: true });
  else browser.createTab(space0, { url: NEW_TAB_URL, openedBy: 'user', activate: true });
  browser.switchSpace(0);

  win.once('ready-to-show', () => win.show());

  control = new ControlApi({
    browser,
    version: VERSION,
    getCdpPort: readCdpPort,
    skillText: () => {
      try {
        return fs.readFileSync(path.join(skillSource(app), 'SKILL.md'), 'utf8');
      } catch {
        return 'skill file missing';
      }
    },
  });
  await control.start();
  // DevToolsActivePort appears shortly after start-up; refresh the endpoint file.
  setTimeout(() => control.writeEndpoint(), 1500);
  try {
    shimDir = writeShims(app);
  } catch (error) {
    console.error('[craftopenlite] could not write the craft-browser launcher:', error.message);
  }
  backends.detectBackends().catch(() => {});
});

app.on('before-quit', () => {
  if (!library || screenshotMode) return;
  try {
    library.setSettings({ lastSession: browser.sessionUrls() });
  } catch {
    /* window already gone */
  }
  library.settings.flush();
  library.bookmarks.flush();
  library.history.flush();
  for (const run of runs.values()) run.stop();
  if (control) control.stop();
});

app.on('window-all-closed', () => {
  if (browser) browser.destroy();
  app.quit();
});

app.on('web-contents-created', (_e, contents) => {
  // Pages may not navigate the browser UI or open new native windows.
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

module.exports = { BrowserWindow };
