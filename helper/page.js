'use strict';
/**
 * One Chromium page target driven over CDP, with the small webContents-like
 * surface the automation layer (src/main/automation) expects: executeJavaScript,
 * sendInputEvent, insertText, capturePage, loadURL, history, load events and a
 * `debugger` for raw page-domain commands.
 */
const { EventEmitter } = require('node:events');

const MOD = { alt: 1, control: 2, ctrl: 2, meta: 4, command: 4, cmd: 4, shift: 8 };

const KEYS = {
  Return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  Down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  Left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  Right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
};

function keyInfo(name) {
  if (KEYS[name]) return KEYS[name];
  if (/^F\d{1,2}$/.test(name)) return { key: name, code: name, vk: 111 + Number(name.slice(1)) };
  if (name.length === 1) {
    const up = name.toUpperCase();
    const isLetter = /[A-Z]/.test(up);
    const isDigit = /[0-9]/.test(name);
    return { key: name, code: isLetter ? `Key${up}` : isDigit ? `Digit${name}` : '', vk: isLetter || isDigit ? up.charCodeAt(0) : 0, text: name };
  }
  return { key: name, code: name, vk: 0 };
}

const modBits = (mods = []) => mods.reduce((n, m) => n | (MOD[String(m).toLowerCase()] || 0), 0);

class CdpPage extends EventEmitter {
  constructor(cdp, targetId, info = {}) {
    super();
    this.cdp = cdp;
    this.targetId = targetId;
    this.id = targetId;
    this.url = info.url || '';
    this.title = info.title || '';
    this.loading = false;
    this.destroyed = false;
    this.sessionId = null;
    this.mainFrameId = null;
    const self = this;
    this.debugger = {
      isAttached: () => Boolean(self.sessionId),
      attach: () => {},
      sendCommand: (method, params) => self.send(method, params),
    };
    this.navigationHistory = {
      goBack: () => self.#history(-1),
      goForward: () => self.#history(1),
    };
  }

  async attach() {
    if (this.sessionId) return this;
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId: this.targetId, flatten: true });
    this.sessionId = sessionId;
    this.cdp.on('event', this.onEvent = (msg) => {
      if (msg.sessionId !== this.sessionId) return;
      this.#event(msg.method, msg.params || {});
    });
    await this.send('Page.enable');
    const { frameTree } = await this.send('Page.getFrameTree');
    this.mainFrameId = frameTree.frame.id;
    this.url = frameTree.frame.url || this.url;
    return this;
  }

  #event(method, p) {
    switch (method) {
      case 'Page.frameStartedLoading':
        if (p.frameId === this.mainFrameId) this.loading = true;
        break;
      case 'Page.frameStoppedLoading':
        if (p.frameId === this.mainFrameId) {
          this.loading = false;
          this.emit('did-stop-loading');
        }
        break;
      case 'Page.frameNavigated':
        if (!p.frame.parentId) {
          this.mainFrameId = p.frame.id;
          this.url = p.frame.url + (p.frame.urlFragment || '');
          this.emit('did-navigate', this.url);
        }
        break;
      case 'Page.navigatedWithinDocument':
        if (p.frameId === this.mainFrameId) this.url = p.url;
        break;
      case 'Page.loadEventFired':
        this.emit('did-finish-load');
        break;
      case 'Page.javascriptDialogOpening':
        this.emit('dialog', p);
        break;
      default:
        break;
    }
  }

  markDestroyed() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.onEvent) this.cdp.removeListener('event', this.onEvent);
    this.emit('destroyed');
  }

  send(method, params = {}, timeout) {
    if (this.destroyed) return Promise.reject(Object.assign(new Error('The page was closed.'), { code: 'CRAFT_PAGE_CLOSED' }));
    return this.cdp.send(method, params, this.sessionId, timeout);
  }

  // ------------------------------------------------------------ webContents surface
  isDestroyed() {
    return this.destroyed;
  }

  getURL() {
    return this.url;
  }

  getTitle() {
    return this.title;
  }

  isLoading() {
    return this.loading;
  }

  isLoadingMainFrame() {
    return this.loading;
  }

  async executeJavaScript(expression, userGesture = true) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: Boolean(userGesture) }, 60000);
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text || 'Script error');
    }
    return res.result ? res.result.value : undefined;
  }

  sendInputEvent(ev) {
    this.#input(ev).catch(() => {});
  }

  async #input(ev) {
    const modifiers = modBits(ev.modifiers);
    switch (ev.type) {
      case 'mouseMove':
        return this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ev.x, y: ev.y, modifiers });
      case 'mouseDown':
      case 'mouseUp':
        return this.send('Input.dispatchMouseEvent', {
          type: ev.type === 'mouseDown' ? 'mousePressed' : 'mouseReleased',
          x: ev.x,
          y: ev.y,
          button: ev.button || 'left',
          clickCount: ev.clickCount || 1,
          modifiers,
        });
      case 'mouseWheel':
        return this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: ev.x, y: ev.y, deltaX: -(ev.deltaX || 0), deltaY: -(ev.deltaY || 0), modifiers });
      case 'keyDown':
      case 'keyUp': {
        const k = keyInfo(ev.keyCode);
        return this.send('Input.dispatchKeyEvent', {
          type: ev.type === 'keyDown' ? 'rawKeyDown' : 'keyUp',
          key: k.key,
          code: k.code,
          windowsVirtualKeyCode: k.vk,
          nativeVirtualKeyCode: k.vk,
          modifiers,
        });
      }
      case 'char': {
        const text = ev.keyCode === '\r' ? '\r' : String(ev.keyCode);
        return this.send('Input.dispatchKeyEvent', { type: 'char', text, unmodifiedText: text, modifiers });
      }
      default:
        return null;
    }
  }

  insertText(text) {
    return this.send('Input.insertText', { text: String(text) });
  }

  async capturePage() {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, 20000);
    const buf = Buffer.from(data, 'base64');
    return { toPNG: () => buf };
  }

  async thumbnail(width = 480) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 70, fromSurface: true }, 8000);
    return `data:image/jpeg;base64,${data}`;
  }

  async loadURL(url) {
    this.loading = true;
    const res = await this.send('Page.navigate', { url });
    if (res.errorText) {
      this.loading = false;
      this.emit('did-fail-load', {}, -2, res.errorText, url, true);
    }
    return res;
  }

  stop() {
    this.send('Page.stopLoading').catch(() => {});
  }

  reload() {
    return this.send('Page.reload');
  }

  async #history(delta) {
    const { currentIndex, entries } = await this.send('Page.getNavigationHistory');
    const entry = entries[currentIndex + delta];
    if (entry) await this.send('Page.navigateToHistoryEntry', { entryId: entry.id });
  }
}

module.exports = { CdpPage };
