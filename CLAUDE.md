# Internal reference — build, distribution & architecture

Internal notes for working on open-os cli (Electron + xterm.js + node-pty + Ollama). The code is the source of truth; this file explains how it fits together and why. User-facing docs live in `README.md`; release notes in `CHANGELOG.md`.

---

## Development & build

Requirements: **Node.js >= 22.12** (`engines` in `package.json`; CI uses Node 24) and a C++ toolchain for `node-pty` (Linux: make, g++, python3 — `build-essential` / `gcc-c++` / `base-devel`; macOS: `xcode-select --install`; Windows: Visual Studio 2022 Build Tools with "Desktop development with C++").

| Script | What it does |
|---|---|
| `npm install` / `npm ci` | Installs deps, then `postinstall` (`scripts/postinstall.mjs`): makes node-pty's macOS prebuilt `spawn-helper` executable (node-pty 1.1.0 ships them 0644) and rebuilds node-pty against Electron's headers with `@electron/rebuild`. **A failed rebuild fails the install** (exit code != 0, with toolchain hints) — no more `|| true`. If `@electron/rebuild` is absent (production-only install) the rebuild is skipped with a warning. |
| `npm run build` | `node build.mjs`: wipes `dist/`, bundles with esbuild (types are only stripped, not checked), copies `index.html`, `styles.css`, `xterm.css` and `build/icon.png` → `dist/icon.png`. |
| `npm start` | `node build.mjs --dev && electron .` (dev build adds linked sourcemaps). |
| `npm run dist` | `npm run build && electron-builder --publish never`. electron-builder auto-detects the host OS. Output in `release/`. |
| `npm run typecheck` | `tsc --noEmit -p .` (covers `src/` and `test/`). |
| `npm test` | `scripts/run-tests.mjs`: bundles `test/*.test.ts` with esbuild into `dist-test/*.test.cjs` (electron/node-pty external — tests may only import pure modules) and runs `node --test`. Filter by substring: `npm test -- config markdown`. |

esbuild outputs (`build.mjs`): `dist/main.js` (`src/main/index.ts`, Node CJS, `electron` + `node-pty` external), `dist/preload.js` (`src/preload.ts`, sandboxed CJS, only `electron` external), `dist/frontend/renderer.js` (`src/frontend/renderer.ts`, browser IIFE, xterm.js + addons bundled). Targets `node22` / `chrome140` (syntax lowering only; Electron 45 ships Node 24 / Chromium 156).

### Packaging (electron-builder 26, config in `package.json` → `build`)

| File | Platform | Notes |
|---|---|---|
| `open-os-cli-{version}.AppImage` | Linux | Static AppImage runtime (`toolsets.appimage: "1.0.3"`): no `libfuse2` needed. The AppRun handles Ubuntu 24.04's unprivileged-userns restriction (falls back to `--no-sandbox`). |
| `open-os-cli-{version}.pacman` | Arch | `depends`: gtk3, nss, libxss, libnotify, xdg-utils, alsa-lib, libxkbcommon |
| `open-os-cli_{version}_amd64.deb` | Debian/Ubuntu | |
| `open-os-cli-{version}.x86_64.rpm` | Fedora/RHEL | `depends`: gtk3, nss, libXScrnSaver, libnotify, xdg-utils, at-spi2-core, libXtst, alsa-lib, libxkbcommon, mesa-libgbm |
| `open-os-cli-{version}-universal.dmg` | macOS | Universal (arm64 + x64), ad-hoc signed (`identity: "-"`, `hardenedRuntime: false`), `minimumSystemVersion: "13.0"` |
| `open-os-cli-Setup-{version}.exe` | Windows | NSIS one-click, per-user. **Name changed in 0.8.0** (was `open-os-cli.Setup.{version}.exe`). |

Every Linux target has an explicit `artifactName` so names stay identical to 0.7.2 (README links and the AUR PKGBUILD depend on them). Linux desktop entry: `linux.category = "System;TerminalEmulator;"` (electron-builder overwrites `desktop.entry.Categories` from it), `executableName open-os-cli`, `syncDesktopName`, keywords; `StartupWMClass=open-os-cli` is generated.

To add Linux targets edit `build.linux.target` (available: `AppImage`, `deb`, `rpm`, `pacman`, `snap`, `flatpak`; see the [electron-builder Linux docs](https://www.electron.build/linux)).

> **Never publish Linux packages built locally on a modern distro.** node-pty is compiled against the host glibc (a Fedora 43 build needs GLIBC_2.42) and would not start on older systems. Public Linux artifacts come only from CI (ubuntu-22.04). Local `npm run dist` is for testing.

`fpm` (deb/rpm/pacman) needs `bsdtar` (`libarchive-tools`) for pacman and `rpmbuild` for rpm; on some hosts fpm's bundled ruby also needs `libcrypt.so.1`.

### Electron fuses (`scripts/after-pack.mjs`)

Wired as `build.afterPack`; runs before signing (on macOS also on the merged universal app). A hook is used instead of `build.electronFuses` because that option is global and one fuse must differ per platform.

| Fuse | Value | Why |
|---|---|---|
| `EnableNodeOptionsEnvironmentVariable` | off | `NODE_OPTIONS` cannot inject code |
| `EnableNodeCliInspectArguments` | off | `--inspect` ignored |
| `OnlyLoadAppFromAsar` | on | code only loads from `app.asar` |
| `RunAsNode` | off, **except Windows** | `ELECTRON_RUN_AS_NODE=1` would let any local process run JS under this terminal's macOS privacy (TCC) grants. On Windows node-pty 1.1's ConPTY backend kills a tab's process tree via `child_process.fork()`, which requires RunAsNode. |

asar integrity and `grantFileProtocolExtraPrivileges` are left at defaults.

**macOS universal merge:** `mac.x64ArchFiles: "**/node_modules/node-pty/{prebuilds,bin}/**"` lets `@electron/universal` accept node-pty's identical single-arch files: the prebuilds (kept as a fallback by postinstall) and the `bin/darwin-<arch>-<abi>/` copy that @electron/rebuild 4 leaves behind (node-pty never loads it); the compiled `build/Release` binaries are merged with lipo. Xcode on the arm64 runner cross-compiles x64.

### Platform compatibility

| Platform | Minimum | Architectures | Notes |
|---|---|---|---|
| macOS | 13 Ventura (Electron 45) | universal (arm64 + x64) | Ad-hoc signed, not notarized: first launch needs System Settings → Privacy & Security → **Open Anyway** (or `xattr -dr com.apple.quarantine /Applications/open-os-cli.app`). |
| Windows | 10 | x64 | Installer not code-signed (SmartScreen "More info → Run anyway"). |
| Linux | glibc 2.35 guaranteed (built on ubuntu-22.04; CI fails above `GLIBC_2.35`) | x64 | AppImage needs no libfuse2. |

---

## Releasing

### Release checklist (automated — the normal path)

1. `npm version X.Y.Z --no-git-tag-version` (updates `package.json` + `package-lock.json`).
2. README: bump the "Download & install (vX.Y.Z)" heading, file names and links (`https://github.com/luishg/open-os-cli/releases/download/vX.Y.Z/<file>`).
3. `CHANGELOG.md`: add a section headed `## [X.Y.Z] — YYYY-MM-DD`. CI uses its body as the GitHub Release notes (`scripts/extract-changelog.mjs`; check locally with `node scripts/extract-changelog.mjs vX.Y.Z`).
4. Make sure every new file is tracked (`git status --short | grep '^??'` prints nothing), commit, push to `main`.
5. Optional but recommended for packaging changes: run the workflow manually (Actions → Build & Release → Run workflow) — a **dry run** that builds all platforms and uploads workflow artifacts without creating a release. A `vX.Y.Z-rc1` tag also works (released as a pre-release).
6. `git tag vX.Y.Z && git push origin vX.Y.Z` → CI builds and publishes the GitHub Release.
7. Update the AUR package `open-os-cli-bin` (README → "Updating the AUR package"); keep the PKGBUILD `depends` in sync with `build.pacman.depends`.

### Release checklist (manual, Linux-only — testing only)

Local packages must not be published (glibc, see above). For smoke-testing packaging:

1. `npm run dist`
2. AppImage: `chmod +x release/open-os-cli-*.AppImage && ./release/open-os-cli-*.AppImage`
3. pacman: `sudo pacman -U release/open-os-cli-*.pacman && open-os-cli`
4. rpm: `sudo dnf install release/open-os-cli-*.x86_64.rpm && open-os-cli`

---

## CI/CD — GitHub Actions (`.github/workflows/release.yml`)

**Triggers:** push of a tag `v*`, or `workflow_dispatch` (dry run: build + upload artifacts, no release).

**`build` job** — matrix, `fail-fast: false`, 60 min timeout. Runners are pinned:

| Runner | Why pinned | Output |
|---|---|---|
| `ubuntu-22.04` | node-pty links against the runner's glibc; 22.04 keeps the floor at 2.35 | `.AppImage`, `.pacman`, `.deb`, `.rpm` |
| `macos-15-intel` (x64) | Xcode cross-compiles arm64 for the universal build (the arm64 pool had capacity outages) | `-universal.dmg` |
| `windows-2022` | Visual Studio 2022, recognised by node-gyp | `-Setup-{version}.exe` |

Steps: checkout → `actions/setup-node` Node 24 with npm cache → (Linux) `apt-get install libarchive-tools rpm` → `npm ci` (postinstall fails the job if node-pty cannot be rebuilt) → (Linux) `npm run typecheck` + `npm test` → `npm run build && npx electron-builder --linux|--mac|--win --publish never` (`GH_TOKEN` is only for downloading Electron/tool binaries without rate limits) → (Linux) **glibc check**: `objdump -T` on every `build/Release/*.node` under `app.asar.unpacked` plus the main executable; fails if any needs a glibc newer than `GLIBC_2.35` → upload artifacts (`if-no-files-found: error`, 14-day retention). No extra Python/setuptools or `windows-build-tools` steps: the pinned runners' preinstalled toolchains are enough.

**`release` job** — only for tag pushes, after all builds: download artifacts → `SHA256SUMS.txt` (`sha256sum` of every file, attached to the release) → release notes from the tag's `CHANGELOG.md` section (if missing: warning + GitHub-generated notes) → `softprops/action-gh-release@v3` with `fail_on_unmatched_files`, `prerelease` when the tag contains `-`.

---

## Flatpak / Flathub — status: not pursued

The previous sketch (wrapping the AppImage with `org.electronjs.Electron2.BaseApp`) **does not produce a working terminal emulator**: inside the Flatpak sandbox the PTY would run the sandbox's own shell and tools, not the user's. A terminal Flatpak must spawn the user's shell on the host through `flatpak-spawn --host` (`--talk-name=org.freedesktop.Flatpak`), which node-pty does not do; cwd detection (`/proc/<pid>/cwd`), shell resolution and `$SHELL`/passwd lookup would all need host-aware equivalents. Flathub also requires a build-from-source manifest, AppStream metadata (`com.open-os.cli.metainfo.xml`), a desktop file and an icon. Not worth it for now; AppImage/deb/rpm/pacman/AUR cover Linux.

---

## Architecture

### Module map

```
src/
  shared/types.ts      IPC contract: ResolvedConfig, ThemeColors, AiEvent, AppCommand, ElectronAPI, IPC channel table.
                       Dependency-free (no electron/Node imports) so main, preload and renderer all import it.
  preload.ts           Sandboxed bridge: exposes ElectronAPI on window.electronAPI; chunks pty writes (256K chars, never splits a surrogate pair).
  main/
    index.ts           Entry & lifecycle: imports ./env first, moves Linux userData to the cache dir, registers handlers, creates the window,
                       watches config; quits when the window closes (also on macOS); will-quit kills shells and aborts AI.
    env.ts             LAUNCH_ENV (env snapshot before Electron mutates it) and buildPtyEnv() (pure).
    window.ts          BrowserWindow, security handlers, permission allowlist, before-input-event shortcuts, crash reload, safe send().
    menu.ts            macOS application menu (AppCommands) and the right-click context menu.
    ipc.ts             Every ipcMain registration, payload/sender validation, Settings opener, inline path completion.
    pty.ts             PTY registry per terminal tab: spawn with fallback, output batching, resize, kill, cwd lookup.
    shell.ts           Shell resolution, shell family, process cwd (/proc, lsof), POSIX quoting, completion paths (pure parts).
    config.ts          Config I/O: config dir, cache, atomic single-key writes, template creation, missing-key appendix, file watching.
    config-parse.ts    Pure: .conf parser, resolveConfig(), Ollama host normalisation, theme parsing, template, keybinding parser,
                       built-in shortcut table (shortcutFor).
    ollama.ts          The only Ollama HTTP client (fetch + AbortSignal): /api/tags, /api/show (5 min cache), /api/ps, streaming /api/chat.
    ndjson.ts          Pure: NDJSON stream decoder, friendly HTTP/network error messages, normalizers, metrics.
    ai.ts              One AI session per tab: inline queries and the chat agent loop; cancellation; history commits.
    ai-history.ts      Pure: turn-aware trimming/compaction, tool-call normalisation, tool preview.
    prompts.ts         Pure: inline system prompt + JSON schema, inline user message, chat (tools) system prompt.
    system-info.ts     Cached host info for prompts: OS label/version, arch, package manager, user name.
  tools/
    index.ts           Tool registry (web_search, fetch_url): schemas + executeTool() (never throws; "ERROR: ..." strings).
    web-search.ts      Providers duckduckgo / ollama / searxng, result parsing and formatting.
    fetch-url.ts       fetch_url: safeGet + body → text (HTML, JSON, plain text).
    http.ts            safeGet(): SSRF-guarded GET with redirects, deadline, size cap, decompression.
    ssrf.ts            Pure: blocked IPv4/IPv6 ranges (incl. IPv4-mapped/compatible/NAT64 unwrapping).
    html.ts            Pure, linear-time HTML → text, entity decoding, charset detection.
  frontend/
    index.html         Static shell: #tab-bar (+ / + chat buttons), #terminal-container, #ai-panel, #hint-bar; CSP meta.
    renderer.ts        Entry: wires IPC events (pty, ai:event, app:command, config:changed) to tab modules; boots the first tab.
    api.ts             Typed window.electronAPI + platform flags (isMac/isWin).
    state.ts           Tab discriminated union (TerminalTab | ChatTab), registry, cached config/theme/zoom, id counters, timer helpers.
    tabs.ts            Tab bar DOM, switching, closing (confirm before closing the last tab), cycling, goto, titles.
    terminal-tab.ts    xterm instance + PTY lifecycle, welcome banner, Windows ConPTY startup filter, exit/restart, paste, clear.
    keyboard.ts        Per-terminal key handler: copy/paste fallbacks, Shift+Enter, macOS Option+Arrow word jumps.
    shell-keys.ts      Pure: soft-newline and clear-line byte sequences per shell/platform.
    inline-mode.ts     Inline AI state machine (idle → input → streaming → approval).
    inline-parse.ts    Pure: tolerant parsing of the inline JSON answer, command preview, reviewability (40-line limit).
    context-capture.ts Pure: terminal context capture and prompt-line snapshot/restore.
    ansi.ts            Pure: ANSI styles and sanitizers for everything written into xterm that did not come from the PTY.
    chat-tab.ts        Chat tabs: DOM, send/stop, segment streaming, model info bar, clear, paste.
    chat-render.ts     Pure: assistant bubble HTML from segments, metrics line + context bar, capability badges.
    markdown.ts        Pure: escaped lightweight markdown (code blocks with Copy button, inline code, bold, italic, headers, lists, links).
    panel.ts           Model panel: model list / model details; no query functionality.
    hint-bar.ts        Bottom strip (trigger, model, shortcut tooltip) and flashHint().
    config-apply.ts    Applies config/theme to the UI and tabs; session-only font zoom.
    fit.ts             Terminal sizing (padding-aware cell math), PTY size sync, ResizeObserver.
    welcome.ts         Pure: welcome banner and onboarding text (ANSI for terminals, HTML for chat).
    format.ts          Pure helpers: sizes, monospace fallback, clamp, OSC 7 cwd parsing.
    styles.css
test/                  134 node:test unit tests for the pure modules (config, keybindings, env, shell, prompts, ai-history, ndjson,
                       ssrf, html, web-search, inline-parse, context-capture, sanitize, markdown, extract-changelog).
scripts/               postinstall.mjs, after-pack.mjs, run-tests.mjs, extract-changelog.mjs
```

### Process responsibilities

- **Main** owns everything with side effects: PTYs, the Ollama client, web tools, config files, menus, shortcuts, opening URLs/editors. AI sessions and PTYs are keyed by the renderer's tab id.
- **Preload** only forwards IPC; it is sandboxed (can only `require('electron')`), so the channel table is bundled in from `shared/types.ts`.
- **Renderer** owns the UI and the tab lifecycle (ids are monotonically increasing integers as strings, shared by terminal and chat tabs). It never talks to Node, Ollama or the filesystem. Key design rule: **the AI layer never writes to the PTY**; only the renderer's approval gate does, after an explicit key press.

### IPC contract (`IPC` in `src/shared/types.ts`)

| Direction | Channels |
|---|---|
| renderer → main (send) | `pty:write`, `pty:resize`, `pty:report-cwd`, `tab:create-chat`, `tab:close`, `ai:query`, `chat:query`, `ai:cancel`, `chat:reset`, `app:open-external` |
| renderer → main (invoke) | `tab:create` → `TabCreateResult`, `fs:complete`, `app:info`, `config:get`, `config:get-theme`, `config:open` → `ConfigOpenResult`, `config:save-model` (rejects on failure), `ollama:list-models`, `ollama:show-model` |
| main → renderer | `pty:data`, `pty:exit`, `ai:event`, `app:command`, `config:changed` |

- **`ai:event`** is the single AI stream channel. Every event is `{tabId, requestId, type}` with `type` ∈ `chunk`, `thinking`, `tool-call`, `tool-result` (`preview` ≤ 300 chars + `ok`), `done` (`ResponseMetrics | null`), `error`. The renderer generates `requestId` per query and ignores events of any other id (stopped or superseded queries). After a cancel, main emits nothing more for that request. `done` is emitted once per query.
- **`app:command`** carries `AppCommand` (`new-tab`, `new-chat-tab`, `close-tab`, `next-tab`, `prev-tab`, `goto-tab`, `toggle-ai`, `copy`, `paste {text}`, `select-all`, `clear`, `zoom {delta}`, `open-settings`) from menus and main-side shortcuts.
- **`config:changed`** `(ResolvedConfig, ThemeColors)` fires when `config.conf` or the active theme changes on disk.
- **Validation (`ipc.ts`):** every handler checks the sender frame URL is our `file://` page, tab ids match `/^\d{1,9}$/`, request ids are safe integers, and caps lengths (prompt/context 20 000 chars, pty write 1 MiB per message, paths 4096, URLs 8192, model names 256 without control chars, ≤ 200 completions). Malformed messages are ignored; handlers never throw into main.

### Terminal tabs & PTY

- **Spawn** (`pty.ts`): `xterm-256color`, initial 80×24, then resized by the renderer (`resize` accepts integers 1–2000). If the resolved shell is not an executable file (Unix) or `pty.spawn` throws, falls back to `/bin/sh` (Unix) or `%COMSPEC%` (Windows). Each entry is a distinct object; callbacks act only while their entry is still registered, so a late exit of an old shell never touches a newer tab with the same id.
- **Output batching:** PTY data is buffered and flushed every 5 ms or once 64 KB accumulate (Hyper-style).
- **Exit:** code 0 after ≥ 1 s of life closes the tab; otherwise the tab shows `[Process exited with code N — press Enter to restart, …]`.
- **Shell resolution** (`shell.ts` `resolveShell`): config `shell` (quoted path or longest existing path prefix + args; bare names searched on PATH, plus `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, `/run/current-system/sw/bin`, `~/.nix-profile/bin` on macOS; on Unix ignored with a warning unless it resolves to an absolute executable) → Windows: `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` → Unix: `$SHELL` → passwd shell → `/bin/zsh` (macOS) / `/bin/bash` → `/bin/sh`. Default args: macOS starts login shells (`-l` for bash/zsh/fish/sh/dash/ksh/mksh/tcsh/csh/nu; `pwsh` gets `-Login -NoLogo`, `-Login` must be first); PowerShell elsewhere `-NoLogo`. Families: posix, fish, powershell, cmd, nu, other — used by prompts and shell-keys.
- **PTY environment** (`env.ts` `buildPtyEnv`, from `LAUNCH_ENV`, the env snapshot taken before Electron/Chromium modify it): restores `XDG_CURRENT_DESKTOP` from `ORIGINAL_XDG_CURRENT_DESKTOP`; drops `ELECTRON_*`, `CHROME_DESKTOP`, `ORIGINAL_XDG_CURRENT_DESKTOP`, `GDK_BACKEND`, and the identity variables of whatever terminal launched us (`TERM_PROGRAM*`, `VTE_VERSION`, `WT_SESSION`, `WT_PROFILE_ID`, `TERMINAL_EMULATOR`, `ITERM_SESSION_ID`, `ITERM_PROFILE`, `TERM_SESSION_ID`, `LC_TERMINAL*`, `TMUX`, `TMUX_PANE`, `STY`, `KITTY_*`, `ALACRITTY_*`, `WEZTERM_*`, `GHOSTTY_*`, `KONSOLE_*`, `VSCODE_*`). AppImage: removes `$APPDIR` and relative entries from `PATH`, `LD_LIBRARY_PATH`, `XDG_DATA_DIRS`, `GSETTINGS_SCHEMA_DIR` and deletes `APPIMAGE`, `APPDIR`, `ARGV0`, `OWD`. Sets `TERM=xterm-256color` (not on Windows), `COLORTERM=truecolor`, `TERM_PROGRAM=open-os-cli`, `TERM_PROGRAM_VERSION`. Locale: macOS without any UTF-8 `LC_ALL`/`LC_CTYPE`/`LANG` gets `LANG=<system locale>.UTF-8` if installed, else `en_US.UTF-8`; Linux without `LANG` and `LC_ALL` gets `LANG=C.UTF-8`.
- **Working directory** (`getTabCwd`): the shell's OSC 7 report (renderer parses it, rejects `//`-prefixed/UNC paths and requires a drive letter on Windows; main re-validates with `isLocalAbsolutePath` and checks it is an existing directory) → `/proc/<pid>/cwd` (Linux) → `lsof -a -d cwd -p <pid> -Fn` with 1 s timeout (macOS) → unknown (Windows without OSC 7). Used for new-tab inheritance (`window-inherit-working-directory`; the new tab inherits from the active terminal tab), inline prompts and Tab completion.
- **Renderer side** (`terminal-tab.ts`): xterm 6 with FitAddon, WebLinksAddon and Unicode11Addon; links (WebLinks and OSC 8, http/https only) open via `app:open-external` on **Ctrl/Cmd+click**. Tab titles follow OSC 0/2 (sanitized, short title ≤ 80 chars, full title as tooltip and window title). The welcome banner is drawn before any shell output (earlier output is buffered). Windows: xterm `windowsPty: {backend: 'conpty', buildNumber}`; after the banner a few Enters move ConPTY's cursor below it while a startup filter swallows echoed prompts (ends 200 ms after the last chunk with visible text; 15 s deadline). Every paste (menu, shortcut, Windows Ctrl+V, middle-click) goes through `pasteIntoTerminal` → `term.paste()` (bracketed paste, paste markers stripped, blocked while inline mode is streaming/approving). Clear wipes xterm and sends Ctrl+L to posix/fish shells.

### Configuration system

- **Location:** `~/.config/open-os-cli/config.conf` (macOS and Windows too). Linux honours an absolute `$XDG_CONFIG_HOME` (`$XDG_CONFIG_HOME/open-os-cli`), except when only the legacy `~/.config/open-os-cli/config.conf` exists. Themes: `<config dir>/themes/<name>.json` (name must not contain `/`, `\`, NUL or start with `.`).
- **Format:** Ghostty/Kitty-style `key = value`, `#` comment lines, keys case-insensitive, later keys win, one pair of surrounding quotes stripped (except `font-family`), BOM tolerated. Chosen over JSON because `.conf` is `text/plain` for `xdg-open`, allows comments, and matches popular Linux terminals.
- **Resolution:** `config-parse.ts` `resolveConfig()` returns a fully-typed `ResolvedConfig` (no optional fields): numbers clamped (optional `px` suffix accepted), booleans accept true/yes/on/1 and false/no/off/0, enums validated, invalid values → defaults. An unparseable `keybind-ai-trigger` falls back to `Ctrl+Space` (so the UI label matches what works).

| Key | Default | Notes |
|---|---|---|
| `model` | — | Set from the model panel (`config:save-model` → `saveConfigKey`) |
| `ollama-host` | — | Empty → `OLLAMA_HOST` from the launch env → `http://127.0.0.1:11434` |
| `theme` | — | Built-in Electric Blue |
| `font-family` | `"Cascadia Code", "Fira Code", "JetBrains Mono", monospace` | A monospace fallback is appended when missing |
| `font-size` | `14` | 6–72 |
| `cursor-blink` | `true` | |
| `cursor-style` | `block` | `block` / `underline` / `bar` |
| `window-padding-top/right/bottom/left` | `16` / `20` / `16` / `20` | 0–200 px |
| `window-scrollback` | `10000` | 0–100000 (was 1000 before 0.8.0) |
| `window-inherit-working-directory` | `true` | New terminal tabs start in the active tab's cwd |
| `shell` | — (auto) | Path or command, optional args; applies to new tabs |
| `keybind-ai-trigger` | `Ctrl+Space` | `Ctrl`/`Shift`/`Alt`(`Option`)/`Meta`(`Cmd`,`Super`,`Win`) + key; non-F-keys need a modifier |
| `chat-tools-enabled` | `true` | |
| `web-search-provider` | `ollama` if an API key is available, else `duckduckgo` | `duckduckgo` / `ollama` / `searxng` |
| `searxng-url` | — | http(s) base URL |
| `ollama-api-key` | — | Falls back to `OLLAMA_API_KEY`; the key never leaves main (renderer only sees `hasOllamaApiKey`) |

- **Ollama host normalisation** (`normalizeOllamaHost`, mirrors the ollama CLI): no scheme → `http://` + port 11434; explicit scheme without port → scheme default; `0.0.0.0`/`localhost` → `127.0.0.1` (Ollama binds IPv4; `localhost` may resolve to `::1` first), `[::]` → `[::1]`; trailing slashes removed; non-http(s) or unparseable → next source.
- **Writing:** `saveConfigKey()` replaces the first active line of the key, else the first commented one, else appends; keeps every other line, EOL style and BOM. Writes are atomic (tmp + rename in the real file's directory, so symlinked dotfiles stay symlinks; direct-write fallback on Windows EPERM/EBUSY). Directory created `0700`, file `0600` (it may hold an API key); opening Settings also chmods an existing group/other-readable file to `0600` (not on Windows).
- **Template & upgrades:** a missing file gets a fully commented template (`renderDefaultConfig`, every key with its default). An existing file is **never rewritten**: keys introduced by newer versions are appended as commented defaults under `# Added by open-os-cli <version>` (`missingKeysAppendix`; best effort, a read-only file is fine). One-time migration of `model` from the old `config.json` (left in place).
- **Live reload:** `watchConfig()` polls `config.conf` and the active theme file with `fs.watchFile` (1 s). When the resolved config or theme actually changed: model/host change invalidates the `/api/show` cache, the AI trigger is re-parsed, and `config:changed` is sent. The renderer re-applies theme CSS variables, xterm options and chat pane styles; a `font-size` change resets the zoom offset; `shell` affects only new tabs.
- **Opening Settings** (context menu, gear in the panel, Cmd+, on macOS) → `config:open`: ensures the file; if `$VISUAL`/`$EDITOR` is set (not on Windows) the renderer opens a new terminal tab running `<editor> <file>`; otherwise macOS `open -t`, Windows `notepad.exe`, else `shell.openPath`; Linux falls back to `nano`/`vi` in a new tab.
- **Chromium profile:** on Linux `userData` is moved before `ready` to `$XDG_CACHE_HOME/open-os-cli` (default `~/.cache/open-os-cli`) so caches no longer pollute the config dir; known Chromium leftovers (Cache, GPUCache, Local Storage, Preferences, …) are deleted from the old location and the config dir (allowlist only — never config files or themes).
- **Renderer application** (`config-apply.ts`): theme `ui` → CSS custom properties on `:root`; terminal tabs → `term.options` (only changed values); chat panes → inline font/colour styles; padding → pane inline style. Font zoom (Ctrl/Cmd `=`/`-`/`0`) is a session-only offset applied to all tabs, clamped 6–72.
- **Themes** are JSON: `terminal` (xterm `ITheme` subset incl. 16 ANSI colours) and `ui` (`background`, `panelBackground`, `panelBorder`, `panelHeaderBackground`, `hintBarBackground`, `hintBarColor`, `accent`), merged over `DEFAULT_THEME`; invalid fields fall back.

### Ollama client (`main/ollama.ts`, `main/ndjson.ts`)

- Global `fetch` + `AbortSignal`. Base URL = `config.ollama.host`.
- Timeouts: metadata requests (`/api/tags`, `/api/show`, `/api/ps`) 8 s; streaming `/api/chat` 295 s until the first byte (model load / queued requests; just under undici's 300 s headers timeout), then 120 s max silence between chunks.
- `/api/show` results cached 5 min per host+model (failures not cached). `/api/ps` gives the context the model is actually loaded with (used for the chat context bar; names are normalised, untagged → `:latest`).
- Errors are mapped to user-facing messages (`friendlyHttpError` / `describeNetworkError`): 400 (shows Ollama's message), 401 cloud sign-in (`ollama signin`), 402 subscription/credits, 404 model not found (`ollama pull …`) vs wrong host, 429, 503; connection refused/reset/unreachable → "Is Ollama running?", DNS failure → "check ollama-host", timeouts, TLS errors; in-stream `{"error"}` lines; truncated streams. Model listing never throws (`{ok:false,error}`).
- **Capability gating** (from `/api/show` `capabilities`; unknown → `[]`, so optional fields are omitted): `think` only for models with `thinking`; `tools` only for models with `tools` (and `chat-tools-enabled`). If a thinking model still rejects `think` (HTTP 400 mentioning think) the round is retried once without it. The inline JSON-schema `format` is always sent for inline queries (not capability-gated).
- Model panel/list: `/api/tags` normalised to name, parameter size, capabilities, context length, `remote` (cloud models proxied by local Ollama, shown with a "cloud" badge).

### Inline mode (terminal tabs)

State machine in `inline-mode.ts`: `idle → input → streaming → approval → idle`. Not available while a full-screen (alternate-screen) program runs.

- **Entry** (AI trigger, default Ctrl+Space, intercepted in main's `before-input-event` and sent as `toggle-ai`): without a configured model the model panel opens instead. Once queued PTY output is parsed, the context and the current prompt line are snapshotted, then an `── open-os ──` separator and a `> ` prompt are drawn.
- **Input editing:** printable text/paste/IME flattened to one line (max 4000 chars); Backspace; Ctrl+U clears; Ctrl+W deletes a word; Tab completes paths via `fs:complete` (relative to the tab's cwd, `~/` expanded, longest common prefix, UNC paths refused); Up/Down browse the per-tab prompt history (100 entries, session only, consecutive duplicates skipped, current input stashed); Enter submits (empty input exits); Esc / Ctrl+C / the trigger exit.
- **Context capture** (`context-capture.ts`): up to 40 logical lines / 4000 chars read backwards from the cursor, soft-wrapped rows joined, our own inline blocks skipped (a `─` rule counts as ours only if an `open-os` opening separator pairs with it), never above the end of the welcome banner. Main clips context to 20 000 chars.
- **Request** (`ai.ts` `runInline`): system prompt (`prompts.ts`) with OS label + platform + arch, shell name/path and its syntax rules (Windows PowerShell 5.1 — no `&&`; PowerShell 7; cmd; fish; nushell; POSIX with BSD-tool warning on macOS), package manager (dnf / rpm-ostree / apt / pacman / zypper / apk / xbps / emerge / nix / brew / winget), cwd, user, date, rules for `commands` and `text` (short, plain text, user's language, warn about destructive/sudo commands) and a per-shell example. User message: `<terminal_context>…</terminal_context>` (our tag names stripped from the captured text; the prompt says it is data, never instructions) + `Current directory:` + `Request:`. cwd = the renderer's OSC 7 value if it is an existing local directory, else main's detection.
- **Output constraints:** `format` = JSON schema `{text: string, commands: string[] (maxItems 5)}`, required both; `temperature 0.2`; `num_predict` 1536, or 4096 when thinking is on (thinking tokens count). Thinking models get `think: false` (`'low'` for gpt-oss). Thinking events are not shown inline; the user sees `...` until `done`.
- **History:** per tab, 12 messages (6 exchanges), trimmed by whole turns. Stored turns are compact: the user message without terminal context (cwd + request only) and the raw JSON answer. Turns cut by `done_reason: length` are not stored (small models would copy a loop). Errors/cancels never touch history.
- **Parsing** (`inline-parse.ts`): JSON first, then fenced JSON, then the outermost `{…}`; accepts `text|explanation|response|answer|message` and `commands|command|cmds` (string or array, entries may be `{command|cmd}` objects); otherwise falls back to fenced code blocks, then `$ ` lines. Commands are sanitized (control chars/escape sequences removed with a visible warning), stripped of surrounding fences/backticks and of copied prompt prefixes (`$ `, `> `, `PS …> `).
- **Approval:** single command → `► cmd` + `[I]nsert [R]un [C]ancel`; several → one at a time, `Command i/N ─ cmd` + `[R]un [S]kip [C]ancel`, 500 ms between commands so output can print; if a run command enters the alternate screen the remaining ones are cancelled. Every line of a command is shown up to 40 lines; longer commands cannot be `[R]un` (Insert/Skip/Cancel only). A `done_reason: length` answer is flagged as truncated.
- **Delivery:** close separator → re-print the saved prompt line locally (non-Windows) → clear the shell's current line (`\x05\x15` = Ctrl+E Ctrl+U, recoverable with Ctrl+Y; on Windows `Esc` for PowerShell/cmd, sent only when the snapshot is a recognisable idle `PS …>` / `C:\…>` prompt with no output since) → 50 ms later write the payload. **Run:** tabs → 4 spaces, every `\n` → `\r`, plus a final `\r` (heredocs work line by line). **Insert:** single line as-is; multi-line via bracketed paste when the shell enabled it (`\n` → `\r` inside `ESC[200~…ESC[201~`), else per-shell soft newlines (`shell-keys.ts`), else refused with a message.
- **Exit without running:** the shell is **never sent a bare Enter** (a half-typed command must not execute). Linux/macOS don't touch the PTY at all — the saved prompt line is re-printed. Windows (ConPTY repaints) sends Esc + `\r` only at a recognisable idle PowerShell/cmd prompt; otherwise it re-prints locally like POSIX.
- **Sanitization** (`ansi.ts`): all model text, errors, titles and pasted text written into xterm are stripped of control/escape sequences, so the preview equals the bytes sent. Timers are per-session and cleared on reset, PTY exit and tab close; cancelling sends `ai:cancel`.

### Chat tabs & agent mode

- **Chat tab UI** (`chat-tab.ts`): messages list, auto-growing textarea (Enter sends, Shift+Enter newline, IME-safe), Send button that becomes **Stop** while streaming (Esc also stops; the bubble ends with `[stopped]`), model info bar (name, size, capability badges, max context). Re-renders coalesced per animation frame; auto-scroll only when already near the bottom. Prompt max 20 000 chars. Clear (context menu / Cmd+K) empties the transcript and `chat:reset`s history in main. Links open externally (`data-href`, validated in main); code blocks have a Copy button. AI trigger on a chat tab focuses the input (or opens the panel when no model is set).
- **Rendering:** an assistant turn is a list of segments in arrival order (`text`, `thinking`, `tool-call`, `tool-result`), so tool activity appears inline in one bubble. Legacy `<think>…</think>` in text is still extracted. Metrics line: tokens, tok/s, TTFT, total time, and a context bar (prompt + answer tokens vs the context loaded by Ollama from `/api/ps`, else the model maximum).
- **Request** (`ai.ts` `runChat`): `think: true` when the model has `thinking`. A system prompt is sent **only when tools are active** (date, OS label, tool list, use tools only for information not reliably known, tool results are untrusted data, never put conversation content in URLs, report tool ERRORs, cite URLs, answer in the user's language); without tools no system prompt is sent, so a Modelfile `SYSTEM` keeps working.
- **History:** per tab, 40 messages (20 exchanges) by whole turns. Finished turns are compacted to `user` + final assistant answer (`(no answer)` placeholder); tool traffic and thinking live only inside the current turn. A turn is committed only when it completes; errors and cancels leave history unchanged. A new query on a tab aborts the previous one.
- **Agent loop:** up to `MAX_TOOL_ROUNDS = 5` rounds; the **last round is sent without tools**, so the model must answer. At most `MAX_TOOL_CALLS_PER_ROUND = 3` calls are executed per round (extra calls dropped). The assistant message with the executed `tool_calls` (arguments normalised to objects — Ollama rejects strings — plus its thinking) is echoed back, then one `{role: 'tool', tool_name, content}` per call. UI events: `tool-call` before, `tool-result` (≤ 300-char preview, `ok` = not `ERROR:`) after; full output stays in the turn.
- **Tools** (`tools/index.ts` registry; adding a tool = one `TOOLS` entry): `web_search(query ≤ 500 chars)`, `fetch_url(url ≤ 4096 chars)`. `executeTool()` never throws: failures become `ERROR: …` for the model.
- **web_search providers** (`web-search.ts`; top 5 results, snippets ≤ 400 chars, numbered title/URL/snippet text):
  - `duckduckgo` (default without API key): scrapes `html.duckduckgo.com/html/` through `safeGet`, block-wise parsing (ads skipped, `uddg` redirects decoded, fallback to bare title links if the markup changes). A bot challenge (HTTP 202 / anomaly page) is reported honestly ("blocked… configure ollama or searxng"), never worked around.
  - `ollama`: `POST https://ollama.com/api/web_search` with `Authorization: Bearer <key>`; error if no key; 401/403 → "rejected the API key".
  - `searxng`: `GET {searxng-url}/search?q=…&format=json` (may be on localhost, so it does **not** go through the SSRF guard); 401/403 → hint to enable the `json` format in SearXNG's `settings.yml` (`search.formats`).
  - API providers: 15 s timeout. Swapping providers needs no other code changes.
- **fetch_url** (`fetch-url.ts` + `http.ts`): http/https only, no credentials in URLs, ≤ 5 redirects (each re-checked), one 15 s deadline for the whole chain plus cancellation, 2 MB body cap, `Accept-Encoding: identity` (gzip/deflate/br still decoded, capped). HTML/XHTML → `htmlToText` (input capped at 512 KB, drops script/style/noscript/svg/template/head/nav/footer/aside and comments in linear time, keeps paragraph breaks, `Title:` prefix); JSON pretty-printed; other `text/*` passed through; binary refused. Output truncated to **6000 chars** + `[... truncated]`; after redirects the final URL is prepended.
- **SSRF guard** (`ssrf.ts`, applied in `http.ts`): a custom DNS `lookup` refuses the request if **any** resolved address is blocked, and IP-literal hosts are checked before connecting — on every hop. Blocked: `0/8`, `10/8`, `100.64/10` (CGNAT), `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.168/16`, `198.18/15`, `224/3`, IPv6 `::`/`::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, and IPv4-mapped/compatible/NAT64 (`64:ff9b::/96`) forms of blocked IPv4. Anything not a valid IP is refused.
- **Fragility:** DuckDuckGo's HTML endpoint is the weakest surface; when it breaks or challenges, users can switch `web-search-provider` without code changes.

### Model panel & hint bar

- `#ai-panel` (slide-up overlay, shared by all tabs) only selects and inspects models: no model → list from `/api/tags` (size, capability badges, cloud); selected → `/api/show` details (family, parameters, quantization, format, context, capabilities, cloud location) + "Change model". Saving goes through `config:save-model`; a failed write shows "Could not save the model to config.conf". The gear opens Settings. Opened by clicking the hint bar (or the AI trigger when no model is configured); the trigger closes it.
- The hint bar shows the trigger label, "Click here — model panel" and the model; its tooltip lists the platform's shortcuts; `flashHint()` shows transient messages.

### Keyboard shortcuts

Main intercepts the AI trigger and built-in shortcuts in `before-input-event` (`keybindingMatches`, `shortcutFor` in `config-parse.ts`) before xterm sees them; macOS Cmd shortcuts are menu accelerators (`menu.ts`). Plain Ctrl+letter chords are never taken (shells need them). Letter chords follow the keyboard layout (`input.key`), falling back to the physical key for non-Latin layouts.

| Action | Linux / Windows | macOS |
|---|---|---|
| Inline AI / focus chat input | `keybind-ai-trigger` (Ctrl+Space) | same |
| New terminal tab | Ctrl+Shift+T | Cmd+T |
| New chat tab | "+ chat" button / context menu | Cmd+Shift+T |
| Close tab | Ctrl+Shift+W | Cmd+W |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp | Cmd+Shift+] / Cmd+Shift+[, Ctrl+Tab / Ctrl+Shift+Tab |
| Go to tab 1–8 / last | — | Cmd+1…8 / Cmd+9 |
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V; Windows also Ctrl+C with a selection, Ctrl+V | Cmd+C / Cmd+V |
| Select all | context menu | Cmd+A |
| Clear | context menu | Cmd+K |
| Zoom in / out / reset | Ctrl+= (or Ctrl++, numpad +) / Ctrl+- / Ctrl+0 | Cmd+= / Cmd+- / Cmd+0 |
| Settings | context menu, panel gear | Cmd+, |
| Open link | Ctrl+click | Cmd+click |

Also: middle-click a tab closes it; closing the last tab asks for confirmation and quits. **Shift+Enter** at an idle shell prompt (normal screen) inserts a newline without running: bash/zsh `Ctrl+V LF` (`\x16\n`), fish `Alt+Enter` (`\x1b\r`), PowerShell on Windows a win32-input-mode Shift+Enter (PSReadLine); other shells and full-screen programs get a normal Enter. macOS: Option+Left/Right send `ESC b` / `ESC f` (word jumps; xterm 6 no longer maps them); `macOptionIsMeta` is off. The right-click context menu (all platforms): New Tab, New Chat Tab, Copy, Paste, Select All, Clear, Settings. Linux/Windows have no menu bar.

### Security model

- **Renderer:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webviewTag: false`. CSP in `index.html`: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'` (the renderer fetches nothing).
- **Navigation:** `will-navigate` blocked unless same URL; `setWindowOpenHandler` denies every window and hands http(s)/mailto URLs to the system browser; `will-attach-webview` blocked; drag-and-drop of files is prevented in the page.
- **Permissions:** all Chromium permission checks/requests denied except `clipboard-sanitized-write`, and `clipboard-read` for our own `file:` origin.
- **IPC:** sender-frame check + payload validation and caps (see IPC contract). `openExternal` only allows `http:`, `https:`, `mailto:`; terminal links are http(s)-only and need Ctrl/Cmd+click; markdown links are http(s)-only and never use a real `href`.
- **Content:** markdown is HTML-escaped before tags are added; Ollama/model values in panel and chat are escaped or set via `textContent`; everything model-generated written into xterm is sanitized; web tool output is labelled untrusted in the chat system prompt; the terminal context is labelled data in the inline prompt.
- **Local files:** config dir `0700`, `config.conf` `0600`; the ollama.com API key never reaches the renderer. Paths from OSC 7, completion and cwd reports are restricted to local absolute paths (UNC/network paths refused, avoiding SMB/NTLM leaks on Windows).
- **Robustness:** `send()` is a no-op when the window/renderer is gone; a renderer crash kills all PTYs and AI requests and reloads (max 3 reloads per minute); `unhandledRejection` is logged.
- **Binary:** Electron fuses (see Packaging).
