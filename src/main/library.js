'use strict';
/**
 * The person's library: settings, bookmarks, history and downloads.
 * Everything is kept as JSON in Electron's userData folder.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { JsonStore } = require('./store');

const HISTORY_LIMIT = 20000;

const DEFAULT_SETTINGS = {
  theme: 'system', // system | light | dark
  searchEngine: 'duckduckgo',
  showBookmarksBar: true,
  panelOpen: false,
  panelWidth: 420,
  firstRunDone: false,
  chromeImported: false,
  skillInstalled: false,
  defaultBackend: 'claude',
  defaultModels: {},
  defaultWorkdir: '',
  agentMode: 'safe', // safe | edit | full
};

const SEARCH_ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
};

class Library extends EventEmitter {
  constructor(userData) {
    super();
    this.settings = new JsonStore(path.join(userData, 'settings.json'), DEFAULT_SETTINGS);
    this.bookmarks = new JsonStore(path.join(userData, 'bookmarks.json'), { items: [] });
    this.history = new JsonStore(path.join(userData, 'history.json'), { items: [] });
    this.downloads = [];
  }

  // ------------------------------------------------------------ settings
  getSettings() {
    return { ...this.settings.data };
  }

  setSettings(patch) {
    Object.assign(this.settings.data, patch || {});
    this.settings.save();
    this.emit('changed', 'settings');
    return this.getSettings();
  }

  /** Turn address-bar text into a URL (or a search). */
  toUrl(input) {
    const text = String(input || '').trim();
    if (!text) return 'craft://newtab';
    if (/^(https?|craft|file|about|data|view-source|chrome):/i.test(text)) return text;
    if (/^localhost(:\d+)?(\/.*)?$/i.test(text) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(text)) return `http://${text}`;
    if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`;
    const engine = SEARCH_ENGINES[this.settings.data.searchEngine] || SEARCH_ENGINES.duckduckgo;
    return engine.url.replace('%s', encodeURIComponent(text));
  }

  // ----------------------------------------------------------- bookmarks
  listBookmarks() {
    return this.bookmarks.data.items;
  }

  isBookmarked(url) {
    return this.bookmarks.data.items.some((b) => b.url === url);
  }

  addBookmark({ url, title, folder = '' }) {
    if (!url || this.isBookmarked(url)) return null;
    const item = { id: crypto.randomUUID(), url, title: title || url, folder, added: Date.now() };
    this.bookmarks.data.items.push(item);
    this.bookmarks.save();
    this.emit('changed', 'bookmarks');
    return item;
  }

  removeBookmark(idOrUrl) {
    const before = this.bookmarks.data.items.length;
    this.bookmarks.data.items = this.bookmarks.data.items.filter((b) => b.id !== idOrUrl && b.url !== idOrUrl);
    if (this.bookmarks.data.items.length !== before) {
      this.bookmarks.save();
      this.emit('changed', 'bookmarks');
    }
  }

  renameBookmark(id, title) {
    const b = this.bookmarks.data.items.find((x) => x.id === id);
    if (b) {
      b.title = title;
      this.bookmarks.save();
      this.emit('changed', 'bookmarks');
    }
  }

  toggleBookmark(url, title) {
    if (this.isBookmarked(url)) {
      this.removeBookmark(url);
      return false;
    }
    this.addBookmark({ url, title });
    return true;
  }

  // ------------------------------------------------------------- history
  addHistory(url, title) {
    if (!url || url.startsWith('craft://') || url.startsWith('about:') || url.startsWith('data:')) return;
    const items = this.history.data.items;
    const last = items[items.length - 1];
    if (last && last.url === url && Date.now() - last.ts < 30000) {
      if (title) last.title = title;
    } else {
      items.push({ id: crypto.randomUUID(), url, title: title || url, ts: Date.now() });
      if (items.length > HISTORY_LIMIT) items.splice(0, items.length - HISTORY_LIMIT);
    }
    this.history.save();
    this.emit('changed', 'history');
  }

  updateHistoryTitle(url, title) {
    const items = this.history.data.items;
    for (let i = items.length - 1; i >= Math.max(0, items.length - 20); i -= 1) {
      if (items[i].url === url) {
        items[i].title = title;
        this.history.save();
        return;
      }
    }
  }

  searchHistory(query = '', limit = 300) {
    const q = String(query).toLowerCase();
    const out = [];
    const items = this.history.data.items;
    for (let i = items.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const h = items[i];
      if (!q || h.url.toLowerCase().includes(q) || (h.title || '').toLowerCase().includes(q)) out.push(h);
    }
    return out;
  }

  deleteHistory(id) {
    this.history.data.items = this.history.data.items.filter((h) => h.id !== id);
    this.history.save();
    this.emit('changed', 'history');
  }

  clearHistory() {
    this.history.data.items = [];
    this.history.save();
    this.emit('changed', 'history');
  }

  /** Most visited sites for the new-tab page. */
  topSites(limit = 8) {
    const counts = new Map();
    for (const h of this.history.data.items.slice(-4000)) {
      let origin;
      try {
        origin = new URL(h.url).origin;
      } catch {
        continue;
      }
      const c = counts.get(origin) || { url: `${origin}/`, title: h.title, count: 0 };
      c.count += 1;
      if (new URL(h.url).pathname === '/') c.title = h.title;
      counts.set(origin, c);
    }
    return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
  }

  /** Address-bar suggestions from bookmarks and history. */
  suggest(query, limit = 8) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return [];
    const seen = new Set();
    const out = [];
    const push = (kind, item) => {
      if (seen.has(item.url) || out.length >= limit) return;
      seen.add(item.url);
      out.push({ kind, url: item.url, title: item.title });
    };
    for (const b of this.bookmarks.data.items) {
      if (b.url.toLowerCase().includes(q) || (b.title || '').toLowerCase().includes(q)) push('bookmark', b);
    }
    for (const h of this.searchHistory(q, 50)) push('history', h);
    return out;
  }

  // ----------------------------------------------------------- downloads
  trackDownload(item, spaceId) {
    const entry = {
      id: crypto.randomUUID(),
      spaceId,
      url: item.getURL(),
      filename: item.getFilename(),
      path: item.getSavePath(),
      total: item.getTotalBytes(),
      received: 0,
      state: 'progressing',
      started: Date.now(),
      item,
    };
    this.downloads.unshift(entry);
    const push = () => this.emit('changed', 'downloads');
    item.on('updated', (_e, state) => {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      entry.path = item.getSavePath();
      entry.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      push();
    });
    item.once('done', (_e, state) => {
      entry.state = state; // completed | cancelled | interrupted
      entry.received = item.getReceivedBytes();
      entry.path = item.getSavePath();
      entry.item = null;
      push();
    });
    push();
    return entry;
  }

  listDownloads() {
    return this.downloads.map(({ item, ...rest }) => rest);
  }

  cancelDownload(id) {
    const d = this.downloads.find((x) => x.id === id);
    if (d && d.item) d.item.cancel();
  }

  clearDownloads() {
    this.downloads = this.downloads.filter((d) => d.state === 'progressing' || d.state === 'paused');
    this.emit('changed', 'downloads');
  }
}

module.exports = { Library, SEARCH_ENGINES, DEFAULT_SETTINGS };
