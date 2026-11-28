'use strict';
/**
 * Agent CLI backends for the AI panel: Claude Code, Codex, Antigravity, OpenCode.
 *
 * For each backend this module knows how to
 *   - find it on PATH (and the usual per-user install folders),
 *   - read its version,
 *   - list its models (from the CLI when possible, with a sensible fallback),
 *   - build the headless/streaming command line for one turn,
 *   - describe its slash commands for the "/" menu.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const isWin = process.platform === 'win32';

// ---------------------------------------------------------------- PATH

let extraPathReady = false;

/** GUI apps on Linux/macOS often get a short PATH: borrow the login shell's. */
function ensureLoginPath() {
  if (extraPathReady) return;
  extraPathReady = true;
  const home = os.homedir();
  const extras = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.claude', 'local'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ];
  if (isWin) {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    extras.push(path.join(appData, 'npm'), path.join(local, 'Programs', 'Antigravity', 'bin'), path.join(local, 'Programs', 'opencode'));
  } else {
    try {
      const shell = process.env.SHELL || '/bin/bash';
      const out = execFileSync(shell, ['-ilc', 'echo "__P__$PATH"'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
      const m = /__P__(.*)/.exec(out);
      if (m) extras.unshift(...m[1].trim().split(':'));
    } catch {
      /* no login shell available */
    }
    if (process.platform === 'darwin') extras.push('/Applications/Antigravity.app/Contents/Resources/app/bin');
  }
  const current = (process.env.PATH || '').split(path.delimiter);
  const merged = [...new Set([...current, ...extras].filter(Boolean))];
  process.env.PATH = merged.join(path.delimiter);
}

/** Absolute path of an executable on PATH, or null. */
function which(name) {
  ensureLoginPath();
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.PS1').split(';').map((e) => e.toLowerCase()) : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        const st = fs.statSync(file);
        if (st.isFile() && (isWin || st.mode & 0o111)) return file;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

function run(file, args, { timeout = 8000, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, shell: isWin && /\.(cmd|bat)$/i.test(file), windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: stdout || '', stderr: stderr || '', error });
    });
  });
}

// ---------------------------------------------------------------- slash commands

/** Commands the panel handles itself (they never reach the CLI). */
const LOCAL_COMMANDS = [
  { name: 'model', description: 'Choose the model for this chat', local: true },
  { name: 'clear', description: 'Start this chat over with an empty context', local: true },
  { name: 'new', description: 'Open a new chat tab', local: true },
  { name: 'cost', description: 'Show tokens and cost used in this chat', local: true },
  { name: 'history', description: 'Show saved chats', local: true },
  { name: 'export', description: 'Copy this chat as Markdown', local: true },
  { name: 'help', description: 'What the panel can do', local: true },
];

const BACKEND_COMMANDS = {
  claude: [
    { name: 'compact', description: 'Summarise the conversation to free context' },
    { name: 'init', description: 'Create a CLAUDE.md guide for this folder' },
    { name: 'review', description: 'Review a pull request or the current changes' },
    { name: 'security-review', description: 'Security review of pending changes' },
    { name: 'pr-comments', description: 'Fetch comments from a GitHub pull request' },
    { name: 'context', description: 'Show how the context window is used' },
    { name: 'agents', description: 'List subagents' },
    { name: 'mcp', description: 'Show MCP servers' },
    { name: 'memory', description: 'Show memory files' },
  ],
  codex: [
    { name: 'init', description: 'Create an AGENTS.md file with instructions' },
    { name: 'review', description: 'Review current changes and find issues' },
    { name: 'compact', description: 'Summarise the conversation to free context' },
    { name: 'diff', description: 'Show the git diff, including untracked files' },
    { name: 'mention', description: 'Mention a file' },
    { name: 'status', description: 'Show session configuration and token usage' },
    { name: 'mcp', description: 'List configured MCP tools' },
  ],
  opencode: [
    { name: 'init', description: 'Create or update AGENTS.md' },
    { name: 'compact', description: 'Compact the session' },
    { name: 'review', description: 'Review changes' },
    { name: 'share', description: 'Share the session' },
    { name: 'undo', description: 'Undo the last message' },
    { name: 'redo', description: 'Redo the undone message' },
    { name: 'details', description: 'Toggle tool details' },
  ],
  antigravity: [
    { name: 'init', description: 'Set up agent instructions for this folder' },
    { name: 'review', description: 'Review current changes' },
    { name: 'compact', description: 'Summarise the conversation' },
  ],
};

// ---------------------------------------------------------------- definitions

const BACKENDS = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    binaries: ['claude'],
    install: 'npm install -g @anthropic-ai/claude-code',
    fallbackModels: ['default', 'fable', 'opus', 'sonnet', 'haiku', 'opusplan'],
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    binaries: ['codex'],
    install: 'npm install -g @openai/codex',
    fallbackModels: ['default', 'gpt-6-sol', 'gpt-5.6-sol'],
  },
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    binaries: ['antigravity', 'agy'],
    install: 'Install Antigravity from antigravity.google and enable its command-line tool',
    fallbackModels: ['default'],
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    binaries: ['opencode'],
    install: 'npm install -g opencode-ai',
    fallbackModels: ['default'],
  },
};

const cache = { detect: null, models: new Map() };

async function detectOne(def) {
  for (const bin of def.binaries) {
    const file = which(bin);
    if (!file) continue;
    const v = await run(file, ['--version'], { timeout: 8000 });
    const version = (v.stdout || v.stderr).trim().split('\n')[0].slice(0, 80) || null;
    return { id: def.id, name: def.name, installed: true, path: file, binary: bin, version, status: v.ok ? 'ready' : 'installed (version check failed)', install: def.install };
  }
  return { id: def.id, name: def.name, installed: false, path: null, binary: def.binaries[0], version: null, status: 'not installed', install: def.install };
}

/** Which backends are installed, with version and status. */
async function detectBackends(force = false) {
  if (cache.detect && !force) return cache.detect;
  const list = await Promise.all(Object.values(BACKENDS).map(detectOne));
  cache.detect = list;
  return list;
}

function uniq(list) {
  const seen = new Set();
  return list.filter((m) => {
    if (!m || seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

async function claudeModels() {
  const models = BACKENDS.claude.fallbackModels.map((id) => ({ id, label: id === 'default' ? 'Default (from your Claude settings)' : `${id} (alias, latest)` }));
  let source = 'aliases';
  const key = process.env.ANTHROPIC_API_KEY;
  if (key) {
    try {
      const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = await res.json();
        for (const m of data.data || []) models.push({ id: m.id, label: m.display_name || m.id });
        source = 'aliases + Anthropic API';
      }
    } catch {
      /* offline */
    }
  }
  return { models: uniq(models), source };
}

async function codexModels(file) {
  const models = [{ id: 'default', label: 'Default (from ~/.codex/config.toml)' }];
  let source = 'fallback';
  // 1) ask the CLI
  for (const args of [['debug', 'models'], ['models', 'list'], ['models']]) {
    const r = await run(file, args, { timeout: 8000 });
    if (!r.ok || !r.stdout.trim()) continue;
    const parsed = parseModelText(r.stdout);
    if (parsed.length) {
      models.push(...parsed);
      source = `codex ${args.join(' ')}`;
      break;
    }
  }
  // 2) the model catalogue cache Codex keeps
  if (source === 'fallback') {
    const cacheFile = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      for (const m of data.models || []) models.push({ id: m.slug, label: m.display_name || m.slug, description: m.description });
      if ((data.models || []).length) source = '~/.codex/models_cache.json';
    } catch {
      /* no cache */
    }
  }
  if (source === 'fallback') {
    for (const id of BACKENDS.codex.fallbackModels.slice(1)) models.push({ id, label: id });
  }
  // 3) the configured default
  try {
    const cfg = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8');
    const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(cfg);
    if (m) models.splice(1, 0, { id: m[1], label: `${m[1]} (your default)` });
  } catch {
    /* no config */
  }
  return { models: uniq(models), source };
}

async function opencodeModels(file) {
  const models = [{ id: 'default', label: 'Default (from your OpenCode config)' }];
  const r = await run(file, ['models'], { timeout: 15000 });
  if (r.ok) {
    for (const line of r.stdout.split('\n')) {
      const id = line.trim();
      if (/^[\w.-]+\/[\w.:@/-]+$/.test(id)) models.push({ id, label: id });
    }
    return { models: uniq(models), source: 'opencode models' };
  }
  return { models, source: 'fallback' };
}

async function antigravityModels(file) {
  const models = [{ id: 'default', label: 'Default (chosen in Antigravity)' }];
  for (const args of [['models'], ['chat', '--list-models']]) {
    const r = await run(file, args, { timeout: 8000 });
    if (r.ok && r.stdout.trim()) {
      const parsed = parseModelText(r.stdout);
      if (parsed.length) return { models: uniq([...models, ...parsed]), source: `${path.basename(file)} ${args.join(' ')}` };
    }
  }
  return { models, source: 'fallback (type any model id)' };
}

/** Pull model ids out of a CLI's plain or JSON listing. */
function parseModelText(text) {
  const t = text.trim();
  try {
    const data = JSON.parse(t);
    const arr = Array.isArray(data) ? data : data.models || data.data || [];
    return arr.map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: m.slug || m.id || m.name, label: m.display_name || m.name || m.slug || m.id })).filter((m) => m.id);
  } catch {
    /* plain text */
  }
  const out = [];
  for (const line of t.split('\n')) {
    const m = /^\s*[-*•]?\s*([a-z0-9][\w.:/@-]{2,})\b/i.exec(line);
    if (m && /\d|gpt|claude|gemini|o\d|sonnet|opus|haiku/i.test(m[1]) && !/^(usage|error|options?)$/i.test(m[1])) out.push({ id: m[1], label: line.trim().slice(0, 80) });
  }
  return out;
}

/** Models for one backend (cached for 10 minutes). */
async function listModels(id, force = false) {
  const hit = cache.models.get(id);
  if (hit && !force && Date.now() - hit.at < 600000) return hit.value;
  const detected = (await detectBackends()).find((b) => b.id === id);
  let value;
  if (id === 'claude') value = await claudeModels();
  else if (!detected || !detected.installed) value = { models: BACKENDS[id].fallbackModels.map((m) => ({ id: m, label: m })), source: 'not installed' };
  else if (id === 'codex') value = await codexModels(detected.path);
  else if (id === 'opencode') value = await opencodeModels(detected.path);
  else value = await antigravityModels(detected.path);
  cache.models.set(id, { at: Date.now(), value });
  return value;
}

function slashCommands(id) {
  return [...LOCAL_COMMANDS, ...(BACKEND_COMMANDS[id] || []).map((c) => ({ ...c, local: false }))];
}

/**
 * Command line for one turn.
 * @param {{backend:string, bin:string, prompt:string, model?:string, sessionId?:string, mode:'safe'|'edit'|'full', cwd:string}} o
 * @returns {{file:string, args:string[], format:'claude'|'codex'|'opencode'|'text', stdin?:string}}
 */
function buildCommand(o) {
  const model = o.model && o.model !== 'default' ? o.model : null;
  switch (o.backend) {
    case 'claude': {
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
      if (model) args.push('--model', model);
      if (o.sessionId) args.push('--resume', o.sessionId);
      if (o.sessionId && o.fork) args.push('--fork-session');
      args.push('--permission-mode', o.mode === 'full' ? 'bypassPermissions' : o.mode === 'edit' ? 'acceptEdits' : 'default');
      // Let the agent drive CraftOpenLite with the craft-browser CLI.
      if (o.mode !== 'safe') args.push('--allowedTools', 'Bash(craft-browser:*)');
      return { file: o.bin, args, format: 'claude', stdin: o.prompt };
    }
    case 'codex': {
      const args = ['exec', '--json', '--skip-git-repo-check'];
      if (model) args.push('-m', model);
      if (o.mode === 'full') args.push('--dangerously-bypass-approvals-and-sandbox');
      else if (o.mode === 'edit') args.push('--full-auto');
      else args.push('--sandbox', 'read-only');
      if (o.sessionId) args.push('resume', o.sessionId);
      args.push('-');
      return { file: o.bin, args, format: 'codex', stdin: o.prompt };
    }
    case 'opencode': {
      const args = ['run', '--format', 'json'];
      if (model) args.push('--model', model);
      if (o.sessionId) args.push('--session', o.sessionId);
      args.push(o.prompt);
      return { file: o.bin, args, format: 'opencode' };
    }
    case 'antigravity': {
      const args = ['chat'];
      if (model) args.push('--model', model);
      args.push(o.prompt);
      return { file: o.bin, args, format: 'text' };
    }
    default:
      throw new Error(`unknown backend ${o.backend}`);
  }
}

module.exports = { BACKENDS, detectBackends, listModels, slashCommands, buildCommand, which, ensureLoginPath, parseModelText, LOCAL_COMMANDS };
