'use strict';
/**
 * Import bookmarks and history from Google Chrome (or Chromium / Brave)
 * on first launch.
 *
 * - Bookmarks are a JSON file and are always readable.
 * - History is a SQLite database. We copy it first (Chrome keeps it locked),
 *   then read it with Node's built-in `node:sqlite` when the runtime has it,
 *   or with the `sqlite3` command-line tool as a fallback.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HISTORY_IMPORT_LIMIT = 5000;

/** Candidate Chrome-family profile folders for this platform. */
function candidateProfiles() {
  const home = os.homedir();
  const roots = [];
  if (process.platform === 'linux') {
    roots.push(
      ['Google Chrome', path.join(home, '.config', 'google-chrome')],
      ['Chromium', path.join(home, '.config', 'chromium')],
      ['Brave', path.join(home, '.config', 'BraveSoftware', 'Brave-Browser')],
      ['Chromium (snap)', path.join(home, 'snap', 'chromium', 'common', 'chromium')],
    );
  } else if (process.platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support');
    roots.push(
      ['Google Chrome', path.join(base, 'Google', 'Chrome')],
      ['Chromium', path.join(base, 'Chromium')],
      ['Brave', path.join(base, 'BraveSoftware', 'Brave-Browser')],
    );
  } else if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    roots.push(
      ['Google Chrome', path.join(local, 'Google', 'Chrome', 'User Data')],
      ['Chromium', path.join(local, 'Chromium', 'User Data')],
      ['Brave', path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data')],
    );
  }
  const out = [];
  for (const [browser, root] of roots) {
    const profile = path.join(root, 'Default');
    if (fs.existsSync(path.join(profile, 'Bookmarks')) || fs.existsSync(path.join(profile, 'History'))) {
      out.push({ browser, profile });
    }
  }
  return out;
}

/** Flatten Chrome's bookmark tree into {title,url,folder}. */
function readBookmarks(profile) {
  const file = path.join(profile, 'Bookmarks');
  if (!fs.existsSync(file)) return [];
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = [];
  const walk = (node, folder) => {
    if (!node) return;
    if (node.type === 'url' && /^https?:/i.test(node.url || '')) out.push({ title: node.name, url: node.url, folder });
    for (const child of node.children || []) walk(child, node.type === 'folder' && node.name ? (folder ? `${folder}/${node.name}` : node.name) : folder);
  };
  const roots = data.roots || {};
  walk(roots.bookmark_bar, '');
  walk(roots.other, 'Other');
  walk(roots.synced, 'Mobile');
  return out;
}

// Chrome stores times as microseconds since 1601-01-01.
const chromeTimeToMs = (t) => Math.round(Number(t) / 1000 - 11644473600000);

function readHistory(profile) {
  const file = path.join(profile, 'History');
  if (!fs.existsSync(file)) return { items: [], note: 'no history file' };
  const tmp = path.join(os.tmpdir(), `craftopenlite-history-${process.pid}.sqlite`);
  fs.copyFileSync(file, tmp);
  const sql = `SELECT url, title, last_visit_time FROM urls WHERE url LIKE 'http%' ORDER BY last_visit_time DESC LIMIT ${HISTORY_IMPORT_LIMIT}`;
  try {
    let rows = null;
    try {
      // eslint-disable-next-line global-require
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(tmp, { readOnly: true });
      rows = db.prepare(sql).all();
      db.close();
    } catch {
      rows = null;
    }
    if (!rows) {
      try {
        const out = execFileSync('sqlite3', ['-json', tmp, sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        rows = out.trim() ? JSON.parse(out) : [];
      } catch {
        return { items: [], note: 'history needs node:sqlite or the sqlite3 tool; bookmarks were imported' };
      }
    }
    return {
      items: rows.map((r) => ({ url: r.url, title: r.title || r.url, ts: chromeTimeToMs(r.last_visit_time) })).reverse(),
      note: null,
    };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Import into the library. Returns a short report for the UI.
 * @param {import('./library').Library} library
 */
function importChrome(library) {
  const profiles = candidateProfiles();
  if (!profiles.length) return { ok: false, message: 'No Chrome, Chromium or Brave profile was found on this computer.' };
  const { browser, profile } = profiles[0];
  let bookmarks = 0;
  let history = 0;
  let note = null;
  try {
    for (const b of readBookmarks(profile)) {
      if (library.addBookmark(b)) bookmarks += 1;
    }
  } catch (error) {
    note = `bookmarks: ${error.message}`;
  }
  try {
    const res = readHistory(profile);
    const items = library.history.data.items;
    const known = new Set(items.map((h) => h.url));
    for (const h of res.items) {
      if (known.has(h.url)) continue;
      items.push({ id: `chrome-${history}-${h.ts}`, ...h });
      history += 1;
    }
    items.sort((a, b) => a.ts - b.ts);
    library.history.save();
    library.emit('changed', 'history');
    note = note || res.note;
  } catch (error) {
    note = `history: ${error.message}`;
  }
  library.setSettings({ chromeImported: true });
  return { ok: true, browser, bookmarks, history, note, message: `Imported ${bookmarks} bookmarks and ${history} history entries from ${browser}.` };
}

module.exports = { importChrome, candidateProfiles };
