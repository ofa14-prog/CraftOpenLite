'use strict';
/**
 * The control pill shown at the bottom of every page in an agent Space, as in
 * ego lite: spinner, task name, "Agent is in control", Take over and Stop.
 * It lives in a closed shadow root so the page cannot restyle it. Button presses
 * wait in window.__craftPillQueue until the helper collects them.
 */
const PILL_SOURCE = String.raw`(() => {
  if (window.__craftPill) return;
  let host = null, root = null, last = null;
  const css = ':host{all:initial}' +
    '.pill{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:10px;' +
    'padding:6px 6px 6px 12px;min-width:300px;max-width:min(560px,92vw);box-sizing:border-box;border-radius:14px;' +
    'background:rgba(32,32,32,.86);backdrop-filter:blur(16px) saturate(140%);-webkit-backdrop-filter:blur(16px) saturate(140%);' +
    'box-shadow:0 8px 28px rgba(0,0,0,.28),0 0 0 .5px rgba(255,255,255,.08) inset;' +
    'font:12px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,Ubuntu,sans-serif;color:#fff;-webkit-font-smoothing:antialiased}' +
    '.spin{width:16px;height:16px;flex:none;animation:r 1.1s linear infinite}' +
    '.txt{flex:1;min-width:0}.t{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.s{color:rgba(255,255,255,.62);font-size:11px;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    'button{all:unset;cursor:pointer;height:26px;padding:0 11px;border-radius:8px;font-size:12px;font-weight:500;white-space:nowrap}' +
    '.take{background:rgba(255,255,255,.12);color:#fff}.take:hover{background:rgba(255,255,255,.2)}' +
    '.stop{background:rgba(255,77,77,.16);color:#ff6b6b}.stop:hover{background:rgba(255,77,77,.26)}' +
    '@keyframes r{to{transform:rotate(360deg)}}';
  const spinner = '<svg class="spin" viewBox="0 0 16 16" fill="none"><g stroke="#fff" stroke-width="1.6" stroke-linecap="round">' +
    '<path d="M8 1.5v3" opacity="1"/><path d="M8 11.5v3" opacity=".35"/><path d="M1.5 8h3" opacity=".55"/><path d="M11.5 8h3" opacity=".8"/>' +
    '<path d="M3.4 3.4l2.1 2.1" opacity=".45"/><path d="M10.5 10.5l2.1 2.1" opacity=".25"/><path d="M3.4 12.6l2.1-2.1" opacity=".65"/><path d="M10.5 5.5l2.1-2.1" opacity=".9"/></g></svg>';
  // The helper collects these from agent pages (no CDP binding, so no Runtime domain).
  const send = (action) => { (window.__craftPillQueue = window.__craftPillQueue || []).push({ action, spaceId: last && last.spaceId }); };
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function mount() {
    if (host && host.isConnected) return;
    host = document.createElement('craft-agent-control');
    root = host.attachShadow({ mode: 'closed' });
    (document.body || document.documentElement).appendChild(host);
  }
  window.__craftPill = (state) => {
    last = state;
    if (!state || state.mode === 'off') { if (host) host.remove(); return; }
    if (!document.documentElement) return;
    mount();
    const sub = state.mode === 'agent' ? 'Agent is in control' : state.mode === 'needsYou' ? (state.message || 'The agent needs you here') : 'You are in control';
    const buttons = state.mode === 'agent'
      ? '<button class="take" data-a="takeover">Take over</button><button class="stop" data-a="stop">Stop</button>'
      : '<button class="take" data-a="handback">Hand back</button><button class="stop" data-a="stop">Stop</button>';
    root.innerHTML = '<style>' + css + '</style><div class="pill" role="status">' + (state.mode === 'agent' ? spinner : '') +
      '<div class="txt"><div class="t">' + esc(state.task) + '</div><div class="s">' + esc(sub) + '</div></div>' + buttons + '</div>';
    root.querySelectorAll('button').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); send(b.dataset.a); }));
  };
  document.addEventListener('DOMContentLoaded', () => { if (last) window.__craftPill(last); });
})()`;

module.exports = { PILL_SOURCE };
