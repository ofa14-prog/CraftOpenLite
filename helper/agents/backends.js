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
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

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
    binaries: ['agy', 'antigravity'],
    install: 'Install the Antigravity CLI (agy) from antigravity.google',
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

/**
 * `agy models` prints one model per line, sometimes as "label<TAB>model (effort)".
 * The same model can appear once per reasoning effort; they are merged.
 */
function parseAntigravityModels(text) {
  const byModel = new Map();
  for (const raw of text.replace(ANSI_RE, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^(usage|available|models?:)/i.test(line)) continue;
    const tab = line.indexOf('\t');
    const body = (tab >= 0 ? line.slice(tab + 1) : line).replace(/^(?:[*•-]\s+)+/u, '').trim();
    if (!body) continue;
    const m = /^(.*?)\s+\(([^()]+)\)$/u.exec(body);
    const model = (m ? m[1] : body).trim();
    const effort = m ? m[2].trim().toLowerCase() : null;
    const efforts = byModel.get(model) || [];
    if (effort && !efforts.includes(effort)) efforts.push(effort);
    byModel.set(model, efforts);
  }
  return [...byModel.entries()].map(([id, efforts]) => ({ id, label: efforts.length ? `${id} (${efforts.join(', ')})` : id, efforts }));
}

async function antigravityModels(file) {
  const models = [{ id: 'default', label: 'Default (chosen in Antigravity)' }];
  const r = await run(file, ['models'], { timeout: 15000 });
  if (r.ok && r.stdout.trim()) {
    const parsed = parseAntigravityModels(r.stdout);
    if (parsed.length) return { models: uniq([...models, ...parsed]), source: `${path.basename(file)} models` };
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

// ---------------------------------------------------------------- custom commands on disk

/** Read the `description:` line of a Markdown command's front matter, or its first line. */
function describeFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').slice(0, 4000);
    const fm = /^---\s*\n([\s\S]*?)\n---/.exec(text);
    if (fm) {
      const d = /^description:\s*["']?(.+?)["']?\s*$/m.exec(fm[1]);
      if (d) return d[1].slice(0, 120);
    }
    const first = text.replace(/^---[\s\S]*?\n---\s*\n/, '').split('\n').find((l) => l.trim());
    return first ? first.replace(/^#+\s*/, '').trim().slice(0, 120) : '';
  } catch {
    return '';
  }
}

/** Markdown files under `dir` as commands; sub-folders become `folder:name`. */
function markdownCommands(dir, { prefix = '', source, depth = 3 } = {}) {
  const out = [];
  const walk = (d, parts, left) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory() && left > 0) walk(full, [...parts, e.name], left - 1);
      else if (e.isFile() && e.name.endsWith('.md')) {
        out.push({ name: prefix + [...parts, e.name.slice(0, -3)].join(':'), description: describeFile(full) || source, source, local: false });
      }
    }
  };
  walk(dir, [], depth);
  return out;
}

/** Skills folders (`<name>/SKILL.md`): Claude Code runs them as /name. */
function skillCommands(dir, source) {
  const out = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name, 'SKILL.md');
      if ((e.isDirectory() || e.isSymbolicLink()) && fs.existsSync(file)) out.push({ name: e.name, description: describeFile(file) || source, source, local: false });
    }
  } catch {
    /* no skills here */
  }
  return out;
}

/** The person's and the project's own commands for one CLI. */
function customCommands(id, cwd) {
  const home = os.homedir();
  const project = cwd && fs.existsSync(cwd) ? cwd : null;
  const list = [];
  if (id === 'claude') {
    const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
    list.push(...markdownCommands(path.join(cfg, 'commands'), { source: 'your command' }));
    list.push(...skillCommands(path.join(cfg, 'skills'), 'your skill'));
    if (project) {
      list.push(...markdownCommands(path.join(project, '.claude', 'commands'), { source: 'project command' }));
      list.push(...skillCommands(path.join(project, '.claude', 'skills'), 'project skill'));
    }
  } else if (id === 'codex') {
    const cfg = process.env.CODEX_HOME || path.join(home, '.codex');
    list.push(...markdownCommands(path.join(cfg, 'prompts'), { prefix: 'prompts:', source: 'your prompt', depth: 0 }));
  } else if (id === 'opencode') {
    const cfg = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
    for (const sub of ['command', 'commands']) {
      list.push(...markdownCommands(path.join(cfg, sub), { source: 'your command' }));
      if (project) list.push(...markdownCommands(path.join(project, '.opencode', sub), { source: 'project command' }));
    }
  } else if (id === 'antigravity') {
    const cfg = path.join(home, '.gemini', 'antigravity-cli');
    list.push(...markdownCommands(path.join(cfg, 'commands'), { source: 'your command' }));
    if (project) list.push(...markdownCommands(path.join(project, '.agents', 'workflows'), { source: 'project workflow', depth: 0 }));
  }
  return list;
}

/** Everything the "/" menu offers for one backend: panel commands, built-ins, then custom ones. */
function slashCommands(id, cwd) {
  const all = [...LOCAL_COMMANDS, ...(BACKEND_COMMANDS[id] || []).map((c) => ({ ...c, local: false })), ...customCommands(id, cwd)];
  const seen = new Set();
  return all.filter((c) => (seen.has(c.name) ? false : seen.add(c.name)));
}

/** CLIs without a system-prompt flag get the CraftOpenLite rules ahead of the message. */
function withRules(o) {
  return o.systemPrompt ? `<craftopenlite-rules>\n${o.systemPrompt}\n</craftopenlite-rules>\n\n${o.prompt}` : o.prompt;
}

/** The rules every agent turn runs under (see system-prompt.md). */
function systemPrompt() {
  return fs.readFileSync(path.join(__dirname, 'system-prompt.md'), 'utf8');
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
      // Research goes through CraftOpenLite, never Claude Code's own web tools.
      if (o.systemPrompt) args.push('--append-system-prompt', o.systemPrompt);
      args.push('--disallowedTools', 'WebSearch', 'WebFetch');
      // Browsing in its own Space is allowed in every mode; "safe" only
      // keeps the agent from changing files or running other commands.
      args.push('--allowedTools', 'Bash(craft-browser:*)');
      return { file: o.bin, args, format: 'claude', stdin: o.prompt };
    }
    case 'codex': {
      const args = ['exec', '--json', '--skip-git-repo-check', '-c', 'tools.web_search=false'];
      if (model) args.push('-m', model);
      if (o.mode === 'full') args.push('--dangerously-bypass-approvals-and-sandbox');
      else if (o.mode === 'edit') args.push('--full-auto');
      else args.push('--sandbox', 'read-only');
      if (o.sessionId) args.push('resume', o.sessionId);
      args.push('-');
      return { file: o.bin, args, format: 'codex', stdin: withRules(o) };
    }
    case 'opencode': {
      const args = ['run', '--format', 'json'];
      if (model) args.push('--model', model);
      if (o.sessionId) args.push('--session', o.sessionId);
      if (o.command) args.push('--command', o.command);
      if (o.prompt) args.push(o.command ? o.prompt : withRules(o));
      return { file: o.bin, args, format: 'opencode', env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { webfetch: 'deny' }, tools: { webfetch: false, websearch: false } }) } };
    }
    case 'antigravity': {
      // agy print mode: one turn, plain text on stdout. A conversation id
      // continues an earlier chat; the runner finds the id after the turn.
      const args = o.sessionId ? ['--conversation', o.sessionId] : ['--new-project'];
      if (o.mode === 'full') args.push('--dangerously-skip-permissions');
      if (model) args.push('--model', model);
      args.push('--print-timeout', '30m', '-p', withRules(o));
      return { file: o.bin, args, format: 'antigravity' };
    }
    default:
      throw new Error(`unknown backend ${o.backend}`);
  }
}

module.exports = { systemPrompt, withRules, BACKENDS, detectBackends, listModels, slashCommands, customCommands, buildCommand, which, ensureLoginPath, parseModelText, parseAntigravityModels, LOCAL_COMMANDS };
