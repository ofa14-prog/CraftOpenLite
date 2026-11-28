'use strict';
/**
 * Tiny JSON file store used for bookmarks, history, settings, chats.
 * Writes are debounced and atomic (write to a temp file, then rename).
 */
const fs = require('node:fs');
const path = require('node:path');

class JsonStore {
  /**
   * @param {string} file absolute path of the JSON file
   * @param {any} defaults value used when the file is missing or unreadable
   */
  constructor(file, defaults) {
    this.file = file;
    this.data = structuredClone(defaults);
    this.timer = null;
    try {
      const text = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(text);
      this.data = Array.isArray(defaults) ? parsed : { ...structuredClone(defaults), ...parsed };
    } catch {
      /* first run or broken file: keep defaults */
    }
  }

  /** Schedule a save (coalesces bursts of changes). */
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  /** Write immediately. */
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (error) {
      console.error('[store] could not save', this.file, error.message);
    }
  }
}

module.exports = { JsonStore };
