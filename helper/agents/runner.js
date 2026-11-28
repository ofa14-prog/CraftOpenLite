'use strict';
/**
 * Runs one agent turn in the background and turns each CLI's stream into the
 * same small set of events for the chat panel:
 *
 *   init      { sessionId?, model?, slashCommands? }
 *   text      { delta }               – answer tokens
 *   thinking  { delta }               – reasoning tokens (shown in the shimmer)
 *   tool      { id, name, input, status:'running'|'done'|'error', output? }
 *   usage     { inputTokens, outputTokens, costUsd }
 *   error     { message }
 *   done      { code, stopped }
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const backends = require('./backends');

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const isWin = process.platform === 'win32';

class AgentRun extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.backend claude | codex | opencode | antigravity
   * @param {string} o.bin absolute path of the CLI
   * @param {string} o.prompt full prompt (mentions already expanded)
   * @param {string} [o.model]
   * @param {string} [o.sessionId] CLI session/thread to resume
   * @param {string} o.cwd working folder
   * @param {'safe'|'edit'|'full'} o.mode
   * @param {object} o.env extra environment
   */
  constructor(o) {
    super();
    this.id = crypto.randomUUID();
    this.o = o;
    this.child = null;
    this.stopped = false;
    this.buffer = '';
    this.stderr = '';
    this.tools = new Map();
    this.sawPartialText = false;
    this.smoothQueue = '';
    this.smoothTimer = null;
    this.finished = false;
  }

  start() {
    const cmd = backends.buildCommand(this.o);
    this.format = cmd.format;
    this.startedAt = Date.now();
    const useShell = isWin && /\.(cmd|bat)$/i.test(cmd.file);
    try {
      this.child = spawn(cmd.file, cmd.args, {
        cwd: this.o.cwd,
        env: { ...process.env, ...this.o.env, ...(cmd.env || {}), NO_COLOR: '1', FORCE_COLOR: '0' },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: !isWin,
        shell: useShell,
        windowsHide: true,
      });
    } catch (error) {
      this.#emit('error', { message: `Could not start ${cmd.file}: ${error.message}` });
      this.#finish(1);
      return this;
    }
    this.child.on('error', (error) => {
      this.#emit('error', { message: `Could not start ${cmd.file}: ${error.message}` });
      this.#finish(1);
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.#onStdout(chunk));
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk;
      if (this.stderr.length > 20000) this.stderr = this.stderr.slice(-20000);
    });
    this.child.on('close', (code) => {
      if (this.buffer.trim()) this.#onLine(this.buffer);
      this.buffer = '';
      this.#flushSmooth(true);
      if (this.format === 'antigravity' && !this.o.sessionId) {
        const id = latestAntigravityConversation(this.startedAt);
        if (id) this.#emit('init', { sessionId: id });
      }
      if (code && !this.stopped) {
        const tail = this.stderr.replace(ANSI, '').trim().split('\n').slice(-8).join('\n');
        if (tail) this.#emit('error', { message: tail });
      }
      this.#finish(code ?? 0);
    });
    if (cmd.stdin !== undefined) {
      this.child.stdin.write(cmd.stdin);
    }
    this.child.stdin.end();
    this.#emit('started', { command: [cmd.file, ...cmd.args.map((a) => (a === this.o.prompt ? '<prompt>' : a))].join(' ') });
    return this;
  }

  stop() {
    if (!this.child || this.finished) return;
    this.stopped = true;
    const pid = this.child.pid;
    if (isWin) {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          this.child.kill('SIGTERM');
        } catch {
          /* already gone */
        }
      }
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* gone */
        }
      }, 2500);
    }
  }

  #emit(type, data = {}) {
    this.emit('event', { runId: this.id, type, ...data });
  }

  #finish(code) {
    if (this.finished) return;
    this.finished = true;
    this.#flushSmooth(true);
    this.#emit('done', { code, stopped: this.stopped });
  }

  // ------------------------------------------------------------ smoothing
  // Codex and some others deliver a whole message at once; release it in
  // small pieces so the chat still "types" it out.
  #smooth(text) {
    this.smoothQueue += text;
    if (this.smoothTimer) return;
    this.smoothTimer = setInterval(() => this.#flushSmooth(false), 16);
  }

  #flushSmooth(all) {
    if (!this.smoothQueue) {
      if (this.smoothTimer && all) {
        clearInterval(this.smoothTimer);
        this.smoothTimer = null;
      }
      return;
    }
    const take = all ? this.smoothQueue.length : Math.max(6, Math.ceil(this.smoothQueue.length / 40));
    let cut = Math.min(this.smoothQueue.length, take);
    const space = this.smoothQueue.indexOf(' ', cut);
    if (!all && space > 0 && space - cut < 12) cut = space + 1;
    const piece = this.smoothQueue.slice(0, cut);
    this.smoothQueue = this.smoothQueue.slice(cut);
    this.#emit('text', { delta: piece });
    if (!this.smoothQueue && this.smoothTimer) {
      clearInterval(this.smoothTimer);
      this.smoothTimer = null;
    }
  }

  // ------------------------------------------------------------ parsing
  #onStdout(chunk) {
    if (this.format === 'text' || this.format === 'antigravity') {
      const clean = chunk.replace(ANSI, '');
      if (clean) this.#smooth(clean);
      return;
    }
    this.buffer += chunk;
    let nl;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (line.trim()) this.#onLine(line);
    }
  }

  #onLine(line) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      // Not JSON: show it as text so nothing is lost.
      this.#smooth(`${line.replace(ANSI, '')}\n`);
      return;
    }
    if (this.format === 'claude') this.#claude(ev);
    else if (this.format === 'codex') this.#codex(ev);
    else if (this.format === 'opencode') this.#opencode(ev);
  }

  #tool(id, patch) {
    const t = { ...(this.tools.get(id) || { id, name: 'tool', input: '', status: 'running' }), ...patch };
    this.tools.set(id, t);
    this.#emit('tool', t);
  }

  // Claude Code: claude -p --output-format stream-json --include-partial-messages
  #claude(ev) {
    switch (ev.type) {
      case 'system':
        if (ev.subtype === 'init') this.#emit('init', { sessionId: ev.session_id, model: ev.model, slashCommands: ev.slash_commands || [], tools: ev.tools || [] });
        break;
      case 'stream_event': {
        const e = ev.event || {};
        if (e.type === 'message_start') this.sawPartialText = false;
        if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use') {
          this.#tool(e.content_block.id, { name: e.content_block.name, input: '', status: 'running', index: e.index });
        }
        if (e.type === 'content_block_delta' && e.delta) {
          if (e.delta.type === 'text_delta') {
            this.sawPartialText = true;
            this.#emit('text', { delta: e.delta.text });
          } else if (e.delta.type === 'thinking_delta') {
            this.#emit('thinking', { delta: e.delta.thinking });
          } else if (e.delta.type === 'input_json_delta') {
            const t = [...this.tools.values()].find((x) => x.index === e.index && x.status === 'running');
            if (t) this.#tool(t.id, { input: (t.input || '') + e.delta.partial_json });
          }
        }
        break;
      }
      case 'assistant': {
        const content = (ev.message && ev.message.content) || [];
        for (const block of content) {
          if (block.type === 'text' && !this.sawPartialText) this.#smooth(block.text);
          if (block.type === 'tool_use') this.#tool(block.id, { name: block.name, input: JSON.stringify(block.input, null, 2), status: 'running' });
        }
        this.sawPartialText = false;
        break;
      }
      case 'user': {
        const content = (ev.message && ev.message.content) || [];
        for (const block of Array.isArray(content) ? content : []) {
          if (block.type === 'tool_result') {
            const out = Array.isArray(block.content) ? block.content.map((c) => c.text || '').join('\n') : String(block.content || '');
            this.#tool(block.tool_use_id, { status: block.is_error ? 'error' : 'done', output: out.slice(0, 20000) });
          }
        }
        break;
      }
      case 'result':
        this.#emit('usage', {
          inputTokens: (ev.usage && (ev.usage.input_tokens || 0) + (ev.usage.cache_read_input_tokens || 0) + (ev.usage.cache_creation_input_tokens || 0)) || 0,
          outputTokens: (ev.usage && ev.usage.output_tokens) || 0,
          costUsd: ev.total_cost_usd || 0,
          durationMs: ev.duration_ms || 0,
        });
        if (ev.session_id) this.#emit('init', { sessionId: ev.session_id });
        if (ev.is_error) this.#emit('error', { message: ev.result || ev.subtype || 'Claude Code reported an error.' });
        break;
      default:
        break;
    }
  }

  // Codex: codex exec --json
  #codex(ev) {
    const item = ev.item || {};
    switch (ev.type) {
      case 'thread.started':
        this.#emit('init', { sessionId: ev.thread_id });
        break;
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const done = ev.type === 'item.completed';
        if (item.type === 'agent_message' && done) this.#smooth(`${item.text || ''}\n\n`);
        else if (item.type === 'reasoning') this.#emit('thinking', { delta: `${item.text || ''}\n` });
        else if (item.type === 'command_execution') {
          this.#tool(item.id, {
            name: 'shell',
            input: item.command || '',
            status: done ? (item.exit_code && item.exit_code !== 0 ? 'error' : 'done') : 'running',
            output: item.aggregated_output ? String(item.aggregated_output).slice(-20000) : undefined,
          });
        } else if (item.type === 'file_change') {
          this.#tool(item.id, { name: 'edit files', input: (item.changes || []).map((c) => `${c.kind} ${c.path}`).join('\n'), status: done ? 'done' : 'running' });
        } else if (item.type === 'mcp_tool_call') {
          this.#tool(item.id, { name: `${item.server || 'mcp'}.${item.tool || 'tool'}`, input: JSON.stringify(item.arguments || {}, null, 2), status: done ? (item.error ? 'error' : 'done') : 'running', output: item.result ? JSON.stringify(item.result).slice(0, 20000) : item.error ? JSON.stringify(item.error) : undefined });
        } else if (item.type === 'web_search') {
          this.#tool(item.id, { name: 'web search', input: item.query || '', status: done ? 'done' : 'running' });
        } else if (item.type === 'todo_list') {
          this.#tool(item.id, { name: 'plan', input: (item.items || []).map((t) => `${t.completed ? '☑' : '☐'} ${t.text}`).join('\n'), status: done ? 'done' : 'running' });
        } else if (item.type === 'error') {
          this.#emit('error', { message: item.message || 'Codex error' });
        }
        break;
      }
      case 'turn.completed':
        this.#emit('usage', { inputTokens: (ev.usage && ev.usage.input_tokens) || 0, outputTokens: (ev.usage && ev.usage.output_tokens) || 0, costUsd: 0 });
        break;
      case 'turn.failed':
        this.#emit('error', { message: (ev.error && ev.error.message) || 'Codex turn failed.' });
        break;
      case 'error':
        this.#emit('error', { message: ev.message || 'Codex error' });
        break;
      default:
        // Older Codex builds: {msg:{type:'agent_message', message}}
        if (ev.msg && ev.msg.type === 'agent_message') this.#smooth(`${ev.msg.message}\n\n`);
        if (ev.msg && ev.msg.type === 'agent_message_delta') this.#emit('text', { delta: ev.msg.delta });
        break;
    }
  }

  // OpenCode: opencode run --format json
  #opencode(ev) {
    const part = ev.part || {};
    if (ev.sessionID) this.#emit('init', { sessionId: ev.sessionID });
    switch (ev.type) {
      case 'text':
        if (part.text) this.#smooth(part.text.endsWith('\n') ? part.text : `${part.text}\n`);
        break;
      case 'reasoning':
        if (part.text) this.#emit('thinking', { delta: part.text });
        break;
      case 'tool_use':
      case 'tool': {
        const st = part.state || {};
        this.#tool(part.callID || part.id || crypto.randomUUID(), {
          name: part.tool || 'tool',
          input: JSON.stringify(st.input || {}, null, 2),
          status: st.status === 'error' ? 'error' : st.status === 'completed' ? 'done' : 'running',
          output: st.output ? String(st.output).slice(0, 20000) : st.error ? String(st.error) : undefined,
        });
        break;
      }
      case 'step_finish':
        if (part.tokens) this.#emit('usage', { inputTokens: part.tokens.input || 0, outputTokens: part.tokens.output || 0, costUsd: part.cost || 0 });
        break;
      case 'error':
        this.#emit('error', { message: (ev.error && (ev.error.data && ev.error.data.message || ev.error.message || ev.error.name)) || 'OpenCode error' });
        break;
      default:
        break;
    }
  }
}

/**
 * Antigravity CLI keeps each conversation in ~/.gemini/antigravity-cli/brain/<id>/.
 * The one written during this turn is the conversation to continue next time.
 */
function latestAntigravityConversation(since) {
  const dir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  let best = null;
  try {
    for (const name of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, name));
      if (!st.isDirectory() || st.mtimeMs < since - 2000) continue;
      if (!best || st.mtimeMs > best.mtime) best = { id: name, mtime: st.mtimeMs };
    }
  } catch {
    return null;
  }
  return best ? best.id : null;
}

module.exports = { AgentRun, latestAntigravityConversation };
