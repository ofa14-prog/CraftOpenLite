// Scripted tour of CraftOpenLite: full-screen screenshots of every area plus a screen recording.
const { _electron: electron } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const OUT = process.argv[2];
const APP = '/home/user/CraftOpenLite';
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const W = 1600, H = 1000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
function shot(name) {
  n += 1;
  const file = path.join(SHOTS, `${String(n).padStart(2, '0')}-${name}.png`);
  execFileSync('import', ['-window', 'root', file], { env: process.env });
  console.log('shot', path.basename(file));
}

async function api(ep, method, route, body) {
  const data = body ? JSON.stringify(body) : null;
  return new Promise((resolve, reject) => {
    const req = http.request(ep.apiUrl + route, { method, headers: { 'content-type': 'application/json', 'x-craft-token': ep.token } }, (res) => {
      let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => { const j = JSON.parse(t); j.ok === false ? reject(new Error(j.error.message)) : resolve(j.result); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

(async () => {
  const env = { ...process.env, CRAFT_BROWSER_HOME: path.join(OUT, 'state'), CRAFT_USER_DATA: path.join(OUT, 'profile'), NODE_OPTIONS: '' };
  const app = await electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: [APP, '--no-sandbox'], env });
  await app.firstWindow();
  let win = null;
  for (let i = 0; i < 60 && !win; i += 1) {
    win = app.windows().find((p) => /renderer\/index\.html/.test(p.url())) || null;
    if (!win) await wait(250);
  }
  if (!win) throw new Error('browser UI window not found: ' + app.windows().map((p) => p.url()).join(', '));
  await app.evaluate(({ BrowserWindow }, s) => { const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 0, y: 0, width: s.W, height: s.H }); w.focus(); }, { W, H });
  await wait(2500);

  // 1. First launch
  shot('ilk-acilis-chrome-aktarimi');
  await win.evaluate(() => [...document.querySelectorAll('#modal button')].find((b) => b.textContent.trim() === 'Not now').click());
  await wait(1200);
  shot('yeni-sekme');

  // 2. Address bar suggestions and browsing a real page
  await win.click('#address');
  await win.locator('#address').pressSequentially('wikipedia web browser', { delay: 70 });
  await wait(900);
  shot('adres-cubugu-onerileri');
  await win.locator('#address').fill('https://en.wikipedia.org/wiki/Web_browser');
  await win.locator('#address').press('Enter');
  await wait(5000);
  shot('gercek-sayfada-gezinme');
  await win.click('#btn-star');
  await wait(700);
  // a few more tabs and bookmarks
  for (const u of ['https://github.com/ofa14-prog/CraftOpenLite', 'https://news.ycombinator.com/']) {
    await win.click('#new-tab'); await wait(600);
    await win.locator('#address').fill(u); await win.locator('#address').press('Enter'); await wait(3500);
    await win.click('#btn-star'); await wait(500);
  }
  shot('sekmeler-ve-yer-imleri');

  // 3. Find in page
  await win.click('#btn-menu');
  await wait(500);
  await win.locator('#popover .menu-item', { hasText: 'Find in page' }).click();
  await wait(500);
  await win.locator('#find-input').pressSequentially('Show', { delay: 80 });
  await wait(900);
  shot('sayfada-bul');
  await win.keyboard.press('Escape');

  // 4. Agent Spaces driven through the control API (the way craft-browser does it)
  const ep = JSON.parse(fs.readFileSync(path.join(OUT, 'state', 'endpoint.json'), 'utf8'));
  const s1 = await api(ep, 'POST', '/v1/spaces', { name: 'Compare laptop prices', agent: 'Claude Code' });
  await api(ep, 'POST', `/v1/spaces/${s1.id}/pages`, { url: 'https://en.wikipedia.org/wiki/Laptop' });
  await api(ep, 'POST', `/v1/spaces/${s1.id}/state`, { message: 'Reading the laptop article…' });
  const s2 = await api(ep, 'POST', '/v1/spaces', { name: 'Check the docs', agent: 'Codex' });
  await api(ep, 'POST', `/v1/spaces/${s2.id}/pages`, { url: 'https://developer.mozilla.org/en-US/docs/Web/HTML' });
  await api(ep, 'POST', `/v1/spaces/${s2.id}/hand-off`, { message: 'Please accept the cookie banner, then hand it back.' });
  await wait(1500);
  shot('ajan-spaceleri-seridi');
  await win.locator('#rail-spaces > *').nth(1).click();
  await wait(1800);
  shot('ajan-space-ici');
  await win.locator('#rail-spaces > *').nth(2).click();
  await wait(1800);
  shot('ajan-seni-bekliyor');
  await win.locator('#rail-spaces > *').nth(0).click();
  await wait(1000);

  // 5. Agent panel
  await win.click('#btn-panel');
  await wait(1200);
  shot('ajan-paneli');
  await win.locator('#panel .pill').first().click();
  await wait(1200);
  shot('ajan-secimi-cli-listesi');
  await win.keyboard.press('Escape');
  await win.mouse.click(700, 500);
  await wait(300);
  await win.locator('#panel .model-field button').click();
  await wait(2500);
  shot('model-listesi');
  await win.keyboard.press('Escape');
  await win.mouse.click(700, 500);
  await wait(300);
  await win.locator('#panel select.pill').click().catch(() => {});
  await wait(600);
  shot('izin-modlari');
  await win.keyboard.press('Escape');

  const ta = win.locator('#panel textarea');
  await ta.click();
  await ta.pressSequentially('/', { delay: 80 });
  await wait(1000);
  shot('slash-komutlari');
  await ta.pressSequentially('com', { delay: 120 });
  await wait(700);
  shot('slash-filtre');
  await ta.fill('');
  await ta.pressSequentially('@', { delay: 80 });
  await wait(1000);
  shot('mention-menusu');
  await win.keyboard.press('Enter'); // pick @tab
  await wait(500);
  await ta.pressSequentially('Bu sayfayı Türkçe olarak üç maddede özetle, sonra küçük bir tablo ekle.', { delay: 25 });
  await wait(500);
  shot('mention-chip-ve-mesaj');
  await ta.press('Enter');
  await wait(3500);
  shot('dusunuyor-animasyonu');
  await wait(4000);
  shot('akan-cevap');
  await win.waitForFunction(() => !document.querySelector('#panel button.stop'), null, { timeout: 150000 }).catch(() => console.log('still running'));
  await wait(1500);
  shot('tamamlanan-cevap');

  // second turn: the agent browses in its own Space
  await ta.click();
  await ta.pressSequentially('Kendi Space’inde https://example.com aç, ana başlığı oku ve bana söyle.', { delay: 25 });
  await ta.press('Enter');
  await wait(9000);
  shot('ajan-kendi-spaceinde-calisiyor');
  await win.waitForFunction(() => !document.querySelector('#panel button.stop'), null, { timeout: 180000 }).catch(() => console.log('still running'));
  await wait(1500);
  shot('ajan-arac-kartlari-ve-cevap');
  const toolCard = win.locator('#panel details.tool summary').first();
  if (await toolCard.count()) { await toolCard.click(); await wait(800); shot('arac-karti-acik'); }

  // 6. Multiple chats and history
  await win.locator('#panel button[title="New chat"]').click();
  await wait(800);
  await win.locator('#panel .pill').first().click();
  await wait(800);
  await win.locator('.dd-item', { hasText: 'Codex' }).first().click().catch(() => {});
  await wait(1200);
  shot('ikinci-sohbet-sekmesi-codex');
  await win.locator('#panel button[title="Chat history"]').click();
  await wait(1000);
  shot('sohbet-gecmisi');
  await win.locator('#panel input').first().pressSequentially('tablo', { delay: 90 }).catch(() => {});
  await wait(900);
  shot('gecmiste-arama');
  await win.locator('#panel button[title="Chat history"]').click();
  await wait(600);

  // 7. Internal pages
  for (const [url, name] of [['craft://history', 'gecmis-sayfasi'], ['craft://bookmarks', 'yer-imleri-sayfasi'], ['craft://downloads', 'indirilenler-sayfasi'], ['craft://spaces', 'spaces-sayfasi'], ['craft://settings', 'ayarlar-sayfasi']]) {
    await win.locator('#address').fill(url);
    await win.locator('#address').press('Enter');
    await wait(1800);
    shot(name);
  }
  await win.click('#btn-menu');
  await wait(700);
  shot('tarayici-menusu');
  await win.keyboard.press('Escape');
  await win.mouse.click(700, 500);

  // 8. Dark theme
  await win.click('#rail-theme');
  await wait(1500);
  await win.locator('#address').fill('https://en.wikipedia.org/wiki/Web_browser');
  await win.locator('#address').press('Enter');
  await wait(3500);
  shot('koyu-tema');
  await win.locator('#rail-spaces > *').nth(1).click();
  await wait(1500);
  shot('koyu-tema-ajan-space');
  await wait(1000);
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
