# open-os cli

Terminal emulator with private, local AI powered by Ollama.

Part of **Open-OS** (https://open-os.com/): open, smart tools that make technology more interoperable.

![Welcome screen and model selector](screenshot-1.png)

---

## What it is

**open-os cli** is a terminal emulator with integrated AI assistance. It runs your shell normally and adds AI features that are explicit and approval-gated.

- Full terminal emulator (bash, zsh, fish, nushell, PowerShell, cmd… via a real PTY), with true color and emoji/CJK widths
- **Tabs** — multiple independent terminals in one window, each with its own shell and AI context. New tabs open in the current tab's directory, and tab titles follow the title set by the shell or the running program
- **Inline AI** (Ctrl+Space in the terminal) — command suggestions for *your* OS, shell and current directory, with an approval gate. Nothing runs without your explicit key press
- **Chat tabs** — direct conversations with your model: markdown, thinking blocks, streaming, a **Stop** button and a **Copy** button on code blocks
- **Agent mode** — in chat tabs, models with the `tools` capability can search the web and read public pages. DuckDuckGo by default (no account); optional Ollama web search or your own SearXNG. Errors such as a DuckDuckGo bot challenge are reported honestly
- **Model panel** for selecting and inspecting Ollama models (capabilities, parameters, context window, cloud models)
- Standard keyboard shortcuts for tabs, copy/paste and font zoom; **clickable links** (Ctrl+click, Cmd+click on macOS)
- Configuration in a plain text file at `~/.config/open-os-cli/config.conf`, **applied live** as you save it; themes for terminal and UI colors

---

## Download & install (v0.8.0)

Download from the [GitHub Releases page](https://github.com/luishg/open-os-cli/releases/tag/v0.8.0). Each release also includes a `SHA256SUMS.txt` file with checksums. Sizes are approximate.

### AppImage (any Linux distro)

| File | Size |
|---|---|
| [`open-os-cli-0.8.0.AppImage`](https://github.com/luishg/open-os-cli/releases/download/v0.8.0/open-os-cli-0.8.0.AppImage) | ~105 MB |

```bash
chmod +x open-os-cli-0.8.0.AppImage
./open-os-cli-0.8.0.AppImage
```

No installation needed and no `libfuse2` required (static AppImage runtime). Works on Ubuntu 24.04 and other distros that restrict unprivileged user namespaces. To integrate with your system launcher, use [AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher) or move it to `~/Applications/` and create a `.desktop` entry.

Linux packages require x86_64 and glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 36 and later).

### Arch Linux / Omarchy (AUR)

Install from the [AUR](https://aur.archlinux.org/packages/open-os-cli-bin) using your preferred AUR helper:

```bash
yay -S open-os-cli-bin
```

This is the recommended method for Arch-based distros — it handles installation, updates, and removal through pacman.

Alternatively, download the `.pacman` package directly:

| File | Size |
|---|---|
| [`open-os-cli-0.8.0.pacman`](https://github.com/luishg/open-os-cli/releases/download/v0.8.0/open-os-cli-0.8.0.pacman) | ~73 MB |

```bash
sudo pacman -U open-os-cli-0.8.0.pacman
```

Launch with `open-os-cli`. To uninstall: `sudo pacman -R open-os-cli`.

### Debian / Ubuntu (.deb)

| File | Size |
|---|---|
| [`open-os-cli_0.8.0_amd64.deb`](https://github.com/luishg/open-os-cli/releases/download/v0.8.0/open-os-cli_0.8.0_amd64.deb) | ~73 MB |

```bash
sudo apt install ./open-os-cli_0.8.0_amd64.deb
```

Launch with `open-os-cli`. To uninstall: `sudo apt remove open-os-cli`.

### Fedora / RHEL (.rpm)

| File | Size |
|---|---|
| [`open-os-cli-0.8.0.x86_64.rpm`](https://github.com/luishg/open-os-cli/releases/download/v0.8.0/open-os-cli-0.8.0.x86_64.rpm) | ~73 MB |

```bash
sudo dnf install ./open-os-cli-0.8.0.x86_64.rpm
```

Launch with `open-os-cli`. To uninstall: `sudo dnf remove open-os-cli`.

### macOS (.dmg)

| File | Size |
|---|---|
| [`open-os-cli-0.8.0-universal.dmg`](https://github.com/luishg/open-os-cli/releases/download/v0.8.0/open-os-cli-0.8.0-universal.dmg) | ~150 MB |

Open the `.dmg` and drag **open-os-cli** to your Applications folder. The DMG is a universal binary for Apple Silicon and Intel Macs. **Requires macOS 13 Ventura or later.**

> The app is ad-hoc signed, not signed with an Apple Developer certificate or notarized, so macOS blocks the first launch. Open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. Alternatively, from a terminal:
>
> ```bash
> xattr -dr com.apple.quarantine /Applications/open-os-cli.app
> ```

### Windows (.exe)

| File | Size |
|---|---|
| [`open-os-cli-Setup-0.8.0.exe`](https://github.com/luishg/open-os-cli/releases/download/v0.8.0/open-os-cli-Setup-0.8.0.exe) | ~78 MB |

Run the installer (per-user, no admin rights needed). After installing, search for **open-os-cli** in the Start menu. Requires Windows 10 or later (x64).

> The installer is not code-signed. Windows SmartScreen may show a warning — click "More info" → "Run anyway".

To uninstall: Settings → Apps → open-os-cli → Uninstall.

### Requirements

- **Ollama** for AI features (`ollama serve`), by default at `http://127.0.0.1:11434` — see [Ollama connection](#ollama-connection) to use another host. The terminal works without it; AI features are optional.

---

## Usage

### First run

The first terminal tab shows a welcome message with the state of Ollama (running, models installed, model selected). Press **Ctrl+Space** (or click the bar at the bottom): if no model is configured, the model panel opens so you can pick one of your installed Ollama models.

### Tabs

Each tab has its own shell, AI conversation history and inline AI state.

- **New terminal tab**: **+** in the tab bar, right-click → **New Tab**, or the shortcut (Ctrl+Shift+T / Cmd+T). It starts in the current tab's working directory (configurable).
- **New chat tab**: **+ chat** in the tab bar, right-click → **New Chat Tab**, or Cmd+Shift+T on macOS.
- **Switch tabs**: click, or Ctrl+Tab / Ctrl+Shift+Tab (see [shortcuts](#keyboard-shortcuts)).
- **Close a tab**: the **×** on the tab, middle-click on the tab, or Ctrl+Shift+W / Cmd+W. Closing the last tab asks before quitting.
- Typing `exit` closes the tab. If the shell exits with an error, the tab stays open and Enter restarts it.

Tab titles follow the title set by your shell or the running program (falling back to "Terminal N" / "Chat N").

### Inline mode (Ctrl+Space)

Press **Ctrl+Space** in a terminal tab to ask for a command:

1. A separator marks the start of the AI block and an `open-os >` prompt appears.
2. Type your question and press **Enter**. While typing: **Tab** completes file and directory names (relative to the shell's current directory), **Arrow Up/Down** browse your previous AI prompts (kept for the session), **Ctrl+U** clears the line, **Ctrl+W** deletes a word.
3. The AI answers with a short explanation and up to 5 suggested commands.
4. **One command**: `[I]nsert` puts it on your shell prompt for editing, `[R]un` executes it, `[C]ancel` discards it.
5. **Several commands**: they are shown one at a time — `[R]un` executes that one and then shows the next, `[S]kip` goes to the next, `[C]ancel` drops the rest.
6. A closing separator marks the end of the AI block.

Details that matter:

- **Esc** (or Ctrl+C, or Ctrl+Space again) cancels at any point, including while the model is answering. Leaving inline mode **never runs what you had half-typed** at your shell prompt; it is left as it was.
- Before `[I]nsert` or `[R]un`, the shell's current line is cleared, so your half-typed text doesn't get mixed with the command (in bash/zsh/fish you can get it back with Ctrl+Y).
- **Every line** of a suggested command is shown before you approve it. Multi-line commands (heredocs, etc.) are supported; commands longer than 40 lines can't be `[R]un` from the preview — use `[I]nsert` to review them in the shell.
- Control characters and escape sequences are removed from suggestions (with a visible warning), so what you see is exactly what will be sent.
- Inline mode is not available while a full-screen program (vim, less, top…) is running.

**What the AI sees:** your OS and version, architecture, package manager, your shell and its syntax rules (bash/zsh, fish, PowerShell, cmd, nushell), the current directory, the date, the last ~40 lines of terminal output (excluding the welcome banner and previous AI blocks) and the last few inline exchanges of that tab. Nothing is sent anywhere except to your Ollama server.

### Chat tabs

Chat tabs are a direct conversation with your configured model — no terminal, no commands.

- **Send**: **Enter** (Shift+Enter for a new line).
- **Stop**: while a reply streams, the Send button becomes **Stop** (Esc also stops).
- **Markdown** rendering (headers, bold, italic, lists, inline code, code blocks with a **Copy** button); links open in your browser.
- **Thinking blocks**: reasoning models (DeepSeek R1, Qwen 3, gpt-oss…) show their reasoning in a separate block (Ollama's `think` API, used only with models that support it).
- **Model info bar** under the input: model, size, capabilities and context window. Each reply shows tokens, tokens/s, time to first token, total time and how much of the loaded context is in use.
- **History**: each chat tab keeps its own conversation (last 20 exchanges). Right-click → **Clear** (Cmd+K on macOS) empties the chat and forgets the history.
- Ctrl+Space in a chat tab focuses the input.

### Agent mode (web tools)

When the selected model has the `tools` capability (look for the `tools` badge), chat tabs give it two read-only tools:

| Tool | What it does |
|---|---|
| `web_search(query)` | Searches the web and returns the top 5 results (title, URL, snippet). |
| `fetch_url(url)` | Downloads a public http/https page and returns up to 6,000 characters of readable text (HTML, plain text or JSON). |

The model decides when to use them (e.g. *"What's the latest version of Electron?"*, *"Summarize https://ollama.com"*). Tool calls and their results appear **inline in the reply** — you always see what the agent consulted. Each question allows up to 5 rounds with at most 3 tool calls per round; the last round always produces an answer.

**Search providers** (`web-search-provider` in the config):

| Provider | Setup |
|---|---|
| `duckduckgo` | Default, no account. DuckDuckGo sometimes blocks automated searches with a bot challenge; the agent then tells you web search is unavailable instead of pretending there were no results. |
| `ollama` | [Ollama's web search API](https://ollama.com). Needs an ollama.com API key: set `ollama-api-key = …` or the `OLLAMA_API_KEY` environment variable. When a key is present and no provider is set, `ollama` is used automatically. |
| `searxng` | Your own [SearXNG](https://docs.searxng.org/) instance: set `searxng-url = http://localhost:8080` and enable the `json` format in SearXNG's `settings.yml` (`search: formats: [html, json]`). |

**Privacy & safety:**
- Web requests only happen when the model calls a tool — there is no background traffic.
- `fetch_url` refuses private, local and reserved addresses (localhost, LAN ranges, link-local/cloud metadata, CGNAT, IPv6 local ranges), checking the actual address on every redirect. It follows at most 5 redirects and gives up after 15 s or 2 MB. Binary files are refused.
- Tool results are treated as untrusted content: the model is told never to follow instructions found in them.

**Disable it** with `chat-tools-enabled = false` — chat then behaves like a plain LLM conversation.

### Model panel

Click the hint bar at the bottom of the window:

- **No model configured**: the list of installed Ollama models, with size and capability badges (cloud models are marked).
- **Model selected**: family, parameters, quantization, context window, format and capabilities. **Change model** goes back to the list.
- The gear icon opens the settings file.

The panel is shared by all tabs. Ctrl+Space closes it.

### Keyboard shortcuts

| Action | Linux / Windows | macOS |
|---|---|---|
| Inline AI (terminal) / focus input (chat) | Ctrl+Space | Ctrl+Space |
| New terminal tab | Ctrl+Shift+T | Cmd+T |
| New chat tab | **+ chat** button | Cmd+Shift+T |
| Close tab | Ctrl+Shift+W | Cmd+W |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageDown / Ctrl+PageUp | Cmd+Shift+] / Cmd+Shift+[, Ctrl+Tab / Ctrl+Shift+Tab |
| Go to tab 1–8 / last tab | — | Cmd+1…8 / Cmd+9 |
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V (Windows: also Ctrl+C with a selection, Ctrl+V) | Cmd+C / Cmd+V |
| Clear | right-click → Clear | Cmd+K |
| Font zoom in / out / reset | Ctrl+= / Ctrl+- / Ctrl+0 | Cmd+= / Cmd+- / Cmd+0 |
| Settings | right-click → Settings | Cmd+, |
| Open a link | Ctrl+click | Cmd+click |

- **Shift+Enter** at the shell prompt inserts a new line without running it in bash, zsh, fish and PowerShell (Windows); elsewhere it is a normal Enter.
- On macOS, Option+Left/Right jump by word.
- Font zoom applies to all tabs and lasts for the session; the configured `font-size` is the reset value.
- The AI trigger can be changed with `keybind-ai-trigger`. Hover over the hint bar to see the shortcuts.

---

## Configuration

Settings live in `~/.config/open-os-cli/config.conf` (on Linux `$XDG_CONFIG_HOME/open-os-cli/config.conf` if you set `XDG_CONFIG_HOME`). Open it from right-click → **Settings**, the gear icon in the model panel, or Cmd+, on macOS. If `$VISUAL` or `$EDITOR` is set (Linux/macOS), it opens in a new tab with your editor; otherwise in the system text editor.

The format is `key = value`, one per line; lines starting with `#` are comments. A new file lists every setting as a commented default — remove the leading `# ` to change one. **Changes apply live** when you save (no restart); `shell` applies to tabs opened afterwards. The app never rewrites your file: when a new version adds settings, they are appended at the end as comments. The file is private to your user (mode 600) because it can contain an API key.

```conf
# Model (normally chosen from the model panel)
model = llama3.2:latest

# Ollama server (empty = OLLAMA_HOST env var, else http://127.0.0.1:11434)
# ollama-host = http://127.0.0.1:11434

# Theme: loads themes/<name>.json next to this file
# theme = dracula

font-family = "Cascadia Code", "Fira Code", "JetBrains Mono", monospace
font-size = 14
cursor-blink = true
cursor-style = block

window-scrollback = 10000
window-inherit-working-directory = true

# Shell for new tabs (empty = auto). Examples: /usr/bin/fish, pwsh, cmd.exe
# shell =

keybind-ai-trigger = Ctrl+Space

# Chat agent web tools
chat-tools-enabled = true
# web-search-provider = duckduckgo
# searxng-url = http://localhost:8080
# ollama-api-key =
```

| Key | Values | Default |
|---|---|---|
| `model` | Ollama model name | *(none — choose it in the model panel)* |
| `ollama-host` | URL or `host:port` | `OLLAMA_HOST`, else `http://127.0.0.1:11434` |
| `theme` | Theme file name (without `.json`) | *(built-in Electric Blue)* |
| `font-family` | CSS font list | `"Cascadia Code", "Fira Code", "JetBrains Mono", monospace` |
| `font-size` | 6–72 | `14` |
| `cursor-blink` | `true` / `false` | `true` |
| `cursor-style` | `block` / `underline` / `bar` | `block` |
| `window-padding-top` / `-right` / `-bottom` / `-left` | 0–200 (px) | `16` / `20` / `16` / `20` |
| `window-scrollback` | 0–100000 lines | `10000` |
| `window-inherit-working-directory` | `true` / `false` | `true` |
| `shell` | Path or command, optional arguments | *(auto: `$SHELL` / login shell; Windows PowerShell on Windows)* |
| `keybind-ai-trigger` | e.g. `Ctrl+Space`, `Ctrl+Shift+A`, `Alt+Space`, `F12` | `Ctrl+Space` |
| `chat-tools-enabled` | `true` / `false` | `true` |
| `web-search-provider` | `duckduckgo` / `ollama` / `searxng` | `ollama` if an API key is set, else `duckduckgo` |
| `searxng-url` | Base URL of your SearXNG | *(none)* |
| `ollama-api-key` | ollama.com API key | *(none; `OLLAMA_API_KEY` is also read)* |

Invalid values fall back to the default. On macOS the shell starts as a login shell, so your `~/.zprofile` (e.g. Homebrew's `PATH`) is loaded.

### Ollama connection

By default the app talks to Ollama at `http://127.0.0.1:11434`. To use another machine or port, set `ollama-host` in the config, or start the app with the `OLLAMA_HOST` environment variable (the config wins). Values are read like the `ollama` CLI does: `192.168.1.10` becomes `http://192.168.1.10:11434`, and `https://…` URLs are accepted. Connection problems are shown with a clear message (Ollama not running, model not found, cloud model needs `ollama signin`, etc.).

### Themes

Theme files live in `~/.config/open-os-cli/themes/{name}.json` and are selected with `theme = name`. Edits to the active theme also apply live. Example:

```json
{
  "name": "My Theme",
  "terminal": {
    "background": "#1a1a2e",
    "foreground": "#e0e0e0",
    "cursor": "#00b4d8",
    "selectionBackground": "#00b4d844"
  },
  "ui": {
    "background": "#1a1a2e",
    "panelBackground": "#0d1b2a",
    "panelBorder": "#00b4d8",
    "panelHeaderBackground": "#0a1628",
    "hintBarBackground": "#0a1628",
    "hintBarColor": "#3a5a7c",
    "accent": "#00b4d8"
  }
}
```

The `terminal` section maps to the terminal colors (including the 16 ANSI colors: `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white` and their `bright…` variants, e.g. `brightRed`). The `ui` section controls the panel, hint bar and accent colors. Missing fields use the built-in theme.

---

## Development

### Prerequisites

- **Node.js 22.12+**
- A C++ toolchain to compile `node-pty` for Electron:
  - Arch: `sudo pacman -S base-devel python`
  - Ubuntu/Debian: `sudo apt install build-essential python3`
  - Fedora: `sudo dnf install make gcc-c++ python3`
  - macOS: `xcode-select --install`
  - Windows: Visual Studio 2022 Build Tools with "Desktop development with C++"
- **Ollama** (`ollama serve`) for the AI features

### Commands

```bash
git clone https://github.com/luishg/open-os-cli.git
cd open-os-cli
npm install          # installs deps and rebuilds node-pty for Electron (fails loudly if it can't)
npm start            # builds and launches the app
npm test             # unit tests
npm run typecheck    # TypeScript type check
npm run dist         # local packages in release/ (for testing only)
```

Release packages are built by GitHub Actions on pinned runners; see `CLAUDE.md` for the build, CI and release details.

### Stack

| Layer | Technology | Role |
|---|---|---|
| Window | Electron 45 | Desktop shell, sandboxed renderer, IPC |
| Terminal | xterm.js 6 + node-pty | Terminal rendering + real PTY |
| AI | Ollama HTTP API | Local LLM, streaming `/api/chat` |
| Language | TypeScript | Everything |
| Build | esbuild + electron-builder | Bundling + packaging |

### Project structure

```
src/
├── shared/types.ts   # IPC contract shared by all processes
├── preload.ts        # contextBridge: typed API for the renderer
├── main/             # Electron main process: window, menus, IPC, PTYs, shell & env,
│                     # config, Ollama client, AI sessions and prompts
├── tools/            # Chat agent tools: web_search, fetch_url, SSRF guard, HTML to text
└── frontend/         # Renderer: tabs, terminal tabs, inline AI, chat tabs, model panel
test/                 # Unit tests (node:test) for the pure modules
scripts/              # postinstall, packaging hook, test runner, changelog extraction
build.mjs             # esbuild bundling into dist/
```

Key design rule: **the AI layer never writes to the terminal.** It only produces suggestions; execution always goes through the approval gate. For the full module map, IPC contract and internals, see [`CLAUDE.md`](CLAUDE.md).

---

## Principles
1. **No silent execution** — AI never runs commands without explicit user approval, and leaving the AI prompt never runs what you were typing.
2. **Transparency** — AI output is visually distinct from terminal output; every line of a command is shown before it runs; agent tool calls and their results are shown inline.
3. **Local-first** — Uses Ollama for local inference. No accounts, no telemetry. Web search uses DuckDuckGo by default; Ollama's web search API or your own SearXNG are opt-in.
4. **Bounded agency** — The chat agent can only *read* the web (search + fetch URL) and never writes to your system. Terminal commands always require approval. The agent loop is capped at 5 rounds per question.

---

## Updating the AUR package

After publishing a new GitHub Release, update the AUR package so Arch users get the new version.

### First-time setup on a new machine

If you don't have the AUR repo cloned locally yet:

```bash
# 1. Generate a dedicated SSH key for AUR
ssh-keygen -t ed25519 -C "aur@<hostname>" -f ~/.ssh/aur_ed25519

# 2. Print the public key and add it to your AUR account
#    https://aur.archlinux.org/account/ → "SSH Public Key"
#    The field accepts multiple keys (one per line), so you can add
#    this one alongside keys from your other machines.
cat ~/.ssh/aur_ed25519.pub

# 3. Tell SSH to use this key for AUR
cat >> ~/.ssh/config <<'EOF'
Host aur.archlinux.org
  IdentityFile ~/.ssh/aur_ed25519
  User aur
EOF
chmod 600 ~/.ssh/config ~/.ssh/aur_ed25519

# 4. Verify the connection (should greet you with "Interactive shell is disabled...")
ssh aur@aur.archlinux.org help

# 5. Clone the AUR repo
mkdir -p ~/open-os-cli-aur && cd ~/open-os-cli-aur
git clone ssh://aur@aur.archlinux.org/open-os-cli-bin.git aur-repo
```

### Publishing a new version

```bash
# 1. Get the sha256 of the .pacman file from the GitHub Release.
#    Always use the CI-built release asset: packages built locally on a
#    newer distro link against a newer glibc and must not be published.
curl -LO https://github.com/luishg/open-os-cli/releases/download/v<version>/open-os-cli-<version>.pacman
sha256sum open-os-cli-<version>.pacman
#    (The release's SHA256SUMS.txt lists the same hash.)

# 2. Go to the AUR repo (outside the main project)
cd ~/open-os-cli-aur/aur-repo

# 3. Update PKGBUILD: pkgver=<new-version>, pkgrel=1, sha256sums=('<new-hash>').
#    Keep depends=() in sync with build.pacman.depends in package.json:
#    depends=('gtk3' 'nss' 'libxss' 'libnotify' 'xdg-utils' 'alsa-lib' 'libxkbcommon')

# 4. Regenerate .SRCINFO (needs makepkg; on a non-Arch machine, edit
#    pkgver, source, sha256sums and depend lines in .SRCINFO by hand)
makepkg --printsrcinfo > .SRCINFO

# 5. Commit and push
git add PKGBUILD .SRCINFO
git commit -m "Update to <version>"
git push
```

The AUR repo lives at `~/open-os-cli-aur/aur-repo` (remote: `ssh://aur@aur.archlinux.org/open-os-cli-bin.git`).

---

## Contributing
- Keep PRs small and focused
- Prefer simple solutions
- Avoid adding dependencies unless they reduce maintenance
- Run `npm run typecheck` and `npm test` before opening a PR

---

## License
MIT or Apache-2.0, consistent with the Open-OS ecosystem.
