'use strict';
/**
 * Small, safe Markdown renderer for the chat (no dependencies).
 * Everything is HTML-escaped first; only the constructs below become markup:
 * fenced code (with language label + copy button + light highlighting),
 * inline code, bold, italic, strike, links, headings, quotes, lists, tables,
 * horizontal rules and paragraphs. An unclosed ``` fence (while streaming)
 * renders as an open code block.
 */
(function markdownModule() {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const KEYWORDS = new Set(('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of this null undefined true false ' +
    'def lambda pass yield with as elif None True False self print and or not is fn pub impl struct enum match mut use mod crate trait where loop ' +
    'echo then fi done esac local package func go defer chan map type interface range select public private protected static void int string bool').split(' '));

  /** Very small highlighter: comments, strings, numbers, keywords. */
  function highlight(code) {
    const re = /(\/\/[^\n]*|#(?![!{])[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w]*\b)/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      const t = m[0];
      let cls = null;
      if (t.startsWith('//') || t.startsWith('/*') || (t.startsWith('#') && !/^#\w+\(/.test(t))) cls = 'tk-c';
      else if (/^["'`]/.test(t)) cls = 'tk-s';
      else if (/^\d/.test(t)) cls = 'tk-n';
      else if (KEYWORDS.has(t)) cls = 'tk-k';
      out += cls ? `<span class="${cls}">${esc(t)}</span>` : esc(t);
      last = m.index + t.length;
    }
    return out + esc(code.slice(last));
  }

  function inline(text) {
    let s = esc(text);
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => {
      codes.push(`<code>${c}</code>`);
      return `\u0000${codes.length - 1}\u0000`;
    });
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt) => `<span class="md-img">[image: ${alt}]</span>`);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => `<a href="${u}" data-link="${u}">${t}</a>`);
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, (_, pre, u) => `${pre}<a href="${u}" data-link="${u}">${u}</a>`);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
    return s;
  }

  function codeBlock(lang, code, open) {
    const label = lang || 'text';
    return `<div class="code-block${open ? ' open' : ''}"><div class="code-head"><span>${esc(label)}</span><button class="copy-btn" type="button" title="Copy code">Copy</button></div><pre><code data-lang="${esc(label)}">${highlight(code)}</code></pre></div>`;
  }

  function table(rows) {
    const cells = (r) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    const head = cells(rows[0]);
    const body = rows.slice(2).map(cells);
    return `<div class="md-table"><table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function render(src) {
    const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;
    let para = [];
    const flush = () => {
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
    };
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```|~~~)\s*([\w+#.-]*)/.exec(line);
      if (fence) {
        flush();
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
        const closed = i < lines.length;
        out.push(codeBlock(fence[2], body.join('\n'), !closed));
        i += 1;
        continue;
      }
      if (/^\s*$/.test(line)) {
        flush();
        i += 1;
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flush();
        out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
        i += 1;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flush();
        out.push('<hr>');
        i += 1;
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        flush();
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|?\s*$/.test(lines[i]) && lines[i].includes('|')) rows.push(lines[i++]);
        out.push(table(rows));
        continue;
      }
      if (/^\s*>/.test(line)) {
        flush();
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push(`<blockquote>${render(q.join('\n'))}</blockquote>`);
        continue;
      }
      const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        flush();
        const ordered = /\d/.test(li[2]);
        const items = [];
        const baseIndent = li[1].length;
        while (i < lines.length) {
          const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (m && m[1].length <= baseIndent + 1) {
            items.push({ text: m[3], sub: [] });
            i += 1;
          } else if (items.length && (/^\s{2,}\S/.test(lines[i]))) {
            items[items.length - 1].sub.push(lines[i].slice(Math.min(baseIndent + 2, lines[i].search(/\S/))));
            i += 1;
          } else break;
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}>${items.map((it) => {
          const task = /^\[( |x|X)\]\s+(.*)$/.exec(it.text);
          const body = task ? `<span class="task ${task[1] === ' ' ? '' : 'done'}"></span>${inline(task[2])}` : inline(it.text);
          return `<li>${body}${it.sub.length ? render(it.sub.join('\n')) : ''}</li>`;
        }).join('')}</${tag}>`);
        continue;
      }
      para.push(line);
      i += 1;
    }
    flush();
    return out.join('');
  }

  window.Markdown = { render, escape: esc, highlight };
})();
