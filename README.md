# CraftOpenLite

CraftOpenLite is a Chromium browser that you share with your AI coding agents. Each agent task runs in its own **Space**, an isolated workspace in the same window, so you keep browsing in your own tabs while agents work beside you. A built-in agent panel runs **Claude Code, Codex, Antigravity and OpenCode** in the background.

It runs on **Linux**, Windows and macOS (Electron 45, plain JavaScript, Node 22).

[Türkçe açıklama aşağıda.](#türkçe)

![CraftOpenLite with agent Spaces and the agent panel](docs/screenshots/overview.png)

| / commands | @ mentions | A real Claude Code answer |
|---|---|---|
| ![](docs/screenshots/slash-commands.png) | ![](docs/screenshots/mentions.png) | ![](docs/screenshots/claude-code-answer.png) |

## How it was made

CraftOpenLite is our own version of [ego lite](https://github.com/citrolabs/ego-lite). We built it with [Craft Anything](https://github.com/storytold/craft-anything) in **Deep** mode with every tool enabled (`deep_mode`, `runtime_study`, `--allow-run`):

1. `craft-anything-cli rebuild` studied the ego-lite repository (the `ego-browser` SDK and skill).
2. The official macOS package was unpacked and studied with Craft Anything's Deep tools (`core_target_triage`, `js_app_map`). The findings went to the builder: the Spaces lifecycle, how each agent CLI is launched and streamed, and the chat database layout.
3. Claude Code wrote the project. No ego lite files, assets or names were copied.

The request, the follow-up note and the project record are in [`docs/craft-anything/`](docs/craft-anything/).

## Features

**Browser**
- Tabs, address bar with suggestions, back, forward, reload, find in page, zoom, print.
- Bookmarks bar, history, downloads and settings pages (`craft://…`), new tab page with top sites.
- Light and dark themes.
- Import from Chrome, Chromium or Brave on first launch (bookmarks and history).
- Your tabs are restored on the next start.

**Spaces for agents**
- Space 0 is yours. Every agent task gets its own Space with its own session partition and tabs.
- The Spaces rail shows which Space has an agent working and which one needs you. You can take over, hand back, stop or close a Space.
- A local control API (127.0.0.1, token protected) and a Chromium remote debugging port. Both are written to `~/.craftopenlite/endpoint.json`.
- The `craft-browser` CLI and the `skills/craft-browser/SKILL.md` skill let Claude Code, Codex, OpenCode and Antigravity drive the browser with short JavaScript scripts: `taskSpace()`, `page.goto()`, `page.snapshot()`, `page.click()`, `page.fill()`, `page.evaluate()`, screenshots, waits, hand-off and take-over.
- Settings, "Let my coding agents use this browser", installs the skill into each agent's skills folder and adds `craft-browser` to `~/.local/bin`.

**Agent panel** (Ctrl+Shift+A, or the Agent button)
- Backends: Claude Code (`claude`), Codex (`codex`), Antigravity (`agy`), OpenCode (`opencode`). The panel finds them on PATH, including the login shell's PATH, and shows each version and status.
- Live model lists come from each CLI: `opencode models`, `agy models`, Codex's model cache and config, and Claude aliases plus the Anthropic models API when `ANTHROPIC_API_KEY` is set. The model field also accepts any model id.
- Turns run in the background in each CLI's headless streaming mode:
  - `claude -p --output-format stream-json --include-partial-messages`
  - `codex exec --json`
  - `opencode run --format json`
  - `agy -p`
  Sessions are resumed on the next message.
- **/ commands**:
  - Panel commands: `/model`, `/clear`, `/new`, `/cost`, `/history`, `/export`, `/help`.
  - Each CLI's built-in commands.
  - Your own and the project's custom commands, read from disk: `.claude/commands`, `.claude/skills`, `~/.codex/prompts`, `.opencode/command`.
  - The command list Claude Code reports at start-up.
- **@ mentions**: `@file` from the working folder, `@tab` for the current page's text, `@space` for your Spaces. Both menus autocomplete.
- **Chat history**: every chat is saved locally. Several chats can be open as tabs. The history view has search, rename and delete.
- **Chat UX**: modelled on Gemini and ChatGPT.
  - Streaming text fades in behind a caret, with a shimmer while the agent is thinking.
  - Messages enter with an animation and the view scrolls smoothly.
  - Markdown with tables and code blocks, each code block with a copy button.
  - Tool calls appear as cards you can expand.
  - Stop, regenerate, and token and cost counts.
- Permission modes: Safe (read only, browsing allowed), Can edit files, Full access.

## Install and run

```bash
npm install
npm start            # adds --no-sandbox automatically when run as root on Linux
npm test             # unit, streaming and end-to-end smoke tests (uses xvfb-run without a display)
```

Install at least one agent CLI:

```bash
npm install -g @anthropic-ai/claude-code   # Claude Code
npm install -g @openai/codex               # Codex
npm install -g opencode-ai                 # OpenCode
# Antigravity: install the agy CLI from antigravity.google
```

## Linux packages

```bash
npm run dist:linux   # AppImage, deb, rpm and tar.gz in dist/
```

The rpm target needs `rpmbuild` (`sudo apt-get install rpm` on Debian or Ubuntu). The packages install a `.desktop` entry, register CraftOpenLite as a web browser for http and https, and ship icons from 16 to 1024 px. `npm run dist:win` and `npm run dist:mac` build for the other platforms.

## Project layout

```
src/main/            main process: browser, Spaces, control API, Chrome import, menus
src/main/agents/     agent backends, runner (stream parsing), chats, @ mentions
src/main/automation/ page snapshot, actions and waits used by the control API
src/renderer/        browser UI and the agent panel
src/pages/           craft:// pages (new tab, history, bookmarks, downloads, spaces, settings)
bin/craft-browser.js the agent CLI
skills/craft-browser the skill agents read
test/smoke.js        npm test
```

## Licence

MIT.

---

## Türkçe

CraftOpenLite, AI kodlama ajanlarınla paylaştığın Chromium tabanlı bir tarayıcı. Her ajan görevi kendi Space'inde çalışır. Space, aynı pencere içinde yalıtılmış bir çalışma alanıdır. Sen kendi sekmelerinde gezinirken ajanlar yanında çalışır. Yerleşik ajan paneli Claude Code, Codex, Antigravity ve OpenCode CLI'lerini arka planda çalıştırır. Linux, Windows ve macOS üzerinde çalışır.

**Nasıl yapıldı:** Craft Anything, Deep modda ve tüm araçlar açıkken çalıştırıldı. ego lite reposu ve resmi macOS paketi incelendi, projeyi Claude Code yazdı. ego lite'tan dosya, görsel veya isim kopyalanmadı.

**Ajan paneli** (Ctrl+Shift+A):
- Kurulu CLI'leri ve sürümlerini otomatik bulur.
- Model listesini her CLI'den canlı çeker. Model alanına istediğin model kimliğini de yazabilirsin.
- `/` menüsünde şunlar var:
  - Panel komutları
  - CLI'nin kendi komutları
  - Diskteki kendi komutların ve projenin komutları
- `@` ile şunları eklersin:
  - Çalışma klasöründen dosya
  - Açık sekmenin metni
  - Space bilgisi
- Sohbetler yerel olarak kaydedilir. Birden fazla sohbet sekme olarak açık kalabilir. Geçmiş görünümünde arama, yeniden adlandırma ve silme var.
- Animasyonlar Gemini ve ChatGPT örnek alınarak yapıldı:
  - Akan metin ve imleç
  - Düşünme sırasında parıltı efekti
  - Mesaj giriş animasyonu
  - Açılır araç kartları
  - Kopyalama düğmeli kod blokları

**Çalıştırma:**

```bash
npm install
npm start
npm test
npm run dist:linux   # AppImage, deb, rpm, tar.gz
```
