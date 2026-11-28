// CraftOpenLite background worker.
// Keeps the channel to the helper, shows how many agents are working on the
// Space button and opens the Space Manager (Alt+S),
// and does the window and tab work only an extension can do.

const PORTS = Array.from({ length: 10 }, (_, i) => 47821 + i);
let ws = null;
let nextId = 1;
const pending = new Map();
let agentWindowIds = new Set();
let spaceList = [];


async function connect() {
  for (const port of PORTS) {
    try {
      const sock = await new Promise((resolve, reject) => {
        const s = new WebSocket(`ws://127.0.0.1:${port}/ui`);
        s.onopen = () => resolve(s);
        s.onerror = () => reject(new Error('no helper'));
      });
      ws = sock;
      ws.send(JSON.stringify({ hello: 'background' }));
      ws.onmessage = (e) => onMessage(JSON.parse(e.data));
      ws.onclose = () => {
        ws = null;
        setTimeout(connect, 1500);
      };
      chrome.storage.session.set({ helperPort: port }).catch(() => {});
      return;
    } catch {
      /* try the next port */
    }
  }
  setTimeout(connect, 2000);
}

function rpc(method, ...params) {
  if (!ws || ws.readyState !== 1) return Promise.reject(new Error('helper not connected'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function onMessage(msg) {
  if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
    return;
  }
  if (msg.event === 'spaces') return showSpaces(msg.data);
  if (msg.call) {
    try {
      const result = await CALLS[msg.call](msg.params || {});
      ws.send(JSON.stringify({ reply: msg.id, result: result === undefined ? null : result }));
    } catch (error) {
      ws.send(JSON.stringify({ reply: msg.id, error: String(error && error.message ? error.message : error) }));
    }
  }
}

/** CDP and the extension number windows differently, so Spaces are matched through their tabs. */
async function windowOfTarget(targetId) {
  const t = (await chrome.debugger.getTargets()).find((x) => x.id === targetId);
  if (!t || t.tabId === undefined) return null;
  const tab = await chrome.tabs.get(t.tabId).catch(() => null);
  return tab ? { tabId: tab.id, windowId: tab.windowId } : null;
}

async function showSpaces({ list = [], agents = 0 }) {
  spaceList = list;
  const ids = new Set();
  for (const s of list) {
    if (s.id === 0) continue;
    for (const target of s.targets || []) {
      const w = await windowOfTarget(target).catch(() => null);
      if (w) ids.add(w.windowId);
    }
  }
  agentWindowIds = ids;
  chrome.action.setBadgeText({ text: agents ? String(agents) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#1f1f1f' });
  chrome.action.setBadgeTextColor({ color: '#ffffff' });
  chrome.action.setTitle({ title: agents ? `Space (Alt+S) · ${agents} agent${agents > 1 ? 's' : ''} working` : 'Space (Alt+S)' });
}

async function personWindow() {
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const mine = wins.filter((w) => !agentWindowIds.has(w.id));
  return mine.find((w) => w.focused) || mine[0] || null;
}

async function targetIdForTab(tabId) {
  for (let i = 0; i < 40; i += 1) {
    const targets = await chrome.debugger.getTargets();
    const t = targets.find((x) => x.tabId === tabId);
    if (t) return t.id;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

const CALLS = {
  async focusWindow({ targetId }) {
    const w = await windowOfTarget(targetId);
    if (!w) return false;
    const win = await chrome.windows.get(w.windowId);
    await chrome.windows.update(w.windowId, win.state === 'minimized' ? { focused: true, state: 'normal' } : { focused: true });
    await chrome.tabs.update(w.tabId, { active: true });
    return true;
  },
  async focusPersonWindow() {
    const w = await personWindow();
    if (w) await chrome.windows.update(w.id, { focused: true, state: w.state === 'minimized' ? 'normal' : w.state });
    return true;
  },
  async createTab({ besideTargetId, url }) {
    const w = await windowOfTarget(besideTargetId);
    if (!w) throw new Error('Space window not found');
    const tab = await chrome.tabs.create({ windowId: w.windowId, url: url || 'about:blank', active: true });
    return { tabId: tab.id, targetId: await targetIdForTab(tab.id) };
  },
  async capturePersonTab() {
    const w = await personWindow();
    if (!w) return null;
    return chrome.tabs.captureVisibleTab(w.id, { format: 'jpeg', quality: 70 });
  },
};

// ------------------------------------------------------------------ Space Manager

async function openSpaceManager(fromWindowId) {
  const existing = (await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] }))
    .find((w) => w.tabs && w.tabs.some((t) => t.url && t.url.startsWith(chrome.runtime.getURL('spaces/'))));
  if (existing) {
    await chrome.windows.update(existing.id, { focused: true });
    return;
  }
  let from = null;
  try {
    from = fromWindowId ? await chrome.windows.get(fromWindowId) : await chrome.windows.getLastFocused();
  } catch {
    from = null;
  }
  const opts = { url: chrome.runtime.getURL(`spaces/spaces.html?from=${from ? from.id : ''}`), type: 'popup', focused: true };
  if (from && from.state === 'normal') Object.assign(opts, { left: from.left, top: from.top, width: from.width, height: from.height });
  else opts.state = 'maximized';
  await chrome.windows.create(opts);
}

chrome.action.onClicked.addListener((tab) => openSpaceManager(tab.windowId));

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-spaces') openSpaceManager(tab && tab.windowId);
});

// The person's active tab is what @tab means in the chat.
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  if (agentWindowIds.has(windowId)) return;
  const targetId = await targetIdForTab(tabId).catch(() => null);
  if (targetId) rpc('spaces:person-tab', targetId).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === 'open-spaces') {
    openSpaceManager(msg.windowId);
    reply(true);
  }
  return false;
});

// Outgoing traffic keeps the worker alive while the helper is connected.
setInterval(() => {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ ping: Date.now() }));
}, 20000);

connect();
