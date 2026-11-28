'use strict';
/**
 * Chat history: every conversation is one JSON file in userData/chats/.
 * An index of titles keeps the History tab fast; search also reads messages.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class ChatStore {
  constructor(userData) {
    this.dir = path.join(userData, 'chats');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  #file(id) {
    if (!/^[\w-]+$/.test(id)) throw new Error('bad chat id');
    return path.join(this.dir, `${id}.json`);
  }

  create({ backend, model, cwd, title } = {}) {
    const now = Date.now();
    const chat = {
      id: crypto.randomUUID(),
      title: title || 'New chat',
      backend: backend || 'claude',
      model: model || 'default',
      cwd: cwd || '',
      sessionId: null,
      created: now,
      updated: now,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      messages: [],
    };
    this.save(chat);
    return chat;
  }

  get(id) {
    try {
      return JSON.parse(fs.readFileSync(this.#file(id), 'utf8'));
    } catch {
      return null;
    }
  }

  save(chat) {
    const c = { ...chat, updated: Date.now() };
    const tmp = `${this.#file(c.id)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
    fs.renameSync(tmp, this.#file(c.id));
    return c;
  }

  rename(id, title) {
    const chat = this.get(id);
    if (!chat) return null;
    chat.title = String(title || '').trim() || chat.title;
    return this.save(chat);
  }

  delete(id) {
    fs.rmSync(this.#file(id), { force: true });
    return true;
  }

  /** Summaries, newest first; query matches titles and message text. */
  list(query = '') {
    const q = String(query).toLowerCase().trim();
    const out = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      let chat;
      try {
        chat = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
      } catch {
        continue;
      }
      let snippet = '';
      if (q) {
        const inTitle = chat.title.toLowerCase().includes(q);
        const hit = (chat.messages || []).find((m) => String(m.content || '').toLowerCase().includes(q));
        if (!inTitle && !hit) continue;
        if (hit) {
          const text = String(hit.content);
          const at = text.toLowerCase().indexOf(q);
          snippet = `${at > 30 ? '…' : ''}${text.slice(Math.max(0, at - 30), at + q.length + 50)}`;
        }
      }
      const last = [...(chat.messages || [])].reverse().find((m) => m.role === 'assistant' || m.role === 'user');
      out.push({
        id: chat.id,
        title: chat.title,
        backend: chat.backend,
        model: chat.model,
        updated: chat.updated,
        messages: (chat.messages || []).length,
        preview: snippet || (last ? String(last.content).slice(0, 120) : ''),
      });
    }
    return out.sort((a, b) => b.updated - a.updated);
  }
}

module.exports = { ChatStore };
