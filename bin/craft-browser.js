#!/usr/bin/env node
'use strict';
/**
 * craft-browser – lets any coding agent (Claude Code, Codex, OpenCode,
 * Antigravity, …) drive CraftOpenLite with short JavaScript snippets.
 *
 *   craft-browser skill               print the usage guide
 *   craft-browser nodejs <<'EOF'      run a script (helpers pre-imported)
 *   craft-browser nodejs -e '<code>'  run a one-line script
 *   craft-browser spaces              list Spaces
 *   craft-browser status              show the connection
 *   craft-browser help [name]         API reference
 *
 * It talks to the browser's local control API (127.0.0.1) using the token in
 * ~/.craftopenlite/endpoint.json. Scripts run in Node, never in the page.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const util = require('node:util');

const VERSION = '1.0.0';

// ------------------------------------------------------------------ connection

function endpointPath() {
  if (process.env.CRAFT_BROWSER_ENDPOINT) return process.env.CRAFT_BROWSER_ENDPOINT;
  const home = process.env.CRAFT_BROWSER_HOME || path.join(os.homedir(), '.craftopenlite');
  return path.join(home, 'endpoint.json');
}

function readEndpoint() {
  try {
    return JSON.parse(fs.readFileSync(endpointPath(), 'utf8'));
  } catch {
    return null;
  }
}

class CraftError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'CraftError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function agentName() {
  if (process.env.CRAFT_AGENT) return process.env.CRAFT_AGENT;
  if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT) return 'Claude Code';
  if (Object.keys(process.env).some((k) => k.startsWith('CODEX_'))) return 'Codex';
  if (Object.keys(process.env).some((k) => k.startsWith('OPENCODE'))) return 'OpenCode';
  if (Object.keys(process.env).some((k) => k.startsWith('ANTIGRAVITY'))) return 'Antigravity';
  if (process.env.CURSOR_AGENT || process.env.CURSOR_TRACE_ID) return 'Cursor';
  return 'Agent';
}

let endpoint = null;
async function api(method, route, body) {
  if (!endpoint) endpoint = readEndpoint();
  if (!endpoint) {
    throw new CraftError('CRAFT_NOT_RUNNING', `CraftOpenLite is not running (no ${endpointPath()}). Start the CraftOpenLite app, then run the script again.`);
  }
  let res;
  try {
    res = await fetch(`${endpoint.apiUrl}${route}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-craft-token': endpoint.token },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Number(process.env.CRAFT_BROWSER_TIMEOUT_MS) || 700000),
    });
  } catch (error) {
    throw new CraftError('CRAFT_NOT_RUNNING', `Cannot reach CraftOpenLite at ${endpoint.apiUrl} (${error.cause ? error.cause.code || error.cause.message : error.message}). Is the app open?`);
  }
  const data = await res.json().catch(() => ({ ok: false, error: { code: 'CRAFT_BAD_RESPONSE', message: `HTTP ${res.status}` } }));
  if (!data.ok) throw new CraftError(data.error.code, data.error.message, data.error.matches ? { matches: data.error.matches } : {});
  return data.result;
}

const enc = encodeURIComponent;

// ------------------------------------------------------------------ Page

function patternString(p) {
  if (p instanceof RegExp) return `/${p.source}/${p.flags}`;
  return String(p);
}

function fnSource(fnOrString) {
  if (typeof fnOrString === 'function') return { fn: fnOrString.toString() };
  return { expression: String(fnOrString) };
}

class Page {
  constructor(task, label) {
    this.task = task;
    this.label = label;
    this.spaceId = task.spaceId;
    const self = this;
    this.mouse = {
      click: (x, y, o = {}) => self.#act('mouse', { kind: 'click', x, y, label: o.label, button: o.button }),
      move: (x, y, o = {}) => self.#act('mouse', { kind: 'move', x, y, label: o.label }),
      down: (x = 0, y = 0, o = {}) => self.#act('mouse', { kind: 'down', x, y, button: o.button }),
      up: (x = 0, y = 0, o = {}) => self.#act('mouse', { kind: 'up', x, y, button: o.button }),
      wheel: (dx, dy, o = {}) => self.#act('mouse', { kind: 'wheel', dx, dy, x: o.x, y: o.y }),
    };
    this.keyboard = {
      press: (key) => self.#act('press', { key }),
      type: (text) => self.#act('type', { text }),
      insertText: (text) => self.#act('type', { text }),
      paste: (text) => self.#act('type', { text: typeof text === 'object' ? text.text : text }),
    };
  }

  #act(action, body = {}) {
    return api('POST', `/v1/spaces/${this.spaceId}/pages/${enc(this.label)}/${action}`, body);
  }

  get targetId() {
    return this._targetId;
  }

  async info() {
    const i = await this.#act('info');
    this._targetId = i.targetId;
    return i;
  }
  url() { return this.#act('url'); }
  title() { return this.#act('title'); }
  async goto(url, o = {}) { return this.#act('goto', { url, timeout: o.timeout }); }
  reload(o = {}) { return this.#act('reload', { timeout: o.timeout }); }
  goBack(o = {}) { return this.#act('back', o); }
  goForward(o = {}) { return this.#act('forward', o); }
  /** Accessibility-tree style text with refs like [ref=12]; use "@12" in actions. */
  async snapshot(o = {}) {
    const r = await this.#act('snapshot', { scope: o.scope, root: o.root });
    return r.text;
  }
  text(o = {}) { return this.#act('text', { max: o.max }); }
  async screenshot(o = {}) {
    if (o.path && !path.isAbsolute(o.path)) throw new CraftError('CRAFT_PATH_NOT_ABSOLUTE', 'screenshot({ path }) needs an absolute path.');
    const r = await this.#act('screenshot');
    const file = o.path || path.join(os.tmpdir(), `craft-${this.spaceId}-${this.label}-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.png, 'base64'));
    return file;
  }
  click(selector, o = {}) { return this.#act('click', { selector, label: o.label, timeout: o.timeout }); }
  dblclick(selector, o = {}) { return this.#act('dblclick', { selector, label: o.label, timeout: o.timeout }); }
  hover(selector, o = {}) { return this.#act('hover', { selector, label: o.label, timeout: o.timeout }); }
  fill(selector, value, o = {}) { return this.#act('fill', { selector, value, timeout: o.timeout }); }
  focus(selector, o = {}) { return this.#act('focus', { selector, timeout: o.timeout }); }
  press(selector, key, o = {}) {
    if (key === undefined) return this.#act('press', { key: selector });
    return this.#act('press', { selector, key, timeout: o.timeout });
  }
  selectOption(selector, values) { return this.#act('selectOption', { selector, values }); }
  setInputFiles(selector, files) { return this.#act('setInputFiles', { selector, files: Array.isArray(files) ? files : [files] }); }
  async evaluate(fnOrString, arg) {
    const r = await this.#act('evaluate', { ...fnSource(fnOrString), arg });
    return r.value;
  }
  async fetch(url, o = {}) {
    const { saveAs, timeout, ...init } = o;
    const r = await this.evaluate(async ({ url: u, init: i, binary }) => {
      const res = await fetch(u, i);
      const headers = Object.fromEntries(res.headers.entries());
      let body;
      if (binary) {
        const buf = new Uint8Array(await res.arrayBuffer());
        let s = '';
        for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(k, k + 0x8000));
        body = btoa(s);
      } else body = await res.text();
      return { ok: res.ok, status: res.status, statusText: res.statusText, url: res.url, headers, body };
    }, { url, init, binary: Boolean(saveAs) });
    if (saveAs) {
      fs.mkdirSync(path.dirname(saveAs), { recursive: true });
      fs.writeFileSync(saveAs, Buffer.from(r.body, 'base64'));
      r.body = `(saved to ${saveAs})`;
    }
    return r;
  }
  waitForSelector(selector, o = {}) { return this.#act('waitForSelector', { selector, state: o.state, timeout: o.timeout }); }
  waitForURL(pattern, o = {}) { return this.#act('waitForURL', { pattern: patternString(pattern), timeout: o.timeout }); }
  waitForLoadState(_state, o = {}) { return this.#act('waitForLoadState', { timeout: o.timeout }); }
  async waitForFunction(fn, arg, o = {}) {
    await this.#act('waitForFunction', { ...fnSource(fn), fn: typeof fn === 'function' ? fn.toString() : `() => (${fn})`, arg, timeout: o.timeout, polling: o.polling });
    return true;
  }
  waitForTimeout(ms) { return new Promise((r) => setTimeout(r, ms)); }
  cdp(method, params = {}) { return this.#act('cdp', { method, params }); }
  bringToFront() { return this.#act('bringToFront'); }
  async close() {
    const r = await this.#act('close');
    return r;
  }
  [util.inspect.custom]() {
    return `Page(${this.label} in space ${this.spaceId})`;
  }
}

// ------------------------------------------------------------------ TaskSpace

class TaskSpace {
  constructor(desc) {
    this.update(desc);
  }

  update(desc) {
    this.spaceId = desc.id;
    this.name = desc.name;
    this.ownership = desc.ownership;
    this.status = desc.status;
    this.taskId = desc.taskId;
    return this;
  }

  /** Handle for an existing Page label (p1, p2…). Never creates one. */
  page(label) {
    return new Page(this, String(label));
  }

  /** Pages managed by the agent in this space. */
  async pages() {
    const list = await api('GET', `/v1/spaces/${this.spaceId}/pages`);
    return list.map((p) => Object.assign(this.page(p.label), { _targetId: p.targetId }));
  }

  /** Every tab in the space, managed or not. */
  async tabs() {
    return api('GET', `/v1/spaces/${this.spaceId}/tabs`);
  }

  async newPage(o = {}) {
    const r = await api('POST', `/v1/spaces/${this.spaceId}/pages`, { url: o.url, timeout: o.timeout });
    return Object.assign(this.page(r.label), { _targetId: r.targetId });
  }

  /** Take an unlabelled tab (from tabs()) under agent management. */
  async adopt(pageOrTab, o = {}) {
    const targetId = typeof pageOrTab === 'object' ? pageOrTab.targetId || pageOrTab.page : pageOrTab;
    const r = await api('POST', `/v1/spaces/${this.spaceId}/adopt`, { targetId, as: o.as });
    return Object.assign(this.page(r.label), { _targetId: r.targetId });
  }

  release(label) {
    return api('POST', `/v1/spaces/${this.spaceId}/release`, { label });
  }

  /** The person's active tab in this space (adopt it before acting). */
  async userPage() {
    const tabs = await this.tabs();
    const t = tabs.find((x) => x.active) || tabs[0];
    return t ? { ...t } : null;
  }

  /** Give control to the person (login, CAPTCHA, 2FA…), then end your round. */
  async handOff(message) {
    const r = await api('POST', `/v1/spaces/${this.spaceId}/hand-off`, { message });
    this.ownership = 'agentDelegatedToUser';
    return r;
  }

  /** Wait in place until the person hands control back. */
  async waitForControl(o = {}) {
    return this.update(await api('POST', `/v1/spaces/${this.spaceId}/wait-control`, { timeout: o.timeout }));
  }

  /** Show a short status line next to this space in the browser. */
  setStatus(message) {
    return api('POST', `/v1/spaces/${this.spaceId}/state`, { message });
  }

  /** Show this space in the browser window. */
  show() {
    return api('POST', `/v1/spaces/${this.spaceId}/show`, {});
  }

  /** End the task. keep: Page labels to leave open for the person. */
  async finish(o = {}) {
    const keep = Array.isArray(o.keep) ? o.keep : o.keep ? [o.keep] : [];
    return api('POST', `/v1/spaces/${this.spaceId}/complete`, { keep });
  }

  close() {
    return api('POST', `/v1/spaces/${this.spaceId}/close`, {});
  }

  cdp() {
    throw new CraftError('CRAFT_UNSUPPORTED', `Browser-level CDP: connect to ${(readEndpoint() || {}).cdpUrl || 'the cdpUrl in endpoint.json'} with your own CDP client.`);
  }

  [util.inspect.custom]() {
    return `TaskSpace(${this.spaceId} "${this.name}", ${this.ownership})`;
  }
}

// ------------------------------------------------------------------ helpers

async function listTaskSpaces() {
  return api('GET', '/v1/spaces');
}

/** Open (or create) a task space by name, or reuse one by numeric id. */
async function taskSpace(nameOrId) {
  if (typeof nameOrId === 'number' || /^\d+$/.test(String(nameOrId))) {
    const desc = await api('GET', `/v1/spaces/${Number(nameOrId)}`);
    return new TaskSpace(desc);
  }
  const spaces = await listTaskSpaces();
  const existing = spaces.find((s) => s.name === nameOrId);
  if (existing) {
    if (existing.ownership === 'user') {
      throw new CraftError('CRAFT_TASK_SPACE_NAME_IN_USE', `A space named ${JSON.stringify(nameOrId)} already exists and belongs to the person (id ${existing.id}). Ask them before claiming it, or pick another name.`);
    }
    return new TaskSpace(existing);
  }
  const created = await api('POST', '/v1/spaces', { name: nameOrId, agent: agentName(), runId: process.env.CRAFT_AGENT_RUN_ID || null });
  return new TaskSpace(created);
}

async function claimTaskSpace(id) {
  return new TaskSpace(await api('POST', `/v1/spaces/${Number(id)}/claim`, { agent: agentName() }));
}

async function takeOverTaskSpace(id) {
  return new TaskSpace(await api('POST', `/v1/spaces/${Number(id)}/take-over`, {}));
}

const HELP = {
  overview: `Helpers: taskSpace(nameOrId), listTaskSpaces(), claimTaskSpace(id), takeOverTaskSpace(id), help(name), sleep(ms)
TaskSpace: spaceId, name, ownership, page(label), pages(), tabs(), newPage({url}), adopt(tab,{as}), release(label),
           userPage(), handOff(message), waitForControl({timeout}), setStatus(text), show(), finish({keep:[labels]})
Page: label, url(), title(), info(), goto(url,{timeout}), reload(), goBack(), goForward(), snapshot({scope,root}),
      screenshot({path}), text(), click(sel,{label}), dblclick(), hover(), fill(sel,value), focus(sel), press(sel,key),
      selectOption(sel,values), setInputFiles(sel,files), evaluate(fn,arg), fetch(url,init), waitForSelector(sel,{state,timeout}),
      waitForURL(pattern), waitForLoadState(), waitForFunction(fn,arg,{timeout}), waitForTimeout(ms), cdp(method,params), close()
      mouse.click/move/down/up/wheel, keyboard.press/type/insertText
Selectors: "@12" or "ref=12" (snapshot refs), text=..., loc=css:..., loc=role:button[name='Save'], loc=href:..., xpath=..., or CSS.`,
  'page.snapshot': 'page.snapshot({ scope: "viewport" | "full_page" | "subtree", root: "@12" }) → text. Lines look like: button "Sign in" [ref=4]. Use "@4" in actions.',
  'page.click': 'page.click(selector, { label?, timeout? = 3000 }) → receipt { action, target, popups? }. The selector must match exactly one element.',
  'page.fill': 'page.fill(selector, value) clears the field, types value with real input events and fires change.',
  'page.evaluate': 'page.evaluate(fn, arg) runs fn(arg) inside the page and returns a JSON value. fn cannot see your script variables.',
  'task.finish': 'task.finish({ keep: [] }) closes the space; task.finish({ keep: ["p2"] }) leaves p2 open for the person.',
  'task.handOff': 'await task.handOff("Please sign in, then click Hand back") gives control to the person. End your round and tell them.',
  profiles: 'Every Space has its own isolated browser session. There are no profiles to choose.',
};

function help(name) {
  const text = HELP[name] || HELP.overview;
  process.stdout.write(`${text}\n`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ script runner

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function runScript(code) {
  const helpers = { taskSpace, listTaskSpaces, claimTaskSpace, takeOverTaskSpace, help, sleep, CraftError };
  Object.assign(globalThis, helpers);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const names = Object.keys(helpers);
  let fn;
  try {
    fn = new AsyncFunction(...names, code);
  } catch (error) {
    throw new CraftError('CRAFT_SCRIPT_SYNTAX', `${error.message}. Top-level await is supported; if the shell damaged the script, write it to a .mjs file and run: craft-browser nodejs -e "await import('file:///abs/path/task.mjs')"`);
  }
  await fn(...names.map((n) => helpers[n]));
}

function printError(error) {
  const code = error.code || 'CRAFT_SCRIPT_ERROR';
  process.stderr.write(`[craft-browser:error] ${code}: ${error.message}\n`);
  if (error.matches) process.stderr.write(`  matches: ${error.matches.join(' | ')}\n`);
  if (!error.code && error.stack) process.stderr.write(`${error.stack.split('\n').slice(1, 4).join('\n')}\n`);
}

function skillText() {
  const candidates = [
    path.join(__dirname, '..', 'skills', 'craft-browser', 'SKILL.md'),
    process.resourcesPath ? path.join(process.resourcesPath, 'skills', 'craft-browser', 'SKILL.md') : null,
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      return fs.readFileSync(c, 'utf8').replace(/^---[\s\S]*?---\s*/, '');
    } catch {
      /* try next */
    }
  }
  return null;
}

async function main(argv) {
  util.inspect.defaultOptions.depth = 5;
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case undefined:
    case '-h':
    case '--help':
      process.stdout.write(`craft-browser ${VERSION}\n\nUsage:\n  craft-browser skill                print the usage guide (read it first)\n  craft-browser nodejs <<'EOF'       run a browser script from stdin\n  craft-browser nodejs -e '<code>'   run a one-line script\n  craft-browser spaces               list Spaces\n  craft-browser status               connection details\n  craft-browser help [name]          API reference\n`);
      return 0;
    case '--version':
    case '-v':
      process.stdout.write(`${VERSION}\n`);
      return 0;
    case 'skill': {
      let text = skillText();
      if (!text) text = (await api('GET', '/v1/skill')).text.replace(/^---[\s\S]*?---\s*/, '');
      process.stdout.write(`${text.trimEnd()}\n\n[craft-browser:skill] end of guide\n`);
      return 0;
    }
    case 'help':
      help(rest[0]);
      return 0;
    case 'status': {
      const st = await api('GET', '/v1/status');
      const ep = readEndpoint();
      console.log({ ...st, apiUrl: ep.apiUrl, cdpUrl: ep.cdpUrl, agent: agentName() });
      return 0;
    }
    case 'spaces':
      console.log(await listTaskSpaces());
      return 0;
    case 'nodejs':
    case 'node':
    case 'run': {
      let code;
      const e = rest.indexOf('-e');
      if (e >= 0) code = rest[e + 1] || '';
      else if (rest[0] && fs.existsSync(rest[0])) code = fs.readFileSync(rest[0], 'utf8');
      else code = await readStdin();
      if (!code.trim()) {
        process.stderr.write("No script given. Pipe it on stdin (craft-browser nodejs <<'EOF' … EOF) or use -e '<code>'.\n");
        return 2;
      }
      await runScript(code);
      return 0;
    }
    default:
      // Treat a bare script on stdin as `nodejs` too.
      process.stderr.write(`Unknown command ${cmd}. Run craft-browser --help.\n`);
      return 2;
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      printError(error);
      process.exitCode = error.code === 'CRAFT_NOT_RUNNING' ? 3 : 1;
    });
}

module.exports = { main, taskSpace, listTaskSpaces, claimTaskSpace, takeOverTaskSpace, TaskSpace, Page, CraftError, api };
