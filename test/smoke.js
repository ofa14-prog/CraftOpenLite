'use strict';
/**
 * `npm test`: smoke tests for CraftOpenLite.
 *
 *   1. Unit checks of the agent layer (command lines, model parsing, slash
 *      commands, chat history, @file mentions).
 *   2. A fake agent CLI streams Claude Code style JSON through AgentRun, so the
 *      chat events (init, text, tool, usage, done) are checked end to end.
 *   3. CraftOpenLite (Chromium + helper) is started (under xvfb-run on Linux when there is no
 *      display) and the control API is driven like an agent: create a Space,
 *      open a page, take a snapshot, fill and click, complete the Space.
 *
 * Set SKIP_E2E=1 to run only parts 1 and 2.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const backends = require('../helper/agents/backends');
const { AgentRun } = require('../helper/agents/runner');
const { ChatStore } = require('../helper/agents/chats');
const mentions = require('../helper/agents/mentions');

const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ok   ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  FAIL ${name}\n       ${String(error && error.stack || error).split('\n').slice(0, 4).join('\n       ')}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'craftopenlite-test-'));

// ------------------------------------------------------------------ 1. units

async function units() {
  console.log('agent layer');
  await test('claude command line streams JSON and resumes sessions', () => {
    const c = backends.buildCommand({ backend: 'claude', bin: '/x/claude', prompt: 'hi', model: 'sonnet', sessionId: 's1', mode: 'edit', cwd: tmp });
    assert.equal(c.format, 'claude');
    assert.deepEqual(c.args.slice(0, 5), ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']);
    assert.ok(c.args.includes('--resume') && c.args.includes('s1'));
    assert.ok(c.args.includes('acceptEdits'));
    assert.equal(c.stdin, 'hi');
  });
  await test('codex command line uses exec --json and resume', () => {
    const c = backends.buildCommand({ backend: 'codex', bin: 'codex', prompt: 'hi', model: 'gpt-x', sessionId: 't1', mode: 'safe', cwd: tmp });
    assert.equal(c.args[0], 'exec');
    assert.ok(c.args.includes('--json'));
    assert.deepEqual(c.args.slice(-3), ['resume', 't1', '-']);
    assert.ok(c.args.includes('read-only'));
  });
  await test('opencode command line passes --command for slash commands', () => {
    const c = backends.buildCommand({ backend: 'opencode', bin: 'opencode', prompt: 'src', command: 'review', mode: 'safe', cwd: tmp });
    assert.deepEqual(c.args, ['run', '--format', 'json', '--command', 'review', 'src']);
  });
  await test('antigravity command line uses agy print mode', () => {
    const fresh = backends.buildCommand({ backend: 'antigravity', bin: 'agy', prompt: 'hi', model: 'gemini-x', mode: 'full', cwd: tmp });
    assert.deepEqual(fresh.args, ['--new-project', '--dangerously-skip-permissions', '--model', 'gemini-x', '--print-timeout', '30m', '-p', 'hi']);
    const cont = backends.buildCommand({ backend: 'antigravity', bin: 'agy', prompt: 'more', sessionId: 'conv1', mode: 'safe', cwd: tmp });
    assert.deepEqual(cont.args.slice(0, 2), ['--conversation', 'conv1']);
  });
  await test('agy model lines merge reasoning efforts', () => {
    const models = backends.parseAntigravityModels('Gemini Pro\tgemini-pro (low)\nGemini Pro\tgemini-pro (high)\n* gemini-flash\n');
    assert.deepEqual(models.map((m) => m.id), ['gemini-pro', 'gemini-flash']);
    assert.deepEqual(models[0].efforts, ['low', 'high']);
  });
  await test('generic model text parsing reads JSON and plain lists', () => {
    assert.deepEqual(backends.parseModelText('{"models":[{"slug":"gpt-a"},{"id":"gpt-b"}]}').map((m) => m.id), ['gpt-a', 'gpt-b']);
    assert.deepEqual(backends.parseModelText('- gpt-6-sol\n- o4-mini\nUsage: x').map((m) => m.id), ['gpt-6-sol', 'o4-mini']);
  });
  await test('slash commands include panel, built-in and custom commands', () => {
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(proj, '.claude', 'commands', 'git'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'commands', 'git', 'ship.md'), '---\ndescription: Commit and push\n---\nShip it $ARGUMENTS');
    fs.mkdirSync(path.join(proj, '.opencode', 'command'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.opencode', 'command', 'lint.md'), '# Run the linter\n');
    const claude = backends.slashCommands('claude', proj);
    assert.ok(claude.some((c) => c.name === 'model' && c.local));
    assert.ok(claude.some((c) => c.name === 'compact' && !c.local));
    const ship = claude.find((c) => c.name === 'git:ship');
    assert.ok(ship, 'project command git:ship listed');
    assert.equal(ship.description, 'Commit and push');
    const oc = backends.slashCommands('opencode', proj);
    assert.equal(oc.find((c) => c.name === 'lint').description, 'Run the linter');
  });
  await test('chat history saves, searches, renames and deletes', () => {
    const store = new ChatStore(path.join(tmp, 'userdata'));
    const chat = store.create({ backend: 'claude', model: 'sonnet', cwd: tmp });
    chat.messages = [{ id: 'm1', role: 'user', content: 'compare laptop prices', created: Date.now() }];
    store.save(chat);
    assert.equal(store.get(chat.id).messages.length, 1);
    assert.ok(store.list('laptop').some((c) => c.id === chat.id), 'search finds message text');
    store.rename(chat.id, 'Laptops');
    assert.equal(store.get(chat.id).title, 'Laptops');
    store.delete(chat.id);
    assert.ok(!store.list('').some((c) => c.id === chat.id));
  });
  await test('@file mentions find and read files in the working folder', () => {
    const dir = path.join(tmp, 'files');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'console.log(1)\n');
    const found = mentions.searchFiles(dir, 'index');
    assert.ok(found.some((f) => f.replace(/\\/g, '/') === 'src/index.js'));
    assert.ok(mentions.readFileForPrompt(dir, 'src/index.js').includes('console.log(1)'));
  });
}

// ------------------------------------------------------------------ 2. streaming

async function streaming() {
  console.log('streaming');
  const fake = path.join(tmp, 'fake-claude.js');
  fs.writeFileSync(fake, `#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  out({ type: 'system', subtype: 'init', session_id: 'sess-42', model: 'fake', slash_commands: ['compact', 'my-cmd'] });
  out({ type: 'stream_event', event: { type: 'message_start' } });
  for (const w of ['Hello ', 'from ', 'the fake CLI. ']) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'Bash' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' } } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a.txt' }] } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'You said: ' + input.trim() } } });
  out({ type: 'result', subtype: 'success', session_id: 'sess-42', total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } });
});
`);
  fs.chmodSync(fake, 0o755);
  await test('Claude Code stream-json becomes chat events', async () => {
    const run = new AgentRun({ backend: 'claude', bin: process.execPath, prompt: 'ping', cwd: tmp, mode: 'safe', env: {} });
    // Run the fake CLI with node instead of the real claude program.
    const real = backends.buildCommand;
    const events = [];
    const done = new Promise((resolve) => run.on('event', (e) => { events.push(e); if (e.type === 'done') resolve(); }));
    require('../helper/agents/backends').buildCommand = (o) => ({ ...real(o), file: process.execPath, args: [fake] });
    try {
      run.start();
      await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
    } finally {
      require('../helper/agents/backends').buildCommand = real;
    }
    const text = events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
    assert.ok(text.includes('Hello from the fake CLI.'), text);
    assert.ok(text.includes('You said: ping'), text);
    const init = events.find((e) => e.type === 'init');
    assert.equal(init.sessionId, 'sess-42');
    assert.deepEqual(init.slashCommands, ['compact', 'my-cmd']);
    const tool = events.filter((e) => e.type === 'tool' && e.id === 'tu1').pop();
    assert.equal(tool.status, 'done');
    assert.equal(tool.output, 'a.txt');
    assert.equal(events.find((e) => e.type === 'usage').outputTokens, 5);
    assert.equal(events[events.length - 1].type, 'done');
  });
}

// ------------------------------------------------------------------ 3. app + control API

function request(ep, method, route, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(`${ep.url}${route}`, { method, headers: { 'content-type': 'application/json', 'x-craft-token': ep.token, ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(text);
          if (json.ok === false) reject(new Error(`${route}: ${json.error && json.error.message}`));
          else resolve(json.result);
        } catch (e) {
          reject(new Error(`${route}: bad JSON ${text.slice(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function e2e() {
  console.log('app and control API');
  const home = path.join(tmp, 'state');
  const env = { ...process.env, CRAFT_BROWSER_HOME: home, CRAFT_USER_DATA: path.join(tmp, 'profile') };
  if (!fs.existsSync(path.join(ROOT, '.chromium', 'chrome')) && !process.env.CRAFT_CHROMIUM) {
    console.log('  skip app test: run `npm run chromium` first');
    return;
  }
  delete env.NODE_OPTIONS;
  const startArgs = [path.join(ROOT, 'bin', 'craftopenlite.js'), '--window-size=1280,800'];
  const needsXvfb = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  if (needsXvfb && spawnSync('which', ['xvfb-run']).status !== 0) {
    console.log('  skip app test: no display and xvfb-run is not installed');
    return;
  }
  const child = needsXvfb
    ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', process.execPath, ...startArgs], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    : spawn(process.execPath, startArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let log = '';
  child.stdout.on('data', (c) => (log += c));
  child.stderr.on('data', (c) => (log += c));
  const kill = () => {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch { /* gone */ }
    }
  };
  try {
    let ep;
    await test('app starts and writes its endpoint file', async () => {
      ep = await waitFor(() => {
        const f = path.join(home, 'endpoint.json');
        if (!fs.existsSync(f)) return null;
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        return j.apiUrl && j.token ? { url: j.apiUrl, token: j.token } : null;
      }, 45000, 'endpoint.json');
    });
    if (!ep) return;
    await test('control API answers /v1/status with a CDP port', async () => {
      const st = await waitFor(async () => {
        const s = await request(ep, 'GET', '/v1/status');
        return s.cdpPort ? s : null;
      }, 15000, 'CDP port');
      assert.equal(st.app, 'CraftOpenLite');
      assert.ok(st.cdpPort > 0);
    });
    await test('an agent Space opens a page, snapshots, fills and clicks', async () => {
      const page = 'data:text/html,' + encodeURIComponent('<title>Form</title><h1>Sign up</h1><input id=n aria-label=Name><button onclick="document.title=\'clicked \'+n.value">Send</button>');
      const space = await request(ep, 'POST', '/v1/spaces', { name: 'smoke test', agent: 'smoke' });
      assert.ok(space.id !== undefined && space.id !== 0, 'agent Space is not the person\'s Space 0');
      const sid = encodeURIComponent(space.id);
      const p = await request(ep, 'POST', `/v1/spaces/${sid}/pages`, { url: page });
      const label = encodeURIComponent(p.label);
      const snap = await request(ep, 'POST', `/v1/spaces/${sid}/pages/${label}/snapshot`, {});
      const snapText = typeof snap === 'string' ? snap : JSON.stringify(snap);
      assert.ok(/Sign up/.test(snapText), `snapshot shows the heading: ${snapText.slice(0, 300)}`);
      await request(ep, 'POST', `/v1/spaces/${sid}/pages/${label}/fill`, { selector: '#n', value: 'Ada' });
      await request(ep, 'POST', `/v1/spaces/${sid}/pages/${label}/click`, { selector: 'button' });
      const title = await waitFor(async () => {
        const t = await request(ep, 'POST', `/v1/spaces/${sid}/pages/${label}/title`, {});
        return /clicked Ada/.test(JSON.stringify(t)) ? t : null;
      }, 5000, 'the click to change the title');
      assert.ok(title);
      const spaces = await request(ep, 'GET', '/v1/spaces');
      assert.ok(spaces.some((s) => String(s.id) === String(space.id)));
      await request(ep, 'POST', `/v1/spaces/${sid}/complete`, {});
    });
    await test('craft-browser CLI reaches the running app', async () => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'craft-browser.js'), 'status'], { env, encoding: 'utf8', timeout: 15000 });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      assert.ok(/CraftOpenLite/.test(r.stdout), r.stdout);
    });
  } finally {
    kill();
  }
}

(async () => {
  await units();
  await streaming();
  if (!process.env.SKIP_E2E) await e2e();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* busy */
  }
  process.exit(failed.length ? 1 : 0);
})();
