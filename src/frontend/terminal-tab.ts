// ============================================================
// Terminal tabs: xterm instance + PTY lifecycle.
//
// Creation draws the welcome banner before any shell output (output
// that arrives earlier is buffered). On Windows, ConPTY keeps its own
// screen model, so after the banner a few Enters move ConPTY's cursor
// below it while a short startup filter swallows the echoed prompts
// (ends 200 ms after the last chunk with visible text; a 15 s deadline
// only guards against a shell that never prints anything).
// A PTY that exits with code 0 closes its tab; otherwise the tab
// offers a restart on Enter.
// ============================================================

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import type { TabCreateResult } from '../shared/types';
import { api, isMac, isWin } from './api';
import { S, keepWinStartupModes, sanitizeTitle, stripControls, stripPasteMarkers, toTerminalText } from './ansi';
import { applyConfigToTab, terminalOptionsFromConfig } from './config-apply';
import { scheduleFit, syncPtySize } from './fit';
import { parseOsc7Cwd } from './format';
import {
  abortInline, handleInlineData, inlineAcceptsPaste, newInlineSession, notePtyOutput,
} from './inline-mode';
import { terminalKeyHandler } from './keyboard';
import {
  aiTriggerLabel, app, cancelLater, clearTimers, currentModel, getActiveTab, later, nextTabId, tabs,
  type TerminalTab,
} from './state';
import { closeTab, createTabDom, registerTab, setTabTitle, switchToTab } from './tabs';
import { terminalOnboardingLines, terminalWelcomeLines, type OllamaStatus } from './welcome';

/** How long the onboarding check may delay the first prompt. */
const ONBOARDING_TIMEOUT_MS = 1500;
/** A shell that exits with code 0 this soon after starting is reported, not silently closed. */
const MIN_LIFETIME_FOR_AUTOCLOSE_MS = 1000;
const WIN_FILTER_QUIET_MS = 200;
const WIN_FILTER_DEADLINE_MS = 15_000;

function openLink(event: MouseEvent, uri: string): void {
  if (event.ctrlKey || event.metaKey) api.openExternal(uri);
}

function createTerminalTab(): TerminalTab {
  const id = nextTabId();
  const defaultTitle = `Terminal ${id}`;
  const { tabEl, titleEl, paneEl } = createTabDom(id, defaultTitle, 'terminal-pane');

  const term = new Terminal({
    ...terminalOptionsFromConfig(),
    allowProposedApi: true, // required by the unicode API
    macOptionIsMeta: false,
    screenReaderMode: app.info.accessibilitySupport,
    windowsPty: isWin
      ? { backend: 'conpty', ...(app.info.windowsBuildNumber > 0 ? { buildNumber: app.info.windowsBuildNumber } : {}) }
      : undefined,
    linkHandler: { activate: openLink, allowNonHttpProtocols: false },
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(new WebLinksAddon(openLink));
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.open(paneEl);

  const tab: TerminalTab = {
    type: 'terminal', id, tabEl, titleEl, paneEl, title: defaultTitle, disposed: false, timers: new Set(),
    term, fitAddon, defaultTitle, shell: null, cwd: null, ptyReady: false, startedAt: 0,
    exited: false, exitCode: null, restarting: false, welcomeShown: false, ptyBuffer: [], ptySize: null,
    fitScheduled: false, bannerEndMarker: null,
    winFilter: { active: false, debounce: null, deadline: null },
    pendingCommand: null, inline: newInlineSession(),
    activate: () => {
      scheduleFit(tab);
      term.focus();
    },
    dispose: () => {
      tab.disposed = true;
      abortInline(tab);
      clearTimers(tab.timers);
      term.dispose();
    },
  };

  term.attachCustomKeyEventHandler(terminalKeyHandler(tab));
  // Every native paste (Windows Ctrl+V, middle-click, Edit menu fallbacks) takes the
  // same path as menu pastes: markers stripped and the inline-mode gate applied.
  paneEl.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    const text = e.clipboardData?.getData('text/plain');
    if (text) pasteIntoTerminal(tab, text);
  }, true);
  term.onData((data) => {
    if (tab.exited || tab.restarting) {
      if (data === '\r') void restartPty(tab);
      return;
    }
    if (tab.inline.state !== 'idle') handleInlineData(tab, data);
    else api.ptyWrite(id, data);
  });
  term.onTitleChange((raw) => {
    const { short, full } = sanitizeTitle(raw);
    setTabTitle(tab, short || defaultTitle, full || defaultTitle);
  });
  term.parser.registerOscHandler(7, (data) => {
    const cwd = parseOsc7Cwd(data, isWin);
    if (cwd) {
      tab.cwd = cwd;
      api.reportCwd(id, cwd);
    }
    return false; // let xterm continue its default handling
  });

  applyConfigToTab(tab);
  registerTab(tab);
  return tab;
}

async function ollamaStatus(): Promise<OllamaStatus | null> {
  const check = api.ollamaListModels()
    .then((r): OllamaStatus => ({ running: r.ok, hasModels: r.ok && r.models.length > 0 }))
    .catch((): OllamaStatus => ({ running: false, hasModels: false }));
  const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ONBOARDING_TIMEOUT_MS));
  return Promise.race([check, timeout]);
}

function spawnPty(tab: TerminalTab, inheritCwdFromTabId?: string): Promise<TabCreateResult> {
  return api.tabCreate(tab.id, inheritCwdFromTabId ? { inheritCwdFromTabId } : undefined)
    .catch((err: unknown): TabCreateResult => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
}

function exitMessage(code: number): string {
  const closeKey = isMac ? 'Cmd+W' : 'Ctrl+Shift+W';
  return `\r\n${S.gray}[Process exited with code ${code} — press Enter to restart, ${closeKey} to close]${S.reset}\r\n`;
}

function markExited(tab: TerminalTab, code: number): void {
  tab.exited = true;
  tab.exitCode = code;
  if (tab.welcomeShown) tab.term.write(exitMessage(code));
}

function onSpawned(tab: TerminalTab, result: TabCreateResult): void {
  if (!result.ok) {
    tab.term.write(`${S.error}Could not start the shell: ${toTerminalText(result.error)}${S.reset}\r\n`);
    tab.exited = true;
    tab.term.write(`${S.gray}[Press Enter to try again]${S.reset}\r\n`);
    return;
  }
  tab.shell = result.shell;
  if (tab.exitCode !== null) return; // it already exited (exit event raced the reply)
  tab.ptyReady = true;
  tab.startedAt = Date.now();
  tab.ptySize = null;
  syncPtySize(tab);
}

/** Spawns the PTY, draws the welcome banner/onboarding, then releases buffered shell output. */
async function startTerminalTab(tab: TerminalTab, inheritCwdFromTabId?: string): Promise<void> {
  const [result, status] = await Promise.all([spawnPty(tab, inheritCwdFromTabId), ollamaStatus()]);
  if (tab.disposed) return;

  const trigger = aiTriggerLabel();
  const lines = [
    ...terminalWelcomeLines(app.info.version, trigger),
    ...terminalOnboardingLines(currentModel(), status, trigger),
  ];
  const term = tab.term;
  term.write(lines.join('\r\n') + '\r\n', () => {
    if (!tab.disposed) tab.bannerEndMarker = term.registerMarker(0);
  });
  onSpawned(tab, result);
  tab.welcomeShown = true;

  const hadOutput = tab.ptyBuffer.length > 0;
  if (isWin && tab.ptyReady) {
    startWinFilter(tab, lines.length);
  } else {
    for (const data of tab.ptyBuffer) term.write(data);
    tab.ptyBuffer = [];
  }
  if (tab.exitCode !== null) term.write(exitMessage(tab.exitCode));
  if (tab.pendingCommand) schedulePendingCommand(tab, hadOutput ? 50 : 300);
}

function schedulePendingCommand(tab: TerminalTab, ms: number): void {
  later(tab.timers, ms, () => {
    const cmd = tab.pendingCommand;
    if (!cmd || tab.exited || tab.disposed) return;
    tab.pendingCommand = null;
    api.ptyWrite(tab.id, cmd + '\r');
  });
}

// ---------- Windows ConPTY startup filter ----------

function startWinFilter(tab: TerminalTab, bannerLines: number): void {
  const f = tab.winFilter;
  f.active = true;
  for (const chunk of tab.ptyBuffer) {
    const modes = keepWinStartupModes(chunk);
    if (modes) tab.term.write(modes);
  }
  tab.ptyBuffer = [];
  // Move ConPTY's cursor below the banner that was written directly to xterm.
  api.ptyWrite(tab.id, '\r'.repeat(bannerLines));
  f.deadline = later(tab.timers, WIN_FILTER_DEADLINE_MS, () => endWinFilter(tab, true));
}

function filterWinStartupChunk(tab: TerminalTab, data: string): void {
  const modes = keepWinStartupModes(data);
  if (modes) tab.term.write(modes);
  // ConPTY housekeeping (modes, title, cursor moves) must not end the filter
  // before the shell has printed anything: only visible text arms the quiet timer.
  if (stripControls(data).replace(/\s+/g, '').length === 0) return;
  const f = tab.winFilter;
  cancelLater(tab.timers, f.debounce);
  f.debounce = later(tab.timers, WIN_FILTER_QUIET_MS, () => endWinFilter(tab, true));
}

/** Ends the filter; with `freshPrompt` asks the shell for a clean prompt through the normal path. */
function endWinFilter(tab: TerminalTab, freshPrompt: boolean): void {
  const f = tab.winFilter;
  if (!f.active) return;
  f.active = false;
  cancelLater(tab.timers, f.debounce);
  cancelLater(tab.timers, f.deadline);
  f.debounce = null;
  f.deadline = null;
  if (freshPrompt && tab.ptyReady) api.ptyWrite(tab.id, '\r');
}

// ---------- PTY events ----------

function terminalTab(tabId: string): TerminalTab | undefined {
  const tab = tabs.get(tabId);
  return tab?.type === 'terminal' && !tab.disposed ? tab : undefined;
}

export function handlePtyData(tabId: string, data: string): void {
  const tab = terminalTab(tabId);
  if (!tab) return;
  if (!tab.welcomeShown) {
    tab.ptyBuffer.push(data);
    return;
  }
  if (tab.winFilter.active) {
    filterWinStartupChunk(tab, data);
    return;
  }
  // While inline mode is active, note (once parsed) that the saved prompt line is no longer current.
  if (tab.inline.state !== 'idle') tab.term.write(data, () => notePtyOutput(tab));
  else tab.term.write(data);
  if (tab.pendingCommand) schedulePendingCommand(tab, 50);
}

export function handlePtyExit(tabId: string, exitCode: number): void {
  const tab = terminalTab(tabId);
  if (!tab) return;
  abortInline(tab);
  endWinFilter(tab, false);
  tab.ptyReady = false;
  tab.ptySize = null;
  tab.pendingCommand = null;
  const lived = Date.now() - tab.startedAt;
  if (exitCode === 0 && tab.welcomeShown && lived >= MIN_LIFETIME_FOR_AUTOCLOSE_MS) {
    closeTab(tab.id, { fromExit: true });
    return;
  }
  markExited(tab, exitCode);
}

async function restartPty(tab: TerminalTab): Promise<void> {
  if (tab.restarting) return;
  tab.restarting = true;
  tab.exited = false;
  tab.exitCode = null;
  tab.startedAt = Date.now();
  tab.term.write('\r\n');
  const result = await spawnPty(tab);
  tab.restarting = false;
  if (tab.disposed) return;
  onSpawned(tab, result);
}

// ---------- commands ----------

/** Opens a new terminal tab (inheriting the active terminal's cwd) and activates it. */
export function openTerminalTab(pendingCommand: string | null = null): TerminalTab {
  const active = getActiveTab();
  const inheritFrom = active?.type === 'terminal' && active.ptyReady ? active.id : undefined;
  const tab = createTerminalTab();
  tab.pendingCommand = pendingCommand;
  switchToTab(tab.id);
  void startTerminalTab(tab, inheritFrom);
  return tab;
}

/** Paste (menu / shortcut): goes through xterm so bracketed paste and CRLF handling apply. */
export function pasteIntoTerminal(tab: TerminalTab, text: string): void {
  if (tab.exited || !inlineAcceptsPaste(tab)) return;
  tab.term.paste(stripPasteMarkers(text));
}

/** Clear: wipe xterm's scrollback/screen; POSIX shells and fish also redraw their prompt (Ctrl+L). */
export function clearTerminal(tab: TerminalTab): void {
  if (tab.inline.state !== 'idle') return;
  tab.term.clear();
  const family = tab.shell?.family;
  if (tab.ptyReady && tab.term.buffer.active.type === 'normal' && (family === 'posix' || family === 'fish')) {
    api.ptyWrite(tab.id, '\x0c');
  }
}
