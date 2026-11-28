'use strict';
/**
 * WebSocket channel between the CraftOpenLite extension (chat side panel,
 * Space Manager, background worker) and the helper. It shares the control
 * API's port at /ui and accepts only connections whose Origin is our own
 * extension, so web pages cannot use it.
 *
 * Pages call:   { id, method, params: [] }  ->  { id, result } | { id, error }
 * Helper sends: { event, data }              (to every page)
 * Helper calls the background worker: { id, call, params } -> { id, result }
 */
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('node:events');

class UiBridge extends EventEmitter {
  constructor(server, extensionIds) {
    super();
    this.origins = new Set(extensionIds.map((id) => `chrome-extension://${id}`));
    this.handlers = new Map();
    this.clients = new Set();
    this.background = null;
    this.nextCall = 1;
    this.pendingCalls = new Map();
    this.wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      if (!req.url.startsWith('/ui') || !this.origins.has(req.headers.origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.#client(ws));
    });
  }

  handle(method, fn) {
    this.handlers.set(method, fn);
  }

  #client(ws) {
    this.clients.add(ws);
    ws.on('close', () => {
      this.clients.delete(ws);
      if (this.background === ws) this.background = null;
    });
    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.ping) return;
      if (msg.hello === 'background') {
        this.background = ws;
        this.emit('background');
        return;
      }
      if (msg.reply !== undefined) {
        const p = this.pendingCalls.get(msg.reply);
        if (p) {
          this.pendingCalls.delete(msg.reply);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error));
          else p.resolve(msg.result);
        }
        return;
      }
      const fn = this.handlers.get(msg.method);
      if (!fn) {
        ws.send(JSON.stringify({ id: msg.id, error: `unknown method ${msg.method}` }));
        return;
      }
      try {
        const result = await fn(...(msg.params || []));
        ws.send(JSON.stringify({ id: msg.id, result: result === undefined ? null : result }));
      } catch (error) {
        ws.send(JSON.stringify({ id: msg.id, error: String(error && error.message ? error.message : error) }));
      }
    });
  }

  broadcast(event, data) {
    const text = JSON.stringify({ event, data });
    for (const ws of this.clients) if (ws.readyState === 1) ws.send(text);
  }

  /** Ask the extension's background worker to do something only it can (windows, tabs, the visible tab picture). */
  call(name, params = {}, timeout = 8000) {
    if (!this.background || this.background.readyState !== 1) return Promise.reject(new Error('extension not connected'));
    const id = this.nextCall++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(id);
        reject(new Error(`${name} timed out`));
      }, timeout);
      this.pendingCalls.set(id, { resolve, reject, timer });
      this.background.send(JSON.stringify({ id, call: name, params }));
    });
  }
}

module.exports = { UiBridge };
