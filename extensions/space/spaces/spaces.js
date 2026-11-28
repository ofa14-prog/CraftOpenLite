// Space Manager: every Space as a live card, like ego lite's Space page.
import { call, on } from '../lib/rpc.js';

const grid = document.getElementById('grid');
const params = new URLSearchParams(location.search);
const fromWindow = Number(params.get('from')) || null;
let spaces = [];
let profile = '';
let sel = 0;
const thumbs = new Map();

const plural = (n) => `${n} space(s)`;

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k);
  return n;
}

const spaceWindows = new Map(); // space id -> extension window ids

async function mapWindows() {
  const targets = await chrome.debugger.getTargets();
  const tabs = await chrome.tabs.query({});
  spaceWindows.clear();
  for (const s of spaces) {
    const ids = new Set();
    for (const t of s.targets || []) {
      const info = targets.find((x) => x.id === t);
      const tab = info && tabs.find((x) => x.id === info.tabId);
      if (tab) ids.add(tab.windowId);
    }
    spaceWindows.set(s.id, ids);
  }
}

function isCurrent(s) {
  const inAgentSpace = spaces.some((x) => x.id !== 0 && spaceWindows.get(x.id) && spaceWindows.get(x.id).has(fromWindow));
  if (s.id === 0) return !inAgentSpace;
  return Boolean(spaceWindows.get(s.id) && spaceWindows.get(s.id).has(fromWindow));
}

function render() {
  document.getElementById('count').textContent = plural(spaces.length);
  const working = spaces.filter((s) => s.id !== 0 && s.ownership === 'agent').length;
  const agents = document.getElementById('agents');
  agents.hidden = !working;
  agents.querySelector('span').textContent = String(working);
  const cards = spaces.map((s, i) => {
    const thumb = el('div', { class: 'thumb' });
    if (thumbs.get(s.id)) thumb.style.backgroundImage = `url("${thumbs.get(s.id)}")`;
    const card = el('div', {
      class: `space${isCurrent(s) ? ' current' : ''}${i === sel ? ' sel' : ''}`,
      role: 'option',
      tabindex: '0',
      'data-id': String(s.id),
      onclick: () => open(s.id),
      onkeydown: (e) => e.key === 'Enter' && open(s.id),
    }, thumb, el('div', { class: 'meta' }, el('span', { class: 'name' }, s.id === 0 ? 'Space' : s.name), el('span', { class: 'who' }, profile)));
    return card;
  });
  const plus = el('div', { class: 'space add', role: 'option', tabindex: '0', 'aria-label': 'New Space', onclick: newSpace },
    el('div', { class: 'thumb' }, svgPlus()));
  grid.replaceChildren(...cards, plus);
}

function svgPlus() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 64 64');
  s.innerHTML = '<path d="M32 10v44M10 32h44" stroke="currentColor" stroke-width="5" stroke-linecap="round" fill="none"/>';
  return s;
}

async function loadThumbs() {
  for (const s of spaces) {
    const shot = await call('spaces:thumb', s.id).catch(() => null);
    if (shot) {
      thumbs.set(s.id, shot);
      const card = grid.querySelector(`[data-id="${s.id}"] .thumb`);
      if (card) card.style.backgroundImage = `url("${shot}")`;
    }
  }
}

async function open(id) {
  await call('spaces:switch', id).catch(() => {});
  window.close();
}

async function newSpace() {
  await call('spaces:new').catch(() => {});
  window.close();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.close();
  const count = spaces.length + 1;
  if (e.key === 'ArrowRight' || (e.key.toLowerCase() === 's' && e.altKey) || e.key.toLowerCase() === 's') sel = (sel + 1) % count;
  else if (e.key === 'ArrowLeft') sel = (sel - 1 + count) % count;
  else if (e.key === 'Enter') {
    if (sel === spaces.length) newSpace();
    else open(spaces[sel].id);
    return;
  } else return;
  e.preventDefault();
  render();
});
document.addEventListener('keyup', (e) => {
  if (e.key === 'Alt' && sel !== spaces.findIndex(isCurrent)) {
    if (sel === spaces.length) newSpace();
    else if (spaces[sel]) open(spaces[sel].id);
  }
});
window.addEventListener('blur', () => setTimeout(() => window.close(), 150));

on('spaces', async ({ list }) => {
  spaces = list;
  await mapWindows().catch(() => {});
  render();
});

(async () => {
  const [{ list }, info] = await Promise.all([call('spaces:list'), call('ui:info')]);
  profile = info.profileName || '';
  spaces = list;
  await mapWindows().catch(() => {});
  sel = Math.max(0, spaces.findIndex(isCurrent));
  render();
  loadThumbs();
})();
