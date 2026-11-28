// Chat sidebar: Claude Code, Codex, Antigravity and OpenCode, on ego lite's chat design.
import { call, on } from '../lib/rpc.js';
import { icon } from '../lib/icons.js';
import { AGENTS, modelName, modelLogo, logo } from '../lib/models.js';

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
  return n;
};
const uid = () => crypto.randomUUID();

const MODES = [
  { id: 'safe', name: 'Ask for approval', desc: 'Reads files and browses in its own Space. Asks before anything else.' },
  { id: 'edit', name: 'Edit files', desc: 'Can change files in the working folder.' },
  { id: 'full', name: 'Full access', desc: 'Runs any command without asking.' },
];
const LOCAL = {
  model: 'Choose the agent and model',
  clear: 'Start this chat over',
  new: 'New chat',
  cost: 'Tokens and cost of this chat',
  history: 'Chat history',
  export: 'Copy this chat as Markdown',
  help: 'What this sidebar can do',
};

const S = {
  info: null,
  backends: [],
  models: new Map(),
  commands: new Map(),
  chat: null,
  chats: new Map(), // id -> chat object kept in memory while open or running
  runs: new Map(), // runId -> { chatId, msgId }
  mentions: [],
  stick: true,
  ac: null,
};

// ------------------------------------------------------------------ setup
function mountIcons() {
  $('btn-history').append(icon('history'));
  $('btn-new').append(icon('newChat'));
  $('btn-search').append(icon('search'));
  $('btn-history-close').append(icon('history'));
  $('to-bottom').append(icon('down'));
  $('btn-context').append(icon('attach'));
  $('btn-slash').append(icon('slash'));
  $('btn-shot').append(icon('screenshot'));
  $('btn-mode').append(icon('hand'));
}

async function init() {
  mountIcons();
  S.info = await call('ui:info');
  S.backends = await call('agent:backends');
  const prefs = (await chrome.storage.local.get('chatPrefs')).chatPrefs || {};
  S.prefs = { backend: 'claude', model: 'default', mode: 'safe', cwd: S.info.home, ...prefs };
  const { lastChat } = await chrome.storage.local.get('lastChat');
  const chat = lastChat && (await call('chats:get', lastChat));
  if (chat) openChat(chat);
  else await newChat();
  wire();
}

function savePrefs() {
  const c = S.chat;
  S.prefs = { backend: c.backend, model: c.model, mode: c.mode || 'safe', cwd: c.cwd };
  chrome.storage.local.set({ chatPrefs: S.prefs });
}

async function newChat() {
  const chat = await call('chats:create', { backend: S.prefs.backend, model: S.prefs.model, cwd: S.prefs.cwd });
  chat.mode = S.prefs.mode;
  openChat(chat);
}

function openChat(chat) {
  const live = S.chats.get(chat.id);
  S.chat = live || chat;
  S.chats.set(S.chat.id, S.chat);
  S.mentions = [];
  chrome.storage.local.set({ lastChat: S.chat.id });
  $('history').hidden = true;
  renderAll();
  scrollToBottom(true);
}

async function persist(chat) {
  const saved = await call('chats:save', strip(chat)).catch(() => null);
  if (saved) chat.updated = saved.updated;
}

function strip(chat) {
  return { ...chat, messages: chat.messages.map((m) => ({ ...m })) };
}

// ------------------------------------------------------------------ rendering
function renderAll() {
  renderThread();
  renderBar();
  renderChips();
  updateSend();
}

function renderThread() {
  const t = $('thread');
  const msgs = S.chat.messages;
  if (!msgs.length) {
    t.replaceChildren(el('div', { class: 'empty' }, ''));
    return;
  }
  t.replaceChildren(...msgs.map((m, i) => messageNode(m, i === msgs.length - 1)));
}

function messageNode(m, last) {
  if (m.role === 'user') {
    return el('div', { class: 'msg user', 'data-id': m.id },
      m.mentions && m.mentions.length ? el('div', { class: 'ctx' }, m.mentions.map((x) => el('span', {}, x.label))) : null,
      el('div', { class: 'bubble' }, m.content));
  }
  const node = el('div', { class: `msg assistant${last ? ' last' : ''}`, 'data-id': m.id });
  paintAssistant(node, m);
  return node;
}

function seconds(m) {
  const end = m.ended || Date.now();
  return Math.max(1, Math.round((end - (m.started || end)) / 1000));
}

function paintAssistant(node, m) {
  const running = m.status === 'streaming';
  const hasWork = m.thinking || (m.tools && m.tools.length) || running;
  const kids = [];
  if (hasWork) {
    const open = node.querySelector('.work.open') ? ' open' : '';
    const label = running
      ? el('span', { class: 'shimmer' }, m.tools && m.tools.length ? `Working for ${seconds(m)}s` : 'Thinking')
      : el('span', {}, `Worked for ${seconds(m)}s`);
    const head = el('button', { class: 'work-head', type: 'button', onclick: () => node.querySelector('.work').classList.toggle('open') }, label, running ? null : icon('chevron', 16));
    const body = el('div', { class: 'work-body' },
      m.thinking ? el('div', { class: 'thought' }, m.thinking) : null,
      (m.tools || []).map((t) => stepNode(t)));
    kids.push(el('div', { class: `work${running ? ' live' : ''}${open}` }, head, body));
  }
  const prose = el('div', { class: 'prose' });
  renderProse(prose, m.content || '', running);
  if (m.content || !running) kids.push(prose);
  if (m.error) kids.push(el('div', { class: 'msg-error' }, m.error));
  if (!running) {
    const u = m.usage;
    kids.push(el('div', { class: 'actions' },
      el('button', { type: 'button', title: 'Copy', onclick: () => navigator.clipboard.writeText(m.content || '') }, icon('copy', 18)),
      el('button', { type: 'button', title: 'Retry', onclick: () => retry(m) }, icon('retry', 18)),
      u ? el('span', { class: 'meta' }, `${modelName(m.model)} · ${fmt(u.inputTokens)} in · ${fmt(u.outputTokens)} out${u.costUsd ? ` · $${u.costUsd.toFixed(4)}` : ''}`) : el('span', { class: 'meta' }, modelName(m.model))));
  }
  node.replaceChildren(...kids);
  if (S.find && S.find.q) highlightFind();
}

function stepNode(t) {
  const name = { Bash: 'Ran', shell: 'Ran', Read: 'Read', Write: 'Wrote', Edit: 'Edited', 'edit files': 'Edited', Grep: 'Searched', Glob: 'Listed', 'web search': 'Searched the web', plan: 'Planned' }[t.name] || t.name;
  let summary = '';
  try {
    const input = typeof t.input === 'string' && t.input.trim().startsWith('{') ? JSON.parse(t.input) : t.input;
    summary = typeof input === 'object' && input ? (input.command || input.file_path || input.path || input.pattern || input.query || input.url || JSON.stringify(input)) : String(input || '');
  } catch {
    summary = String(t.input || '');
  }
  summary = summary.split('\n')[0].slice(0, 200);
  const node = el('div', { class: `step${t.status === 'error' ? ' err' : ''}` },
    el('div', { class: 'step-row', onclick: () => node.classList.toggle('open') }, el('b', {}, t.status === 'running' ? `${name}…` : name), el('code', {}, summary)),
    el('div', { class: 'step-out' }, [String(t.input || '').trim(), t.output ? `\n\n${t.output}` : ''].join('')));
  return node;
}

/** Markdown, then fade in what arrived since the last paint (Gemini/ChatGPT style). */
function renderProse(node, text, streaming) {
  const prev = node.dataset.len ? Number(node.dataset.len) : 0;
  node.innerHTML = window.Markdown.render(text);
  node.dataset.len = String(text.length);
  node.querySelectorAll('.copy-btn').forEach((b) => b.addEventListener('click', () => {
    navigator.clipboard.writeText(b.closest('.code-block').querySelector('code').innerText);
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = 'Copy'; }, 1200);
  }));
  node.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noreferrer'; });
  if (streaming) {
    const blocks = node.children;
    if (blocks.length) blocks[blocks.length - 1].classList.add('caret');
    if (text.length > prev && blocks.length) blocks[blocks.length - 1].classList.add('fresh');
  }
}

function updateMessage(m) {
  const node = $('thread').querySelector(`.msg[data-id="${m.id}"]`);
  if (!node) return renderThread();
  // Keep the open/closed state of the work section and only repaint the answer while text streams.
  const prose = node.querySelector('.prose');
  if (prose && m.status === 'streaming' && !m._structure) {
    renderProse(prose, m.content || '', true);
    const label = node.querySelector('.work-head span');
    if (label) label.textContent = m.tools && m.tools.length ? `Working for ${seconds(m)}s` : 'Thinking';
  } else {
    m._structure = false;
    paintAssistant(node, m);
  }
  if (S.stick) scrollToBottom();
}

const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0));

function renderBar() {
  const c = S.chat;
  const b = S.backends.find((x) => x.id === c.backend);
  const btn = $('btn-model');
  btn.replaceChildren(logo(c.model && c.model !== 'default' ? modelLogo(c.model, c.backend) : AGENTS[c.backend].logo, 16),
    el('span', {}, c.model && c.model !== 'default' ? modelName(c.model) : AGENTS[c.backend].name), icon('chevron', 16));
  btn.title = `${AGENTS[c.backend].name}${b && b.version ? ` ${b.version}` : ''} · ${c.model || 'default'} · ${c.cwd || ''}`;
  $('btn-mode').classList.toggle('on', (c.mode || 'safe') !== 'safe');
  $('btn-mode').title = `Action approval mode: ${MODES.find((x) => x.id === (c.mode || 'safe')).name}`;
}

function renderChips() {
  $('chips').replaceChildren(...S.mentions.map((mn, i) => el('span', { class: 'chip', title: mn.title || mn.label },
    el('span', {}, mn.label), el('button', { type: 'button', 'aria-label': 'Remove', onclick: () => { S.mentions.splice(i, 1); renderChips(); } }, icon('close', 14)))));
}

function running(chat = S.chat) {
  return chat.messages.some((m) => m.status === 'streaming');
}

function updateSend() {
  const btn = $('btn-send');
  const busy = running();
  btn.classList.toggle('stop', busy);
  btn.replaceChildren(icon(busy ? 'stop' : 'send', busy ? 16 : 20));
  btn.disabled = !busy && !$('input').value.trim();
  btn.setAttribute('aria-label', busy ? 'Stop' : 'Send');
}

// ------------------------------------------------------------------ scrolling
let lastTop = 0;
function onScroll() {
  const s = $('scroll');
  const near = s.scrollHeight - s.scrollTop - s.clientHeight < 60;
  if (near) S.stick = true;
  else if (s.scrollTop < lastTop - 2) S.stick = false;
  lastTop = s.scrollTop;
  $('to-bottom').hidden = near;
}
function scrollToBottom(instant) {
  const s = $('scroll');
  if (instant) s.scrollTop = s.scrollHeight;
  else s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' });
}

// ------------------------------------------------------------------ sending
async function send() {
  const input = $('input');
  const text = input.value.trim();
  if (running()) return stop();
  if (!text) return;
  const local = /^\/(\w+)\s*(.*)$/.exec(text);
  if (local && LOCAL[local[1]]) {
    input.value = '';
    autosize();
    return runLocal(local[1], local[2]);
  }
  input.value = '';
  autosize();
  const chat = S.chat;
  const user = { id: uid(), role: 'user', content: text, mentions: S.mentions.slice(), created: Date.now() };
  S.mentions = [];
  renderChips();
  if (chat.title === 'New chat') chat.title = text.replace(/\s+/g, ' ').slice(0, 60);
  chat.messages.push(user);
  await startTurn(chat, user);
}

async function startTurn(chat, user, fork = false) {
  const msg = { id: uid(), role: 'assistant', content: '', thinking: '', tools: [], status: 'streaming', backend: chat.backend, model: chat.model, started: Date.now(), created: Date.now() };
  chat.messages.push(msg);
  S.stick = true;
  if (chat === S.chat) {
    renderThread();
    scrollToBottom();
    updateSend();
  }
  tick(chat, msg);
  persist(chat);
  try {
    const { runId } = await call('agent:send', {
      chatId: chat.id,
      backend: chat.backend,
      model: chat.model,
      text: user.content,
      mentions: user.mentions || [],
      cwd: chat.cwd,
      mode: chat.mode || 'safe',
      sessionId: chat.sessionId,
      fork,
    });
    msg.runId = runId;
    S.runs.set(runId, { chatId: chat.id, msgId: msg.id });
  } catch (error) {
    finish(chat, msg, 'error', String(error.message || error));
  }
}

function tick(chat, msg) {
  const loop = () => {
    if (msg.status !== 'streaming') return;
    if (chat === S.chat) {
      const label = $('thread').querySelector(`.msg[data-id="${msg.id}"] .work-head span`);
      if (label) label.textContent = msg.tools.length ? `Working for ${seconds(msg)}s` : 'Thinking';
    }
    setTimeout(loop, 1000);
  };
  setTimeout(loop, 1000);
}

function finish(chat, msg, status, error) {
  msg.status = status;
  msg.ended = Date.now();
  if (error) msg.error = error;
  for (const t of msg.tools) if (t.status === 'running') t.status = status === 'stopped' ? 'error' : 'done';
  if (chat === S.chat) {
    msg._structure = true;
    updateMessage(msg);
    updateSend();
  }
  persist(chat);
}

async function stop() {
  const m = [...S.chat.messages].reverse().find((x) => x.status === 'streaming');
  if (!m) return;
  if (m.runId) await call('agent:stop', m.runId).catch(() => {});
  finish(S.chat, m, 'stopped');
}

async function retry(m) {
  const chat = S.chat;
  if (running(chat)) return;
  const i = chat.messages.indexOf(m);
  const user = [...chat.messages.slice(0, i)].reverse().find((x) => x.role === 'user');
  if (!user) return;
  chat.messages.splice(i, 1);
  await startTurn(chat, user, true);
}

on('agent-event', (ev) => {
  const ref = S.runs.get(ev.runId);
  const chat = ref ? S.chats.get(ref.chatId) : S.chats.get(ev.chatId);
  if (!chat) return;
  const msg = chat.messages.find((m) => (ref ? m.id === ref.msgId : m.runId === ev.runId));
  if (!msg) return;
  switch (ev.type) {
    case 'init':
      if (ev.sessionId) chat.sessionId = ev.sessionId;
      if (ev.slashCommands && ev.slashCommands.length) chat.cliCommands = ev.slashCommands.map((s) => String(s).replace(/^\//, ''));
      return;
    case 'text':
      msg.content += ev.delta;
      break;
    case 'thinking':
      msg.thinking += ev.delta;
      msg._structure = true;
      break;
    case 'tool': {
      const t = msg.tools.find((x) => x.id === ev.id);
      if (t) Object.assign(t, ev);
      else msg.tools.push({ id: ev.id, name: ev.name, input: ev.input, status: ev.status, output: ev.output });
      msg._structure = true;
      break;
    }
    case 'usage':
      msg.usage = ev;
      chat.usage = chat.usage || { inputTokens: 0, outputTokens: 0, costUsd: 0 };
      chat.usage.inputTokens += ev.inputTokens || 0;
      chat.usage.outputTokens += ev.outputTokens || 0;
      chat.usage.costUsd += ev.costUsd || 0;
      return;
    case 'error':
      msg.error = (msg.error ? `${msg.error}\n` : '') + ev.message;
      msg._structure = true;
      break;
    case 'done':
      S.runs.delete(ev.runId);
      if (msg.status === 'streaming') finish(chat, msg, ev.stopped ? 'stopped' : ev.code && !msg.content ? 'error' : 'done');
      return;
    default:
      return;
  }
  if (chat === S.chat) updateMessage(msg);
});

// ------------------------------------------------------------------ local commands
async function runLocal(name) {
  const chat = S.chat;
  const note = (content) => {
    chat.messages.push({ id: uid(), role: 'assistant', content, status: 'done', model: chat.model, started: Date.now(), ended: Date.now(), tools: [] });
    renderThread();
    scrollToBottom();
    persist(chat);
  };
  if (name === 'model') return openModelMenu();
  if (name === 'new') return newChat();
  if (name === 'history') return showHistory();
  if (name === 'clear') {
    chat.messages = [];
    chat.sessionId = null;
    renderThread();
    return persist(chat);
  }
  if (name === 'cost') {
    const u = chat.usage || {};
    return note(`This chat used **${fmt(u.inputTokens)}** input and **${fmt(u.outputTokens)}** output tokens${u.costUsd ? `, about **$${u.costUsd.toFixed(4)}**` : ''}.`);
  }
  if (name === 'export') {
    const md = chat.messages.map((m) => `**${m.role === 'user' ? 'You' : AGENTS[m.backend || chat.backend].name}**\n\n${m.content || ''}`).join('\n\n---\n\n');
    await navigator.clipboard.writeText(`# ${chat.title}\n\n${md}`);
    return note('The chat was copied as Markdown.');
  }
  if (name === 'help') {
    return note([
      'The agent runs on your computer in the background and answers here.',
      '',
      '- **/** shows the panel commands and the commands of the agent CLI, including your own and the project’s.',
      '- **@** adds a file from the working folder, the page you are on (`@tab`) or your Spaces (`@space`).',
      '- Research and anything else from the web happens in this browser, in the agent’s own Space. You see it in the Space Manager (Alt+S) and can take over or stop it.',
      '- The hand button sets what the agent may do without asking. The agent menu picks the CLI, the model and the working folder.',
    ].join('\n'));
  }
  return null;
}

// ------------------------------------------------------------------ menus
function closeMenus() {
  $('menu').hidden = true;
  $('ac').hidden = true;
  S.ac = null;
}

function showMenu(nodes) {
  const menu = $('menu');
  $('ac').hidden = true;
  menu.replaceChildren(...nodes);
  menu.hidden = false;
}

async function loadModels(backend, force) {
  if (!S.models.has(backend) || force) S.models.set(backend, await call('agent:models', backend, Boolean(force)));
  return S.models.get(backend);
}

async function openModelMenu() {
  const c = S.chat;
  const nodes = [];
  showMenu([el('div', { class: 'note shimmer' }, 'Loading models…')]);
  for (const b of S.backends) {
    nodes.push(el('div', { class: 'group' }, AGENTS[b.id].name, b.installed ? (b.version ? ` · ${b.version}` : '') : ' · not installed'));
    if (!b.installed) {
      nodes.push(el('div', { class: 'note' }, 'Install with ', el('code', {}, b.install || '')));
      continue;
    }
    const res = await loadModels(b.id).catch(() => ({ models: [{ id: 'default' }] }));
    for (const m of res.models.slice(0, 40)) {
      const sel = c.backend === b.id && (c.model || 'default') === m.id;
      nodes.push(el('button', {
        class: `item${sel ? ' sel' : ''}`,
        type: 'button',
        onclick: () => {
          if (c.backend !== b.id) c.sessionId = null;
          c.backend = b.id;
          c.model = m.id;
          savePrefs();
          renderBar();
          closeMenus();
          persist(c);
        },
      }, logo(m.id === 'default' ? AGENTS[b.id].logo : modelLogo(m.id, b.id), 16), el('span', { class: 'nm' }, modelName(m.id)), el('span', { class: 'id' }, m.id === 'default' ? '' : m.id), sel ? el('span', { class: 'check' }, icon('check', 16)) : null));
    }
  }
  const custom = el('input', { placeholder: 'Any model id, e.g. claude-opus-5-5', spellcheck: 'false' });
  nodes.push(el('div', { class: 'group' }, 'Model id'));
  nodes.push(el('div', { class: 'custom' }, custom, el('button', {
    type: 'button',
    onclick: () => {
      if (!custom.value.trim()) return;
      c.model = custom.value.trim();
      savePrefs();
      renderBar();
      closeMenus();
      persist(c);
    },
  }, 'Use')));
  nodes.push(el('div', { class: 'group' }, 'Working folder'));
  const folder = el('input', { value: c.cwd || '', spellcheck: 'false' });
  nodes.push(el('div', { class: 'custom' }, folder, el('button', {
    type: 'button',
    onclick: async () => {
      const picked = await call('agent:pick-folder', folder.value).catch(() => null);
      c.cwd = picked || folder.value.trim() || c.cwd;
      savePrefs();
      closeMenus();
      persist(c);
      renderBar();
    },
  }, 'Set')));
  nodes.push(el('button', { class: 'item dim', type: 'button', onclick: async () => { S.backends = await call('agent:backends', true); S.models.clear(); openModelMenu(); } }, icon('retry', 16), el('span', {}, 'Check installed agents again')));
  if (!$('menu').hidden) showMenu(nodes);
}

function openModeMenu() {
  const c = S.chat;
  showMenu([el('div', { class: 'group' }, 'Action approval mode'), ...MODES.map((m) => el('button', {
    class: `item${(c.mode || 'safe') === m.id ? ' sel' : ''}`,
    type: 'button',
    onclick: () => {
      c.mode = m.id;
      savePrefs();
      renderBar();
      closeMenus();
      persist(c);
    },
  }, el('span', { class: 'nm' }, m.name), el('span', { class: 'ds' }, m.desc), (c.mode || 'safe') === m.id ? el('span', { class: 'check' }, icon('check', 16)) : null))]);
}

// ------------------------------------------------------------------ autocomplete for / and @
async function commandsFor(chat) {
  const key = `${chat.backend}\n${chat.cwd}`;
  if (!S.commands.has(key)) S.commands.set(key, await call('agent:commands', chat.backend, chat.cwd).catch(() => []));
  const base = S.commands.get(key);
  const extra = (chat.cliCommands || []).filter((n) => !base.some((c) => c.name === n)).map((n) => ({ name: n, description: `From ${AGENTS[chat.backend].name}`, local: false }));
  return [...base, ...extra];
}

let acSeq = 0;
async function updateAc() {
  const ta = $('input');
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const slash = /^\/([\w:.-]*)$/.exec(before);
  const at = /(?:^|\s)@([\w./\\-]*)$/.exec(before);
  const seq = ++acSeq;
  if (slash) {
    const q = slash[1].toLowerCase();
    const list = (await commandsFor(S.chat)).filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)));
    if (seq !== acSeq) return;
    openAc('slash', 0, pos, list.map((c) => ({ group: c.local ? 'CraftOpenLite' : AGENTS[S.chat.backend].name, name: `/${c.name}`, desc: c.description || '', value: c })));
  } else if (at) {
    const q = at[1];
    const start = pos - q.length - 1;
    const tab = await call('mentions:tab').catch(() => null);
    const files = await call('mentions:files', S.chat.cwd, q).catch(() => []);
    if (seq !== acSeq) return;
    const items = [];
    if ('tab'.startsWith(q.toLowerCase())) items.push({ group: 'Browser', name: '@tab', desc: tab ? tab.title || tab.url : 'The page you are on', value: { kind: 'tab', label: tab ? `@${(tab.title || 'tab').slice(0, 40)}` : '@tab', title: tab && tab.url } });
    if ('space'.startsWith(q.toLowerCase())) items.push({ group: 'Browser', name: '@space', desc: 'Your Spaces and what agents are doing', value: { kind: 'space', label: '@space' } });
    for (const f of files.slice(0, 30)) items.push({ group: 'Files', name: f.split('/').pop(), desc: f, value: { kind: 'file', path: f, label: `@${f.split('/').pop()}`, title: f } });
    openAc('at', start, pos, items);
  } else {
    $('ac').hidden = true;
    S.ac = null;
  }
}

function openAc(kind, start, end, items) {
  if (!items.length) {
    $('ac').hidden = true;
    S.ac = null;
    return;
  }
  $('menu').hidden = true;
  S.ac = { kind, start, end, items, index: 0 };
  paintAc();
}

function paintAc() {
  const ac = $('ac');
  const nodes = [];
  let group = null;
  S.ac.items.forEach((it, i) => {
    if (it.group !== group) {
      group = it.group;
      nodes.push(el('div', { class: 'group' }, group));
    }
    nodes.push(el('button', {
      class: `item${i === S.ac.index ? ' sel' : ''}`,
      type: 'button',
      onmousedown: (e) => { e.preventDefault(); pickAc(i); },
    }, el('span', { class: 'nm' }, it.name), el('span', { class: 'ds' }, it.desc)));
  });
  ac.replaceChildren(...nodes);
  ac.hidden = false;
  const sel = ac.querySelector('.item.sel');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}

function pickAc(i) {
  const ta = $('input');
  const it = S.ac.items[i];
  if (S.ac.kind === 'slash') {
    ta.value = `${it.name} `;
    if (it.value.local) {
      ta.value = '';
      closeMenus();
      autosize();
      updateSend();
      return runLocal(it.value.name);
    }
  } else {
    ta.value = ta.value.slice(0, S.ac.start) + ta.value.slice(S.ac.end);
    if (!S.mentions.some((m) => m.kind === it.value.kind && m.path === it.value.path)) S.mentions.push(it.value);
    renderChips();
  }
  closeMenus();
  ta.focus();
  autosize();
  updateSend();
  return null;
}

// ------------------------------------------------------------------ history
async function showHistory() {
  closeMenus();
  $('history').hidden = false;
  $('history-search').value = '';
  $('history-search').focus();
  paintHistory('');
}

async function paintHistory(q) {
  const list = await call('chats:list', q).catch(() => []);
  const box = $('history-list');
  if (!list.length) {
    box.replaceChildren(el('div', { class: 'h-empty' }, q ? 'No chats match.' : 'No chats yet.'));
    return;
  }
  const day = (t) => {
    const d = new Date(t);
    const today = new Date();
    const diff = Math.floor((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400000);
    return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : diff < 7 ? 'Previous 7 days' : d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  };
  const nodes = [];
  let last = null;
  for (const c of list) {
    const d = day(c.updated);
    if (d !== last) {
      last = d;
      nodes.push(el('div', { class: 'h-day' }, d));
    }
    const live = S.chats.get(c.id);
    const title = el('span', { class: 't' }, c.title);
    const item = el('div', { class: `h-item${S.chat && S.chat.id === c.id ? ' cur' : ''}`, onclick: async (e) => {
      if (e.target.closest('.acts') || e.target.tagName === 'INPUT') return;
      openChat(live || (await call('chats:get', c.id)));
    } },
    logo(AGENTS[c.backend] ? AGENTS[c.backend].logo : 'claudecode', 14), title,
    live && running(live) ? el('span', { class: 'run', title: 'Working' }) : null,
    el('span', { class: 'acts' },
      el('button', { type: 'button', title: 'Rename', onclick: () => {
        const input = el('input', { value: c.title });
        title.replaceChildren(input);
        input.focus();
        input.select();
        const done = async () => {
          await call('chats:rename', c.id, input.value);
          if (S.chats.get(c.id)) S.chats.get(c.id).title = input.value;
          paintHistory($('history-search').value);
        };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); if (e.key === 'Escape') paintHistory($('history-search').value); });
        input.addEventListener('blur', done);
      } }, icon('edit', 16)),
      el('button', { type: 'button', title: 'Delete', onclick: async () => {
        await call('chats:delete', c.id);
        S.chats.delete(c.id);
        if (S.chat && S.chat.id === c.id) await newChat();
        paintHistory($('history-search').value);
      } }, icon('trash', 16))));
    nodes.push(item);
  }
  box.replaceChildren(...nodes);
}

// ------------------------------------------------------------------ search in this chat
function highlightFind() {
  const q = S.find.q.toLowerCase();
  const thread = $('thread');
  thread.querySelectorAll('mark.hit').forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
  thread.normalize();
  if (!q) return;
  const walker = document.createTreeWalker(thread, NodeFilter.SHOW_TEXT);
  const hits = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.data.toLowerCase().indexOf(q);
    if (i >= 0) hits.push([n, i]);
  }
  for (const [n, i] of hits) {
    const r = document.createRange();
    r.setStart(n, i);
    r.setEnd(n, i + q.length);
    const m = document.createElement('mark');
    m.className = 'hit';
    r.surroundContents(m);
  }
  const marks = thread.querySelectorAll('mark.hit');
  $('find-count').textContent = marks.length ? `${Math.min(S.find.i + 1, marks.length)}/${marks.length}` : '0';
  const cur = marks[S.find.i % (marks.length || 1)];
  if (cur) {
    cur.classList.add('now');
    cur.scrollIntoView({ block: 'center' });
  }
}

// ------------------------------------------------------------------ wiring
function autosize() {
  const ta = $('input');
  ta.style.height = 'auto';
  const full = ta.value ? ta.scrollHeight : 22;
  ta.style.height = `${Math.min(full, 22 * 12)}px`;
  ta.style.overflowY = full > 22 * 12 ? 'auto' : 'hidden';
}

function wire() {
  const ta = $('input');
  $('composer').addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });
  ta.addEventListener('input', () => {
    autosize();
    updateSend();
    updateAc();
  });
  ta.addEventListener('keydown', (e) => {
    if (S.ac && !$('ac').hidden) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        S.ac.index = (S.ac.index + (e.key === 'ArrowDown' ? 1 : -1) + S.ac.items.length) % S.ac.items.length;
        paintAc();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickAc(S.ac.index);
        return;
      }
      if (e.key === 'Escape') {
        closeMenus();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
    if (e.key === 'Backspace' && !ta.value && S.mentions.length) {
      S.mentions.pop();
      renderChips();
    }
  });
  $('btn-new').addEventListener('click', () => newChat());
  $('btn-history').addEventListener('click', () => showHistory());
  $('btn-history-close').addEventListener('click', () => { $('history').hidden = true; });
  $('history-search').addEventListener('input', (e) => paintHistory(e.target.value));
  $('btn-search').addEventListener('click', () => {
    const f = $('find');
    f.hidden = !f.hidden;
    S.find = { q: '', i: 0 };
    if (!f.hidden) $('find-input').focus();
    else highlightFind();
  });
  $('find-input').addEventListener('input', (e) => {
    S.find = { q: e.target.value, i: 0 };
    highlightFind();
  });
  $('find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      S.find.i += 1;
      highlightFind();
    }
    if (e.key === 'Escape') $('btn-search').click();
  });
  $('btn-context').addEventListener('click', () => {
    ta.focus();
    const v = ta.value;
    ta.value = v + (v && !/\s$/.test(v) ? ' @' : '@');
    updateAc();
  });
  $('btn-slash').addEventListener('click', () => {
    ta.focus();
    if (!ta.value.startsWith('/')) ta.value = `/${ta.value}`;
    ta.setSelectionRange(1, 1);
    updateAc();
  });
  $('btn-shot').addEventListener('click', async () => {
    const tab = await call('mentions:tab').catch(() => null);
    if (!S.mentions.some((m) => m.kind === 'tab')) S.mentions.push({ kind: 'tab', label: tab ? `@${(tab.title || 'tab').slice(0, 40)}` : '@tab', title: tab && tab.url });
    renderChips();
    ta.focus();
  });
  $('btn-mode').addEventListener('click', () => ($('menu').hidden ? openModeMenu() : closeMenus()));
  $('btn-model').addEventListener('click', () => ($('menu').hidden ? openModelMenu() : closeMenus()));
  $('scroll').addEventListener('scroll', onScroll);
  $('to-bottom').addEventListener('click', () => {
    S.stick = true;
    scrollToBottom();
  });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.menu, .ac, #btn-model, #btn-mode')) closeMenus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('menu').hidden) closeMenus();
  });
  on('reconnected', async () => {
    S.backends = await call('agent:backends').catch(() => S.backends);
  });
  ta.focus();
}

init().catch((e) => {
  document.body.append(el('div', { class: 'empty' }, `CraftOpenLite helper is not running. ${e.message || ''}`));
});
