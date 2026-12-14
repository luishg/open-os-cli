# Changelog

All notable changes to **open-os cli** are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/) (0.x: minor = notable release, patch = fixes).
The GitHub Release notes for each tag are generated from the matching section of this file.

## [0.8.0] — 2026-12-14

A reliability release: the whole codebase was reviewed and modularized, the Ollama integration was brought up to date with the current API, and the app now runs on a supported Electron. No big new features — many fixes and a set of small, standard terminal conveniences.

### Highlights
- **Chat works with every model again.** Chat tabs always sent `think: true`, which Ollama rejects (HTTP 400) for models without the *thinking* capability; the error was swallowed and you got an empty reply. `think` and `tools` are now sent only to models that support them.
- **Ollama errors are shown, not swallowed**: model not found, cloud model needs sign-in or credits (401/402), rate limits, Ollama not running, incomplete responses.
- **Inline mode understands your machine better**: the prompt now includes your OS version, distro package manager (dnf/apt/pacman/zypper/brew/winget…), the tab's real shell and its syntax rules (PowerShell 5.1, fish, cmd, nushell), the current directory and a language rule; answers are constrained with a JSON schema so small models stay on format.
- **Never runs what you were typing**: leaving inline mode no longer sends Enter to the shell (a half-typed command used to execute). Before [I]nsert/[R]un the current line is cleared first.
- **Electron 45, xterm.js 6** (Electron 33 was end-of-life).

### Added
- Keyboard shortcuts — Linux/Windows: Ctrl+Shift+C / Ctrl+Shift+V copy/paste, Ctrl+Shift+T new tab, Ctrl+Shift+W close tab, Ctrl+Tab / Ctrl+Shift+Tab and Ctrl+PageDown / Ctrl+PageUp switch tabs, Ctrl+= / Ctrl+- / Ctrl+0 font zoom; on Windows Ctrl+C copies when text is selected and Ctrl+V pastes. macOS: a native application menu (Cmd+C/V/A/Q/H/M work again), Cmd+T / Cmd+Shift+T / Cmd+W / Cmd+K, Cmd+1…9, zoom.
- Clickable links in the terminal and in chat (Ctrl/Cmd+click; http/https only, opened in your browser).
- Tab titles follow the title set by the shell or program (OSC 0/2).
- New terminal tabs open in the current tab's directory (`window-inherit-working-directory`).
- A shell that exits normally closes its tab; a non-zero exit offers to restart with Enter.
- Live config reload: changes to `config.conf` and the active theme apply without restarting.
- Chat: Stop button (and Esc) while a reply streams, copy button on code blocks, real "context used / loaded" bar (from Ollama's `/api/ps`).
- Web search providers for the chat agent: `web-search-provider = duckduckgo | ollama | searxng` (`ollama` uses the ollama.com web search API with `ollama-api-key` or `OLLAMA_API_KEY`; `searxng` uses `searxng-url`).
- New config keys: `shell`, `ollama-host` (also honours `OLLAMA_HOST`), `window-inherit-working-directory`, `web-search-provider`, `searxng-url`, `ollama-api-key`.
- Emoji and CJK widths (Unicode 11), `COLORTERM=truecolor`, `TERM_PROGRAM=open-os-cli`.
- Model panel shows capability badges and marks cloud models.

### Changed
- Default scrollback is 10,000 lines (users who set `window-scrollback` keep their value).
- Default Ollama address is `http://127.0.0.1:11434` (`localhost` can resolve to IPv6 first while Ollama listens on IPv4).
- macOS: the shell starts as a login shell (Homebrew `PATH` from `.zprofile` now works) and gets a UTF-8 locale when launched from Finder.
- Shift+Enter inserts a newline only where it is safe (bash/zsh, fish, PowerShell, normal screen); in full-screen programs it is a normal Enter.
- Chat agent: up to 5 rounds and 3 tool calls per round; the last round always produces an answer; previous turns are compacted so tool output doesn't fill the context; `fetch_url` returns up to 6,000 characters.
- Linux: Chromium's cache/profile moved out of `~/.config/open-os-cli` to `~/.cache/open-os-cli`; `XDG_CONFIG_HOME` is honoured.
- Windows installer file name: `open-os-cli-Setup-<version>.exe`.
- Minimum macOS version is now 13 Ventura (required by Electron 45). The macOS app is ad-hoc signed.
- Linux desktop entry: `TerminalEmulator` category and proper window class for dock grouping.

### Fixed
- Opening Settings rewrote `config.conf`: it commented out your theme and deleted comments and unknown keys. The file is now only created if missing; new keys are appended as comments.
- The shell inherited the AppImage's `PATH`/`LD_LIBRARY_PATH` and Electron variables (e.g. `GDK_BACKEND=x11`, which forced GTK apps launched from the terminal onto XWayland).
- Context-menu Paste wrote raw text to the shell (multi-line clipboard contents executed line by line); all pastes now use bracketed paste. Pasted text, emoji and IME input work in the inline prompt.
- AI requests are cancelled when you press Esc or close the tab; stale answers no longer leak into the next query.
- UTF-8 characters split across network chunks were corrupted in AI responses.
- The inline context sent to the model no longer includes the welcome banner, our own inline UI, or blank rows, and wrapped lines are joined.
- Model output is sanitized before it is shown or sent to the shell (escape sequences could make the preview differ from what runs); every line of a command is shown before you approve it.
- Small models that loop inside the answer are bounded (max 5 commands, output cap).
- `fetch_url` SSRF protection now checks the actual connected IP on every redirect (DNS names and redirects to private addresses were not blocked); DuckDuckGo's bot challenge is reported honestly instead of "No results found".
- Settings did nothing on Linux when `$EDITOR` is a terminal editor (e.g. nano on Fedora): when `$VISUAL`/`$EDITOR` is set (Linux/macOS), the config now opens in a new terminal tab with that editor.
- Main-process crashes when a window was closed while output or AI streams were still arriving; stale PTY exit events closing the wrong tab.
- Windows: the startup banner filter can no longer swallow output indefinitely.
- The context-length lookup failed for models whose family differs from their architecture.

### Security
- Renderer sandbox, Content-Security-Policy, blocked in-app navigation and pop-ups (OSC 8 links used to open inside the app), permission requests denied by default, validated IPC payloads.
- Electron fuses: `NODE_OPTIONS` and `--inspect` are ignored and the app only loads from its asar archive; `ELECTRON_RUN_AS_NODE` is disabled except on Windows (needed by node-pty).
- `config.conf` is created with mode 600 (it can hold an API key).

### Build
- CI on pinned runners (Ubuntu 22.04, macOS 15, Windows Server 2022), Node 24, `npm ci`, typecheck and unit tests before packaging, a glibc compatibility check for Linux binaries, release notes from this changelog, `SHA256SUMS.txt`.
- AppImage uses the static runtime (no `libfuse2` needed) and works with Ubuntu 24.04's user-namespace restrictions.
- 134 unit tests (`npm test`) and `npm run typecheck`.

## [0.7.2] — 2026-04-17

### Changed
- New app icon.

## [0.7.1] — 2026-04-17

### Changed
- UI restyling: a Claude Code-inspired CLI look for tabs, chat tabs, panel and hint bar.

## [0.7.0] — 2026-04-17

### Added
- Chat agent mode: models with the `tools` capability can call `web_search` (DuckDuckGo) and `fetch_url` from chat tabs.
- `chat-tools-enabled` config key.

## [0.6.2] — 2026-04-12

### Fixed
- Inline mode: JSON responses wrapped in markdown code fences are now parsed correctly.

## [0.6.1] — 2026-04-05

### Added
- Chat tabs: a free-form conversation with the configured model, with markdown, streaming and thinking blocks (Ollama `think`).
- Redesigned model panel showing model details and capabilities.
- AUR package `open-os-cli-bin`.

## [0.5.2] — 2026-04-03

### Fixed
- Windows: ConPTY cursor sync after the welcome banner.
- Shift+Enter on Linux and macOS.

## [0.5.1] — 2026-04-02

### Added
- Shift+Enter inserts a newline at the shell prompt.

### Fixed
- Windows: welcome banner no longer erased by PowerShell's startup.

## [0.5.0] — 2026-02-20

### Added
- Tabs: several independent terminals per window.
- Ghostty/Kitty-style `config.conf`, theme files and configurable keybindings.
- RPM package.

### Fixed
- Terminal content no longer renders behind the hint bar.

## [0.4.3] — 2026-02-19

### Added
- macOS universal binary.
- Ollama server detection during onboarding.

### Fixed
- Windows fixes; macOS CI build (setuptools for Python 3.12).

## [0.4.2] — 2026-02-18

### Added
- Per-session conversation history for inline mode.
- First-run onboarding when Ollama is not installed or no model is configured.

### Fixed
- Cross-platform fixes and UI improvements.

## [0.4.1] — 2026-02-18

### Added
- GitHub Actions workflow that builds Linux, macOS and Windows packages.

## [0.4.0] — 2026-02-18

### Added
- Structured JSON AI responses (`{"text", "commands"}`), sequential review of several commands, Tab completion in the inline prompt.

### Fixed
- Unified executable name `open-os-cli`; dock icon on Wayland.

## [0.3.0] — 2026-02-17

### Added
- App icon and `.deb` package.

## [0.2.0] — 2026-02-17

### Added
- First production release: terminal emulator (xterm.js + node-pty) with inline AI assistance via Ollama.
