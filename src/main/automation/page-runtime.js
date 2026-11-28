'use strict';
/**
 * The in-page automation runtime.
 *
 * `installPageRuntime` is serialised with Function.prototype.toString() and
 * evaluated inside a web page (never in Node). It installs `window.__craft`
 * with:
 *   - snapshot(options)  → accessibility-tree style text with element refs
 *   - resolve(selector)  → find exactly one element for an action
 *   - prepare(selector, intent) → scroll into view, return its centre point
 *   - fillPrepare / selectOption / info helpers
 *
 * Refs are stored as a `data-craft-ref` attribute, so an element keeps the
 * same ref across snapshots of the same document.
 */
function installPageRuntime(version) {
  if (window.__craft && window.__craft.version === version) return true;

  const MAX_LINES = 1800;
  const MAX_NAME = 100;
  const MAX_TEXT = 180;
  let refCounter = (window.__craft && window.__craft.refCounter) || 0;

  const IMPLICIT = {
    A: (el) => (el.hasAttribute('href') ? 'link' : null),
    AREA: (el) => (el.hasAttribute('href') ? 'link' : null),
    BUTTON: () => 'button',
    SELECT: (el) => (el.multiple || el.size > 1 ? 'listbox' : 'combobox'),
    TEXTAREA: () => 'textbox',
    H1: () => 'heading', H2: () => 'heading', H3: () => 'heading',
    H4: () => 'heading', H5: () => 'heading', H6: () => 'heading',
    IMG: (el) => (el.getAttribute('alt') === '' ? null : 'img'),
    NAV: () => 'navigation',
    MAIN: () => 'main',
    HEADER: () => 'banner',
    FOOTER: () => 'contentinfo',
    ASIDE: () => 'complementary',
    FORM: () => 'form',
    UL: () => 'list', OL: () => 'list', LI: () => 'listitem',
    TABLE: () => 'table', TR: () => 'row', TD: () => 'cell', TH: () => 'columnheader',
    DIALOG: () => 'dialog',
    IFRAME: () => 'iframe', FRAME: () => 'iframe',
    SUMMARY: () => 'button',
    OPTION: () => 'option',
    PROGRESS: () => 'progressbar',
    LABEL: () => null,
    VIDEO: () => 'video', AUDIO: () => 'audio',
    ARTICLE: () => 'article',
    SECTION: (el) => (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : null),
    CANVAS: () => 'canvas',
    INPUT: (el) => {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'hidden') return null;
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (t === 'number') return 'spinbutton';
      if (t === 'search') return 'searchbox';
      if (t === 'file') return 'button';
      return 'textbox';
    },
  };
  const INTERACTIVE = new Set([
    'link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox',
    'slider', 'spinbutton', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'option', 'treeitem', 'iframe',
  ]);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'SVG', 'PATH']);

  const clean = (s, max) => {
    const text = String(s || '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  const quote = (s) => JSON.stringify(s);

  function roleOf(el) {
    const explicit = el.getAttribute && el.getAttribute('role');
    if (explicit) return explicit.split(/\s+/)[0];
    if (el.isContentEditable && el.getAttribute('contenteditable') !== null) return 'textbox';
    const fn = IMPLICIT[el.tagName];
    if (fn) return fn(el);
    if (el.hasAttribute && el.hasAttribute('onclick')) return 'button';
    return null;
  }

  function textOfIds(ids, doc) {
    return ids
      .split(/\s+/)
      .map((id) => doc.getElementById(id))
      .filter(Boolean)
      .map((n) => n.textContent)
      .join(' ');
  }

  function nameOf(el, role) {
    const doc = el.ownerDocument;
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria, MAX_NAME);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = textOfIds(by, doc);
      if (t.trim()) return clean(t, MAX_NAME);
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      if (el.id) {
        const label = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (label) return clean(label.textContent, MAX_NAME);
      }
      const wrap = el.closest('label');
      if (wrap) return clean(wrap.textContent, MAX_NAME);
      const t = (el.getAttribute('type') || '').toLowerCase();
      if (['button', 'submit', 'reset'].includes(t)) return clean(el.value || t, MAX_NAME);
      return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '', MAX_NAME);
    }
    if (el.tagName === 'IMG') return clean(el.getAttribute('alt') || el.getAttribute('title') || '', MAX_NAME);
    if (el.tagName === 'IFRAME') return clean(el.getAttribute('title') || el.getAttribute('name') || '', MAX_NAME);
    if (['link', 'button', 'heading', 'tab', 'menuitem', 'option', 'cell', 'columnheader', 'listitem', 'treeitem', 'checkbox', 'radio', 'switch'].includes(role)) {
      const t = el.innerText || el.textContent || '';
      if (t.trim()) return clean(t, MAX_NAME);
      const img = el.querySelector && el.querySelector('img[alt]');
      if (img) return clean(img.getAttribute('alt'), MAX_NAME);
    }
    return clean(el.getAttribute('title') || '', MAX_NAME);
  }

  function isHidden(el) {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    const view = el.ownerDocument.defaultView;
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true;
    if (Number(style.opacity) === 0 && style.pointerEvents === 'none') return true;
    return false;
  }

  function hasBox(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  }

  /** Rect of an element in top-level viewport coordinates (same-origin frames only). */
  function topRect(el) {
    const r = el.getBoundingClientRect();
    let x = r.left;
    let y = r.top;
    let win = el.ownerDocument.defaultView;
    while (win && win.frameElement) {
      const fr = win.frameElement.getBoundingClientRect();
      x += fr.left + (win.frameElement.clientLeft || 0);
      y += fr.top + (win.frameElement.clientTop || 0);
      win = win.parent;
    }
    return { x, y, width: r.width, height: r.height };
  }

  function ensureRef(el) {
    let ref = el.getAttribute('data-craft-ref');
    if (!ref) {
      refCounter += 1;
      ref = String(refCounter);
      el.setAttribute('data-craft-ref', ref);
    }
    return ref;
  }

  function stateBits(el, role) {
    const bits = [];
    if (role === 'heading') {
      const level = el.getAttribute('aria-level') || (/^H(\d)$/.exec(el.tagName) || [])[1];
      if (level) bits.push(`level=${level}`);
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const checked = el.checked !== undefined ? el.checked : el.getAttribute('aria-checked') === 'true';
      bits.push(checked ? 'checked' : 'unchecked');
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') bits.push('disabled');
    if (el.getAttribute('aria-expanded')) bits.push(`expanded=${el.getAttribute('aria-expanded')}`);
    if (el.getAttribute('aria-selected') === 'true') bits.push('selected');
    if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton' || role === 'combobox' || role === 'slider') {
      let value = '';
      if (el.tagName === 'SELECT') value = el.selectedOptions[0] ? el.selectedOptions[0].textContent : '';
      else if ('value' in el && el.type !== 'password') value = el.value;
      else if (el.type === 'password' && el.value) value = '••••';
      else if (el.isContentEditable) value = el.innerText;
      bits.push(`value=${quote(clean(value, 80))}`);
    }
    if (role === 'link' && el.href) bits.push(`url=${el.href.length > 160 ? `${el.href.slice(0, 159)}…` : el.href}`);
    if (document.activeElement === el) bits.push('focused');
    return bits;
  }

  /**
   * Build the snapshot text.
   * scope: "viewport" (default) | "full_page" | "subtree" (with root = "@12")
   */
  function snapshot(options) {
    const opts = options || {};
    const scope = opts.scope || 'viewport';
    const lines = [];
    let omittedBelow = 0;
    let omittedAbove = 0;
    let truncated = false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    function inViewport(el) {
      if (scope !== 'viewport') return true;
      const r = topRect(el);
      if (r.y > vh) { omittedBelow += 1; return false; }
      if (r.y + r.height < 0) { omittedAbove += 1; return false; }
      if (r.x > vw || r.x + r.width < 0) return false;
      return true;
    }

    function emit(depth, line) {
      if (lines.length >= MAX_LINES) { truncated = true; return; }
      lines.push(`${'  '.repeat(depth)}${line}`);
    }

    function walkChildren(node, depth) {
      const kids = node.shadowRoot ? [...node.shadowRoot.childNodes, ...node.childNodes] : node.childNodes;
      for (const child of kids) walk(child, depth);
    }

    function walk(node, depth) {
      if (truncated) return;
      if (node.nodeType === 3) {
        const parent = node.parentElement;
        if (!parent) return;
        const prole = roleOf(parent);
        // Names of named roles already carry their text.
        if (prole && prole !== 'listitem' && prole !== 'cell' && prole !== 'navigation' && prole !== 'main' && prole !== 'form' && prole !== 'list' && prole !== 'region' && prole !== 'article' && prole !== 'banner' && prole !== 'contentinfo' && prole !== 'complementary' && prole !== 'dialog' && prole !== 'row' && prole !== 'table') return;
        if (parent.closest('a[href],button,[role=button],[role=link],h1,h2,h3,h4,h5,h6,label,summary,option')) return;
        const text = clean(node.textContent, MAX_TEXT);
        if (!text) return;
        if (scope === 'viewport') {
          const range = document.createRange && node.ownerDocument.createRange();
          if (range) {
            range.selectNodeContents(node);
            const r = range.getBoundingClientRect();
            if (r.top > vh) { omittedBelow += 1; return; }
            if (r.bottom < 0) { omittedAbove += 1; return; }
          }
        }
        emit(depth, `text ${quote(text)}`);
        return;
      }
      if (node.nodeType !== 1) {
        if (node.nodeType === 11) walkChildren(node, depth);
        return;
      }
      const el = node;
      if (SKIP_TAGS.has(el.tagName.toUpperCase())) return;
      if (isHidden(el)) return;
      const role = roleOf(el);

      if (!role) {
        walkChildren(el, depth);
        return;
      }
      const interactive = INTERACTIVE.has(role) || el.isContentEditable || el.tabIndex >= 0 && el.hasAttribute('tabindex') && role !== 'list';
      const boxed = hasBox(el);
      if (!boxed && role !== 'option' && el.tagName !== 'SELECT') {
        walkChildren(el, depth);
        return;
      }
      if (interactive && !inViewport(el)) return;
      const name = nameOf(el, role);
      let line = role;
      if (name) line += ` ${quote(name)}`;
      const bits = [];
      if (interactive) bits.push(`ref=${ensureRef(el)}`);
      bits.push(...stateBits(el, role));
      if (bits.length) line += ` [${bits.join(', ')}]`;

      // Structural landmarks without a name and with no content are dropped.
      const before = lines.length;
      emit(depth, line);

      if (role === 'iframe') {
        let doc = null;
        try { doc = el.contentDocument; } catch { doc = null; }
        if (doc && doc.body) walk(doc.body, depth + 1);
        else emit(depth + 1, 'text "(cross-origin frame: content not readable here)"');
        return;
      }
      if (['link', 'button', 'heading', 'img', 'textbox', 'searchbox', 'checkbox', 'radio', 'option', 'spinbutton', 'slider', 'tab', 'menuitem'].includes(role) && el.tagName !== 'SELECT') {
        return; // leaf: name already includes its text
      }
      if (el.tagName === 'SELECT') {
        for (const opt of el.options) emit(depth + 1, `option ${quote(clean(opt.textContent, MAX_NAME))}${opt.selected ? ' [selected]' : ''}`);
        return;
      }
      walkChildren(el, depth + 1);
      if (!name && !interactive && lines.length === before + 1 && ['list', 'listitem', 'row', 'cell', 'region', 'form', 'article'].includes(role)) {
        lines.pop();
      }
    }

    let root = document.body || document.documentElement;
    if (scope === 'subtree' && opts.root) {
      const found = resolveAll(String(opts.root));
      if (found.length !== 1) return { error: `root ${opts.root} not found`, text: '' };
      root = found[0];
      if (root.tagName === 'IFRAME') {
        try { root = root.contentDocument.body; } catch { return { error: 'cannot read cross-origin frame', text: '' }; }
      }
    }
    emit(0, `page ${quote(clean(document.title, 120))} [url=${location.href}]`);
    if (root) walk(root, 1);
    if (truncated) lines.push(`[snapshot truncated at ${MAX_LINES} lines: use scope "subtree" to focus]`);
    if (scope === 'viewport') {
      const scrollMax = document.documentElement.scrollHeight - window.innerHeight;
      if (omittedBelow > 0 || window.scrollY < scrollMax - 2) {
        lines.push(`[more content below the viewport: ${omittedBelow} nodes omitted, scroll ${Math.max(0, Math.round(scrollMax - window.scrollY))}px left; use scope "full_page" to include it]`);
      }
      if (omittedAbove > 0 && window.scrollY > 0) {
        lines.push(`[content above the viewport: ${omittedAbove} nodes omitted]`);
      }
    }
    api.refCounter = refCounter;
    return { text: lines.join('\n'), url: location.href, title: document.title };
  }

  // ---------------------------------------------------------------- selectors

  function allDocuments() {
    const docs = [document];
    for (let i = 0; i < docs.length; i += 1) {
      for (const frame of docs[i].querySelectorAll('iframe,frame')) {
        try { if (frame.contentDocument) docs.push(frame.contentDocument); } catch { /* cross-origin */ }
      }
    }
    return docs;
  }

  function deepQueryAll(root, css) {
    const out = [...root.querySelectorAll(css)];
    const walker = (node) => {
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) {
          out.push(...el.shadowRoot.querySelectorAll(css));
          walker(el.shadowRoot);
        }
      }
    };
    walker(root);
    return out;
  }

  function allElements(doc) {
    return deepQueryAll(doc, '*');
  }

  function parseRoleLocator(spec) {
    // role:button[name='Sign in'] or role:link[name*="docs"]
    const m = /^([a-z]+)(?:\[name(\*?)=(['"])(.*)\3\])?$/i.exec(spec.trim());
    if (!m) return null;
    return { role: m[1].toLowerCase(), contains: m[2] === '*', name: m[4] };
  }

  function matchText(el, text, exact) {
    const own = (el.innerText || el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
    if (exact) return own === text;
    return own.toLowerCase().includes(text.toLowerCase());
  }

  /** Every element matching a selector across same-origin documents. */
  function resolveAll(selector) {
    let s = String(selector).trim();
    let nth = null;
    const nthMatch = /\s*>>\s*nth=(-?\d+)\s*$/.exec(s);
    if (nthMatch) { nth = Number(nthMatch[1]); s = s.slice(0, nthMatch.index); }
    let found = [];
    const docs = allDocuments();
    const refMatch = /^(?:@|ref=)(\d+)$/.exec(s);
    if (refMatch) {
      for (const doc of docs) found.push(...deepQueryAll(doc, `[data-craft-ref="${refMatch[1]}"]`));
    } else if (s.startsWith('text=')) {
      let text = s.slice(5);
      const exact = /^".*"$/.test(text);
      if (exact) text = JSON.parse(text);
      else text = text.replace(/\s+/g, ' ').trim();
      for (const doc of docs) {
        const candidates = allElements(doc).filter((el) => !SKIP_TAGS.has(el.tagName) && matchText(el, text, exact));
        // keep the innermost matches
        found.push(...candidates.filter((el) => !candidates.some((o) => o !== el && el.contains(o))));
      }
    } else if (s.startsWith('loc=role:')) {
      const spec = parseRoleLocator(s.slice(9));
      if (!spec) throw new Error(`bad role locator: ${s}`);
      for (const doc of docs) {
        for (const el of allElements(doc)) {
          if (roleOf(el) !== spec.role) continue;
          if (spec.name !== undefined) {
            const name = nameOf(el, spec.role);
            if (spec.contains ? !name.toLowerCase().includes(spec.name.toLowerCase()) : name !== spec.name) continue;
          }
          found.push(el);
        }
      }
    } else if (s.startsWith('loc=href:')) {
      const href = s.slice(9);
      for (const doc of docs) found.push(...deepQueryAll(doc, 'a[href]').filter((a) => a.href === href || a.getAttribute('href') === href || a.href.includes(href)));
    } else if (s.startsWith('xpath=') || s.startsWith('//')) {
      const xp = s.startsWith('xpath=') ? s.slice(6) : s;
      for (const doc of docs) {
        const res = doc.evaluate(xp, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        for (let i = 0; i < res.snapshotLength; i += 1) found.push(res.snapshotItem(i));
      }
    } else {
      let css = s.startsWith('loc=css:') ? s.slice(8) : s.startsWith('css=') ? s.slice(4) : s;
      let hasText = null;
      const ht = /:(has-text|text-is)\((['"])(.*)\2\)\s*$/.exec(css);
      if (ht) { hasText = { exact: ht[1] === 'text-is', text: ht[3] }; css = css.slice(0, ht.index) || '*'; }
      for (const doc of docs) {
        let list = deepQueryAll(doc, css);
        if (hasText) list = list.filter((el) => matchText(el, hasText.text, hasText.exact));
        found.push(...list);
      }
    }
    if (nth !== null) {
      const pick = nth < 0 ? found[found.length + nth] : found[nth];
      found = pick ? [pick] : [];
    }
    return found;
  }

  function visible(el) {
    if (!el.isConnected) return false;
    let n = el;
    while (n && n.nodeType === 1) {
      if (isHidden(n)) return false;
      n = n.parentElement;
    }
    return hasBox(el);
  }

  /** Exactly-one resolution; prefers visible matches. */
  function resolveOne(selector) {
    const all = resolveAll(selector);
    if (all.length === 0) return { error: 'not_found', count: 0 };
    const shown = all.filter(visible);
    const list = shown.length ? shown : all;
    if (list.length > 1) {
      return { error: 'ambiguous', count: list.length, sample: list.slice(0, 5).map(describe) };
    }
    return { el: list[0], count: 1 };
  }

  function describe(el) {
    const role = roleOf(el) || el.tagName.toLowerCase();
    return `${role} ${quote(nameOf(el, role))}`;
  }

  /** Scroll into view and return the centre point, ready for a real mouse event. */
  function prepare(selector, intent) {
    const r = resolveOne(selector);
    if (r.error) return { ok: false, error: r.error, count: r.count, sample: r.sample };
    let el = r.el;
    if (intent === 'fill' || intent === 'focus') {
      const editable = el.matches('input,textarea,select,[contenteditable],[contenteditable=""]') || el.isContentEditable;
      if (!editable) {
        const inner = el.querySelectorAll('input:not([type=hidden]),textarea,[contenteditable]');
        if (inner.length === 1) el = inner[0];
        else if (el.closest('label') && el.closest('label').control) el = el.closest('label').control;
      }
    }
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const box = topRect(el);
    const disabled = el.disabled || el.getAttribute('aria-disabled') === 'true';
    if (!visible(el)) return { ok: false, error: 'not_visible', description: describe(el) };
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    const covered = hit && hit !== el && !el.contains(hit) && !(hit.tagName === 'IFRAME' && hit.contentDocument === el.ownerDocument);
    if (intent === 'fill' || intent === 'focus') {
      el.focus({ preventScroll: true });
      if (intent === 'fill') {
        if ('value' in el && el.tagName !== 'SELECT') {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
          setter.call(el, '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (el.isContentEditable) {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          const sel = el.ownerDocument.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    }
    return { ok: true, x, y, width: box.width, height: box.height, disabled, covered: Boolean(covered), description: describe(el), tag: el.tagName.toLowerCase(), type: el.type || null };
  }

  function finishFill(selector) {
    const r = resolveOne(selector);
    if (r.error) return false;
    r.el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function selectOption(selector, values) {
    const r = resolveOne(selector);
    if (r.error) return { ok: false, error: r.error };
    const el = r.el;
    if (el.tagName !== 'SELECT') return { ok: false, error: 'not_a_select' };
    const wanted = values === null ? [] : Array.isArray(values) ? values : [values];
    const picked = [];
    for (const opt of el.options) {
      const hit = wanted.some((w) => {
        if (typeof w === 'number') return opt.index === w;
        if (w && typeof w === 'object') {
          if (w.value !== undefined) return opt.value === w.value;
          if (w.label !== undefined) return opt.label === w.label || opt.textContent.trim() === w.label;
          if (w.index !== undefined) return opt.index === w.index;
        }
        return opt.value === w || opt.textContent.trim() === w;
      });
      opt.selected = hit;
      if (hit) picked.push(opt.value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, values: picked };
  }

  function state(selector) {
    const all = resolveAll(selector);
    return { count: all.length, visible: all.filter(visible).length };
  }

  /** Small animated cursor so the person can see what the agent is doing. */
  function showCursor(x, y, label) {
    let cur = document.getElementById('__craft_cursor');
    if (!cur) {
      cur = document.createElement('div');
      cur.id = '__craft_cursor';
      cur.setAttribute('aria-hidden', 'true');
      cur.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;left:0;top:0;transition:transform .35s cubic-bezier(.2,.8,.2,1),opacity .4s;font:12px system-ui,sans-serif;';
      cur.innerHTML = '<div style="width:18px;height:18px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#6fb1ff,#1f5fe0);box-shadow:0 0 0 4px rgba(31,95,224,.25),0 4px 14px rgba(0,0,0,.3)"></div><div data-l style="margin:4px 0 0 14px;padding:3px 8px;border-radius:8px;background:rgba(20,30,60,.85);color:#fff;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis"></div>';
      (document.body || document.documentElement).appendChild(cur);
    }
    cur.style.opacity = '1';
    cur.style.transform = `translate(${Math.round(x - 9)}px, ${Math.round(y - 9)}px)`;
    const l = cur.querySelector('[data-l]');
    l.textContent = label || '';
    l.style.display = label ? 'block' : 'none';
    clearTimeout(api.cursorTimer);
    api.cursorTimer = setTimeout(() => { cur.style.opacity = '0'; }, 2500);
  }

  function pageText(max) {
    const t = (document.body && document.body.innerText) || '';
    return t.length > max ? `${t.slice(0, max)}\n…(truncated)` : t;
  }

  const api = {
    version,
    refCounter,
    snapshot,
    resolveAll,
    resolveOne,
    prepare,
    finishFill,
    selectOption,
    state,
    showCursor,
    pageText,
    cursorTimer: null,
  };
  Object.defineProperty(window, '__craft', { value: api, configurable: true, enumerable: false, writable: true });
  return true;
}

const RUNTIME_VERSION = 'craft-runtime-1';
const RUNTIME_SOURCE = `(${installPageRuntime.toString()})(${JSON.stringify(RUNTIME_VERSION)})`;

module.exports = { RUNTIME_SOURCE, RUNTIME_VERSION, installPageRuntime };
