'use strict';
/**
 * Page actions used by the control API. Each function takes an Electron
 * webContents and drives it with real input events (sendInputEvent /
 * insertText) after the in-page runtime has located the target.
 *
 * Timing values come from MECHANICS.md (taken from the original's agent SDK).
 */
const { RUNTIME_SOURCE } = require('./page-runtime');

const ACTION_TIMEOUT_MS = 3000; // default wait for a target to become actionable
const RETRY_MS = 50; // re-check cadence for a blocked target
const NAVIGATION_TIMEOUT_MS = 30000;
const RESPONSE_TIMEOUT_MS = 15000; // longest single page evaluation

class ActionError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, code, message) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ActionError(code, message)), ms);
    }),
  ]);
}

/** Evaluate code in the page after making sure the runtime is installed. */
async function inPage(wc, expression, timeout = RESPONSE_TIMEOUT_MS) {
  if (wc.isDestroyed()) throw new ActionError('CRAFT_PAGE_CLOSED', 'The page was closed.');
  const code = `(() => { ${RUNTIME_SOURCE}; return (${expression}); })()`;
  return withTimeout(
    wc.executeJavaScript(code, true),
    timeout,
    'CRAFT_PAGE_UNRESPONSIVE',
    `The page did not answer within ${timeout} ms.`,
  );
}

const js = (v) => JSON.stringify(v === undefined ? null : v);

async function snapshot(wc, options = {}) {
  const res = await inPage(wc, `window.__craft.snapshot(${js(options)})`);
  if (res && res.error) throw new ActionError('CRAFT_SNAPSHOT_FAILED', res.error);
  return res;
}

/** Locate a target, retrying until it is actionable or the timeout passes. */
async function prepareTarget(wc, selector, intent, timeout = ACTION_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    last = await inPage(wc, `window.__craft.prepare(${js(selector)}, ${js(intent)})`);
    if (last.ok && !last.disabled) return last;
    if (last.error === 'ambiguous') {
      throw new ActionError('CRAFT_SELECTOR_AMBIGUOUS', `Selector ${selector} matched ${last.count} elements; it must match exactly one.`, { matches: last.sample });
    }
    if (Date.now() > deadline) break;
    await sleep(RETRY_MS);
  }
  if (last.ok && last.disabled) throw new ActionError('CRAFT_TARGET_DISABLED', `${last.description} is disabled.`);
  if (last.error === 'not_visible') throw new ActionError('CRAFT_TARGET_NOT_VISIBLE', `${last.description} is not visible.`);
  throw new ActionError('CRAFT_TARGET_NOT_FOUND', `No element matches ${selector}. Take a new snapshot and use its refs.`);
}

function modifiersFrom(list) {
  return list.map((m) => ({ Control: 'control', Ctrl: 'control', Shift: 'shift', Alt: 'alt', Meta: 'meta', ControlOrMeta: process.platform === 'darwin' ? 'meta' : 'control' }[m] || m.toLowerCase()));
}

const KEY_ALIASES = {
  Enter: 'Return', Return: 'Return', Escape: 'Escape', Esc: 'Escape', Tab: 'Tab', Backspace: 'Backspace',
  Delete: 'Delete', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Space: 'Space', ' ': 'Space',
};

/** Press a Playwright-style chord such as "Enter" or "ControlOrMeta+A". */
async function pressKey(wc, chord) {
  const parts = String(chord).split('+').filter(Boolean);
  const key = parts.pop() || chord;
  const modifiers = modifiersFrom(parts);
  const keyCode = KEY_ALIASES[key] || (key.length === 1 ? key : key);
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (key.length === 1 && !modifiers.some((m) => m === 'control' || m === 'meta' || m === 'alt')) {
    wc.sendInputEvent({ type: 'char', keyCode: key, modifiers });
  } else if (keyCode === 'Return') {
    wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
  }
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(30);
}

async function mouseClick(wc, x, y, { clickCount = 1, button = 'left', label } = {}) {
  if (label !== undefined) inPage(wc, `window.__craft.showCursor(${x}, ${y}, ${js(label)})`).catch(() => {});
  wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  for (let i = 1; i <= clickCount; i += 1) {
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button, clickCount: i });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button, clickCount: i });
  }
  await sleep(40);
}

async function click(wc, selector, options = {}) {
  const target = await prepareTarget(wc, selector, 'click', options.timeout);
  await mouseClick(wc, target.x, target.y, { clickCount: options.clickCount || 1, label: options.label || target.description });
  return { action: 'click', target: target.description, x: Math.round(target.x), y: Math.round(target.y) };
}

async function hover(wc, selector, options = {}) {
  const target = await prepareTarget(wc, selector, 'hover', options.timeout);
  inPage(wc, `window.__craft.showCursor(${target.x}, ${target.y}, ${js(options.label || target.description)})`).catch(() => {});
  wc.sendInputEvent({ type: 'mouseMove', x: Math.round(target.x), y: Math.round(target.y) });
  return { action: 'hover', target: target.description };
}

async function fill(wc, selector, value, options = {}) {
  const target = await prepareTarget(wc, selector, 'fill', options.timeout);
  if (target.tag === 'select') throw new ActionError('CRAFT_USE_SELECT_OPTION', 'Use selectOption() for <select> elements.');
  const text = String(value ?? '');
  if (text) wc.insertText(text);
  await sleep(20);
  await inPage(wc, `window.__craft.finishFill(${js(selector)})`);
  return { action: 'fill', target: target.description, length: text.length };
}

async function focus(wc, selector, options = {}) {
  const target = await prepareTarget(wc, selector, 'focus', options.timeout);
  return { action: 'focus', target: target.description };
}

async function press(wc, selector, key, options = {}) {
  if (selector) await focus(wc, selector, options);
  await pressKey(wc, key);
  return { action: 'press', key };
}

async function typeText(wc, text) {
  wc.insertText(String(text));
  await sleep(20);
  return { action: 'type', length: String(text).length };
}

async function selectOption(wc, selector, values) {
  const res = await inPage(wc, `window.__craft.selectOption(${js(selector)}, ${js(values)})`);
  if (!res.ok) throw new ActionError('CRAFT_SELECT_FAILED', `selectOption failed: ${res.error}`);
  return { action: 'selectOption', values: res.values };
}

async function scroll(wc, dx = 0, dy = 600, x, y) {
  const px = x ?? 400;
  const py = y ?? 300;
  wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
  wc.sendInputEvent({ type: 'mouseWheel', x: px, y: py, deltaX: -dx, deltaY: -dy, canScroll: true });
  await sleep(120);
  return { action: 'scroll', dx, dy };
}

async function evaluate(wc, { fn, arg, expression }) {
  const body = fn
    ? `(${fn})(${js(arg)})`
    : `(async () => (${expression}))()`;
  const code = `(async () => { const __v = await ${body}; return __v === undefined ? { __undefined: true } : JSON.parse(JSON.stringify(__v)); })()`;
  try {
    const value = await withTimeout(wc.executeJavaScript(code, true), RESPONSE_TIMEOUT_MS, 'CRAFT_PAGE_EVALUATION_TIMED_OUT', `evaluate() did not finish within ${RESPONSE_TIMEOUT_MS} ms.`);
    return value && value.__undefined ? undefined : value;
  } catch (error) {
    if (error instanceof ActionError) throw error;
    throw new ActionError('CRAFT_EVALUATE_FAILED', String(error && error.message ? error.message : error));
  }
}

async function screenshot(wc) {
  const image = await withTimeout(wc.capturePage(undefined, { stayHidden: true, stayAwake: true }), RESPONSE_TIMEOUT_MS, 'CRAFT_PAGE_UNRESPONSIVE', 'Screenshot timed out.');
  return image.toPNG();
}

/** Load a URL and wait until it finished (or failed) loading. */
function navigate(wc, url, timeout = NAVIGATION_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      wc.removeListener('did-finish-load', onFinish);
      wc.removeListener('did-fail-load', onFail);
      fn(val);
    };
    const onFinish = () => finish(resolve, { url: wc.getURL(), title: wc.getTitle() });
    const onFail = (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3 = aborted by a newer navigation
      finish(reject, new ActionError('CRAFT_NAVIGATION_FAILED', `Loading ${failedUrl} failed: ${desc} (${code})`));
    };
    const timer = setTimeout(() => {
      wc.stop();
      finish(reject, new ActionError('CRAFT_NAVIGATION_TIMEOUT', `Navigation did not finish within ${timeout} ms; the page was stopped on its previous document.`));
    }, timeout);
    wc.on('did-finish-load', onFinish);
    wc.on('did-fail-load', onFail);
    wc.loadURL(url).catch(() => {});
  });
}

async function waitForSelector(wc, selector, { state = 'visible', timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const s = await inPage(wc, `window.__craft.state(${js(selector)})`).catch(() => ({ count: 0, visible: 0 }));
    const ok =
      (state === 'attached' && s.count > 0) ||
      (state === 'detached' && s.count === 0) ||
      (state === 'visible' && s.visible > 0) ||
      (state === 'hidden' && s.visible === 0);
    if (ok) return { selector, state, count: s.count };
    if (Date.now() > deadline) throw new ActionError('CRAFT_WAIT_TIMEOUT', `waitForSelector(${selector}, ${state}) timed out after ${timeout} ms.`);
    await sleep(100);
  }
}

function urlMatches(url, pattern) {
  if (!pattern) return true;
  if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
    const last = pattern.lastIndexOf('/');
    return new RegExp(pattern.slice(1, last), pattern.slice(last + 1)).test(url);
  }
  if (pattern.includes('*')) {
    const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return re.test(url);
  }
  return url === pattern || url.includes(pattern);
}

async function waitForURL(wc, pattern, { timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (urlMatches(wc.getURL(), pattern) && !wc.isLoadingMainFrame()) return { url: wc.getURL() };
    if (Date.now() > deadline) throw new ActionError('CRAFT_WAIT_TIMEOUT', `waitForURL(${pattern}) timed out; the page is at ${wc.getURL()}.`);
    await sleep(100);
  }
}

async function waitForLoadState(wc, { timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;
  while (wc.isLoading()) {
    if (Date.now() > deadline) throw new ActionError('CRAFT_WAIT_TIMEOUT', 'waitForLoadState timed out.');
    await sleep(100);
  }
  return { url: wc.getURL() };
}

async function waitForFunction(wc, { fn, arg, timeout = 30000, polling = 100 }) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await evaluate(wc, { fn, arg }).catch(() => false);
    if (v) return true;
    if (Date.now() > deadline) throw new ActionError('CRAFT_WAIT_TIMEOUT', `waitForFunction timed out after ${timeout} ms.`);
    await sleep(polling);
  }
}

/** Make sure window.__craft exists in the page. */
function ensureRuntime(wc) {
  return inPage(wc, 'true');
}

async function pageText(wc, max = 30000) {
  return inPage(wc, `window.__craft.pageText(${Number(max)})`);
}

module.exports = {
  ActionError,
  ACTION_TIMEOUT_MS,
  RESPONSE_TIMEOUT_MS,
  snapshot,
  click,
  hover,
  fill,
  focus,
  press,
  pressKey,
  typeText,
  selectOption,
  scroll,
  evaluate,
  screenshot,
  navigate,
  mouseClick,
  waitForSelector,
  waitForURL,
  waitForLoadState,
  waitForFunction,
  pageText,
  ensureRuntime,
};
