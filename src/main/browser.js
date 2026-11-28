'use strict';
/**
 * Browser model: one window, many Spaces, each Space with its own tabs.
 *
 * Space 0 is the person's own Space. Every agent task gets its own Space with
 * a separate Chromium session (partition), so agents never touch the person's
 * tabs, cookies or storage.
 *
 * Ownership (same states as the original's task spaces):
 *   "user"                 – the person owns it (Space 0, spaces the person made,
 *                            and agent spaces after they finished or were stopped)
 *   "agent"                – an agent is in control
 *   "agentDelegatedToUser" – the agent's space, control temporarily with the person
 *                            (agent handed off, or the person pressed "Take over")
 *
 * Tabs that are not on screen are parked in a hidden window so they keep
 * rendering at the real viewport size (agents can screenshot them).
 */
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { BrowserWindow, WebContentsView, Menu, clipboard, session, shell, nativeTheme } = require('electron');
const { registerInternalProtocol } = require('./internal-pages');

const PAGE_BUDGET = Number(process.env.CRAFT_BROWSER_PAGE_BUDGET) > 0 ? Number(process.env.CRAFT_BROWSER_PAGE_BUDGET) : 8;
const AGENT_IDLE_MS = 20000; // a space shows "agent running" for this long after its last command
const CONTROL_WAIT_TIMEOUT_MS = 600000;
const NEW_TAB_URL = 'craft://newtab';

const AGENT_COLORS = {
  claude: '#e8a25b',
  codex: '#4d8dff',
  opencode: '#3fbf86',
  antigravity: '#9a6bff',
  cursor: '#9aa4b2',
  user: '#5b8cff',
  other: '#2fb3c4',
};

function agentKind(agent) {
  const a = String(agent || '').toLowerCase();
  if (a.includes('claude')) return 'claude';
  if (a.includes('codex')) return 'codex';
  if (a.includes('opencode')) return 'opencode';
  if (a.includes('antigravity') || a.includes('agy') || a.includes('gemini')) return 'antigravity';
  if (a.includes('cursor')) return 'cursor';
  return 'other';
}

class SpaceError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class Browser extends EventEmitter {
  /**
   * @param {{library: import('./library').Library, preloads: {chrome:string, internal:string}, rendererFile:string, screenshotMode:boolean, appVersion:string}} opts
   */
  constructor(opts) {
    super();
    this.library = opts.library;
    this.preloads = opts.preloads;
    this.rendererFile = opts.rendererFile;
    this.screenshotMode = opts.screenshotMode;
    this.win = null;
    this.parking = null;
    this.spaces = new Map();
    this.tabs = new Map(); // tabId -> tab
    this.nextSpaceId = 1;
    this.nextTabId = 1;
    this.activeSpaceId = 0;
    this.contentBounds = { x: 0, y: 0, width: 1280, height: 760 };
    this.overlay = false; // chrome UI popover covers the page area
    this.sessionsReady = new Set();
    this.pushTimer = null;
    this.idleTimer = setInterval(() => this.#expireAgentActivity(), 2000);

    this.#addSpace({ id: 0, name: 'My Space', createdBy: 'user', ownership: 'user', partition: 'persist:craft-main' });
    this.library.on('changed', () => this.pushState());
  }

  // ===================================================================== window

  createWindow() {
    const settings = this.library.getSettings();
    const dark = settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors);
    this.win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 720,
      minHeight: 480,
      title: 'CraftOpenLite',
      show: false,
      backgroundColor: dark ? '#0f1320' : '#eef1f6',
      autoHideMenuBar: true,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      icon: path.join(__dirname, '..', '..', 'build', 'icons', '512x512.png'),
      webPreferences: {
        preload: this.preloads.chrome,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    this.win.loadFile(this.rendererFile);
    this.win.on('resize', () => this.layout());
    this.win.on('closed', () => {
      this.win = null;
    });
    return this.win;
  }

  #parkingWindow() {
    if (!this.parking || this.parking.isDestroyed()) {
      this.parking = new BrowserWindow({
        show: false,
        width: Math.max(800, this.contentBounds.width),
        height: Math.max(600, this.contentBounds.height),
        skipTaskbar: true,
        focusable: false,
        webPreferences: { backgroundThrottling: false, sandbox: true },
      });
    }
    return this.parking;
  }

  /** The tab currently on screen. */
  displayedTab() {
    const space = this.spaces.get(this.activeSpaceId);
    return space ? this.tabs.get(space.activeTabId) : null;
  }

  /** Put the displayed tab in the main window; park every other tab. */
  layout() {
    if (!this.win || this.win.isDestroyed()) return;
    const shown = this.overlay ? null : this.displayedTab();
    const b = this.contentBounds;
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents.isDestroyed()) continue;
      if (tab === shown) {
        if (tab.host !== 'main') {
          this.#detach(tab);
          this.win.contentView.addChildView(tab.view);
          tab.host = 'main';
        }
        tab.view.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) });
      } else {
        if (tab.host !== 'park') {
          this.#detach(tab);
          this.#parkingWindow().contentView.addChildView(tab.view);
          tab.host = 'park';
        }
        tab.view.setBounds({ x: 0, y: 0, width: Math.max(800, Math.round(b.width)), height: Math.max(600, Math.round(b.height)) });
      }
    }
  }

  #detach(tab) {
    try {
      if (tab.host === 'main' && this.win && !this.win.isDestroyed()) this.win.contentView.removeChildView(tab.view);
      if (tab.host === 'park' && this.parking && !this.parking.isDestroyed()) this.parking.contentView.removeChildView(tab.view);
    } catch {
      /* already detached */
    }
    tab.host = null;
  }

  setContentBounds(bounds) {
    this.contentBounds = bounds;
    this.layout();
  }

  /** Chrome UI popovers would hide behind the page view: swap in a still image while open. */
  async setOverlay(on) {
    // Requests can overlap (a popover opened and closed quickly). The newest
    // request wins: a slower "on" must not hide the page after an "off".
    const seq = (this.overlaySeq = (this.overlaySeq || 0) + 1);
    const tab = this.displayedTab();
    let image = null;
    if (on && tab && !this.overlay) {
      try {
        image = (await tab.view.webContents.capturePage()).toDataURL();
      } catch {
        image = null;
      }
      if (seq !== this.overlaySeq) return null;
    }
    this.overlay = Boolean(on);
    this.layout();
    return image;
  }

  // ===================================================================== sessions

  #ensureSession(partition) {
    if (this.sessionsReady.has(partition)) return;
    this.sessionsReady.add(partition);
    const ses = session.fromPartition(partition);
    registerInternalProtocol(ses);
    ses.on('will-download', (_event, item, wc) => {
      const tab = [...this.tabs.values()].find((t) => t.view.webContents === wc);
      const spaceId = tab ? tab.spaceId : 0;
      const { app } = require('electron');
      const dir = app.getPath('downloads');
      item.setSavePath(uniquePath(path.join(dir, item.getFilename())));
      this.library.trackDownload(item, spaceId);
      this.emit('download-started', { spaceId, filename: item.getFilename() });
    });
    ses.setPermissionRequestHandler((wc, permission, callback) => {
      // Agent spaces never get powerful permissions without the person.
      const tab = [...this.tabs.values()].find((t) => t.view.webContents === wc);
      const space = tab && this.spaces.get(tab.spaceId);
      const safe = ['clipboard-sanitized-write', 'fullscreen', 'notifications', 'pointerLock'];
      if (space && space.ownership === 'agent') return callback(safe.includes(permission));
      return callback(true);
    });
  }

  // ===================================================================== spaces

  #addSpace({ id, name, createdBy, ownership, partition, agent = null, runId = null }) {
    const space = {
      id,
      taskId: crypto.randomUUID(),
      name,
      createdBy,
      ownership,
      agent,
      agentKind: createdBy === 'user' ? 'user' : agentKind(agent),
      runId,
      partition,
      status: ownership === 'agent' ? 'running' : 'idle',
      message: '',
      agentActive: ownership === 'agent',
      lastAgentActivity: ownership === 'agent' ? Date.now() : 0,
      tabOrder: [],
      activeTabId: null,
      labels: new Map(), // label -> tabId
      nextLabel: 1,
      createdAt: Date.now(),
    };
    space.color = AGENT_COLORS[space.agentKind] || AGENT_COLORS.other;
    this.spaces.set(id, space);
    return space;
  }

  /** Find a space by numeric id or exact name. */
  findSpace(idOrName) {
    if (typeof idOrName === 'number' || /^\d+$/.test(String(idOrName))) {
      const s = this.spaces.get(Number(idOrName));
      if (s) return s;
    }
    for (const s of this.spaces.values()) if (s.name === idOrName) return s;
    return null;
  }

  requireSpace(idOrName) {
    const s = this.findSpace(idOrName);
    if (!s) throw new SpaceError('CRAFT_TASK_SPACE_NOT_FOUND', `Space ${JSON.stringify(idOrName)} does not exist (it may have been closed).`, 404);
    return s;
  }

  describeSpace(space) {
    const tabs = space.tabOrder.map((id) => this.tabs.get(id)).filter(Boolean);
    return {
      id: space.id,
      taskId: space.taskId,
      name: space.name,
      createdBy: space.createdBy,
      ownership: space.ownership,
      agent: space.agent,
      status: space.status,
      message: space.message,
      agentActive: space.agentActive,
      tabCount: tabs.length,
      recentTabTitles: tabs.slice(-5).map((t) => t.title || t.url),
    };
  }

  listSpaces() {
    return [...this.spaces.values()].map((s) => this.describeSpace(s));
  }

  /** The person makes a new Space of their own (separate cookies, own tabs). */
  createUserSpace(name) {
    const id = this.nextSpaceId++;
    const space = this.#addSpace({ id, name: name || `Space ${id}`, createdBy: 'user', ownership: 'user', partition: `persist:craft-user-${id}` });
    this.createTab(space, { url: NEW_TAB_URL, openedBy: 'user', activate: true });
    this.switchSpace(id);
    return this.describeSpace(space);
  }

  /** An agent asks for a new task Space. Starts with one blank Page labelled p1. */
  createAgentSpace(name, { agent = 'agent', runId = null } = {}) {
    const clean = String(name || '').trim();
    if (!clean) throw new SpaceError('CRAFT_TASK_SPACE_NAME_REQUIRED', 'A task space needs a name.', 400);
    const existing = this.findSpace(clean);
    if (existing && existing.name === clean) {
      throw new SpaceError(
        'CRAFT_TASK_SPACE_NAME_IN_USE',
        `A space named ${JSON.stringify(clean)} already exists (id ${existing.id}, ownership ${existing.ownership}). Use its id, or pick another name.`,
      );
    }
    const id = this.nextSpaceId++;
    const space = this.#addSpace({ id, name: clean, createdBy: 'agent', ownership: 'agent', partition: `craft-agent-${id}`, agent, runId });
    const tab = this.createTab(space, { url: 'about:blank', openedBy: 'agent', activate: true });
    this.#label(space, tab, 'p1');
    this.emit('toast', { kind: 'agent', text: `${agent} started “${clean}” in its own Space`, spaceId: id });
    this.pushState();
    return this.describeSpace(space);
  }

  #label(space, tab, label) {
    const l = label || `p${space.nextLabel}`;
    const n = /^p(\d+)$/.exec(l);
    if (n) space.nextLabel = Math.max(space.nextLabel, Number(n[1]) + 1);
    if (space.labels.has(l) && space.labels.get(l) !== tab.id) throw new SpaceError('CRAFT_PAGE_LABEL_IN_USE', `Page label ${l} is already used in space ${space.id}.`);
    for (const [k, v] of space.labels) if (v === tab.id) space.labels.delete(k);
    space.labels.set(l, tab.id);
    tab.label = l;
    return l;
  }

  claimSpace(idOrName, agent) {
    const space = this.requireSpace(idOrName);
    if (space.id === 0) throw new SpaceError('CRAFT_SPACE_PROTECTED', 'Space 0 is the person’s own Space; agents cannot claim it. Create a task space instead.', 403);
    if (space.ownership !== 'user') return this.describeSpace(space);
    space.ownership = 'agent';
    space.status = 'running';
    space.agent = agent || space.agent || 'agent';
    space.agentKind = agentKind(space.agent);
    space.color = AGENT_COLORS[space.agentKind] || AGENT_COLORS.other;
    space.labels.clear();
    for (const id of space.tabOrder) {
      const t = this.tabs.get(id);
      if (t) t.label = null;
    }
    this.touch(space);
    return this.describeSpace(space);
  }

  /** Agent hands control to the person (login, CAPTCHA, 2FA...). */
  handOff(idOrName, message = '') {
    const space = this.requireSpace(idOrName);
    if (space.ownership === 'user') return { done: false, skipped: 'user-owned' };
    space.ownership = 'agentDelegatedToUser';
    space.status = 'needsYou';
    space.message = message || 'The agent needs you to do something here.';
    space.agentActive = false;
    this.emit('toast', { kind: 'handoff', text: `${space.agent || 'Agent'} needs you in “${space.name}”`, spaceId: space.id });
    this.pushState();
    return { done: true };
  }

  /** Agent resumes control after the person finished (no ownership check, like the original). */
  takeOverByAgent(idOrName) {
    const space = this.requireSpace(idOrName);
    if (space.id === 0) throw new SpaceError('CRAFT_SPACE_PROTECTED', 'Space 0 belongs to the person.', 403);
    if (space.status === 'stopped') throw new SpaceError('CRAFT_TASK_SPACE_STOPPED', 'The person stopped this Space. Ask them before doing more.');
    if (space.ownership === 'user') throw new SpaceError('CRAFT_TASK_SPACE_USER_OWNED', `Space ${space.id} is owned by the person. Claim it only if they asked you to.`);
    space.ownership = 'agent';
    space.status = 'running';
    space.message = '';
    this.touch(space);
    return this.describeSpace(space);
  }

  /** The person presses "Take over" in the banner. */
  takeOverByUser(id) {
    const space = this.requireSpace(id);
    if (space.ownership === 'agent') {
      space.ownership = 'agentDelegatedToUser';
      space.status = 'userControl';
      space.agentActive = false;
      space.message = 'You took over. The agent waits until you hand it back.';
    }
    this.pushState();
  }

  /** The person presses "Hand back". */
  handBackToAgent(id) {
    const space = this.requireSpace(id);
    if (space.ownership === 'agentDelegatedToUser') {
      space.ownership = 'agent';
      space.status = 'running';
      space.message = '';
      this.touch(space);
    }
    this.emit('control-changed', space.id);
    this.pushState();
  }

  /** The person presses "Stop": the agent loses control; tabs stay for review. */
  stopSpace(id) {
    const space = this.requireSpace(id);
    if (space.id === 0) return;
    space.ownership = 'user';
    space.status = 'stopped';
    space.agentActive = false;
    space.message = 'Stopped by you.';
    space.labels.clear();
    for (const tid of space.tabOrder) {
      const t = this.tabs.get(tid);
      if (t) t.label = null;
    }
    this.emit('space-stopped', { spaceId: space.id, runId: space.runId });
    this.pushState();
  }

  /**
   * Agent finished. keep = labels of Pages to leave open for the person.
   * Without kept Pages (and without person-opened tabs) the space closes.
   */
  completeSpace(idOrName, keep = []) {
    const space = this.requireSpace(idOrName);
    if (space.id === 0) throw new SpaceError('CRAFT_SPACE_PROTECTED', 'Space 0 cannot be finished by an agent.', 403);
    const keepIds = new Set(keep.map((l) => space.labels.get(l)).filter(Boolean));
    for (const tid of [...space.tabOrder]) {
      const tab = this.tabs.get(tid);
      if (!tab) continue;
      if (keepIds.has(tid)) continue;
      if (tab.openedBy === 'user' || tab.openedBy === 'unknown') continue; // protected
      this.closeTab(tid, { force: true });
    }
    const remaining = space.tabOrder.map((t) => this.tabs.get(t)).filter(Boolean);
    const protectedTabs = remaining.filter((t) => !keepIds.has(t.id)).length;
    if (!remaining.length) {
      this.closeSpace(space.id);
      return { done: true, closed: true };
    }
    space.ownership = 'user';
    space.status = 'done';
    space.agentActive = false;
    space.message = keepIds.size ? 'Finished. Pages were kept for you.' : 'Finished.';
    space.labels.clear();
    for (const t of remaining) t.label = null;
    this.emit('toast', { kind: 'done', text: `${space.agent || 'Agent'} finished “${space.name}”`, spaceId: space.id });
    this.pushState();
    return { done: true, closed: false, keptPages: keepIds.size, protectedTabs };
  }

  closeSpace(id) {
    const space = this.requireSpace(id);
    if (space.id === 0) throw new SpaceError('CRAFT_SPACE_PROTECTED', 'Space 0 cannot be closed.', 403);
    for (const tid of [...space.tabOrder]) this.closeTab(tid, { force: true, keepSpace: true });
    this.spaces.delete(space.id);
    if (!space.partition.startsWith('persist:')) {
      session.fromPartition(space.partition).clearStorageData().catch(() => {});
    }
    this.sessionsReady.delete(space.partition);
    if (this.activeSpaceId === space.id) this.switchSpace(0);
    this.emit('space-closed', { spaceId: space.id, runId: space.runId });
    this.pushState();
    return { done: true };
  }

  switchSpace(id) {
    const space = this.requireSpace(id);
    this.activeSpaceId = space.id;
    if (!space.tabOrder.length) this.createTab(space, { url: NEW_TAB_URL, openedBy: 'user', activate: true });
    this.layout();
    this.pushState();
  }

  renameSpace(id, name) {
    const space = this.requireSpace(id);
    if (name && String(name).trim()) space.name = String(name).trim();
    this.pushState();
  }

  touch(space, message) {
    space.lastAgentActivity = Date.now();
    if (space.ownership === 'agent') {
      if (!space.agentActive) {
        space.agentActive = true;
        this.pushState();
      }
      if (message !== undefined) {
        space.message = message;
        this.pushState();
      }
    }
  }

  #expireAgentActivity() {
    let changed = false;
    for (const s of this.spaces.values()) {
      if (s.agentActive && Date.now() - s.lastAgentActivity > AGENT_IDLE_MS) {
        s.agentActive = false;
        changed = true;
      }
    }
    if (changed) this.pushState();
  }

  /** Throws unless an agent currently controls the space. */
  assertAgentControl(space) {
    if (space.status === 'stopped') throw new SpaceError('CRAFT_TASK_SPACE_STOPPED', 'The person stopped this Space. Do not retry; report what you have done so far.');
    if (space.ownership === 'agentDelegatedToUser') {
      throw new SpaceError('CRAFT_TASK_SPACE_USER_IN_CONTROL', `The person has control of space ${space.id}. Stop here and tell them; resume with takeOverTaskSpace(${space.id}) after they confirm.`);
    }
    if (space.ownership !== 'agent') {
      throw new SpaceError('CRAFT_TASK_SPACE_USER_OWNED', `Space ${space.id} belongs to the person. Claim it with claimTaskSpace(${space.id}) only if they asked.`);
    }
  }

  /** Long-poll until an agent controls the space again. */
  waitForControl(idOrName, timeout = CONTROL_WAIT_TIMEOUT_MS) {
    const space = this.requireSpace(idOrName);
    return new Promise((resolve, reject) => {
      const check = () => {
        const s = this.spaces.get(space.id);
        if (!s) return finish(reject, new SpaceError('CRAFT_TASK_SPACE_NOT_FOUND', 'The space was closed.', 404));
        if (s.status === 'stopped') return finish(reject, new SpaceError('CRAFT_TASK_SPACE_STOPPED', 'The person stopped this Space.'));
        if (s.ownership === 'agent') return finish(resolve, this.describeSpace(s));
        return null;
      };
      const finish = (fn, v) => {
        clearInterval(iv);
        clearTimeout(to);
        fn(v);
      };
      const iv = setInterval(check, 300);
      const to = setTimeout(() => finish(reject, new SpaceError('CRAFT_CONTROL_WAIT_TIMEOUT', 'Timed out waiting for control.', 408)), timeout);
      check();
    });
  }

  // ===================================================================== pages for agents

  spaceTabs(space) {
    return space.tabOrder
      .map((id) => this.tabs.get(id))
      .filter(Boolean)
      .map((t) => ({
        label: t.label || null,
        page: String(t.id),
        targetId: String(t.id),
        title: t.title,
        url: t.url,
        active: space.activeTabId === t.id,
        openedBy: t.openedBy,
      }));
  }

  managedPages(space) {
    return [...space.labels.entries()].map(([label, id]) => {
      const t = this.tabs.get(id);
      return { label, targetId: String(id), url: t ? t.url : '', title: t ? t.title : '', openedBy: t ? t.openedBy : 'agent' };
    });
  }

  pageByLabel(space, label) {
    const id = space.labels.get(label);
    const tab = id && this.tabs.get(id);
    if (!tab || tab.view.webContents.isDestroyed()) {
      throw new SpaceError('CRAFT_PAGE_NOT_FOUND', `Page ${label} does not exist in space ${space.id}. Known pages: ${[...space.labels.keys()].join(', ') || 'none'}.`, 404);
    }
    return tab;
  }

  newAgentPage(space, url = 'about:blank') {
    if (space.labels.size >= PAGE_BUDGET) {
      throw new SpaceError('CRAFT_PAGE_BUDGET_REACHED', `Space ${space.id} already has ${space.labels.size} Pages (budget ${PAGE_BUDGET}). Reuse a Page with goto() or close one.`);
    }
    const tab = this.createTab(space, { url, openedBy: 'agent', activate: true });
    const label = this.#label(space, tab);
    return { label, targetId: String(tab.id) };
  }

  adopt(space, targetId, as) {
    const tab = this.tabs.get(Number(targetId));
    if (!tab || tab.spaceId !== space.id) throw new SpaceError('CRAFT_PAGE_NOT_FOUND', `Tab ${targetId} is not in space ${space.id}.`, 404);
    if (tab.label) return { label: tab.label, targetId: String(tab.id) };
    if (space.labels.size >= PAGE_BUDGET) throw new SpaceError('CRAFT_PAGE_BUDGET_REACHED', `Page budget ${PAGE_BUDGET} reached.`);
    return { label: this.#label(space, tab, as), targetId: String(tab.id) };
  }

  release(space, label) {
    const id = space.labels.get(label);
    if (!id) return { released: false };
    space.labels.delete(label);
    const tab = this.tabs.get(id);
    if (tab) tab.label = null;
    return { released: true };
  }

  // ===================================================================== tabs

  createTab(space, { url = NEW_TAB_URL, openedBy = 'user', activate = true, openerTab = null } = {}) {
    this.#ensureSession(space.partition);
    const view = new WebContentsView({
      webPreferences: {
        partition: space.partition,
        preload: this.preloads.internal,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: true,
      },
    });
    view.setBackgroundColor('#ffffff');
    const tab = {
      id: this.nextTabId++,
      spaceId: space.id,
      view,
      label: null,
      openedBy,
      title: 'New Tab',
      url,
      favicon: null,
      loading: false,
      host: null,
      created: Date.now(),
    };
    this.tabs.set(tab.id, tab);
    const at = openerTab ? space.tabOrder.indexOf(openerTab.id) + 1 : space.tabOrder.length;
    space.tabOrder.splice(at > 0 ? at : space.tabOrder.length, 0, tab.id);
    if (activate || !space.activeTabId) space.activeTabId = tab.id;
    this.#wireTab(tab);
    view.webContents.loadURL(url).catch(() => {});
    this.layout();
    this.pushState();
    return tab;
  }

  #wireTab(tab) {
    const wc = tab.view.webContents;
    const update = () => this.pushState();
    wc.on('page-title-updated', (_e, title) => {
      tab.title = title;
      if (tab.spaceId === 0) this.library.updateHistoryTitle(tab.url, title);
      update();
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      tab.favicon = favicons && favicons[0];
      update();
    });
    wc.on('did-start-loading', () => {
      tab.loading = true;
      update();
    });
    wc.on('did-stop-loading', () => {
      tab.loading = false;
      update();
    });
    const nav = (_e, url) => {
      tab.url = url;
      if (url.startsWith('craft://')) tab.favicon = null;
      const space = this.spaces.get(tab.spaceId);
      if (space && space.createdBy === 'user' && space.ownership === 'user') this.library.addHistory(url, wc.getTitle());
      update();
    };
    wc.on('did-navigate', nav);
    wc.on('did-navigate-in-page', (e, url, isMainFrame) => {
      if (isMainFrame) nav(e, url);
    });
    wc.setWindowOpenHandler(({ url, disposition }) => {
      const space = this.spaces.get(tab.spaceId);
      if (!space) return { action: 'deny' };
      const background = disposition === 'background-tab';
      const child = this.createTab(space, {
        url,
        openedBy: tab.openedBy === 'agent' ? 'agent' : 'user',
        activate: !background,
        openerTab: tab,
      });
      // Popups opened by an agent's Page become managed Pages automatically.
      if (tab.label && space.ownership === 'agent' && space.labels.size < PAGE_BUDGET) {
        const label = this.#label(space, child);
        this.emit('popup', { spaceId: space.id, opener: tab.label, label, targetId: String(child.id) });
      }
      return { action: 'deny' };
    });
    wc.on('context-menu', (_e, params) => this.#contextMenu(tab, params));
    wc.on('found-in-page', (_e, result) => this.emit('found-in-page', result));
    wc.on('render-process-gone', () => {
      tab.title = 'Page crashed';
      update();
    });
  }

  #contextMenu(tab, params) {
    const wc = tab.view.webContents;
    const space = this.spaces.get(tab.spaceId);
    const items = [];
    if (params.linkURL) {
      items.push(
        { label: 'Open link in new tab', click: () => this.createTab(space, { url: params.linkURL, openedBy: 'user', activate: false, openerTab: tab }) },
        { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) },
        { label: 'Open link in system browser', click: () => shell.openExternal(params.linkURL) },
        { type: 'separator' },
      );
    }
    if (params.srcURL && params.mediaType === 'image') {
      items.push(
        { label: 'Open image in new tab', click: () => this.createTab(space, { url: params.srcURL, openedBy: 'user', openerTab: tab }) },
        { label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) },
        { label: 'Save image as…', click: () => wc.downloadURL(params.srcURL) },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
    } else if (params.selectionText) {
      const q = params.selectionText.trim().slice(0, 80);
      items.push(
        { role: 'copy' },
        { label: `Search for “${q.length > 30 ? `${q.slice(0, 30)}…` : q}”`, click: () => this.createTab(space, { url: this.library.toUrl(q), openedBy: 'user', openerTab: tab }) },
        { label: 'Ask the AI panel about this', click: () => this.emit('ui-command', { type: 'ask-panel', text: params.selectionText }) },
        { type: 'separator' },
      );
    }
    items.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
      { type: 'separator' },
      { label: 'View page source', click: () => this.createTab(space, { url: `view-source:${wc.getURL()}`, openedBy: 'user', openerTab: tab }) },
      { label: 'Inspect', click: () => wc.inspectElement(params.x, params.y) },
    );
    Menu.buildFromTemplate(items).popup({ window: this.win });
  }

  activateTab(id) {
    const tab = this.tabs.get(Number(id));
    if (!tab) return;
    const space = this.spaces.get(tab.spaceId);
    space.activeTabId = tab.id;
    if (this.activeSpaceId !== space.id) this.activeSpaceId = space.id;
    this.layout();
    this.pushState();
  }

  closeTab(id, { force = false, keepSpace = false } = {}) {
    const tab = this.tabs.get(Number(id));
    if (!tab) return;
    const space = this.spaces.get(tab.spaceId);
    if (!force && space && space.ownership === 'agent' && tab.label) {
      // The person can still close an agent's tab: drop its label first.
      space.labels.delete(tab.label);
    }
    const idx = space ? space.tabOrder.indexOf(tab.id) : -1;
    if (space) {
      space.tabOrder = space.tabOrder.filter((t) => t !== tab.id);
      if (tab.label) space.labels.delete(tab.label);
    }
    this.#detach(tab);
    this.tabs.delete(tab.id);
    try {
      tab.view.webContents.close();
    } catch {
      /* gone */
    }
    if (space && space.activeTabId === tab.id) {
      const next = space.tabOrder[Math.min(idx, space.tabOrder.length - 1)];
      space.activeTabId = next || null;
    }
    if (space && !space.tabOrder.length && !keepSpace) {
      if (space.id === 0 || space.createdBy === 'user') {
        this.createTab(space, { url: NEW_TAB_URL, openedBy: 'user', activate: true });
      } else if (space.ownership === 'agent') {
        // The SDK-owned blank tab keeps an agent space alive.
        this.createTab(space, { url: 'about:blank', openedBy: 'agent', activate: true });
      } else {
        this.closeSpace(space.id);
        return;
      }
    }
    this.layout();
    this.pushState();
  }

  /** Open a URL in the person's current tab (or a new tab). */
  openUrl(input, { newTab = false } = {}) {
    const url = this.library.toUrl(input);
    const space = this.spaces.get(this.activeSpaceId);
    const tab = this.displayedTab();
    if (newTab || !tab) return this.createTab(space, { url, openedBy: 'user', activate: true });
    tab.view.webContents.loadURL(url).catch(() => {});
    tab.url = url;
    this.pushState();
    return tab;
  }

  newUserTab(url = NEW_TAB_URL) {
    const space = this.spaces.get(this.activeSpaceId);
    return this.createTab(space, { url, openedBy: 'user', activate: true });
  }

  cycleTab(delta) {
    const space = this.spaces.get(this.activeSpaceId);
    const i = space.tabOrder.indexOf(space.activeTabId);
    const n = space.tabOrder.length;
    if (!n) return;
    this.activateTab(space.tabOrder[(i + delta + n) % n]);
  }

  moveTab(id, toIndex) {
    const tab = this.tabs.get(Number(id));
    if (!tab) return;
    const space = this.spaces.get(tab.spaceId);
    space.tabOrder = space.tabOrder.filter((t) => t !== tab.id);
    space.tabOrder.splice(Math.max(0, Math.min(toIndex, space.tabOrder.length)), 0, tab.id);
    this.pushState();
  }

  // ===================================================================== state for the UI

  snapshotState() {
    const tab = this.displayedTab();
    const wc = tab && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
    const settings = this.library.getSettings();
    const downloads = this.library.listDownloads();
    return {
      activeSpaceId: this.activeSpaceId,
      spaces: [...this.spaces.values()].map((s) => ({
        ...this.describeSpace(s),
        color: s.color,
        agentKind: s.agentKind,
        activeTabId: s.activeTabId,
        tabs: s.tabOrder
          .map((id) => this.tabs.get(id))
          .filter(Boolean)
          .map((t) => ({ id: t.id, title: t.title, url: t.url, favicon: t.favicon, loading: t.loading, label: t.label, openedBy: t.openedBy })),
      })),
      nav: wc
        ? {
            tabId: tab.id,
            url: tab.url,
            title: tab.title,
            loading: tab.loading,
            canGoBack: wc.navigationHistory.canGoBack(),
            canGoForward: wc.navigationHistory.canGoForward(),
            bookmarked: this.library.isBookmarked(tab.url),
            secure: tab.url.startsWith('https://') || tab.url.startsWith('craft://'),
          }
        : null,
      bookmarks: this.library.listBookmarks().filter((b) => !b.folder).slice(0, 60),
      bookmarkFolders: [...new Set(this.library.listBookmarks().map((b) => b.folder).filter(Boolean).map((f) => f.split('/')[0]))],
      downloads: {
        active: downloads.filter((d) => d.state === 'progressing').length,
        recent: downloads.slice(0, 6),
      },
      settings,
      pageBudget: PAGE_BUDGET,
    };
  }

  pushState() {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      if (this.win && !this.win.isDestroyed()) this.win.webContents.send('state', this.snapshotState());
      this.emit('state');
    }, 30);
  }

  /** URLs of the person's tabs, for restoring the session next time. */
  sessionUrls() {
    const space = this.spaces.get(0);
    return space.tabOrder.map((id) => this.tabs.get(id)).filter(Boolean).map((t) => t.url).filter((u) => !u.startsWith('about:'));
  }

  destroy() {
    clearInterval(this.idleTimer);
    if (this.parking && !this.parking.isDestroyed()) this.parking.destroy();
  }
}

function uniquePath(file) {
  const fs = require('node:fs');
  if (!fs.existsSync(file)) return file;
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  for (let i = 1; i < 1000; i += 1) {
    const candidate = `${base} (${i})${ext}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  return `${base}-${Date.now()}${ext}`;
}

module.exports = { Browser, SpaceError, PAGE_BUDGET, NEW_TAB_URL, AGENT_IDLE_MS, CONTROL_WAIT_TIMEOUT_MS, agentKind };
