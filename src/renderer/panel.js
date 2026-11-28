'use strict';
/**
 * AI agent panel.
 *
 * - Backends: Claude Code, Codex, Antigravity, OpenCode (detected on PATH).
 * - Model list from each CLI plus a free-text model field.
 * - Runs the CLI headless in the background and streams its output.
 * - "/" commands and "@" mentions (@file, @tab, @space) with autocomplete.
 * - Every chat is saved; several chats can be open (and running) at once.
 * - Streaming effects: tokens fade in, typing caret, shimmering "Thinking",
 *   message enter animation, smooth auto-scroll, expandable tool cards.
 */
(function agentPanel() {
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'style') node.style.cssText = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return node;
  };
  const icon = (paths, cls) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.innerHTML = paths;
    if (cls) s.classList.add(cls);
    return s;
  };
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    history: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="3"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    redo: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
    spark: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    at: '<circle cx="12" cy="12" r="4"/><path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1"/>',
    slash: '<path d="M15 4L9 20"/>',
  };
  const BACKEND_COLORS = { claude: '#e8a25b', codex: '#4d8dff', opencode: '#3fbf86', antigravity: '#9a6bff' };
  const BACKEND_GLYPH = { claude: 'C', codex: 'Cx', opencode: 'O', antigravity: 'A' };
  const MODES = [
    { id: 'safe', label: 'Safe (read-only)' },
    { id: 'edit', label: 'Can edit files' },
    { id: 'full', label: 'Full access' },
  ];
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
  const basename = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p || '~';

  const P = {
    info: null,
    settings: {},
    backends: [],
    models: {},
    commands: {},
    chats: new Map(),
    open: [],
    activeId: null,
    view: 'chat',
    runs: new Map(), // runId -> {chatId, msgId}
    chips: new Map(), // chatId -> [{kind, path, label, token}]
    drafts: new Map(), // chatId -> composer text
    msgEls: new Map(), // msgId -> element
    stick: true,
    ac: null,
    saveTimers: new Map(),
  };
  window.Panel = P;
  const root = document.getElementById('panel');

  // ================================================================ open / close
  P.toggle = (force) => {
    const on = force !== undefined ? force : !document.body.classList.contains('panel-open');
    document.body.classList.toggle('panel-open', on);
    window.craft.lib.setSettings({ panelOpen: on });
    document.getElementById('btn-panel').classList.toggle('on', on);
    if (on) setTimeout(() => focusComposer(), 60);
    requestAnimationFrame(() => window.App && window.App.reportLayout());
  };
  document.getElementById('btn-panel').addEventListener('click', () => P.toggle());

  const resizer = document.getElementById('panel-resizer');
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = root.getBoundingClientRect().width;
    const move = (ev) => {
      const w = Math.max(320, Math.min(window.innerWidth * 0.6, startW + (startX - ev.clientX)));
      document.documentElement.style.setProperty('--panel-w', `${Math.round(w)}px`);
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      window.craft.lib.setSettings({ panelWidth: Math.round(root.getBoundingClientRect().width) });
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  // ================================================================ init
  P.init = async (info) => {
    P.info = info;
    P.settings = info.state.settings;
    document.documentElement.style.setProperty('--panel-w', `${P.settings.panelWidth || 420}px`);
    if (info.screenshotMode) {
      seedDemo();
      document.body.classList.add('panel-open');
      document.getElementById('btn-panel').classList.add('on');
    } else {
      for (const id of (P.settings.openChats || []).slice(0, 8)) {
        const chat = await window.craft.chats.get(id);
        if (chat) {
          P.chats.set(chat.id, chat);
          P.open.push(chat.id);
        }
      }
      if (!P.open.length) newChat();
      P.activeId = P.settings.activeChat && P.open.includes(P.settings.activeChat) ? P.settings.activeChat : P.open[0];
      if (P.settings.panelOpen) {
        document.body.classList.add('panel-open');
        document.getElementById('btn-panel').classList.add('on');
      }
    }
    render();
    requestAnimationFrame(() => window.App && window.App.reportLayout());
    P.backends = await window.craft.agent.backends();
    const chat = active();
    if (!info.screenshotMode && chat && chat.draft && !installed(chat.backend)) {
      const first = P.backends.find((b) => b.installed);
      if (first) chat.backend = first.id;
    }
    renderConfig();
    if (P.view === 'chat' && chat && !chat.messages.length) renderMessages();
    if (chat) {
      loadModels(chat.backend);
      loadCommands(chat.backend);
    }
  };

  P.onBrowserState = (s) => {
    P.settings = s.settings;
  };

  /** Context-menu "Ask the AI panel about this". */
  P.askAbout = (text) => {
    P.toggle(true);
    const ta = root.querySelector('textarea');
    if (ta) {
      ta.value = `${ta.value ? `${ta.value}\n` : ''}> ${text.trim().split('\n').join('\n> ')}\n\n`;
      autosize(ta);
      ta.focus();
    }
  };

  const active = () => P.chats.get(P.activeId);
  const installed = (id) => {
    const b = P.backends.find((x) => x.id === id);
    return Boolean(b && b.installed);
  };
  const backendInfo = (id) => P.backends.find((x) => x.id === id) || { id, name: { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity' }[id] || id, installed: false };

  function persistOpen() {
    window.craft.lib.setSettings({
      openChats: P.open.filter((id) => P.chats.get(id) && !P.chats.get(id).draft && !P.chats.get(id).demo),
      activeChat: P.activeId,
    });
  }

  function newChat(opts = {}) {
    const s = P.settings || {};
    const backend = opts.backend || s.defaultBackend || 'claude';
    const chat = {
      id: uid(),
      draft: true,
      title: 'New chat',
      backend,
      model: (s.defaultModels && s.defaultModels[backend]) || 'default',
      cwd: s.defaultWorkdir || (P.info && P.info.home) || '',
      mode: s.agentMode || 'safe',
      sessionId: null,
      created: Date.now(),
      updated: Date.now(),
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      messages: [],
    };
    P.chats.set(chat.id, chat);
    P.open.push(chat.id);
    P.activeId = chat.id;
    P.view = 'chat';
    return chat;
  }

  function stripRuntime(m) {
    const { _el, ...rest } = m;
    if (rest.parts) rest.parts = rest.parts.map(({ _len, _chunks, ...p }) => p);
    return rest;
  }

  async function saveChat(chat, now = false) {
    if (!chat || chat.demo) return null;
    const doSave = async () => {
      P.saveTimers.delete(chat.id);
      const clean = { ...chat, messages: chat.messages.map(stripRuntime) };
      delete clean.draft;
      const saved = await window.craft.chats.save(clean);
      chat.updated = saved.updated;
      if (chat.draft) {
        chat.draft = false;
        persistOpen();
      }
    };
    clearTimeout(P.saveTimers.get(chat.id));
    if (now) return doSave();
    P.saveTimers.set(chat.id, setTimeout(doSave, 1500));
    return null;
  }

  // ================================================================ frame
  function render() {
    const chat = active();
    root.replaceChildren(
      el('div', { class: 'p-head' },
        el('div', { class: 'p-tabs', role: 'tablist' }, ...P.open.map((id) => chatTab(P.chats.get(id))).filter(Boolean)),
        el('button', { class: 'icon-btn small', title: 'New chat', 'aria-label': 'New chat', onclick: () => { saveDraft(); newChat(); render(); focusComposer(); } }, icon(I.plus)),
        el('button', { class: `icon-btn small${P.view === 'history' ? ' on' : ''}`, title: 'Chat history', 'aria-label': 'Chat history', onclick: () => { saveDraft(); P.view = P.view === 'history' ? 'chat' : 'history'; render(); } }, icon(I.history)),
        el('button', { class: 'icon-btn small', title: 'Close panel', 'aria-label': 'Close panel', onclick: () => P.toggle(false) }, icon(I.x))),
      el('div', { class: 'p-body' }, P.view === 'history' ? historyView() : chatView(chat)),
    );
    if (P.view === 'chat') {
      renderConfig();
      renderMessages();
      scrollToBottom(true);
    }
  }

  const isRunning = (chat) => Boolean(chat && chat.messages.some((m) => m.status === 'streaming'));

  function chatTab(chat) {
    if (!chat) return null;
    return el('button', {
      class: `p-tab${chat.id === P.activeId && P.view === 'chat' ? ' active' : ''}${isRunning(chat) ? ' running' : ''}`,
      title: chat.title,
      role: 'tab',
      style: `--bc:${BACKEND_COLORS[chat.backend] || 'var(--accent)'}`,
      onclick: () => {
        saveDraft();
        P.activeId = chat.id;
        P.view = 'chat';
        persistOpen();
        render();
        loadModels(chat.backend);
        loadCommands(chat.backend);
      },
    },
    el('span', { class: 'p-dot' }),
    el('span', { class: 'p-title' }, chat.title),
    el('span', {
      class: 'p-x',
      title: 'Close chat (it stays in History)',
      onclick: (e) => {
        e.stopPropagation();
        closeChatTab(chat.id);
      },
    }, icon(I.x)));
  }

  function closeChatTab(id) {
    P.open = P.open.filter((x) => x !== id);
    const chat = P.chats.get(id);
    if (chat && !isRunning(chat)) P.chats.delete(id);
    if (!P.open.length) newChat();
    if (P.activeId === id || !P.open.includes(P.activeId)) P.activeId = P.open[P.open.length - 1];
    persistOpen();
    render();
  }

  function chatView(chat) {
    return el('div', { class: 'p-chat', style: 'display:flex;flex-direction:column;flex:1;min-height:0' },
      el('div', { class: 'p-config' }),
      el('div', { class: 'p-messages', onscroll: onScroll }),
      composer(chat));
  }

  // ================================================================ config row
  const shortVersion = (v) => {
    const m = /(\d+\.\d+(?:\.\d+)?)/.exec(v || '');
    return m ? `v${m[1]}` : '';
  };

  function renderConfig() {
    const box = root.querySelector('.p-config');
    const chat = active();
    if (!box || !chat) return;
    const b = backendInfo(chat.backend);
    const dot = el('span', { class: `status-dot${!P.backends.length ? '' : b.installed ? ' ok' : ' bad'}` });
    const backendBtn = el('button', {
      class: 'pill',
      title: b.installed ? `${b.name} ${b.version || ''}\n${b.path}` : `${b.name}: ${P.backends.length ? 'not installed' : 'checking…'}`,
      onclick: (e) => backendMenu(e.currentTarget),
    }, dot, el('span', { class: 'txt' }, b.name), b.version ? el('span', { class: 'ver' }, shortVersion(b.version)) : null, icon(I.down));
    const modelInput = el('input', { value: chat.model || 'default', spellcheck: 'false', 'aria-label': 'Model', title: 'Any model id works: type it or pick one' });
    modelInput.addEventListener('change', () => setModel(modelInput.value.trim() || 'default'));
    modelInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') modelInput.blur();
    });
    const modelField = el('div', { class: 'model-field' }, modelInput, el('button', { title: 'Models', 'aria-label': 'Show models', onclick: (e) => modelMenu(e.currentTarget.parentElement) }, icon(I.down)));
    const mode = el('select', {
      class: 'pill',
      title: 'What the agent may do on your computer',
      'aria-label': 'Permissions',
      onchange: (e) => {
        chat.mode = e.target.value;
        window.craft.lib.setSettings({ agentMode: chat.mode });
        saveChat(chat);
      },
    }, ...MODES.map((m) => el('option', { value: m.id, selected: chat.mode === m.id ? true : null }, m.label)));
    const folder = el('button', { class: 'pill', title: `Working folder: ${chat.cwd || '~'}\nClick to change`, onclick: pickFolder }, icon(I.folder), el('span', { class: 'txt' }, basename(chat.cwd)));
    box.replaceChildren(backendBtn, modelField, mode, folder);
  }

  function setModel(model) {
    const chat = active();
    chat.model = model;
    window.craft.lib.setSettings({ defaultModels: { ...(P.settings.defaultModels || {}), [chat.backend]: model } });
    saveChat(chat);
    renderConfig();
  }

  async function pickFolder() {
    const chat = active();
    const dir = await window.craft.agent.pickFolder(chat.cwd);
    if (dir) {
      chat.cwd = dir;
      window.craft.lib.setSettings({ defaultWorkdir: dir });
      saveChat(chat);
      renderConfig();
    }
  }

  let dropdown = null;
  function ddOutside(e) {
    if (dropdown && !dropdown.contains(e.target)) closeDropdown();
  }
  function closeDropdown() {
    if (dropdown) dropdown.remove();
    dropdown = null;
    document.removeEventListener('mousedown', ddOutside, true);
  }
  function openDropdown(anchor, children) {
    closeDropdown();
    const body = root.querySelector('.p-body');
    const r = anchor.getBoundingClientRect();
    const br = body.getBoundingClientRect();
    dropdown = el('div', { class: 'dropdown', style: `left:${Math.max(8, Math.min(r.left - br.left, br.width - 260))}px;top:${r.bottom - br.top + 6}px` }, ...children);
    body.append(dropdown);
    setTimeout(() => document.addEventListener('mousedown', ddOutside, true), 0);
  }

  function backendMenu(anchor) {
    const chat = active();
    const items = P.backends.map((b) => el('button', {
      class: `dd-item${b.id === chat.backend ? ' sel' : ''}`,
      onclick: () => {
        closeDropdown();
        if (b.id === chat.backend) return;
        chat.backend = b.id;
        chat.model = (P.settings.defaultModels && P.settings.defaultModels[b.id]) || 'default';
        chat.sessionId = null;
        if (chat.messages.length) chat.messages.push({ id: uid(), role: 'system', content: `Switched to ${b.name}. It starts a new session; earlier messages stay here for you.`, created: Date.now() });
        window.craft.lib.setSettings({ defaultBackend: b.id });
        saveChat(chat);
        render();
        loadModels(b.id);
        loadCommands(b.id);
      },
    },
    el('span', { class: 'avatar', style: `--bc:${BACKEND_COLORS[b.id]};width:24px;height:24px` }, BACKEND_GLYPH[b.id]),
    el('span', { class: 'dd-main' },
      el('span', { class: 'dd-title' }, b.name),
      el('span', { class: 'dd-sub' }, b.installed ? `${b.version || 'installed'} · ${b.status}` : `Not installed: ${b.install}`)),
    el('span', { style: `width:8px;height:8px;border-radius:50%;flex:none;background:${b.installed ? 'var(--ok)' : 'var(--danger)'}` })));
    items.push(el('div', { class: 'dd-note' }, 'Found on your PATH.'));
    items.push(el('button', {
      class: 'dd-item',
      onclick: async () => {
        closeDropdown();
        P.backends = await window.craft.agent.backends(true);
        renderConfig();
        renderMessages();
      },
    }, el('span', { class: 'dd-main' }, el('span', { class: 'dd-title' }, '↻ Check again'))));
    openDropdown(anchor, items);
  }

  async function loadModels(backend, force = false) {
    if (P.models[backend] && !force) return P.models[backend];
    P.models[backend] = await window.craft.agent.models(backend, force);
    return P.models[backend];
  }

  async function loadCommands(backend) {
    const cwd = (active() && active().cwd) || '';
    const key = `${backend}\n${cwd}`;
    if (!P.commands[key]) P.commands[key] = await window.craft.agent.commands(backend, cwd);
    return P.commands[key];
  }

  async function modelMenu(anchor) {
    const chat = active();
    openDropdown(anchor, [el('div', { class: 'dd-note shimmer' }, 'Asking the CLI for its models…')]);
    const res = await loadModels(chat.backend);
    if (!dropdown) return;
    const items = res.models.map((m) => el('button', {
      class: `dd-item${m.id === chat.model ? ' sel' : ''}`,
      onclick: () => {
        closeDropdown();
        setModel(m.id);
      },
    }, el('span', { class: 'dd-main' },
      el('span', { class: 'dd-title', style: 'font-family:var(--mono)' }, m.id),
      m.label && m.label !== m.id ? el('span', { class: 'dd-sub' }, m.label) : null)));
    items.push(el('div', { class: 'dd-note' }, `Source: ${res.source}. You can also type any model id in the field.`));
    items.push(el('button', { class: 'dd-item', onclick: async () => { closeDropdown(); await loadModels(chat.backend, true); modelMenu(anchor); } }, el('span', { class: 'dd-main' }, el('span', { class: 'dd-title' }, '↻ Refresh list'))));
    openDropdown(anchor, items);
  }

  // ================================================================ messages
  function renderMessages() {
    const box = root.querySelector('.p-messages');
    const chat = active();
    if (!box || !chat) return;
    P.msgEls.clear();
    if (!chat.messages.length) {
      box.replaceChildren(emptyState(chat));
      return;
    }
    box.replaceChildren(...chat.messages.map((m, i) => messageEl(chat, m, i === chat.messages.length - 1)));
  }

  function emptyState(chat) {
    const b = backendInfo(chat.backend);
    const ask = (text) => {
      const ta = root.querySelector('textarea');
      ta.value = text;
      autosize(ta);
      ta.focus();
      if (text.includes('@tab')) addChip(chat, { kind: 'tab', label: '@tab', token: '@tab' });
      if (text.includes('@space')) addChip(chat, { kind: 'space', label: '@space', token: '@space' });
      updateSend();
    };
    return el('div', { class: 'p-empty' },
      el('div', { class: 'orb' }, icon(I.spark)),
      el('h3', {}, 'What should we do?'),
      el('p', {}, `${b.name} runs on your computer. Type / for commands and @ to add files, this tab or your Spaces.`),
      el('div', { class: 'sugg' },
        el('button', { onclick: () => ask('Summarise this page in five bullet points @tab') }, el('b', {}, 'Summarise '), 'the page I am reading'),
        el('button', { onclick: () => ask('Open https://example.com in your own Space, read the main heading and tell me what it says.') }, el('b', {}, 'Browse '), 'in its own Space while I keep working'),
        el('button', { onclick: () => ask('What is open in my Spaces right now? @space') }, el('b', {}, 'Explain '), 'what my agents are doing'),
        el('button', { onclick: () => ask('Explain how the code in this folder is organised.') }, el('b', {}, 'Explore '), 'the code in my working folder')),
      P.backends.length && !b.installed ? el('div', { class: 'install-card' }, `${b.name} was not found on your PATH. Install it with `, el('code', {}, b.install || ''), ', then choose ↻ Check again in the agent menu.') : null);
  }

  function highlightMentions(text) {
    return window.Markdown.escape(text).replace(/(^|\s)(@[\w./-]+)/g, '$1<span class="mention">$2</span>');
  }

  function messageEl(chat, m, isLast) {
    let node;
    if (m.role === 'user') {
      const bubble = el('div', { class: 'bubble' });
      bubble.innerHTML = highlightMentions(m.content);
      node = el('div', { class: 'msg user' },
        el('div', { style: 'display:flex;flex-direction:column;align-items:flex-end;max-width:100%' }, bubble,
          el('div', { class: 'msg-actions' }, el('button', { title: 'Copy', onclick: (e) => { copy(m.content); flash(e.currentTarget); } }, icon(I.copy)))));
    } else if (m.role === 'system') {
      node = el('div', { class: 'msg system' }, el('div', { class: 'bubble' }, m.content));
    } else {
      node = assistantEl(chat, m, isLast);
    }
    P.msgEls.set(m.id, node);
    return node;
  }

  function assistantEl(chat, m, isLast) {
    const backend = m.backend || chat.backend;
    const node = el('div', { class: `msg assistant${isLast ? ' last' : ''}`, style: `--bc:${BACKEND_COLORS[backend] || 'var(--accent)'}` },
      el('div', { class: 'avatar' }, BACKEND_GLYPH[backend] || 'AI'),
      el('div', { class: 'bubble' },
        el('div', { class: 'who' }, backendInfo(backend).name, m.model && m.model !== 'default' ? `· ${m.model}` : ''),
        el('div', { class: 'think-slot' }),
        el('div', { class: 'parts' }),
        el('div', { class: 'err-slot' }),
        el('div', { class: 'msg-actions' })));
    m._el = node;
    updateAssistant(chat, m, { initial: true });
    return node;
  }

  const toolOf = (m, id) => (m.tools || []).find((t) => t.id === id);
  const textOf = (m) => (m.parts || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n\n');
  const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0));

  /** Re-render one assistant message (cheap enough to do once per animation frame). */
  function updateAssistant(chat, m, { initial = false } = {}) {
    const node = m._el;
    if (!node) return;
    const streaming = m.status === 'streaming';
    const parts = m.parts || [];
    const lastPart = parts[parts.length - 1];

    // "Thinking" / "Working" shimmer while waiting for words
    const think = node.querySelector('.think-slot');
    const waiting = streaming && (!parts.length || (lastPart.type === 'tool' && (toolOf(m, lastPart.id) || {}).status === 'running'));
    if (waiting) {
      const secs = Math.floor((Date.now() - (m.started || Date.now())) / 1000);
      let row = think.querySelector('.thinking');
      if (!row) {
        row = el('div', { class: 'thinking' }, icon(I.spark, 'spark'), el('span', { class: 'shimmer lbl' }), el('span', { class: 'elapsed' }));
        think.replaceChildren(row);
      }
      row.querySelector('.lbl').textContent = parts.length ? 'Working' : 'Thinking';
      row.querySelector('.elapsed').textContent = secs ? `${secs}s` : '';
      if (m.thinking) {
        let t = think.querySelector('.thought');
        if (!t) {
          t = el('div', { class: 'thought' });
          think.append(t);
        }
        t.textContent = m.thinking.slice(-1500);
        t.scrollTop = t.scrollHeight;
      }
    } else if (m.thinking) {
      if (!think.querySelector('details')) {
        think.replaceChildren(el('details', { class: 'tool done', style: 'margin-bottom:8px' },
          el('summary', {}, el('span', { class: 't-ico' }, icon(I.spark)), el('span', { class: 't-name' }, 'Thoughts'), el('span', { class: 't-brief' }, m.thinking.replace(/\s+/g, ' ').slice(0, 90)), icon(I.chev, 'chev')),
          el('div', { class: 't-body' }, el('pre', {}, m.thinking))));
      }
    } else {
      think.replaceChildren();
    }

    // parts, in order: text blocks and tool cards
    const box = node.querySelector('.parts');
    while (box.children.length > parts.length) box.lastElementChild.remove();
    parts.forEach((p, i) => {
      let pe = box.children[i];
      if (p.type === 'text') {
        if (!pe || !pe.classList.contains('md')) {
          const fresh = el('div', { class: 'md' });
          if (pe) pe.replaceWith(fresh);
          else box.append(fresh);
          pe = fresh;
        }
        renderText(pe, p, streaming && i === parts.length - 1, initial || !streaming);
      } else {
        const t = toolOf(m, p.id);
        if (!t) return;
        if (!pe || !pe.classList.contains('tool')) {
          const fresh = toolCard(t);
          if (pe) pe.replaceWith(fresh);
          else box.append(fresh);
        } else updateToolCard(pe, t);
      }
    });

    const err = node.querySelector('.err-slot');
    err.replaceChildren(...(m.error ? [el('div', { class: 'msg-error' }, m.error)] : []));

    const actions = node.querySelector('.msg-actions');
    if (streaming) {
      actions.replaceChildren();
      return;
    }
    const u = m.usage;
    const usage = u ? `${fmtTokens(u.inputTokens)} in · ${fmtTokens(u.outputTokens)} out${u.costUsd ? ` · $${u.costUsd.toFixed(4)}` : ''}` : '';
    const lastAssistant = [...chat.messages].reverse().find((x) => x.role === 'assistant') === m;
    actions.replaceChildren(...[
      el('button', { title: 'Copy answer', onclick: (e) => { copy(textOf(m)); flash(e.currentTarget); } }, icon(I.copy), 'Copy'),
      lastAssistant && !chat.demo ? el('button', { title: 'Regenerate', onclick: () => regenerate(chat, m) }, icon(I.redo), 'Regenerate') : null,
      m.status === 'stopped' ? el('span', { class: 'stopped-note' }, 'Stopped') : null,
      usage ? el('span', { class: 'meta' }, usage) : null,
    ].filter(Boolean));
  }

  /** Markdown, then fade in the characters that arrived in the last ~650 ms. */
  function renderText(container, part, withCaret, still) {
    container.innerHTML = window.Markdown.render(part.text);
    const nodes = textNodes(container);
    const total = nodes.reduce((n, t) => n + t.data.length, 0);
    const now = performance.now();
    if (still || part._len === undefined) {
      part._len = still ? total : 0;
      part._chunks = [];
    }
    if (total > part._len) {
      part._chunks.push({ a: part._len, b: total, t: now });
      part._len = total;
    } else if (total < part._len) part._len = total;
    part._chunks = part._chunks.filter((c) => now - c.t < 650 && c.a < total);
    if (part._chunks.length) wrapChunks(nodes, part._chunks, now);
    if (withCaret) {
      const last = textNodes(container).pop();
      const caret = el('span', { class: 'caret' });
      if (last && last.parentNode) last.parentNode.insertBefore(caret, last.nextSibling);
      else container.append(caret);
    }
  }

  function textNodes(container) {
    const out = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('.code-head') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
  }

  function wrapChunks(nodes, chunks, now) {
    let offset = 0;
    for (const node of nodes) {
      const start = offset;
      const end = offset + node.data.length;
      offset = end;
      const hits = chunks.filter((c) => c.b > start && c.a < end);
      if (!hits.length) continue;
      const frag = document.createDocumentFragment();
      let pos = start;
      for (const c of hits) {
        const a = Math.max(c.a, start);
        const b = Math.min(c.b, end);
        if (a > pos) frag.append(node.data.slice(pos - start, a - start));
        const span = document.createElement('span');
        span.className = 'tok';
        span.style.animationDelay = `${-(now - c.t)}ms`;
        span.textContent = node.data.slice(a - start, b - start);
        frag.append(span);
        pos = b;
      }
      if (pos < end) frag.append(node.data.slice(pos - start));
      node.replaceWith(frag);
    }
  }

  function toolBrief(t) {
    const raw = String(t.input || '');
    try {
      const o = JSON.parse(raw);
      return String(o.command || o.file_path || o.path || o.url || o.pattern || o.query || o.description || o.prompt || raw).replace(/\s+/g, ' ').slice(0, 140);
    } catch {
      return raw.split('\n')[0].slice(0, 140);
    }
  }

  function toolCard(t) {
    const card = el('details', { class: `tool ${t.status}` },
      el('summary', {}, el('span', { class: 't-ico' }), el('span', { class: 't-name' }), el('span', { class: 't-brief' }), icon(I.chev, 'chev')),
      el('div', { class: 't-body' }));
    card.addEventListener('toggle', () => card.open && fillToolBody(card, card.toolData));
    updateToolCard(card, t);
    return card;
  }

  function updateToolCard(card, t) {
    card.toolData = t;
    card.className = `tool ${t.status}`;
    card.querySelector('.t-name').textContent = t.name;
    card.querySelector('.t-brief').textContent = toolBrief(t);
    card.querySelector('.t-ico').replaceChildren(...(t.status === 'done' ? [icon(I.check)] : t.status === 'error' ? [icon(I.x)] : []));
    if (card.open) fillToolBody(card, t);
  }

  function fillToolBody(card, t) {
    let input = String(t.input || '');
    try {
      input = JSON.stringify(JSON.parse(input), null, 2);
    } catch {
      /* raw text */
    }
    card.querySelector('.t-body').replaceChildren(...[
      el('div', { class: 't-label' }, 'Input'),
      el('pre', {}, input || '—'),
      t.output !== undefined && t.output !== null ? el('div', { class: 't-label' }, t.status === 'error' ? 'Error' : 'Result') : null,
      t.output !== undefined && t.output !== null ? el('pre', {}, t.output || '(empty)') : null,
    ].filter(Boolean));
  }

  // ================================================================ scrolling
  // Only the person scrolling up stops the auto-scroll; content growing under
  // the smooth scroll animation must not.
  let lastScrollTop = 0;
  function onScroll(e) {
    const box = e.currentTarget;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    if (nearBottom) P.stick = true;
    else if (box.scrollTop < lastScrollTop - 2) P.stick = false;
    lastScrollTop = box.scrollTop;
    showJump(!P.stick && !nearBottom);
  }

  let scrollAnim = null;
  function scrollToBottom(instant = false) {
    const box = root.querySelector('.p-messages');
    if (!box) return;
    if (instant) {
      box.scrollTop = box.scrollHeight;
      P.stick = true;
      showJump(false);
      return;
    }
    if (scrollAnim) return;
    const step = () => {
      const target = box.scrollHeight - box.clientHeight;
      const diff = target - box.scrollTop;
      if (diff <= 1 || !P.stick) {
        scrollAnim = null;
        return;
      }
      box.scrollTop += Math.max(1, diff * 0.22);
      scrollAnim = requestAnimationFrame(step);
    };
    scrollAnim = requestAnimationFrame(step);
  }

  function showJump(on) {
    const body = root.querySelector('.p-body');
    if (!body) return;
    let j = body.querySelector('.jump');
    if (on && !j && P.view === 'chat') {
      j = el('button', { class: 'jump', title: 'Jump to latest', 'aria-label': 'Jump to latest', onclick: () => { P.stick = true; scrollToBottom(); showJump(false); } }, icon(I.down));
      body.append(j);
    } else if (!on && j) j.remove();
  }

  // ================================================================ composer
  function composer(chat) {
    const ta = el('textarea', { rows: '1', placeholder: `Message ${backendInfo(chat.backend).name}: / for commands, @ to mention`, 'aria-label': 'Message' });
    ta.value = P.drafts.get(chat.id) || '';
    ta.addEventListener('input', () => {
      autosize(ta);
      P.drafts.set(chat.id, ta.value);
      updateSend();
      updateAutocomplete(ta);
    });
    ta.addEventListener('keydown', (e) => onComposerKey(e, ta));
    ta.addEventListener('click', () => updateAutocomplete(ta));
    ta.addEventListener('blur', () => setTimeout(closeAc, 150));
    const sendBtn = el('button', {
      class: 'send',
      'aria-label': 'Send',
      onclick: () => (isRunning(active()) ? stopActive() : send(ta.value)),
    });
    const box = el('div', { class: 'p-composer' },
      el('div', { class: 'composer-box' },
        el('div', { class: 'chips' }),
        ta,
        el('div', { class: 'c-row' },
          el('button', { class: 'icon-btn small', title: 'Mention a file, this tab or your Spaces', 'aria-label': 'Mention', onclick: () => insertTrigger(ta, '@') }, icon(I.at)),
          el('button', { class: 'icon-btn small', title: 'Commands', 'aria-label': 'Commands', onclick: () => insertTrigger(ta, '/') }, icon(I.slash)),
          el('span', { class: 'hint' }, 'Enter to send · Shift+Enter for a new line'),
          sendBtn)));
    setTimeout(() => {
      autosize(ta);
      renderChips(chat);
      updateSend();
    }, 0);
    return box;
  }

  function autosize(ta) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(200, ta.scrollHeight)}px`;
  }

  function focusComposer() {
    const ta = root.querySelector('textarea');
    if (ta) ta.focus();
  }

  function saveDraft() {
    const ta = root.querySelector('textarea');
    if (ta && P.activeId) P.drafts.set(P.activeId, ta.value);
  }

  function updateSend() {
    const btn = root.querySelector('.send');
    const ta = root.querySelector('textarea');
    const chat = active();
    if (!btn || !ta || !chat) return;
    const running = isRunning(chat);
    btn.classList.toggle('stop', running);
    btn.replaceChildren(icon(running ? I.stop : I.send));
    btn.title = running ? 'Stop (Esc)' : 'Send (Enter)';
    btn.setAttribute('aria-label', running ? 'Stop' : 'Send');
    btn.disabled = !running && !ta.value.trim();
  }

  function insertTrigger(ta, ch) {
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    if (ch === '/') {
      if (!ta.value.startsWith('/')) ta.value = `/${ta.value}`;
      ta.setSelectionRange(1, 1);
    } else {
      const sep = before && !/\s$/.test(before) ? ' ' : '';
      ta.value = `${before}${sep}@${ta.value.slice(pos)}`;
      const at = pos + sep.length + 1;
      ta.setSelectionRange(at, at);
    }
    ta.focus();
    autosize(ta);
    updateAutocomplete(ta);
  }

  function addChip(chat, chip) {
    const list = P.chips.get(chat.id) || [];
    if (!list.some((c) => c.token === chip.token)) list.push(chip);
    P.chips.set(chat.id, list);
    renderChips(chat);
  }

  function renderChips(chat) {
    const box = root.querySelector('.chips');
    if (!box) return;
    const list = P.chips.get(chat.id) || [];
    box.replaceChildren(...list.map((c) => el('span', { class: 'chip', title: c.title || c.token }, c.label, el('button', {
      'aria-label': `Remove ${c.label}`,
      onclick: () => {
        P.chips.set(chat.id, (P.chips.get(chat.id) || []).filter((x) => x !== c));
        const ta = root.querySelector('textarea');
        if (ta) ta.value = ta.value.replace(c.token, '').replace(/ {2,}/g, ' ');
        renderChips(chat);
        updateSend();
      },
    }, icon(I.x)))));
  }

  // ----- autocomplete for "/" and "@"
  let acSeq = 0;
  async function updateAutocomplete(ta) {
    const chat = active();
    const seq = ++acSeq;
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    const slash = /^\/([\w-]*)$/.exec(before);
    const at = /(?:^|\s)@([\w./\\-]*)$/.exec(before);
    if (slash) {
      const q = slash[1].toLowerCase();
      const base = await loadCommands(chat.backend);
      const extra = (chat.cliCommands || []).filter((n) => !base.some((c) => c.name === n)).map((n) => ({ name: n, description: 'From the CLI', local: false }));
      const items = [...base, ...extra]
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => Number(b.name.startsWith(q)) - Number(a.name.startsWith(q)));
      if (seq !== acSeq) return;
      openAc({ kind: 'slash', start: 0, end: pos, items: items.map((c) => ({ group: c.local ? 'Panel' : backendInfo(chat.backend).name, name: `/${c.name}`, desc: c.description, tag: c.local ? 'panel' : 'cli', value: c })) });
    } else if (at) {
      const q = at[1];
      const start = pos - q.length - 1;
      const tab = await window.craft.mentions.tab();
      const special = [
        { group: 'Browser', name: '@tab', desc: tab ? `This page: ${tab.title || tab.url}` : 'The page you are reading', tag: 'page', value: { kind: 'tab', label: '@tab', token: '@tab', title: tab ? tab.url : '' } },
        { group: 'Browser', name: '@space', desc: 'Your Spaces and what agents are doing', tag: 'spaces', value: { kind: 'space', label: '@space', token: '@space' } },
      ].filter((s) => s.name.slice(1).startsWith(q.toLowerCase()));
      const files = await window.craft.mentions.files(chat.cwd, q);
      if (seq !== acSeq) return;
      const fileItems = files.map((f) => ({ group: `Files in ${basename(chat.cwd)}`, name: `@${f}`, desc: '', tag: 'file', value: { kind: 'file', path: f, label: `@${basename(f)}`, token: `@${f}`, title: f } }));
      openAc({ kind: 'at', start, end: pos, items: [...special, ...fileItems].slice(0, 40) });
    } else closeAc();
  }

  function openAc(state) {
    if (!state.items.length) {
      closeAc();
      return;
    }
    P.ac = { ...state, index: 0 };
    renderAc();
  }

  function renderAc() {
    const box = root.querySelector('.p-composer');
    if (!box || !P.ac) return;
    let ac = box.querySelector('.ac');
    if (!ac) {
      ac = el('div', { class: 'ac', role: 'listbox' });
      box.append(ac);
    }
    const nodes = [];
    let group = null;
    P.ac.items.forEach((it, i) => {
      if (it.group !== group) {
        group = it.group;
        nodes.push(el('div', { class: 'ac-group' }, group));
      }
      nodes.push(el('button', {
        class: `ac-item${i === P.ac.index ? ' sel' : ''}`,
        role: 'option',
        onmousedown: (e) => {
          e.preventDefault();
          P.ac.index = i;
          acceptAc();
        },
      }, el('span', { class: 'ac-name' }, it.name), el('span', { class: 'ac-desc' }, it.desc || ''), it.tag ? el('span', { class: 'ac-tag' }, it.tag) : null));
    });
    ac.replaceChildren(...nodes);
    const sel = ac.querySelector('.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  function closeAc() {
    P.ac = null;
    const ac = root.querySelector('.ac');
    if (ac) ac.remove();
  }

  function acceptAc() {
    const ta = root.querySelector('textarea');
    const chat = active();
    const it = P.ac && P.ac.items[P.ac.index];
    if (!it || !ta) return;
    const { start, end, kind } = P.ac;
    const insert = kind === 'slash' ? `${it.name} ` : `${it.value.token} `;
    ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
    const caret = start + insert.length;
    ta.setSelectionRange(caret, caret);
    if (kind === 'at') addChip(chat, it.value);
    closeAc();
    autosize(ta);
    P.drafts.set(chat.id, ta.value);
    updateSend();
    ta.focus();
    if (kind === 'slash' && it.value.local) send(ta.value);
  }

  function onComposerKey(e, ta) {
    if (P.ac) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = P.ac.items.length;
        P.ac.index = (P.ac.index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        renderAc();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        acceptAc();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAc();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!isRunning(active())) send(ta.value);
    }
    if (e.key === 'Escape' && isRunning(active())) stopActive();
  }

  // ================================================================ sending
  async function send(raw, { regenerateFrom = null } = {}) {
    const chat = active();
    const text = String(raw || '').trim();
    if (!chat || !text || isRunning(chat)) return;
    const ta = root.querySelector('textarea');

    const cmd = /^\/([\w-]+)\s*([\s\S]*)$/.exec(text);
    if (cmd && !regenerateFrom) {
      const def = (await loadCommands(chat.backend)).find((c) => c.name === cmd[1]);
      if (def && def.local) {
        if (ta) {
          ta.value = '';
          autosize(ta);
        }
        P.drafts.set(chat.id, '');
        updateSend();
        runLocalCommand(chat, cmd[1], cmd[2]);
        return;
      }
    }

    const chips = (P.chips.get(chat.id) || []).filter((c) => text.includes(c.token));
    const user = regenerateFrom || {
      id: uid(),
      role: 'user',
      content: text,
      mentions: chips.map(({ kind, path, token }) => ({ kind, path, token })),
      created: Date.now(),
      sessionBefore: chat.sessionId,
    };
    if (!regenerateFrom) {
      chat.messages.push(user);
      if (chat.title === 'New chat') chat.title = text.replace(/\s+/g, ' ').slice(0, 48);
      P.chips.set(chat.id, []);
      if (ta) {
        ta.value = '';
        autosize(ta);
      }
      P.drafts.set(chat.id, '');
    }
    const msg = { id: uid(), role: 'assistant', parts: [], tools: [], thinking: '', status: 'streaming', backend: chat.backend, model: chat.model, created: Date.now(), started: Date.now() };
    chat.messages.push(msg);
    P.stick = true;
    if (chat.id === P.activeId && P.view === 'chat') {
      const box = root.querySelector('.p-messages');
      if (box.querySelector('.p-empty')) box.replaceChildren();
      box.querySelectorAll('.msg.last').forEach((n) => n.classList.remove('last'));
      if (!regenerateFrom) box.append(messageEl(chat, user, false));
      box.append(messageEl(chat, msg, true));
      renderChips(chat);
      scrollToBottom();
    }
    refreshTabs();
    updateSend();
    tick(chat, msg);
    await saveChat(chat, true);
    try {
      const { runId } = await window.craft.agent.send({
        chatId: chat.id,
        backend: chat.backend,
        model: chat.model,
        text: user.content,
        mentions: user.mentions || [],
        cwd: chat.cwd,
        mode: chat.mode || 'safe',
        sessionId: chat.sessionId,
        fork: Boolean(regenerateFrom),
      });
      if (msg.status === 'streaming' || !P.runs.has(runId)) {
        msg.runId = runId;
        P.runs.set(runId, { chatId: chat.id, msgId: msg.id });
      }
    } catch (error) {
      msg.status = 'error';
      msg.error = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      paint(chat, msg);
      refreshTabs();
      updateSend();
      saveChat(chat);
    }
  }

  /** Keep the elapsed-seconds counter alive while waiting. */
  function tick(chat, msg) {
    const loop = () => {
      if (msg.status !== 'streaming') return;
      if (chat.id === P.activeId && P.view === 'chat') updateAssistant(chat, msg);
      setTimeout(loop, 1000);
    };
    setTimeout(loop, 1000);
  }

  function stopActive() {
    const chat = active();
    const m = chat && [...chat.messages].reverse().find((x) => x.status === 'streaming');
    if (!m) return;
    if (m.runId) window.craft.agent.stop(m.runId);
    else {
      m.status = 'stopped';
      paint(chat, m);
      updateSend();
    }
  }

  function regenerate(chat, m) {
    if (isRunning(chat)) return;
    const idx = chat.messages.indexOf(m);
    const user = chat.messages.slice(0, idx).reverse().find((x) => x.role === 'user');
    if (!user) return;
    chat.messages.splice(idx, 1);
    chat.sessionId = user.sessionBefore || null;
    if (m._el) m._el.remove();
    send(user.content, { regenerateFrom: user });
  }

  function runLocalCommand(chat, name, arg) {
    const sys = (content) => {
      chat.messages.push({ id: uid(), role: 'system', content, created: Date.now() });
      saveChat(chat);
      renderMessages();
      scrollToBottom();
    };
    switch (name) {
      case 'model':
        if (arg && arg.trim()) setModel(arg.trim());
        else modelMenu(root.querySelector('.model-field'));
        break;
      case 'clear':
        chat.sessionId = null;
        sys('Context cleared: the next message starts a fresh session.');
        break;
      case 'new':
        newChat({ backend: chat.backend });
        render();
        focusComposer();
        break;
      case 'cost': {
        const u = chat.usage || {};
        sys(`This chat used ${fmtTokens(u.inputTokens)} input and ${fmtTokens(u.outputTokens)} output tokens${u.costUsd ? `, about $${u.costUsd.toFixed(4)}` : ''}.`);
        break;
      }
      case 'history':
        P.view = 'history';
        render();
        break;
      case 'export': {
        const md = chat.messages.map((m) => (m.role === 'user' ? `**You:** ${m.content}` : m.role === 'assistant' ? `**${backendInfo(m.backend).name}:**\n\n${textOf(m)}` : `_${m.content}_`)).join('\n\n---\n\n');
        copy(`# ${chat.title}\n\n${md}`);
        sys('The chat was copied as Markdown.');
        break;
      }
      default:
        sys([
          'Type a message and press Enter. The agent runs on your computer, in the working folder shown above.',
          'Commands: /model, /clear, /new, /cost, /history, /export, plus the agent’s own commands (/compact, /init, /review…).',
          'Mentions: @tab adds the page you are reading, @space your Spaces, @file a file from the working folder.',
          'When the agent browses, it works in its own Space (left rail). You can take over, hand back or stop it there.',
        ].join('\n'));
        break;
    }
  }

  // ================================================================ agent events
  window.craft.agent.onEvent((ev) => {
    const run = P.runs.get(ev.runId);
    const chat = P.chats.get(run ? run.chatId : ev.chatId);
    if (!chat) return;
    let msg = run ? chat.messages.find((m) => m.id === run.msgId) : null;
    if (!msg) {
      msg = [...chat.messages].reverse().find((m) => m.status === 'streaming');
      if (!msg) return;
      msg.runId = ev.runId;
      P.runs.set(ev.runId, { chatId: chat.id, msgId: msg.id });
    }
    switch (ev.type) {
      case 'started':
        msg.command = ev.command;
        break;
      case 'init':
        if (ev.sessionId) chat.sessionId = ev.sessionId;
        if (ev.slashCommands && ev.slashCommands.length) chat.cliCommands = ev.slashCommands.map((s) => String(s).replace(/^\//, ''));
        if (ev.model) msg.reportedModel = ev.model;
        break;
      case 'text': {
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.type === 'text') last.text += ev.delta;
        else {
          const t = ev.delta.replace(/^\n+/, '');
          if (t) msg.parts.push({ type: 'text', text: t });
        }
        break;
      }
      case 'thinking':
        msg.thinking += ev.delta;
        break;
      case 'tool': {
        const existing = toolOf(msg, ev.id);
        const patch = { id: ev.id, name: ev.name, input: ev.input, status: ev.status, output: ev.output };
        if (existing) for (const [k, v] of Object.entries(patch)) { if (v !== undefined) existing[k] = v; }
        else {
          msg.tools.push(patch);
          msg.parts.push({ type: 'tool', id: ev.id });
        }
        break;
      }
      case 'usage':
        msg.usage = { inputTokens: ev.inputTokens, outputTokens: ev.outputTokens, costUsd: ev.costUsd };
        chat.usage = {
          inputTokens: (chat.usage.inputTokens || 0) + (ev.inputTokens || 0),
          outputTokens: (chat.usage.outputTokens || 0) + (ev.outputTokens || 0),
          costUsd: (chat.usage.costUsd || 0) + (ev.costUsd || 0),
        };
        break;
      case 'error':
        msg.error = msg.error ? `${msg.error}\n${ev.message}` : ev.message;
        break;
      case 'done':
        msg.status = ev.stopped ? 'stopped' : msg.error && !msg.parts.length ? 'error' : 'done';
        for (const t of msg.tools) if (t.status === 'running') t.status = ev.stopped ? 'error' : 'done';
        if (!msg.parts.length && !msg.error && !ev.stopped) msg.error = 'The agent finished without an answer.';
        P.runs.delete(ev.runId);
        saveChat(chat, true);
        refreshTabs();
        if (chat.id === P.activeId) updateSend();
        if (!document.body.classList.contains('panel-open') && window.App) window.App.toast({ kind: 'done', text: `${backendInfo(chat.backend).name} answered in “${chat.title}”` });
        break;
      default:
        break;
    }
    paint(chat, msg);
    if (ev.type !== 'done' && ev.type !== 'text') saveChat(chat);
  });

  const pending = new Set();
  function paint(chat, msg) {
    if (chat.id !== P.activeId || P.view !== 'chat' || pending.has(msg)) return;
    pending.add(msg);
    requestAnimationFrame(() => {
      pending.delete(msg);
      if (!msg._el || !msg._el.isConnected) {
        const node = P.msgEls.get(msg.id);
        if (!node) return;
        msg._el = node;
      }
      updateAssistant(chat, msg);
      if (P.stick) scrollToBottom();
    });
  }

  function refreshTabs() {
    const tabs = root.querySelector('.p-tabs');
    if (tabs) tabs.replaceChildren(...P.open.map((id) => chatTab(P.chats.get(id))).filter(Boolean));
  }

  // ================================================================ history view
  function dayLabel(ts) {
    const d = new Date(ts);
    const diff = Math.floor((new Date(new Date().toDateString()) - new Date(d.toDateString())) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return 'This week';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long' });
  }

  function historyView() {
    const search = el('input', { class: 'h-search', type: 'search', placeholder: 'Search chats', 'aria-label': 'Search chats' });
    const list = el('div', { class: 'h-list' });
    let timer = null;
    const load = async () => {
      const items = await window.craft.chats.list(search.value);
      if (!items.length) {
        list.replaceChildren(el('div', { class: 'h-empty' }, search.value ? 'No chats match.' : 'Your saved chats will appear here.'));
        return;
      }
      const nodes = [];
      let day = null;
      items.forEach((c, i) => {
        const d = dayLabel(c.updated);
        if (d !== day) {
          day = d;
          nodes.push(el('div', { class: 'h-day' }, d));
        }
        nodes.push(historyItem(c, load, i));
      });
      list.replaceChildren(...nodes);
    };
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(load, 180);
    });
    setTimeout(() => {
      load();
      search.focus();
    }, 0);
    return el('div', { class: 'p-history' }, search, list);
  }

  function historyItem(c, reload, i) {
    const title = el('div', { class: 'h-title' }, c.title);
    const startRename = (e) => {
      e.stopPropagation();
      const input = el('input', { value: c.title, 'aria-label': 'Chat title' });
      title.replaceChildren(input);
      input.focus();
      input.select();
      let finished = false;
      const done = async (ok) => {
        if (finished) return;
        finished = true;
        const value = input.value.trim();
        if (ok && value && value !== c.title) {
          await window.craft.chats.rename(c.id, value);
          const open = P.chats.get(c.id);
          if (open) open.title = value;
          refreshTabs();
        }
        reload();
      };
      input.addEventListener('click', (ev) => ev.stopPropagation());
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') done(true);
        if (ev.key === 'Escape') done(false);
      });
      input.addEventListener('blur', () => done(true));
    };
    let confirm = false;
    const del = el('button', {
      title: 'Delete',
      'aria-label': 'Delete chat',
      onclick: async (e) => {
        e.stopPropagation();
        if (!confirm) {
          confirm = true;
          del.classList.add('confirm');
          del.replaceChildren('Delete?');
          setTimeout(() => {
            confirm = false;
            del.classList.remove('confirm');
            del.replaceChildren(icon(I.trash));
          }, 2500);
          return;
        }
        await window.craft.chats.remove(c.id);
        if (P.open.includes(c.id)) {
          P.open = P.open.filter((x) => x !== c.id);
          P.chats.delete(c.id);
          if (!P.open.length) newChat();
          if (!P.open.includes(P.activeId)) P.activeId = P.open[P.open.length - 1];
          persistOpen();
          refreshTabs();
        }
        reload();
      },
    }, icon(I.trash));
    return el('div', {
      class: 'h-item',
      style: `animation-delay:${Math.min(i, 12) * 25}ms`,
      ondblclick: startRename,
      onclick: async () => {
        if (!P.chats.has(c.id)) {
          const chat = await window.craft.chats.get(c.id);
          if (!chat) return;
          P.chats.set(chat.id, chat);
        }
        if (!P.open.includes(c.id)) P.open.push(c.id);
        P.activeId = c.id;
        P.view = 'chat';
        persistOpen();
        render();
        loadModels(P.chats.get(c.id).backend);
        loadCommands(P.chats.get(c.id).backend);
      },
    },
    el('span', { class: 'avatar', style: `--bc:${BACKEND_COLORS[c.backend] || 'var(--accent)'};width:28px;height:28px` }, BACKEND_GLYPH[c.backend] || 'AI'),
    el('div', { class: 'h-main' }, title,
      el('div', { class: 'h-meta' }, `${backendInfo(c.backend).name} · ${c.model} · ${c.messages} messages · ${new Date(c.updated).toLocaleString()}`),
      c.preview ? el('div', { class: 'h-prev' }, c.preview) : null),
    el('div', { class: 'h-actions' }, el('button', { title: 'Rename', 'aria-label': 'Rename chat', onclick: startRename }, icon(I.pencil)), del));
  }

  // ================================================================ misc
  function copy(text) {
    window.craft.clipboard.write(text);
  }
  function flash(btn) {
    const old = [...btn.childNodes];
    btn.replaceChildren(icon(I.check), btn.textContent ? 'Copied' : '');
    setTimeout(() => btn.replaceChildren(...old), 1200);
  }

  root.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.copy-btn');
    if (copyBtn) {
      copy(copyBtn.closest('.code-block').querySelector('code').textContent);
      copyBtn.textContent = 'Copied';
      copyBtn.classList.add('copied');
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
        copyBtn.classList.remove('copied');
      }, 1300);
      return;
    }
    const link = e.target.closest('a[data-link]');
    if (link) {
      e.preventDefault();
      window.craft.openLink(link.dataset.link);
    }
  });

  // ================================================================ check-picture demo
  function seedDemo() {
    const chat = {
      id: 'demo',
      demo: true,
      title: 'Laptop deals',
      backend: 'claude',
      model: 'sonnet',
      cwd: (P.info && P.info.home) || '~',
      mode: 'edit',
      sessionId: null,
      usage: { inputTokens: 18200, outputTokens: 940, costUsd: 0.0312 },
      messages: [
        { id: 'u1', role: 'user', content: 'Find three 14" laptops under $1,000 in your own Space and compare them @tab', created: Date.now() - 60000 },
        {
          id: 'a1', role: 'assistant', backend: 'claude', model: 'sonnet', status: 'done', created: Date.now() - 50000,
          tools: [
            { id: 't1', name: 'Bash', input: JSON.stringify({ command: 'craft-browser nodejs  # open a task Space and search' }), status: 'done', output: '{ taskSpaceId: 1, page: "p1" }' },
            { id: 't2', name: 'Bash', input: JSON.stringify({ command: 'craft-browser nodejs  # snapshot and read prices' }), status: 'done', output: 'page "Laptops"\n  link "Aero 14" [ref=12]' },
          ],
          parts: [
            { type: 'tool', id: 't1' },
            { type: 'tool', id: 't2' },
            { type: 'text', text: 'I compared them in **Space 1** while you kept browsing:\n\n| Model | Price | Weight | Battery |\n|---|---|---|---|\n| Aero 14 | $899 | 1.3 kg | 14 h |\n| Nimbus 14 | $949 | 1.2 kg | 12 h |\n| Volt 14 | $979 | 1.4 kg | 16 h |\n\nBest value: the *Aero 14*.' },
          ],
          usage: { inputTokens: 18200, outputTokens: 940, costUsd: 0.0312 },
        },
        { id: 'u2', role: 'user', content: 'Write a script that checks the price every morning', created: Date.now() - 20000 },
        {
          id: 'a2', role: 'assistant', backend: 'claude', model: 'sonnet', status: 'streaming', created: Date.now() - 4000, started: Date.now() - 4000, tools: [],
          parts: [{ type: 'text', text: 'Here is a small script for `craft-browser`:\n\n```js\nconst task = await taskSpace("Watch Aero 14 price");\nconst page = task.page("p1");\nawait page.goto("https://shop.example/aero-14");\nconsole.log(await page.snapshot());\n```\n\nIt opens the shop in its own Space, reads the' }],
        },
      ],
    };
    P.chats.set(chat.id, chat);
    const other = { ...chat, id: 'demo2', title: 'Refactor plan', backend: 'codex', model: 'default', messages: [] };
    P.chats.set(other.id, other);
    P.open = [chat.id, other.id];
    P.activeId = chat.id;
  }
})();
