'use strict';
/**
 * @ mentions for the AI panel.
 *   @file   – files under the chat's working folder (autocomplete + content)
 *   @tab    – the page in the current tab (title, URL and readable text)
 *   @space  – the Spaces and their tabs
 */
const fs = require('node:fs');
const path = require('node:path');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', '.venv', 'venv', '__pycache__', '.cache', '.idea', '.vscode', 'coverage']);
const MAX_FILES = 6000;
const MAX_FILE_BYTES = 120 * 1024;

const fileCache = new Map(); // cwd -> {at, files}

/** Relative paths of files in a folder (bounded walk, cached for 20 s). */
function listFiles(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const hit = fileCache.get(cwd);
  if (hit && Date.now() - hit.at < 20000) return hit.files;
  const files = [];
  const walk = (dir, depth) => {
    if (files.length >= MAX_FILES || depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (files.length >= MAX_FILES) return;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full, depth + 1);
      } else if (e.isFile()) {
        files.push(path.relative(cwd, full).split(path.sep).join('/'));
      }
    }
  };
  walk(cwd, 0);
  fileCache.set(cwd, { at: Date.now(), files });
  return files;
}

/** Fuzzy-ish ranking: basename prefix, then substring, then subsequence. */
function searchFiles(cwd, query, limit = 30) {
  const q = String(query || '').toLowerCase();
  const files = listFiles(cwd);
  if (!q) return files.slice(0, limit);
  const scored = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const base = lower.slice(lower.lastIndexOf('/') + 1);
    let score = -1;
    if (base.startsWith(q)) score = 0;
    else if (base.includes(q)) score = 1;
    else if (lower.includes(q)) score = 2;
    else {
      let i = 0;
      for (const ch of lower) if (ch === q[i]) i += 1;
      if (i === q.length) score = 3;
    }
    if (score >= 0) scored.push([score, f.length, f]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.slice(0, limit).map((s) => s[2]);
}

function readFileForPrompt(cwd, rel) {
  const full = path.resolve(cwd, rel);
  if (!full.startsWith(path.resolve(cwd))) return null;
  try {
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      const list = fs.readdirSync(full).slice(0, 200).join('\n');
      return `<folder path="${rel}">\n${list}\n</folder>`;
    }
    const buf = fs.readFileSync(full);
    if (buf.subarray(0, 8000).includes(0)) return `<file path="${rel}">(binary file, ${st.size} bytes)</file>`;
    const text = buf.subarray(0, MAX_FILE_BYTES).toString('utf8');
    return `<file path="${rel}">\n${text}${st.size > MAX_FILE_BYTES ? '\n…(truncated)' : ''}\n</file>`;
  } catch {
    return null;
  }
}

module.exports = { listFiles, searchFiles, readFileForPrompt };
