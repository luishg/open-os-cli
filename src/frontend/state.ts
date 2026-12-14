// ============================================================
// Renderer state: tab types, the tab registry, the cached app
// config/theme, id counters and per-tab timer helpers.
//
// This module owns no behaviour; other modules import it to avoid
// circular dependencies. Tabs are a discriminated union so TypeScript
// enforces that terminal-only fields are never touched on chat tabs.
// ============================================================

import type { IMarker, Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type { AppInfo, ResolvedConfig, ShellInfo, ThemeColors } from '../shared/types';
import type { ChatSegment } from './chat-render';
import type { PromptLineSnapshot } from './context-capture';
import { platform } from './api';

export type InlineState = 'idle' | 'input' | 'streaming' | 'approval';

/** Inline AI session of a terminal tab (one at a time). */
export interface InlineSession {
  state: InlineState;
  /** Bumped on every enter/reset; async callbacks compare it to detect stale work. */
  session: number;
  input: string;
  response: string;
  /** requestId of the running query; 0 when none. */
  requestId: number;
  commands: string[];
  /** Next command to review in multi-command mode. */
  index: number;
  /** Single-command confirm mode ([I]nsert/[R]un/[C]ancel). */
  single: boolean;
  /** True between a [R]un/[I]nsert key and the end of its delayed write: keys are ignored. */
  busy: boolean;
  /** Timers of this session; cleared whenever the session resets. */
  timers: Set<number>;
  history: string[];
  historyIndex: number;
  historyStash: string;
  /** Terminal context captured before the inline UI was drawn. */
  context: string;
  /** The shell's prompt line, re-printed when the inline UI closes (non-Windows). */
  promptLine: PromptLineSnapshot | null;
  /** PTY output arrived after the snapshot: the snapshot is stale, do not re-print it. */
  outputSeen: boolean;
  /** Row of the "> " input prompt (tracks scrollback trimming). */
  promptMarker: IMarker | null;
  /** A full redraw of the input line is queued; plain appends must not write meanwhile. */
  redrawPending: boolean;
  completionBusy: boolean;
}

interface TabBase {
  id: string;
  tabEl: HTMLDivElement;
  titleEl: HTMLSpanElement;
  paneEl: HTMLDivElement;
  /** Full (sanitized) title, shown as tooltip and window title. */
  title: string;
  disposed: boolean;
  /** Tab-lifetime timers, cleared on close. */
  timers: Set<number>;
  /** Called after the tab became visible (fit + focus). */
  activate(): void;
  /** Releases resources; the tab is already being removed. */
  dispose(): void;
}

export interface TerminalTab extends TabBase {
  type: 'terminal';
  term: Terminal;
  fitAddon: FitAddon;
  defaultTitle: string;
  shell: ShellInfo | null;
  /** Last working directory reported by the shell through OSC 7. */
  cwd: string | null;
  /** A PTY is running for this tab. */
  ptyReady: boolean;
  startedAt: number;
  /** The PTY ended (or failed to start): Enter restarts it. */
  exited: boolean;
  exitCode: number | null;
  restarting: boolean;
  welcomeShown: boolean;
  /** PTY output received before the welcome banner was written. */
  ptyBuffer: string[];
  /** Size last sent to the PTY. */
  ptySize: { cols: number; rows: number } | null;
  fitScheduled: boolean;
  /** First row after the welcome banner (floor for context capture). */
  bannerEndMarker: IMarker | null;
  /** Windows ConPTY startup filter (see terminal-tab.ts). */
  winFilter: { active: boolean; debounce: number | null; deadline: number | null };
  /** Command typed into the shell once it is ready (used by Settings). */
  pendingCommand: string | null;
  inline: InlineSession;
}

export interface ChatTab extends TabBase {
  type: 'chat';
  messagesEl: HTMLDivElement;
  inputEl: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
  modelInfoEl: HTMLDivElement;
  /** Content element of the assistant bubble being streamed. */
  streamEl: HTMLDivElement | null;
  segments: ChatSegment[];
  requestId: number;
  streaming: boolean;
  renderPending: boolean;
  /** Max context of the configured model (fallback for the context bar). */
  modelContextLength: number;
  /** Guards async model-info loads against stale results. */
  modelInfoToken: number;
}

export type Tab = TerminalTab | ChatTab;

/** Tabs in tab-bar order (Map keeps insertion order; tabs are always appended). */
export const tabs = new Map<string, Tab>();

export const app: {
  config: ResolvedConfig | null;
  theme: ThemeColors | null;
  info: AppInfo;
  activeTabId: string;
  /** Font zoom offset in px relative to the configured size (not persisted). */
  zoomOffset: number;
} = {
  config: null,
  theme: null,
  info: { version: '0.0.0', platform, windowsBuildNumber: 0, accessibilitySupport: false },
  activeTabId: '',
  zoomOffset: 0,
};

let tabCounter = 1;
let requestCounter = 0;

export function nextTabId(): string {
  return String(tabCounter++);
}

/** Monotonic id echoed by every AiEvent of a query. */
export function nextRequestId(): number {
  return ++requestCounter;
}

export function getActiveTab(): Tab | undefined {
  return tabs.get(app.activeTabId);
}

export function currentModel(): string | null {
  return app.config?.model ?? null;
}

export function aiTriggerLabel(): string {
  return app.config?.keybindings.aiTrigger || 'Ctrl+Space';
}

/** setTimeout tracked in `set` (so it can be cleared on reset/close). Returns the id. */
export function later(set: Set<number>, ms: number, fn: () => void): number {
  const id = window.setTimeout(() => {
    set.delete(id);
    fn();
  }, ms);
  set.add(id);
  return id;
}

export function cancelLater(set: Set<number>, id: number | null): void {
  if (id === null) return;
  window.clearTimeout(id);
  set.delete(id);
}

export function clearTimers(set: Set<number>): void {
  for (const id of set) window.clearTimeout(id);
  set.clear();
}
