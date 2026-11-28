# CraftOpenLite

CraftOpenLite is a Chromium browser you share with your AI agents, built the way ego lite is built: on Chromium itself. Each agent task runs in its own Space, so you keep browsing while agents work. A chat sidebar runs Claude Code, Codex, Antigravity and OpenCode on your computer.

It runs on Linux (x64).

[Türkçe açıklama aşağıda.](#türkçe)

## What it is

| Part | What it is |
|---|---|
| Browser | A stock Chromium build with only its name and logo changed (`browser/rebrand.py`). The tab strip, toolbar, new tab page, settings, history, downloads, bookmarks and every `chrome://` page are Chromium's own. |
| Space button | `extensions/space`. It shows how many agents are working and opens the Space Manager (Alt+S): `N space(s)`, a live card for each Space, and `+` for a new Space. |
| Chat button | `extensions/chat`. It opens the chat sidebar in Chromium's side panel (Alt+Shift+E, Option+E on macOS). |
| Helper | `helper/`, Node 22. It drives Chromium over CDP, keeps the Spaces, draws the agent control pill in agent pages (task name, `Agent is in control`, Take over, Stop), serves the control API for `craft-browser` and runs the agent CLIs. |

## How it was made

CraftOpenLite is our own version of [ego lite](https://github.com/citrolabs/ego-lite). We studied it with [Craft Anything](https://github.com/storytold/craft-anything) in Deep mode with every tool enabled:

- the ego-lite repository;
- the official macOS package: its Chromium framework, the `local-ego-daemon` agent backends, and the WebUI in `resources.pak`, unpacked and rendered;
- ego lite's documentation screenshots and its official videos.

The Space Manager, the control pill and the chat sidebar follow what that study showed. The chat uses ego lite's design tokens (colours, radii, shadows, the Mona Sans type) and the same layout.

No ego lite code, images, icons or names are in this repository. The icons are Fluent UI System Icons (MIT), the provider logos are from LobeHub icons (MIT), and the font is Mona Sans (OFL).

## Agents

The chat sidebar finds `claude`, `codex`, `agy` (Antigravity) and `opencode` on your PATH and shows their versions. Each runs headless with streaming output:

- `claude -p --output-format stream-json`
- `codex exec --json`
- `opencode run --format json`
- `agy -p`

Model lists come from each CLI, and any model id can be typed in. Models are shown by display name with their provider's logo.

- **/ commands.** The sidebar's own commands, plus each CLI's built-in commands and the custom commands and skills in `.claude/`, `~/.codex/prompts` and `.opencode/command`.
- **@ mentions.** Files from the working folder, `@tab` for the page you are on, and `@space` for your Spaces.
- **History.** Chats are saved, grouped by day, and can be searched, renamed and deleted.
- **Approval modes.** Ask for approval, Edit files, or Full access.

**Research happens in the browser.** Every agent turn runs under `helper/agents/system-prompt.md`. Anything that needs the web goes through `craft-browser` in the agent's own Space, with sources cited. Claude Code's WebSearch and WebFetch are switched off, Codex web search is off, and OpenCode's webfetch and websearch are denied.

## Run from source

```bash
npm install
npm run chromium   # downloads Chromium r1757097 and rebrands it into .chromium/
npm start          # CraftOpenLite with the Space and Chat buttons
npm test           # unit, streaming and end-to-end tests
```

## Linux packages

```bash
npm run dist:linux
```

This writes three packages to `dist/`:

- `craftopenlite-<version>-linux-x64.tar.gz`
- `craftopenlite_<version>_amd64.deb`
- `CraftOpenLite-<version>-x86_64.AppImage`

Each one carries the Chromium build, both extensions, the helper and its own Node runtime.

## Known limit

In ego lite, the Space button sits in the tab strip next to the window buttons. A prebuilt Chromium only lets extensions add buttons to the toolbar, so here it is on the toolbar. Moving it into the tab strip means building Chromium from source with a small patch.

## Licence

MIT for this repository. Chromium is under its own BSD licence.

---

## Türkçe

CraftOpenLite, AI ajanlarınla paylaştığın bir Chromium tarayıcısı. ego lite gibi doğrudan Chromium üzerine kurulu. Linux (x64) üzerinde çalışır.

- **Chromium'un kendisi.** Sekme çubuğu, adres çubuğu, yeni sekme, ayarlar, geçmiş, indirilenler ve yer imleri değişmeden Chromium'dan geliyor. Yalnızca ad ve logo CraftOpenLite oldu.
- **Space düğmesi.** Çalışan ajan sayısını gösterir ve Space Manager'ı açar (Alt+S). Space Manager'da her Space canlı bir kart olarak görünür, yeni Space için "+" kartı vardır. Ajan sayfalarının altında "Agent is in control" kutusu çıkar, oradan kontrolü alabilir (Take over) ya da ajanı durdurabilirsin (Stop).
- **Sohbet düğmesi.** Space düğmesinden ayrıdır. Chromium yan panelinde Claude Code, Codex, Antigravity ve OpenCode ile sohbeti açar (Alt+Shift+E). Tasarımı ego lite'ın sohbet kenar çubuğundan alındı.
- **Araştırma tarayıcıda yapılır.** Web gereken her iş ajanın kendi Space'inde, CraftOpenLite içinden yapılır. Ajanın kendi web araçları kapalıdır. Kural `helper/agents/system-prompt.md` dosyasında yazılı.

```bash
npm install
npm run chromium
npm start
npm run dist:linux   # tar.gz, deb, AppImage
```
