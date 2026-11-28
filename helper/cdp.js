'use strict';
/**
 * Chrome DevTools Protocol client for the browser endpoint, with flattened
 * sessions so one WebSocket drives every page.
 */
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

class CdpError extends Error {
  constructor(method, error) {
    super(`${method}: ${error.message || JSON.stringify(error)}`);
    this.code = error.code;
  }
}

class Cdp extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  /** Read <userData>/DevToolsActivePort and return the browser WebSocket URL. */
  static endpointFromUserData(userData) {
    const text = fs.readFileSync(path.join(userData, 'DevToolsActivePort'), 'utf8').trim().split('\n');
    return { port: Number(text[0]), url: `ws://127.0.0.1:${text[0]}${text[1]}` };
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.onopen = () => resolve(this);
      ws.onerror = (e) => reject(new Error(`CDP connection failed: ${e.message || 'error'}`));
      ws.onclose = () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new Error('CDP connection closed'));
        this.pending.clear();
        this.emit('close');
      };
      ws.onmessage = (e) => this.#onMessage(e.data);
    });
  }

  #onMessage(data) {
    const msg = JSON.parse(data);
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new CdpError(p.method, msg.error));
      else p.resolve(msg.result || {});
      return;
    }
    this.emit('event', msg);
    this.emit(msg.method, msg.params || {}, msg.sessionId);
  }

  send(method, params = {}, sessionId = undefined, timeout = 30000) {
    if (this.closed) return Promise.reject(new Error('CDP connection closed'));
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`${method} timed out after ${timeout} ms`), { code: 'CRAFT_PAGE_UNRESPONSIVE' }));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

module.exports = { Cdp, CdpError };
