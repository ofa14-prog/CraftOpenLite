'use strict';
/**
 * Browser UI: Spaces rail, tab strip, toolbar, bookmarks bar, agent banner,
 * popovers, first-run dialog and toasts. The page itself is a native view
 * placed over #content; we report #content's rectangle to the main process.
 */
(function browserUi() {
  const $ = (sel) => document.querySelector(sel);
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
  const svg = (paths) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.innerHTML = paths;
    return s;
  };

  const App = {
    state: null,
    info: null,
    overlayCount: 0,
    addressEditing: false,
    suggestions: [],
    suggestIndex: -1,
  };
  window.App = App;

  // ---------------------------------------------------------------- theme
  function applyTheme() {
    const t = App.state ? App.state.settings.theme : 'system';
    const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  // ---------------------------------------------------------------- layout
  function reportLayout() {
    const r = $('#content').getBoundingClientRect();
    window.craft.layout({ x: r.left, y: r.top, width: r.width, height: r.height });
  }
  new ResizeObserver(reportLayout).observe($('#content'));
  window.addEventListener('resize', reportLayout);
  App.reportLayout = reportLayout;

  /** While a popover covers the page, show a still picture of it instead. */
  App.pushOverlay = async () => {
    App.overlayCount += 1;
    if (App.overlayCount === 1) {
      const image = await window.craft.overlay(true);
      if (App.overlayCount > 0) $('#content-still').style.backgroundImage = image ? `url(${image})` : 'none';
    }
  };
  App.popOverlay = () => {
    App.overlayCount = Math.max(0, App.overlayCount - 1);
    if (App.overlayCount === 0) {
      window.craft.overlay(false);
      setTimeout(() => {
        if (App.overlayCount === 0) $('#content-still').style.backgroundImage = 'none';
      }, 120);
    }
  };

  // ---------------------------------------------------------------- helpers
  const activeSpace = () => App.state.spaces.find((s) => s.id === App.state.activeSpaceId) || App.state.spaces[0];
  const initials = (s) => {
    if (s.id === 0) return '';
    const src = s.createdBy === 'agent' ? s.agent || s.name : s.name;
    const words = String(src).replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
    return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
  };
  const statusText = (s) => ({
    running: s.agentActive ? 'Agent working' : 'Agent idle',
    needsYou: 'Needs you',
    userControl: 'You have control',
    done: 'Finished',
    stopped: 'Stopped',
    idle: '',
  }[s.status] || s.status);
  const displayUrl = (url) => {
    if (!url || /^craft:\/\/newtab\/?$/.test(url) || url === 'about:blank') return '';
    return url;
  };
  const host = (url) => {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  };

  // ---------------------------------------------------------------- rail
  function renderRail() {
    const wrap = $('#rail-spaces');
    const spaces = App.state.spaces;
    const nodes = [];
    spaces.forEach((s, i) => {
      if (i === 1) nodes.push(el('div', { class: 'rail-sep' }));
      const cls = ['space-chip'];
      if (s.id === 0) cls.push('home');
      if (s.id === App.state.activeSpaceId) cls.push('active');
      if (s.createdBy === 'agent') {
        if (s.status === 'running' && s.agentActive) cls.push('running');
        else if (s.status === 'needsYou' || s.status === 'userControl') cls.push('needs');
        else if (s.status === 'done') cls.push('done');
        else if (s.status === 'stopped') cls.push('stopped');
      }
      const title = `${s.id === 0 ? 'My Space (Space 0)' : s.name}${s.agent ? ` · ${s.agent}` : ''}${statusText(s) ? ` · ${statusText(s)}` : ''}\n${s.tabCount} tab${s.tabCount === 1 ? '' : 's'}`;
      const chip = el('button', {
        class: cls.join(' '),
        title,
        'aria-label': title,
        style: `--chip-color:${s.color}`,
        onclick: () => window.craft.spaces.switch(s.id),
        oncontextmenu: (e) => {
          e.preventDefault();
          spaceMenu(s, chip);
        },
      },
      el('span', { class: 'glyph' }, s.id === 0 ? svg('<path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-5H9v5H5a1 1 0 0 1-1-1z"/>') : initials(s)),
      s.createdBy === 'agent' ? el('span', { class: 'dot' }) : null);
      nodes.push(chip);
    });
    wrap.replaceChildren(...nodes);
  }

  function spaceMenu(space, anchor) {
    const items = [];
    items.push({ label: 'Open', run: () => window.craft.spaces.switch(space.id) });
    if (space.id !== 0) items.push({ label: 'Rename…', run: () => promptModal('Rename Space', space.name, (v) => window.craft.spaces.rename(space.id, v)) });
    if (space.ownership === 'agent') items.push({ label: 'Take over', run: () => window.craft.spaces.takeOver(space.id) });
    if (space.ownership === 'agentDelegatedToUser') items.push({ label: 'Hand back to agent', run: () => window.craft.spaces.handBack(space.id) });
    if (space.createdBy === 'agent' && space.status !== 'stopped' && space.status !== 'done') items.push({ label: 'Stop agent', danger: true, run: () => window.craft.spaces.stop(space.id) });
    if (space.id !== 0) items.push({ sep: true }, { label: 'Close Space', danger: true, run: () => window.craft.spaces.close(space.id) });
    openMenu(anchor, items, { side: 'right' });
  }

  // ---------------------------------------------------------------- tabs
  let dragTab = null;
  function renderTabs() {
    const space = activeSpace();
    const title = $('#space-title');
    title.style.setProperty('--chip-color', space.color);
    title.replaceChildren(el('span', { class: 'swatch' }), space.id === 0 ? 'My Space' : space.name);
    title.title = space.id === 0 ? 'Space 0 — your own Space' : `${space.name}${space.agent ? ` (${space.agent})` : ''}`;
    const tabs = space.tabs.map((t, index) => {
      const fav = el('span', { class: `fav${t.loading ? ' loading' : ''}` });
      if (!t.loading && t.favicon) fav.style.backgroundImage = `url("${t.favicon.replace(/"/g, '%22')}")`;
      const node = el('div', {
        class: `tab${t.id === space.activeTabId ? ' active' : ''}`,
        role: 'tab',
        title: `${t.title}\n${t.url}${t.label ? `\nAgent page ${t.label}` : ''}`,
        draggable: 'true',
        style: `--chip-color:${space.color}`,
        onmousedown: (e) => {
          if (e.button === 0) window.craft.tabs.activate(t.id);
          if (e.button === 1) {
            e.preventDefault();
            window.craft.tabs.close(t.id);
          }
        },
        ondragstart: () => {
          dragTab = t.id;
          node.classList.add('dragging');
        },
        ondragend: () => node.classList.remove('dragging'),
        ondragover: (e) => e.preventDefault(),
        ondrop: (e) => {
          e.preventDefault();
          if (dragTab !== null && dragTab !== t.id) window.craft.tabs.move(dragTab, index);
          dragTab = null;
        },
      },
      fav,
      t.label ? el('span', { class: 'label-chip' }, t.label) : null,
      el('span', { class: 'title' }, t.title || host(t.url) || 'New Tab'),
      el('button', { class: 'close', title: 'Close tab', 'aria-label': 'Close tab', onmousedown: (e) => e.stopPropagation(), onclick: () => window.craft.tabs.close(t.id) }, svg('<path d="M6 6l12 12M18 6L6 18"/>')));
      return node;
    });
    $('#tabs').replaceChildren(...tabs);
  }

  // ---------------------------------------------------------------- toolbar
  function renderToolbar() {
    const nav = App.state.nav;
    $('#btn-back').disabled = !nav || !nav.canGoBack;
    $('#btn-forward').disabled = !nav || !nav.canGoForward;
    $('#btn-reload').classList.toggle('loading', Boolean(nav && nav.loading));
    $('#btn-star').classList.toggle('on', Boolean(nav && nav.bookmarked));
    const icon = $('#omni-icon');
    icon.classList.toggle('secure', Boolean(nav && nav.secure && !String(nav.url).startsWith('craft://')));
    if (!App.addressEditing) $('#address').value = nav ? displayUrl(nav.url) : '';
    const dl = App.state.downloads;
    const badge = $('#dl-badge');
    badge.hidden = !dl.active;
    badge.textContent = dl.active;
    $('#btn-panel').classList.toggle('on', document.body.classList.contains('panel-open'));
  }

  function renderBookmarks() {
    const bar = $('#bookmarks-bar');
    const on = App.state.settings.showBookmarksBar;
    bar.classList.toggle('off', !on);
    if (!on) return;
    const items = App.state.bookmarks.map((b) => {
      const ico = el('img', { src: `https://${host(b.url)}/favicon.ico`, alt: '' });
      ico.onerror = () => ico.replaceWith(el('span', { class: 'bm-ico' }));
      return el('button', {
        class: 'bm',
        title: `${b.title}\n${b.url}`,
        onclick: (e) => window.craft.nav.go(b.url, e.ctrlKey || e.metaKey),
        onauxclick: (e) => e.button === 1 && window.craft.nav.go(b.url, true),
      }, ico, b.title || host(b.url));
    });
    const folders = App.state.bookmarkFolders.map((f) => el('button', { class: 'bm', title: f, onclick: () => window.craft.lib.open('craft://bookmarks', true) }, '📁 ', f));
    if (!items.length && !folders.length) items.push(el('span', { class: 'bm-empty' }, 'Bookmarks you add with ☆ appear here.'));
    bar.replaceChildren(...items, ...folders);
  }

  function renderBanner() {
    const b = $('#space-banner');
    const s = activeSpace();
    if (s.createdBy !== 'agent') {
      b.hidden = true;
      return;
    }
    b.hidden = false;
    b.style.setProperty('--chip-color', s.color);
    b.classList.toggle('needs', s.ownership === 'agentDelegatedToUser');
    const who = el('span', { class: 'who' }, el('span', { class: 'glyph' }, initials(s)), s.agent || 'Agent');
    const buttons = [];
    let msg = '';
    if (s.ownership === 'agent') {
      msg = s.agentActive ? `is working in this Space${s.message ? ` — ${s.message}` : '…'}` : 'controls this Space (idle).';
      buttons.push(el('button', { class: 'btn', onclick: () => window.craft.spaces.takeOver(s.id) }, 'Take over'));
      buttons.push(el('button', { class: 'btn danger', onclick: () => window.craft.spaces.stop(s.id) }, 'Stop'));
    } else if (s.ownership === 'agentDelegatedToUser') {
      msg = s.status === 'needsYou' ? `needs you: ${s.message}` : s.message || 'You have control. The agent waits.';
      buttons.push(el('button', { class: 'btn primary', onclick: () => window.craft.spaces.handBack(s.id) }, 'Hand back to agent'));
      buttons.push(el('button', { class: 'btn danger', onclick: () => window.craft.spaces.stop(s.id) }, 'Stop'));
    } else {
      msg = s.status === 'stopped' ? '— you stopped this agent. Its tabs are yours now.' : `finished “${s.name}”. Kept pages are yours.`;
      buttons.push(el('button', { class: 'btn', onclick: () => window.craft.spaces.close(s.id) }, 'Close Space'));
    }
    b.replaceChildren(s.ownership === 'agent' && s.agentActive ? el('span', { class: 'live' }) : s.ownership === 'agentDelegatedToUser' ? el('span', { class: 'live' }) : null, who, el('span', { class: 'msg' }, msg), ...buttons);
  }

  function render() {
    if (!App.state) return;
    applyTheme();
    renderRail();
    renderTabs();
    renderToolbar();
    renderBookmarks();
    renderBanner();
    requestAnimationFrame(reportLayout);
  }

  // ---------------------------------------------------------------- address bar
  const address = $('#address');
  address.addEventListener('focus', () => {
    App.addressEditing = true;
    address.select();
  });
  address.addEventListener('blur', () => {
    setTimeout(() => {
      App.addressEditing = false;
      closeSuggest();
      renderToolbar();
    }, 150);
  });
  address.addEventListener('input', async () => {
    const q = address.value;
    const list = q.trim() ? await window.craft.nav.suggest(q) : [];
    App.suggestions = [{ kind: 'go', url: q, title: q }, ...list];
    App.suggestIndex = -1;
    if (q.trim()) openSuggest();
    else closeSuggest();
  });
  address.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const pick = App.suggestIndex > 0 ? App.suggestions[App.suggestIndex].url : address.value;
      window.craft.nav.go(pick, e.altKey);
      App.addressEditing = false;
      closeSuggest();
      address.blur();
    } else if (e.key === 'Escape') {
      App.addressEditing = false;
      closeSuggest();
      renderToolbar();
      address.blur();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!App.suggestions.length) return;
      e.preventDefault();
      const n = App.suggestions.length;
      App.suggestIndex = (App.suggestIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      address.value = App.suggestIndex > 0 ? App.suggestions[App.suggestIndex].url : App.suggestions[0].url;
      openSuggest();
    }
  });

  let suggestOpen = false;
  function openSuggest() {
    const box = $('#suggest');
    const r = $('#omnibox').getBoundingClientRect();
    box.style.left = `${r.left}px`;
    box.style.top = `${r.bottom + 6}px`;
    box.style.width = `${r.width}px`;
    box.replaceChildren(...App.suggestions.map((s, i) => el('button', {
      class: `menu-item${i === App.suggestIndex ? ' sel' : ''}`,
      onmousedown: (e) => {
        e.preventDefault();
        window.craft.nav.go(s.url);
        App.addressEditing = false;
        closeSuggest();
        address.blur();
      },
    },
    el('span', { class: 's-kind' }, s.kind === 'go' ? (/\s/.test(s.url) || !/\./.test(s.url) ? 'Search' : 'Go to') : s.kind),
    el('span', { class: 's-title' }, s.title || s.url),
    s.kind !== 'go' ? el('span', { class: 's-url' }, s.url) : null)));
    box.hidden = false;
    if (!suggestOpen) {
      suggestOpen = true;
      App.pushOverlay();
    }
  }
  function closeSuggest() {
    $('#suggest').hidden = true;
    if (suggestOpen) {
      suggestOpen = false;
      App.popOverlay();
    }
  }

  // ---------------------------------------------------------------- menus
  let menuOpen = null;
  function openMenu(anchor, items, { side = 'below' } = {}) {
    closeMenu();
    const box = $('#popover');
    box.replaceChildren(...items.map((it) => (it.sep
      ? el('div', { class: 'menu-sep' })
      : el('button', {
        class: 'menu-item',
        style: it.danger ? 'color:var(--danger)' : '',
        onclick: () => {
          closeMenu();
          it.run();
        },
      }, it.icon ? svg(it.icon) : null, it.label, it.kbd ? el('span', { class: 'kbd' }, it.kbd) : null))));
    box.hidden = false;
    const r = anchor.getBoundingClientRect();
    const bw = 260;
    box.style.minWidth = `${bw}px`;
    if (side === 'right') {
      box.style.left = `${r.right + 8}px`;
      box.style.top = `${r.top}px`;
    } else {
      box.style.left = `${Math.min(window.innerWidth - bw - 12, r.right - bw)}px`;
      box.style.top = `${r.bottom + 6}px`;
    }
    menuOpen = box;
    App.pushOverlay();
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  }
  function outside(e) {
    if (menuOpen && !menuOpen.contains(e.target)) closeMenu();
  }
  function closeMenu() {
    if (!menuOpen) return;
    menuOpen.hidden = true;
    menuOpen = null;
    document.removeEventListener('mousedown', outside, true);
    App.popOverlay();
  }
  App.openMenu = openMenu;

  function mainMenu() {
    const dark = document.documentElement.classList.contains('dark');
    openMenu($('#btn-menu'), [
      { label: 'New tab', kbd: 'Ctrl+T', icon: '<path d="M12 5v14M5 12h14"/>', run: () => window.craft.tabs.create() },
      { label: 'New Space', kbd: 'Ctrl+Shift+N', icon: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 9v6M9 12h6"/>', run: newSpace },
      { sep: true },
      { label: 'History', kbd: 'Ctrl+H', icon: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>', run: () => window.craft.tabs.create('craft://history') },
      { label: 'Bookmarks', kbd: 'Ctrl+Shift+O', icon: '<path d="M7 4h10v16l-5-3-5 3z"/>', run: () => window.craft.tabs.create('craft://bookmarks') },
      { label: 'Downloads', kbd: 'Ctrl+J', icon: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', run: () => window.craft.tabs.create('craft://downloads') },
      { label: 'Spaces & agents', icon: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>', run: () => window.craft.tabs.create('craft://spaces') },
      { sep: true },
      { label: dark ? 'Light theme' : 'Dark theme', icon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', run: toggleTheme },
      { label: 'Import from Chrome…', icon: '<path d="M4 12h12M12 6l6 6-6 6"/>', run: firstRunModal },
      { label: 'Find in page', kbd: 'Ctrl+F', icon: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>', run: openFind },
      { label: 'Settings', kbd: 'Ctrl+,', icon: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>', run: () => window.craft.tabs.create('craft://settings') },
    ]);
  }

  function toggleTheme() {
    const dark = document.documentElement.classList.contains('dark');
    window.craft.lib.setSettings({ theme: dark ? 'light' : 'dark' });
  }

  // ---------------------------------------------------------------- modals
  function openModal(content) {
    const wrap = $('#modal');
    wrap.replaceChildren(el('div', { class: 'modal', role: 'dialog' }, ...content));
    wrap.hidden = false;
    App.pushOverlay();
    return () => {
      wrap.hidden = true;
      App.popOverlay();
    };
  }

  function promptModal(title, value, done) {
    const input = el('input', { type: 'text', value: value || '' });
    const close = openModal([
      el('h2', {}, title),
      input,
      el('div', { class: 'row' },
        el('button', { class: 'btn ghost', onclick: () => close() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: () => { close(); done(input.value); } }, 'Save')),
    ]);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        close();
        done(input.value);
      }
      if (e.key === 'Escape') close();
    });
    setTimeout(() => input.focus(), 50);
  }

  function newSpace() {
    promptModal('New Space', '', (name) => window.craft.spaces.create(name.trim() || undefined));
  }

  /** First launch: offer Chrome import and the agent skill. */
  function firstRunModal() {
    const found = App.info.chromeFound;
    const importBox = el('input', { type: 'checkbox', checked: found.length ? true : null, disabled: found.length ? null : true });
    const skillBox = el('input', { type: 'checkbox', checked: true });
    const status = el('div', { class: 'status' });
    const close = openModal([
      el('h2', {}, 'Welcome to CraftOpenLite'),
      el('p', {}, 'A browser for you and your AI agents. Agents work in their own Spaces, so your tabs stay yours.'),
      el('label', { class: 'check' }, importBox, el('span', {}, 'Bring over your Chrome bookmarks and history',
        el('small', {}, found.length ? `Found: ${found.join(', ')}` : 'No Chrome, Chromium or Brave profile was found.'))),
      el('label', { class: 'check' }, skillBox, el('span', {}, 'Let my coding agents use this browser',
        el('small', {}, 'Adds the craft-browser skill for Claude Code, Codex, OpenCode and Antigravity.'))),
      status,
      el('div', { class: 'row' },
        el('button', { class: 'btn ghost', onclick: () => { window.craft.lib.setSettings({ firstRunDone: true }); close(); } }, 'Not now'),
        el('button', {
          class: 'btn primary',
          onclick: async (e) => {
            e.target.disabled = true;
            const notes = [];
            if (importBox.checked) {
              status.textContent = 'Importing…';
              const r = await window.craft.lib.importChrome();
              notes.push(r.message + (r.note ? ` (${r.note})` : ''));
            }
            if (skillBox.checked) {
              const r = await window.craft.lib.installSkill();
              notes.push(`Skill added for ${r.installed.join(', ')}.`);
            }
            await window.craft.lib.setSettings({ firstRunDone: true });
            status.textContent = notes.join(' ');
            setTimeout(close, notes.length ? 1800 : 0);
          },
        }, 'Continue')),
    ]);
  }

  // ---------------------------------------------------------------- find
  function openFind() {
    $('#find-bar').hidden = false;
    $('#find-input').focus();
    $('#find-input').select();
    requestAnimationFrame(reportLayout);
  }
  function closeFind() {
    $('#find-bar').hidden = true;
    window.craft.find.stop();
    requestAnimationFrame(reportLayout);
  }
  $('#find-input').addEventListener('input', (e) => window.craft.find.start(e.target.value, {}));
  $('#find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') window.craft.find.start(e.target.value, { forward: !e.shiftKey, findNext: true });
    if (e.key === 'Escape') closeFind();
  });
  $('#find-next').onclick = () => window.craft.find.start($('#find-input').value, { findNext: true });
  $('#find-prev').onclick = () => window.craft.find.start($('#find-input').value, { forward: false, findNext: true });
  $('#find-close').onclick = closeFind;
  window.craft.onFound((r) => {
    $('#find-count').textContent = r.matches ? `${r.activeMatchOrdinal} of ${r.matches}` : 'No matches';
  });

  // ---------------------------------------------------------------- toasts
  function toast(t) {
    const node = el('div', {
      class: `toast ${t.kind || ''}`,
      onclick: () => {
        if (t.spaceId !== undefined) window.craft.spaces.switch(t.spaceId);
        node.remove();
      },
    }, el('span', { class: 't-dot' }), t.text);
    $('#toasts').append(node);
    setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 320);
    }, t.kind === 'handoff' ? 9000 : 4500);
  }
  App.toast = toast;

  // ---------------------------------------------------------------- wiring
  $('#btn-back').onclick = () => window.craft.nav.back();
  $('#btn-forward').onclick = () => window.craft.nav.forward();
  $('#btn-reload').onclick = () => (App.state.nav && App.state.nav.loading ? window.craft.nav.stop() : window.craft.nav.reload());
  $('#btn-star').onclick = () => window.craft.bookmarks.toggle();
  $('#btn-downloads').onclick = () => window.craft.tabs.create('craft://downloads');
  $('#btn-menu').onclick = mainMenu;
  $('#new-tab').onclick = () => window.craft.tabs.create();
  $('#rail-new-space').onclick = newSpace;
  $('#rail-theme').onclick = toggleTheme;
  $('#rail-settings').onclick = () => window.craft.tabs.create('craft://settings');
  $('#tabs').addEventListener('dblclick', (e) => {
    if (e.target === $('#tabs')) window.craft.tabs.create();
  });

  window.craft.onCommand((c) => {
    if (c === 'focus-address') {
      address.focus();
      address.select();
    } else if (c === 'toggle-panel') window.Panel && window.Panel.toggle();
    else if (c === 'find') openFind();
    else if (c === 'find-close') closeFind();
    else if (c === 'new-space') newSpace();
    else if (c && c.type === 'ask-panel' && window.Panel) window.Panel.askAbout(c.text);
  });
  window.craft.onToast(toast);
  window.craft.onState((s) => {
    App.state = s;
    render();
    if (window.Panel) window.Panel.onBrowserState(s);
  });

  const start = () => window.craft.ready().then((info) => {
    App.info = info;
    App.state = info.state;
    try {
      render();
    } catch (error) {
      window.__renderError = String(error && error.stack);
      console.error('render failed', error);
    }
    if (window.Panel) window.Panel.init(info).catch((error) => console.error('panel failed', error));
    if (!info.screenshotMode && !info.state.settings.firstRunDone) setTimeout(firstRunModal, 600);
  });
  // Wait until every UI script (the AI panel included) has loaded.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
