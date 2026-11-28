'use strict';
/**
 * Local HTTP control API for agents (127.0.0.1 only, token protected).
 *
 * The endpoint, token and Chromium remote-debugging port are written to
 * ~/.craftopenlite/endpoint.json (mode 600) so the `craft-browser` CLI can
 * find them. Every route answers JSON: { ok: true, result } or
 * { ok: false, error: { code, message } }.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const actions = require('./automation/page-actions');
const { SpaceError, PAGE_BUDGET } = require('./spaces');

function stateHome() {
  return process.env.CRAFT_BROWSER_HOME || path.join(os.homedir(), '.craftopenlite');
}

function endpointFile() {
  return path.join(stateHome(), 'endpoint.json');
}

/** Address-bar style input to a URL (search goes to Google, like the default Chromium setup). */
function toUrl(input) {
  const text = String(input || '').trim();
  if (!text) return 'about:blank';
  if (/^(https?|file|about|data|view-source|chrome):/i.test(text)) return text;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(text) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(text)) return `http://${text}`;
  if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('request too large'), { code: 'CRAFT_REQUEST_TOO_LARGE', status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('body is not JSON'), { code: 'CRAFT_BAD_REQUEST', status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

class ControlApi {
  /**
   * @param {{browser: import('./browser').Browser, version: string, getCdpPort: () => number|null, skillText: () => string}} opts
   */
  constructor(opts) {
    this.browser = opts.browser;
    this.version = opts.version;
    this.getCdpPort = opts.getCdpPort;
    this.skillText = opts.skillText;
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = null;
    this.port = null;
    this.debuggers = new Map();
  }

  async start(preferredPort = Number(process.env.CRAFT_BROWSER_API_PORT) || 47821) {
    this.server = http.createServer((req, res) => this.#handle(req, res));
    this.server.keepAliveTimeout = 5000;
    this.port = await new Promise((resolve) => {
      const tryListen = (port) => {
        this.server.once('error', () => tryListen(0));
        this.server.listen(port, '127.0.0.1', () => resolve(this.server.address().port));
      };
      tryListen(preferredPort);
    });
    this.writeEndpoint();
    return this.port;
  }

  url() {
    return `http://127.0.0.1:${this.port}`;
  }

  writeEndpoint() {
    const cdpPort = this.getCdpPort();
    const info = {
      app: 'CraftOpenLite',
      version: this.version,
      pid: process.pid,
      apiUrl: this.url(),
      token: this.token,
      cdpPort,
      cdpUrl: cdpPort ? `http://127.0.0.1:${cdpPort}` : null,
      started: new Date().toISOString(),
    };
    fs.mkdirSync(stateHome(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(endpointFile(), JSON.stringify(info, null, 2), { mode: 0o600 });
    return info;
  }

  stop() {
    try {
      const info = JSON.parse(fs.readFileSync(endpointFile(), 'utf8'));
      if (info.pid === process.pid) fs.rmSync(endpointFile(), { force: true });
    } catch {
      /* nothing to remove */
    }
    if (this.server) this.server.close();
  }

  // -------------------------------------------------------------- routing

  async #handle(req, res) {
    const send = (status, payload) => {
      const body = JSON.stringify(payload);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body);
    };
    try {
      const host = String(req.headers.host || '');
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(403, { ok: false, error: { code: 'CRAFT_FORBIDDEN', message: 'Only local requests are allowed.' } });
      if (req.headers.origin) return send(403, { ok: false, error: { code: 'CRAFT_FORBIDDEN', message: 'Browser pages may not call the control API.' } });
      const url = new URL(req.url, this.url());
      if (url.pathname !== '/v1/health' && req.headers['x-craft-token'] !== this.token) {
        return send(401, { ok: false, error: { code: 'CRAFT_UNAUTHORIZED', message: 'Missing or wrong x-craft-token. Read it from ~/.craftopenlite/endpoint.json.' } });
      }
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = await this.#route(req.method, url, body);
      send(200, { ok: true, result: result === undefined ? null : result });
    } catch (error) {
      const status = error.status || (error.code ? 409 : 500);
      send(status, { ok: false, error: { code: error.code || 'CRAFT_INTERNAL', message: error.message, ...(error.matches ? { matches: error.matches } : {}) } });
    }
  }

  async #route(method, url, body) {
    const b = this.browser;
    const parts = url.pathname.split('/').filter(Boolean); // ["v1", ...]
    if (parts[0] !== 'v1') throw new SpaceError('CRAFT_NOT_FOUND', `Unknown route ${url.pathname}`, 404);
    const [, a, id, sub, label, action] = parts;

    if (a === 'health') return { app: 'CraftOpenLite' };
    if (a === 'status' && method === 'GET') {
      return { app: 'CraftOpenLite', version: this.version, cdpPort: this.getCdpPort(), spaces: b.spaces.size, pageBudget: PAGE_BUDGET };
    }
    if (a === 'skill' && method === 'GET') return { text: this.skillText() };
    if (a !== 'spaces') throw new SpaceError('CRAFT_NOT_FOUND', `Unknown route ${url.pathname}`, 404);

    if (!id) {
      if (method === 'GET') return b.listSpaces();
      if (method === 'POST') return b.createAgentSpace(body.name, { agent: body.agent || 'agent', runId: body.runId || null });
    }
    const space = b.requireSpace(decodeURIComponent(id));

    if (!sub) return b.describeSpace(space);
    switch (sub) {
      case 'claim':
        return b.claimSpace(space.id, body.agent);
      case 'hand-off':
        return b.handOff(space.id, body.message);
      case 'take-over':
        return b.takeOverByAgent(space.id);
      case 'wait-control':
        return b.waitForControl(space.id, Number(body.timeout) || undefined);
      case 'complete':
        return b.completeSpace(space.id, Array.isArray(body.keep) ? body.keep : []);
      case 'close':
        return b.closeSpace(space.id);
      case 'state':
        b.touch(space, String(body.message || ''));
        return b.describeSpace(space);
      case 'show':
        return b.switchSpace(space.id);
      case 'tabs':
        return b.spaceTabs(space);
      case 'adopt':
        b.assertAgentControl(space);
        return b.adopt(space, body.targetId, body.as);
      case 'release':
        return b.release(space, body.label);
      case 'cdp':
        b.assertAgentControl(space);
        throw new SpaceError('CRAFT_UNSUPPORTED', 'Browser-level CDP: connect to the cdpUrl in endpoint.json instead.', 400);
      case 'pages':
        if (!label) {
          if (method === 'GET') return b.managedPages(space);
          b.assertAgentControl(space);
          b.touch(space);
          const page = await b.newAgentPage(space, body.url || 'about:blank');
          if (body.url && body.url !== 'about:blank') {
            const tab = b.pageByLabel(space, page.label);
            await actions.navigate(tab.view.webContents, toUrl(body.url), body.timeout || 30000).catch(() => {});
          }
          return page;
        }
        return this.#pageAction(space, decodeURIComponent(label), action || 'info', body);
      default:
        throw new SpaceError('CRAFT_NOT_FOUND', `Unknown space route ${sub}`, 404);
    }
  }

  async #pageAction(space, label, action, body) {
    const b = this.browser;
    const readOnly = ['info', 'url', 'title'].includes(action);
    if (!readOnly) b.assertAgentControl(space);
    const tab = b.pageByLabel(space, label);
    const wc = tab.view.webContents;
    b.touch(space);
    const popups = [];
    const onPopup = (p) => {
      if (p.spaceId === space.id && p.opener === label) popups.push({ label: p.label, targetId: p.targetId });
    };
    b.on('popup', onPopup);
    try {
      const result = await this.#runAction(space, tab, wc, action, body);
      if (popups.length && result && typeof result === 'object' && !Array.isArray(result)) result.popups = popups;
      return result;
    } finally {
      b.removeListener('popup', onPopup);
    }
  }

  async #runAction(space, tab, wc, action, body) {
    const b = this.browser;
    switch (action) {
      case 'info':
        return { label: tab.label, spaceId: space.id, targetId: String(tab.id), url: wc.getURL(), title: await actions.evaluate(wc, { expression: 'document.title' }).catch(() => wc.getTitle()), loading: wc.isLoading(), openedBy: tab.openedBy };
      case 'url':
        return wc.getURL();
      case 'title':
        return actions.evaluate(wc, { expression: 'document.title' }).catch(() => wc.getTitle());
      case 'goto': {
        const url = toUrl(body.url);
        return actions.navigate(wc, url, body.timeout);
      }
      case 'reload':
        return actions.navigate(wc, wc.getURL(), body.timeout);
      case 'back':
        wc.navigationHistory.goBack();
        await actions.waitForLoadState(wc, { timeout: body.timeout || 30000 }).catch(() => {});
        return { url: wc.getURL() };
      case 'forward':
        wc.navigationHistory.goForward();
        await actions.waitForLoadState(wc, { timeout: body.timeout || 30000 }).catch(() => {});
        return { url: wc.getURL() };
      case 'snapshot':
        return actions.snapshot(wc, { scope: body.scope, root: body.root });
      case 'text':
        return actions.pageText(wc, body.max || 30000);
      case 'screenshot': {
        const png = await actions.screenshot(wc);
        return { png: png.toString('base64'), bytes: png.length };
      }
      case 'click':
        return actions.click(wc, body.selector, { label: body.label, timeout: body.timeout });
      case 'dblclick':
        return actions.click(wc, body.selector, { label: body.label, timeout: body.timeout, clickCount: 2 });
      case 'hover':
        return actions.hover(wc, body.selector, { label: body.label, timeout: body.timeout });
      case 'fill':
        return actions.fill(wc, body.selector, body.value, { timeout: body.timeout });
      case 'focus':
        return actions.focus(wc, body.selector, { timeout: body.timeout });
      case 'press':
        return actions.press(wc, body.selector, body.key, { timeout: body.timeout });
      case 'type':
        return actions.typeText(wc, body.text);
      case 'selectOption':
        return actions.selectOption(wc, body.selector, body.values);
      case 'scroll':
        return actions.scroll(wc, body.dx, body.dy, body.x, body.y);
      case 'mouse': {
        const { kind = 'click', x = 0, y = 0, label, button = 'left' } = body;
        if (kind === 'click') return actions.mouseClick(wc, x, y, { label, button }).then(() => ({ action: 'mouse.click', x, y }));
        if (kind === 'move') {
          wc.sendInputEvent({ type: 'mouseMove', x, y });
          return { action: 'mouse.move', x, y };
        }
        if (kind === 'down' || kind === 'up') {
          wc.sendInputEvent({ type: kind === 'down' ? 'mouseDown' : 'mouseUp', x, y, button, clickCount: 1 });
          return { action: `mouse.${kind}` };
        }
        if (kind === 'wheel') return actions.scroll(wc, body.dx || 0, body.dy || 0, x, y);
        throw new SpaceError('CRAFT_BAD_REQUEST', `unknown mouse action ${kind}`, 400);
      }
      case 'evaluate':
        return { value: await actions.evaluate(wc, body) };
      case 'waitForSelector':
        return actions.waitForSelector(wc, body.selector, { state: body.state, timeout: body.timeout });
      case 'waitForURL':
        return actions.waitForURL(wc, body.pattern, { timeout: body.timeout });
      case 'waitForLoadState':
        return actions.waitForLoadState(wc, { timeout: body.timeout });
      case 'waitForFunction':
        return actions.waitForFunction(wc, body);
      case 'setInputFiles':
        return this.#setInputFiles(wc, body.selector, body.files);
      case 'cdp':
        return this.#cdp(wc, body.method, body.params);
      case 'bringToFront':
        await b.activateTab(tab.id);
        return { shown: true };
      case 'close':
        await b.closeTab(tab.id);
        return { closed: true };
      default:
        throw new SpaceError('CRAFT_NOT_FOUND', `Unknown page action ${action}`, 404);
    }
  }

  async #debuggerFor(wc) {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      wc.once('destroyed', () => this.debuggers.delete(wc.id));
    }
    return wc.debugger;
  }

  async #cdp(wc, method, params = {}) {
    if (!/^(Page|Runtime|DOM|Network|Input|Emulation|Accessibility|CSS|Overlay|Log|Storage|Fetch)\./.test(String(method))) {
      throw new SpaceError('CRAFT_CDP_METHOD_NOT_ALLOWED', `page.cdp() accepts Page, Runtime, DOM, Network, Input, Emulation, Accessibility and similar page domains; got ${method}.`, 400);
    }
    const dbg = await this.#debuggerFor(wc);
    return dbg.sendCommand(method, params || {});
  }

  async #setInputFiles(wc, selector, files) {
    const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
    for (const f of list) {
      if (!path.isAbsolute(f)) throw new SpaceError('CRAFT_PATH_NOT_ABSOLUTE', `File paths must be absolute: ${f}`, 400);
      if (!fs.existsSync(f)) throw new SpaceError('CRAFT_FILE_NOT_FOUND', `File not found: ${f}`, 400);
    }
    const mark = `f${crypto.randomBytes(4).toString('hex')}`;
    await actions.ensureRuntime(wc);
    const ok = await actions.evaluate(wc, {
      fn: `(args) => { const r = window.__craft ? window.__craft.resolveOne(args.selector) : null; if (!r || r.error) return false; let el = r.el; if (!(el.tagName === 'INPUT' && el.type === 'file')) { const inner = el.querySelectorAll('input[type=file]'); if (inner.length !== 1) return false; el = inner[0]; } el.setAttribute('data-craft-file', args.mark); return true; }`,
      arg: { selector, mark },
    });
    if (!ok) throw new SpaceError('CRAFT_TARGET_NOT_FOUND', `No single file input matches ${selector}.`);
    const dbg = await this.#debuggerFor(wc);
    const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
    const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-craft-file="${mark}"]` });
    await dbg.sendCommand('DOM.setFileInputFiles', { nodeId, files: list });
    return { action: 'setInputFiles', files: list.length };
  }
}

module.exports = { ControlApi, endpointFile, stateHome };
