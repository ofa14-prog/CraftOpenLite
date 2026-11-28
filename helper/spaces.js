'use strict';
/**
 * Spaces on a real Chromium.
 *
 * Space 0 is the person's own browsing: every window they open. Each agent
 * task gets its own Space, which is its own Chromium window. Agent windows
 * start minimised, so they never take the screen; the Space Manager brings one
 * to the front when the person picks it.
 *
 * Ownership follows ego lite's task spaces:
 *   "user"                 the person owns it
 *   "agent"                an agent is in control
 *   "agentDelegatedToUser" the agent's Space, control temporarily with the person
 *
 * Inside an agent Space every page shows the control pill at the bottom
 * ("Agent is in control", Take over, Stop), like ego lite.
 */
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { CdpPage } = require('./page');
const { PILL_SOURCE } = require('./pill');

const PAGE_BUDGET = Number(process.env.CRAFT_BROWSER_PAGE_BUDGET) > 0 ? Number(process.env.CRAFT_BROWSER_PAGE_BUDGET) : 8;
const AGENT_IDLE_MS = 20000;
const CONTROL_WAIT_TIMEOUT_MS = 600000;

class SpaceError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class Spaces extends EventEmitter {
  constructor(cdp, { bridge } = {}) {
    super();
    this.cdp = cdp;
    this.bridge = bridge || null; // the extension, for tab placement and the person's thumbnails
    this.spaces = new Map();
    this.tabs = new Map(); // targetId -> tab
    this.nextSpaceId = 1;
    this.pendingAgentTargets = new Map(); // targetId -> spaceId (created by us, not yet seen)
    this.#addSpace({ id: 0, name: 'Space', createdBy: 'user', ownership: 'user' });
    setInterval(() => this.#expireAgentActivity(), 2000).unref();
    setInterval(() => this.#collectPillActions(), 400).unref();
  }

  async start() {
    this.cdp.on('Target.targetCreated', ({ targetInfo }) => this.#onTarget(targetInfo).catch(() => {}));
    this.cdp.on('Target.targetInfoChanged', ({ targetInfo }) => this.#onInfo(targetInfo));
    this.cdp.on('Target.targetDestroyed', ({ targetId }) => this.#onGone(targetId));
    this.cdp.on('Target.detachedFromTarget', ({ targetId }) => targetId && this.#onGone(targetId));
    await this.cdp.send('Target.setDiscoverTargets', { discover: true });
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    for (const info of targetInfos) await this.#onTarget(info).catch(() => {});
  }

  // ===================================================================== targets

  async #onTarget(info) {
    if (info.type !== 'page' || this.tabs.has(info.targetId)) return;
    if (/^(devtools|chrome-extension):/.test(info.url)) return;
    let spaceId = this.pendingAgentTargets.get(info.targetId);
    let openedBy = spaceId !== undefined ? 'agent' : 'user';
    if (spaceId === undefined && info.openerId && this.tabs.has(info.openerId)) {
      const opener = this.tabs.get(info.openerId);
      if (opener.spaceId !== 0) {
        spaceId = opener.spaceId;
        openedBy = 'agent';
      }
    }
    if (spaceId === undefined) {
      const windowId = await this.windowOf(info.targetId);
      const owner = [...this.spaces.values()].find((s) => s.windowId && s.windowId === windowId);
      spaceId = owner ? owner.id : 0;
      if (owner) openedBy = 'user';
    }
    this.pendingAgentTargets.delete(info.targetId);
    const space = this.spaces.get(spaceId) || this.spaces.get(0);
    const page = new CdpPage(this.cdp, info.targetId, info);
    const tab = { id: info.targetId, spaceId: space.id, label: null, openedBy, view: { webContents: page } };
    Object.defineProperty(tab, 'url', { get: () => page.url, enumerable: true });
    Object.defineProperty(tab, 'title', { get: () => page.title, enumerable: true });
    this.tabs.set(info.targetId, tab);
    space.tabOrder.push(tab.id);
    space.activeTabId = tab.id;
    if (space.id !== 0) {
      await page.attach();
      await this.#preparePill(tab);
      page.on('did-finish-load', () => this.#renderPill(tab));
      if (space.ownership === 'agent' && openedBy === 'agent' && !space.labels.size) this.#label(space, tab, 'p1');
      else if (openedBy === 'agent' && info.openerId && space.labels.size < PAGE_BUDGET) {
        this.#label(space, tab);
        this.emit('popup', { spaceId: space.id, label: tab.label, targetId: tab.id, opener: this.tabs.get(info.openerId) && this.tabs.get(info.openerId).label });
      }
    }
    this.#changed();
  }

  #onInfo(info) {
    const tab = this.tabs.get(info.targetId);
    if (!tab) return;
    const page = tab.view.webContents;
    page.title = info.title;
    if (info.url) page.url = info.url;
    this.#changed();
  }

  #onGone(targetId) {
    const tab = this.tabs.get(targetId);
    if (!tab) return;
    tab.view.webContents.markDestroyed();
    this.tabs.delete(targetId);
    const space = this.spaces.get(tab.spaceId);
    if (space) {
      space.tabOrder = space.tabOrder.filter((t) => t !== targetId);
      if (tab.label) space.labels.delete(tab.label);
      if (space.activeTabId === targetId) space.activeTabId = space.tabOrder[space.tabOrder.length - 1] || null;
      if (space.id !== 0 && !space.tabOrder.length && !space.closing) {
        this.spaces.delete(space.id);
        this.emit('space-closed', { spaceId: space.id, runId: space.runId });
      }
    }
    this.#changed();
  }

  async windowOf(targetId) {
    try {
      return (await this.cdp.send('Browser.getWindowForTarget', { targetId })).windowId;
    } catch {
      return null;
    }
  }

  // ===================================================================== spaces

  #addSpace({ id, name, createdBy, ownership, agent = null, runId = null, windowId = null }) {
    const space = {
      id,
      taskId: crypto.randomUUID(),
      name,
      createdBy,
      ownership,
      agent,
      runId,
      windowId,
      status: ownership === 'agent' ? 'running' : 'idle',
      message: '',
      agentActive: ownership === 'agent',
      lastAgentActivity: ownership === 'agent' ? Date.now() : 0,
      tabOrder: [],
      activeTabId: null,
      labels: new Map(),
      nextLabel: 1,
      createdAt: Date.now(),
    };
    this.spaces.set(id, space);
    return space;
  }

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
      windowId: space.windowId,
      targets: space.tabOrder.slice(),
      tabCount: tabs.length,
      recentTabTitles: tabs.slice(-5).map((t) => t.title || t.url),
    };
  }

  listSpaces() {
    return [...this.spaces.values()].map((s) => this.describeSpace(s));
  }

  async #newWindow(url) {
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true });
    const windowId = await this.windowOf(targetId);
    if (windowId) await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } }).catch(() => {});
    if (url && url !== 'about:blank') this.cdp.send('Target.attachToTarget', { targetId, flatten: true }).then(({ sessionId }) => this.cdp.send('Page.navigate', { url }, sessionId)).catch(() => {});
    return { targetId, windowId };
  }

  /** The person makes a new Space: a fresh window of their own. */
  async createUserSpace(name) {
    const id = this.nextSpaceId++;
    const space = this.#addSpace({ id, name: name || 'Space', createdBy: 'user', ownership: 'user' });
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'chrome://newtab/', newWindow: true });
    space.windowId = await this.windowOf(targetId);
    const t = await this.#waitForTab(targetId);
    if (t && t.spaceId !== id) this.#moveTab(t, space, 'user');
    this.#changed();
    return this.describeSpace(space);
  }

  /** An agent asks for a new task Space. It starts with one blank Page labelled p1. */
  async createAgentSpace(name, { agent = 'agent', runId = null } = {}) {
    const clean = String(name || '').trim();
    if (!clean) throw new SpaceError('CRAFT_TASK_SPACE_NAME_REQUIRED', 'A task space needs a name.', 400);
    const existing = this.findSpace(clean);
    if (existing && existing.name === clean) {
      throw new SpaceError('CRAFT_TASK_SPACE_NAME_IN_USE', `A space named ${JSON.stringify(clean)} already exists (id ${existing.id}, ownership ${existing.ownership}). Use its id, or pick another name.`);
    }
    const id = this.nextSpaceId++;
    const space = this.#addSpace({ id, name: clean, createdBy: 'agent', ownership: 'agent', agent, runId });
    const placeholder = `about:blank#craft-space-${id}`;
    const created = this.#newWindow(placeholder);
    const { targetId, windowId } = await created;
    space.windowId = windowId;
    this.pendingAgentTargets.set(targetId, id);
    const t = await this.#waitForTab(targetId);
    if (t && t.spaceId !== id) this.#moveTab(t, space, 'agent');
    if (t && !t.label) this.#label(space, t, 'p1');
    this.emit('toast', { kind: 'agent', text: `${agent} started “${clean}” in its own Space`, spaceId: id });
    this.#changed();
    return this.describeSpace(space);
  }

  #moveTab(tab, space, openedBy) {
    const from = this.spaces.get(tab.spaceId);
    if (from) from.tabOrder = from.tabOrder.filter((t) => t !== tab.id);
    tab.spaceId = space.id;
    tab.openedBy = openedBy;
    space.tabOrder.push(tab.id);
    space.activeTabId = tab.id;
    tab.view.webContents.attach().then(() => this.#preparePill(tab)).catch(() => {});
  }

  async #waitForTab(targetId, ms = 5000) {
    const end = Date.now() + ms;
    while (!this.tabs.has(targetId) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    const tab = this.tabs.get(targetId);
    if (tab) await tab.view.webContents.attach().catch(() => {});
    return tab;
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
    space.labels.clear();
    for (const id of space.tabOrder) {
      const t = this.tabs.get(id);
      if (t) t.label = null;
    }
    this.touch(space);
    return this.describeSpace(space);
  }

  handOff(idOrName, message = '') {
    const space = this.requireSpace(idOrName);
    if (space.ownership === 'user') return { done: false, skipped: 'user-owned' };
    space.ownership = 'agentDelegatedToUser';
    space.status = 'needsYou';
    space.message = message || 'The agent needs you to do something here.';
    space.agentActive = false;
    this.emit('toast', { kind: 'handoff', text: `${space.agent || 'Agent'} needs you in “${space.name}”`, spaceId: space.id });
    this.#changed();
    return { done: true };
  }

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

  takeOverByUser(id) {
    const space = this.requireSpace(id);
    if (space.ownership === 'agent') {
      space.ownership = 'agentDelegatedToUser';
      space.status = 'userControl';
      space.agentActive = false;
      space.message = 'You have control. The agent waits until you hand it back.';
    }
    this.#changed();
  }

  handBackToAgent(id) {
    const space = this.requireSpace(id);
    if (space.ownership === 'agentDelegatedToUser') {
      space.ownership = 'agent';
      space.status = 'running';
      space.message = '';
      this.touch(space);
    }
    this.#changed();
  }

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
    this.#changed();
  }

  async completeSpace(idOrName, keep = []) {
    const space = this.requireSpace(idOrName);
    if (space.id === 0) throw new SpaceError('CRAFT_SPACE_PROTECTED', 'Space 0 cannot be finished by an agent.', 403);
    const keepIds = new Set(keep.map((l) => space.labels.get(l)).filter(Boolean));
    const closeIds = space.tabOrder.filter((tid) => {
      const tab = this.tabs.get(tid);
      return tab && !keepIds.has(tid) && tab.openedBy === 'agent';
    });
    if (closeIds.length === space.tabOrder.length) {
      await this.closeSpace(space.id);
      return { done: true, closed: true };
    }
    for (const tid of closeIds) await this.closeTab(tid);
    space.ownership = 'user';
    space.status = 'done';
    space.agentActive = false;
    space.message = keepIds.size ? 'Finished. Pages were kept for you.' : 'Finished.';
    space.labels.clear();
    for (const tid of space.tabOrder) {
      const t = this.tabs.get(tid);
      if (t) t.label = null;
    }
    this.emit('toast', { kind: 'done', text: `${space.agent || 'Agent'} finished “${space.name}”`, spaceId: space.id });
    this.#changed();
    return { done: true, closed: false, keptPages: keepIds.size };
  }

  async closeSpace(id) {
    const space = this.requireSpace(id);
    if (space.id === 0) throw new SpaceError('CRAFT_SPACE_PROTECTED', 'Space 0 cannot be closed.', 403);
    space.closing = true;
    for (const tid of [...space.tabOrder]) await this.closeTab(tid);
    this.spaces.delete(space.id);
    this.emit('space-closed', { spaceId: space.id, runId: space.runId });
    this.#changed();
    return { done: true };
  }

  /** Bring a Space's window to the front. */
  async switchSpace(id) {
    const space = this.requireSpace(id);
    if (space.id === 0) {
      if (this.bridge) await this.bridge.call('focusPersonWindow').catch(() => {});
      return { shown: true };
    }
    if (space.windowId) {
      // Open the Space where the person's window is, at the same size.
      const person = this.personTab();
      const ref = person ? await this.cdp.send('Browser.getWindowForTarget', { targetId: person.id }).catch(() => null) : null;
      await this.cdp.send('Browser.setWindowBounds', { windowId: space.windowId, bounds: { windowState: 'normal' } }).catch(() => {});
      await new Promise((r) => setTimeout(r, 250));
      const b = ref && ref.bounds;
      const bounds = b && b.windowState === 'normal' ? { left: b.left, top: b.top, width: b.width, height: b.height } : { windowState: b && b.windowState === 'fullscreen' ? 'fullscreen' : 'maximized' };
      await this.cdp.send('Browser.setWindowBounds', { windowId: space.windowId, bounds }).catch(() => {});
    }
    if (space.activeTabId) await this.cdp.send('Target.activateTarget', { targetId: space.activeTabId }).catch(() => {});
    if (this.bridge && space.activeTabId) await this.bridge.call('focusWindow', { targetId: space.activeTabId }).catch(() => {});
    return { shown: true };
  }

  renameSpace(id, name) {
    const space = this.requireSpace(id);
    if (name && String(name).trim()) space.name = String(name).trim();
    this.#changed();
  }

  touch(space, message) {
    space.lastAgentActivity = Date.now();
    if (space.ownership === 'agent') {
      if (!space.agentActive) {
        space.agentActive = true;
        this.#changed();
      }
      if (message !== undefined) {
        space.message = message;
        this.#changed();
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
    if (changed) this.#changed();
  }

  assertAgentControl(space) {
    if (space.status === 'stopped') throw new SpaceError('CRAFT_TASK_SPACE_STOPPED', 'The person stopped this Space. Do not retry; report what you have done so far.');
    if (space.ownership === 'agentDelegatedToUser') {
      throw new SpaceError('CRAFT_TASK_SPACE_USER_IN_CONTROL', `The person has control of space ${space.id}. Stop here and tell them; resume with takeOverTaskSpace(${space.id}) after they confirm.`);
    }
    if (space.ownership !== 'agent') {
      throw new SpaceError('CRAFT_TASK_SPACE_USER_OWNED', `Space ${space.id} belongs to the person. Claim it with claimTaskSpace(${space.id}) only if they asked.`);
    }
  }

  waitForControl(idOrName, timeout = CONTROL_WAIT_TIMEOUT_MS) {
    const space = this.requireSpace(idOrName);
    return new Promise((resolve, reject) => {
      const finish = (fn, v) => {
        clearInterval(iv);
        clearTimeout(to);
        fn(v);
      };
      const check = () => {
        const s = this.spaces.get(space.id);
        if (!s) return finish(reject, new SpaceError('CRAFT_TASK_SPACE_NOT_FOUND', 'The space was closed.', 404));
        if (s.status === 'stopped') return finish(reject, new SpaceError('CRAFT_TASK_SPACE_STOPPED', 'The person stopped this Space.'));
        if (s.ownership === 'agent') return finish(resolve, this.describeSpace(s));
        return null;
      };
      const iv = setInterval(check, 300);
      const to = setTimeout(() => finish(reject, new SpaceError('CRAFT_CONTROL_WAIT_TIMEOUT', 'Timed out waiting for control.', 408)), timeout);
      check();
    });
  }

  // ===================================================================== pages for agents

  spaceTabs(space) {
    return space.tabOrder.map((id) => this.tabs.get(id)).filter(Boolean).map((t) => ({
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

  async newAgentPage(space, url = 'about:blank') {
    if (space.labels.size >= PAGE_BUDGET) {
      throw new SpaceError('CRAFT_PAGE_BUDGET_REACHED', `Space ${space.id} already has ${space.labels.size} Pages (budget ${PAGE_BUDGET}). Reuse a Page with goto() or close one.`);
    }
    let targetId = null;
    if (this.bridge && space.tabOrder.length) {
      const res = await this.bridge.call('createTab', { besideTargetId: space.tabOrder[0], url: 'about:blank' }).catch(() => null);
      targetId = res && res.targetId;
    }
    if (!targetId) {
      const { targetId: t } = await this.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true });
      targetId = t;
    }
    this.pendingAgentTargets.set(targetId, space.id);
    let tab = await this.#waitForTab(targetId);
    if (!tab) throw new SpaceError('CRAFT_PAGE_NOT_FOUND', 'The new page did not appear.', 500);
    if (tab.spaceId !== space.id) this.#moveTab(tab, space, 'agent');
    tab = this.tabs.get(targetId);
    const label = tab.label || this.#label(space, tab);
    this.#changed();
    return { label, targetId: String(tab.id) };
  }

  adopt(space, targetId, as) {
    const tab = this.tabs.get(String(targetId));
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

  async closeTab(id) {
    await this.cdp.send('Target.closeTarget', { targetId: String(id) }).catch(() => {});
  }

  async activateTab(id) {
    const tab = this.tabs.get(String(id));
    if (!tab) return;
    const space = this.spaces.get(tab.spaceId);
    if (space) space.activeTabId = tab.id;
    await this.cdp.send('Target.activateTarget', { targetId: tab.id }).catch(() => {});
  }

  /** The newest page in the person's own Space, for @tab. */
  personTab() {
    const s0 = this.spaces.get(0);
    const id = s0.activeTabId || s0.tabOrder[s0.tabOrder.length - 1];
    return id ? this.tabs.get(id) : null;
  }

  async setPersonActiveTab(targetId) {
    const tab = this.tabs.get(targetId);
    if (tab && tab.spaceId === 0) this.spaces.get(0).activeTabId = targetId;
  }

  /** A small picture of each Space's active page, for the Space Manager. */
  async thumbnail(spaceId) {
    const space = this.requireSpace(spaceId);
    if (space.id === 0 && this.bridge) {
      const shot = await this.bridge.call('capturePersonTab').catch(() => null);
      if (shot) return shot;
    }
    const tab = space.activeTabId && this.tabs.get(space.activeTabId);
    if (!tab) return null;
    const page = tab.view.webContents;
    await page.attach().catch(() => {});
    return page.thumbnail().catch(() => null);
  }

  // ===================================================================== control pill

  async #preparePill(tab) {
    const page = tab.view.webContents;
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: PILL_SOURCE }).catch(() => {});
    await this.#renderPill(tab);
  }

  #pillState(space) {
    const working = space.ownership === 'agent';
    return {
      spaceId: space.id,
      task: space.name,
      agent: space.agent || 'Agent',
      mode: space.status === 'stopped' || space.status === 'done' || space.ownership === 'user' ? 'off' : working ? 'agent' : space.status === 'needsYou' ? 'needsYou' : 'user',
      message: space.message,
    };
  }

  async #renderPill(tab) {
    const space = this.spaces.get(tab.spaceId);
    if (!space || space.id === 0) return;
    const state = JSON.stringify(this.#pillState(space));
    await tab.view.webContents.send('Runtime.evaluate', { expression: `${PILL_SOURCE};window.__craftPill && window.__craftPill(${state})` }).catch(() => {});
  }

  /** Take over / Hand back / Stop pressed in a page's control pill. */
  async #collectPillActions() {
    if (this.collecting) return;
    this.collecting = true;
    try {
      for (const space of this.spaces.values()) {
        if (space.id === 0 || space.ownership === 'user') continue;
        const tab = space.activeTabId && this.tabs.get(space.activeTabId);
        if (!tab || !tab.view.webContents.sessionId) continue;
        const res = await tab.view.webContents.send('Runtime.evaluate', {
          expression: '(() => { const q = window.__craftPillQueue || []; window.__craftPillQueue = []; return q; })()',
          returnByValue: true,
        }, 2000).catch(() => null);
        const queue = res && res.result && Array.isArray(res.result.value) ? res.result.value : [];
        for (const msg of queue) {
          if (Number(msg.spaceId) !== space.id) continue;
          if (msg.action === 'takeover') this.takeOverByUser(space.id);
          else if (msg.action === 'handback') this.handBackToAgent(space.id);
          else if (msg.action === 'stop') this.stopSpace(space.id);
        }
      }
    } finally {
      this.collecting = false;
    }
  }

  #changed() {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      for (const space of this.spaces.values()) {
        if (space.id === 0) continue;
        for (const tid of space.tabOrder) {
          const tab = this.tabs.get(tid);
          if (tab) this.#renderPill(tab);
        }
      }
      this.emit('changed', this.listSpaces());
    }, 60);
  }

  agentCount() {
    return [...this.spaces.values()].filter((s) => s.id !== 0 && s.ownership === 'agent').length;
  }
}

module.exports = { Spaces, SpaceError, PAGE_BUDGET, AGENT_IDLE_MS, CONTROL_WAIT_TIMEOUT_MS };
