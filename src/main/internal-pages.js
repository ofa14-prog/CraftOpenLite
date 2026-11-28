'use strict';
/**
 * craft:// internal pages (new tab, history, bookmarks, downloads, settings).
 * craft://newtab        -> src/pages/newtab.html
 * craft://newtab/x.css  -> src/pages/x.css (shared assets)
 */
const fs = require('node:fs');
const path = require('node:path');
const { protocol } = require('electron');

const PAGES_DIR = path.join(__dirname, '..', 'pages');
const PAGES = new Set(['newtab', 'history', 'bookmarks', 'downloads', 'settings', 'spaces']);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function registerSchemes() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'craft', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false } },
  ]);
}

function respond(file) {
  try {
    const body = fs.readFileSync(file);
    return new Response(body, { headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  }
}

/** Serve craft:// on one session (each Space has its own session). */
function registerInternalProtocol(ses) {
  if (ses.protocol.isProtocolHandled('craft')) return;
  ses.protocol.handle('craft', (request) => {
    const url = new URL(request.url);
    const host = url.hostname;
    if (!PAGES.has(host)) return respond(path.join(PAGES_DIR, 'missing.html'));
    if (url.pathname === '/' || url.pathname === '') return respond(path.join(PAGES_DIR, `${host}.html`));
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    const file = path.join(PAGES_DIR, rel);
    if (!file.startsWith(PAGES_DIR)) return new Response('Forbidden', { status: 403 });
    return respond(file);
  });
}

module.exports = { registerSchemes, registerInternalProtocol, PAGES };
