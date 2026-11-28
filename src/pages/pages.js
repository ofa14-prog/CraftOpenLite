'use strict';
/**
 * craft:// pages: new tab, history, bookmarks, downloads, Spaces, settings.
 * They talk to the browser only through window.craftPages (internal preload).
 */
(function pages() {
  const api = window.craftPages;
  const root = document.getElementById('root');
  const page = document.body.dataset.page;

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
  const icon = (paths) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.innerHTML = paths;
    return s;
  };
  const I = {
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  };
  const host = (u) => {
    try {
      return new URL(u).hostname.replace(/^www\./, '');
    } catch {
      return u;
    }
  };
  const fav = (u) => `https://${host(u)}/favicon.ico`;
  const debounce = (fn, ms) => {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  };
  const bytes = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(0)} KB` : `${n || 0} B`);

  async function theme() {
    if (!api) return;
    const s = await api.settings();
    const dark = s.theme === 'dark' || (s.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  }

  function favImg(u) {
    const span = el('span', { class: 'fav' });
    const img = new Image();
    img.onload = () => {
      span.style.backgroundImage = `url("${img.src}")`;
    };
    img.src = fav(u);
    return span;
  }

  // ------------------------------------------------------------------ new tab
  async function newtab() {
    document.title = 'New Tab';
    const input = el('input', { type: 'text', placeholder: 'Search the web or type an address', autofocus: true, 'aria-label': 'Search or address' });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && input.value.trim()) api.open(input.value.trim(), false);
    });
    const tiles = el('div', { class: 'tiles' });
    const spaces = el('div', { class: 'spaces-strip' });
    root.replaceChildren(el('div', { class: 'home' },
      el('img', { class: 'mark', src: 'icon.png', alt: '' }),
      el('h1', { class: 'brand' }, 'CraftOpen', el('span', {}, 'Lite')),
      el('p', { class: 'tagline' }, 'You browse here. Your agents work in their own Spaces.'),
      el('div', { class: 'big-search' }, icon(I.search), input),
      tiles,
      spaces,
      el('div', { class: 'foot' }, 'Agents drive this browser with ', el('code', {}, 'craft-browser'), ' · open the Agent panel with Ctrl+Shift+A')));
    setTimeout(() => input.focus(), 50);

    let top = await api.topSites();
    if (top.length < 4) {
      const marks = await api.bookmarks();
      top = [...top, ...marks.map((b) => ({ url: b.url, title: b.title }))].slice(0, 8);
    }
    if (!top.length) {
      top = [
        { url: 'https://duckduckgo.com/', title: 'DuckDuckGo' },
        { url: 'https://en.wikipedia.org/', title: 'Wikipedia' },
        { url: 'https://github.com/', title: 'GitHub' },
        { url: 'https://developer.mozilla.org/', title: 'MDN' },
      ];
    }
    tiles.replaceChildren(...top.slice(0, 8).map((t, i) => {
      const ico = el('span', { class: 'ico' }, host(t.url).slice(0, 1).toUpperCase());
      const img = new Image();
      img.onload = () => ico.replaceChildren(img);
      img.src = fav(t.url);
      return el('a', { class: 'tile', href: t.url, style: `animation-delay:${i * 40}ms`, title: t.url }, ico, el('span', { class: 'name' }, t.title && t.title.length < 30 ? t.title : host(t.url)));
    }));
    renderSpaces(spaces);
    setInterval(() => renderSpaces(spaces), 3000);
  }

  async function renderSpaces(box) {
    const list = (await api.spaces()).filter((s) => s.id !== 0);
    box.replaceChildren(...list.map((s, i) => el('div', {
      class: 'space-card',
      style: `animation-delay:${i * 40}ms;--c:${s.createdBy === 'agent' ? '#4d8dff' : '#5b8cff'}`,
      onclick: () => api.switchSpace(s.id),
    },
    el('span', { class: 'g' }, (s.agent || s.name).slice(0, 2).toUpperCase()),
    el('div', { style: 'min-width:0' },
      el('div', { class: 't' }, s.name),
      el('div', { class: 's' }, s.agentActive ? el('span', { class: 'live' }) : null, `${s.agent ? `${s.agent} · ` : ''}${label(s)} · ${s.tabCount} tab${s.tabCount === 1 ? '' : 's'}`)))));
  }

  const label = (s) => ({ running: s.agentActive ? 'working' : 'idle', needsYou: 'needs you', userControl: 'you have control', done: 'finished', stopped: 'stopped', idle: 'yours' }[s.status] || s.status);

  // ------------------------------------------------------------------ history
  async function history() {
    const search = el('input', { class: 'search', type: 'search', placeholder: 'Search history', 'aria-label': 'Search history' });
    const list = el('div', { class: 'card' });
    const clear = el('button', {
      class: 'btn danger',
      onclick: async () => {
        if (clear.dataset.sure) {
          await api.clearHistory();
          load();
          delete clear.dataset.sure;
          clear.textContent = 'Clear all';
        } else {
          clear.dataset.sure = '1';
          clear.textContent = 'Click again to clear';
          setTimeout(() => { delete clear.dataset.sure; clear.textContent = 'Clear all'; }, 3000);
        }
      },
    }, 'Clear all');
    root.replaceChildren(el('div', { class: 'wrap' }, el('h1', {}, 'History'), el('p', { class: 'sub' }, 'Pages you visited in your own Spaces. Agent Spaces are not recorded.'), el('div', { class: 'toolbar' }, search, clear), list));
    const load = async () => {
      const items = await api.history(search.value);
      if (!items.length) {
        list.replaceChildren(el('div', { class: 'empty' }, search.value ? 'Nothing matches.' : 'No history yet.'));
        return;
      }
      const nodes = [];
      let day = null;
      items.forEach((h, i) => {
        const d = new Date(h.ts).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        if (d !== day) {
          day = d;
          nodes.push(el('div', { class: 'group' }, d));
        }
        nodes.push(el('div', { class: 'row', style: `animation-delay:${Math.min(i, 20) * 12}ms` },
          el('span', { class: 'meta' }, new Date(h.ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })),
          favImg(h.url),
          el('div', { class: 'main', onclick: () => api.open(h.url, false) }, el('div', { class: 'title' }, h.title || h.url), el('div', { class: 'url' }, h.url)),
          el('div', { class: 'acts' }, el('button', { class: 'icon', title: 'Remove', 'aria-label': 'Remove from history', onclick: async () => { await api.deleteHistory(h.id); load(); } }, icon(I.x)))));
      });
      list.replaceChildren(...nodes);
    };
    search.addEventListener('input', debounce(load, 150));
    load();
  }

  // ------------------------------------------------------------------ bookmarks
  async function bookmarks() {
    const search = el('input', { class: 'search', type: 'search', placeholder: 'Search bookmarks', 'aria-label': 'Search bookmarks' });
    const list = el('div', { class: 'card' });
    root.replaceChildren(el('div', { class: 'wrap' }, el('h1', {}, 'Bookmarks'), el('p', { class: 'sub' }, 'Add pages with the ☆ in the address bar (Ctrl+D). Top-level bookmarks appear in the bookmarks bar.'), el('div', { class: 'toolbar' }, search), list));
    const load = async () => {
      const q = search.value.toLowerCase();
      const items = (await api.bookmarks()).filter((b) => !q || b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q));
      if (!items.length) {
        list.replaceChildren(el('div', { class: 'empty' }, q ? 'Nothing matches.' : 'No bookmarks yet.'));
        return;
      }
      const groups = new Map();
      for (const b of items) {
        const g = b.folder || 'Bookmarks bar';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(b);
      }
      const nodes = [];
      for (const [g, bs] of groups) {
        nodes.push(el('div', { class: 'group' }, g));
        bs.forEach((b, i) => {
          const title = el('div', { class: 'title' }, b.title);
          nodes.push(el('div', { class: 'row', style: `animation-delay:${Math.min(i, 20) * 12}ms` },
            favImg(b.url),
            el('div', { class: 'main', onclick: () => api.open(b.url, false) }, title, el('div', { class: 'url' }, b.url)),
            el('div', { class: 'acts' },
              el('button', {
                class: 'icon',
                title: 'Rename',
                'aria-label': 'Rename bookmark',
                onclick: () => {
                  const input = el('input', { class: 'search', value: b.title, style: 'height:30px' });
                  title.replaceChildren(input);
                  input.focus();
                  const done = async () => {
                    await api.renameBookmark(b.id, input.value.trim() || b.title);
                    load();
                  };
                  input.addEventListener('keydown', (e) => e.key === 'Enter' && done());
                  input.addEventListener('blur', done);
                },
              }, icon(I.pencil)),
              el('button', { class: 'icon', title: 'Delete', 'aria-label': 'Delete bookmark', onclick: async () => { await api.removeBookmark(b.id); load(); } }, icon(I.trash)))));
        });
      }
      list.replaceChildren(...nodes);
    };
    search.addEventListener('input', debounce(load, 120));
    load();
  }

  // ------------------------------------------------------------------ downloads
  async function downloads() {
    const list = el('div', { class: 'card' });
    root.replaceChildren(el('div', { class: 'wrap' }, el('h1', {}, 'Downloads'), el('p', { class: 'sub' }, 'Files are saved to your Downloads folder.'),
      el('div', { class: 'toolbar' }, el('span', { style: 'flex:1' }), el('button', { class: 'btn', onclick: async () => { await api.clearDownloads(); load(); } }, 'Clear finished')), list));
    const load = async () => {
      const items = await api.downloads();
      if (!items.length) {
        list.replaceChildren(el('div', { class: 'empty' }, 'No downloads in this session.'));
        return;
      }
      list.replaceChildren(...items.map((d) => {
        const pct = d.total ? Math.round((d.received / d.total) * 100) : 0;
        const state = d.state === 'completed' ? `${bytes(d.total || d.received)} · done` : d.state === 'progressing' ? `${bytes(d.received)} of ${d.total ? bytes(d.total) : '?'} · ${pct}%` : d.state;
        return el('div', { class: 'row' },
          el('span', { class: 'fav', style: 'background:linear-gradient(135deg,#6ea2ff,#2a3fb0)' }),
          el('div', { class: 'main', onclick: () => d.state === 'completed' && api.openDownload(d.path) },
            el('div', { class: 'title' }, d.filename),
            el('div', { class: 'url' }, `${state}${d.spaceId ? ` · from Space ${d.spaceId}` : ''} · ${host(d.url)}`),
            d.state === 'progressing' ? el('div', { class: 'progress' }, el('i', { style: `width:${pct}%` })) : null),
          el('div', { class: 'acts', style: 'opacity:1' },
            d.state === 'completed' ? el('button', { class: 'icon', title: 'Show in folder', 'aria-label': 'Show in folder', onclick: () => api.showDownload(d.path) }, icon(I.folder)) : null,
            d.state === 'progressing' ? el('button', { class: 'icon', title: 'Cancel', 'aria-label': 'Cancel download', onclick: () => api.cancelDownload(d.id) }, icon(I.x)) : null));
      }));
    };
    load();
    setInterval(load, 1000);
  }

  // ------------------------------------------------------------------ spaces
  async function spaces() {
    const list = el('div', { class: 'card' });
    const info = await api.appInfo();
    root.replaceChildren(el('div', { class: 'wrap' }, el('h1', {}, 'Spaces'),
      el('p', { class: 'sub' }, 'Space 0 is yours. Each agent task gets its own Space with separate cookies and tabs, so agents never take your tabs.'),
      list,
      el('div', { class: 'group' }, 'For agents'),
      el('div', { class: 'card', style: 'padding:14px 16px' },
        el('div', {}, 'Control API: ', el('code', {}, info.apiUrl || 'off')),
        el('div', {}, 'Chromium debugging (CDP): ', el('code', {}, info.cdpPort ? `http://127.0.0.1:${info.cdpPort}` : 'starting…')),
        el('div', {}, 'Connection file: ', el('code', {}, info.endpointFile)))));
    const load = async () => {
      const items = await api.spaces();
      list.replaceChildren(...items.map((s) => el('div', { class: 'row' },
        el('span', { class: 'fav', style: 'background:linear-gradient(135deg,#6ea2ff,#2a3fb0)' }),
        el('div', { class: 'main', onclick: () => api.switchSpace(s.id) },
          el('div', { class: 'title' }, s.id === 0 ? 'My Space (Space 0)' : `${s.name} (Space ${s.id})`),
          el('div', { class: 'url' }, s.agentActive ? el('span', { class: 'live' }) : null, `${s.agent || 'You'} · ${label(s)} · ownership ${s.ownership} · ${s.tabCount} tabs${s.message ? ` · ${s.message}` : ''}`)))));
    };
    load();
    setInterval(load, 2000);
  }

  // ------------------------------------------------------------------ settings
  async function settings() {
    const s = await api.settings();
    const info = await api.appInfo();
    const note = el('div', { class: 'note' });
    const skillNote = el('div', { class: 'note' });
    const select = (key, options) => {
      const sel = el('select', { 'aria-label': key, onchange: async (e) => { await api.setSettings({ [key]: e.target.value }); theme(); } }, ...options.map(([v, l]) => el('option', { value: v, selected: s[key] === v ? true : null }, l)));
      return sel;
    };
    const check = (key) => el('input', { type: 'checkbox', checked: s[key] ? true : null, onchange: (e) => api.setSettings({ [key]: e.target.checked }) });
    root.replaceChildren(el('div', { class: 'wrap' }, el('h1', {}, 'Settings'), el('p', { class: 'sub' }, `CraftOpenLite ${info.version}`),
      el('div', { class: 'card' },
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Theme'), select('theme', [['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark']]), el('div', { class: 'd' }, 'Light or dark glass.')),
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Search engine'), select('searchEngine', [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['bing', 'Bing'], ['startpage', 'Startpage'], ['brave', 'Brave Search']]), el('div', { class: 'd' }, 'Used when you type words in the address bar.')),
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Show bookmarks bar'), check('showBookmarksBar'), el('div', { class: 'd' }, 'Ctrl+Shift+B toggles it.'))),
      el('div', { class: 'group' }, 'Your data'),
      el('div', { class: 'card' },
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Import from Chrome'), el('button', { class: 'btn', onclick: async () => { note.textContent = 'Importing…'; const r = await api.importChrome(); note.textContent = r.message + (r.note ? ` (${r.note})` : ''); } }, 'Import'),
          el('div', { class: 'd' }, 'Bookmarks and history from Google Chrome, Chromium or Brave on this computer.', note)),
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Data folder'), el('code', {}, info.userData), el('div', { class: 'd' }, 'Settings, bookmarks, history and saved chats are JSON files here.'))),
      el('div', { class: 'group' }, 'Agents'),
      el('div', { class: 'card' },
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Let coding agents use this browser'), el('button', { class: 'btn primary', onclick: async () => { const r = await api.installSkill(); skillNote.textContent = `Added for ${r.installed.join(', ')}.${r.linked ? ` craft-browser is at ${r.linked}.` : ` Add ${r.shimDir} to PATH.`}${r.failed.length ? ` Failed: ${r.failed.join('; ')}` : ''}`; } }, 'Install skill'),
          el('div', { class: 'd' }, 'Copies the craft-browser skill to Claude Code, Codex, OpenCode and Antigravity, and puts the craft-browser command on your PATH.', skillNote)),
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Control API'), el('code', {}, info.apiUrl || 'off'), el('div', { class: 'd' }, `Local only (127.0.0.1), protected by a token in ${info.endpointFile}.`)),
        el('div', { class: 'set' }, el('div', { class: 'l' }, 'Chromium debugging port'), el('code', {}, info.cdpPort ? String(info.cdpPort) : 'starting…'), el('div', { class: 'd' }, 'Remote debugging (CDP) on 127.0.0.1 for advanced tools.')))));
  }

  function missing() {
    root.replaceChildren(el('div', { class: 'wrap' }, el('h1', {}, 'This page does not exist'), el('p', { class: 'sub' }, 'Try craft://newtab, craft://history, craft://bookmarks, craft://downloads, craft://spaces or craft://settings.')));
  }

  if (!api) {
    root.textContent = 'This page only works inside CraftOpenLite.';
    return;
  }
  theme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme);
  ({ newtab, history, bookmarks, downloads, spaces, settings, missing }[page] || missing)();
})();
