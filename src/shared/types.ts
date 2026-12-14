// ============================================================
// SHARED CONTRACT — types used by main, preload and renderer.
//
// This file is the single source of truth for everything that
// crosses the IPC boundary. It must stay dependency-free (no
// 'electron', no Node built-ins) so every bundle can import it.
// ============================================================

// ---------- Config ----------

export type CursorStyle = 'block' | 'underline' | 'bar';
export type WebSearchProvider = 'duckduckgo' | 'ollama' | 'searxng';

export interface ResolvedConfig {
  model: string | null;
  theme: string | null;
  /** Explicit shell path/command from config ("" / null = auto-detect). */
  shell: string | null;
  font: { family: string; size: number };
  cursor: { blink: boolean; style: CursorStyle };
  window: {
    padding: { top: number; right: number; bottom: number; left: number };
    scrollback: number;
    /** New terminal tabs start in the active tab's working directory. */
    inheritWorkingDirectory: boolean;
  };
  keybindings: { aiTrigger: string };
  ollama: {
    /** Normalized base URL, e.g. "http://127.0.0.1:11434" (no trailing slash). */
    host: string;
  };
  chat: {
    toolsEnabled: boolean;
    webSearchProvider: WebSearchProvider;
    /** Only used when webSearchProvider === 'searxng'. */
    searxngUrl: string | null;
    /** True when an ollama.com API key is available (config or OLLAMA_API_KEY). The key itself never leaves main. */
    hasOllamaApiKey: boolean;
  };
}

export interface ThemeColors {
  terminal: {
    background: string;
    foreground: string;
    cursor: string;
    selectionBackground: string;
    black?: string;
    red?: string;
    green?: string;
    yellow?: string;
    blue?: string;
    magenta?: string;
    cyan?: string;
    white?: string;
    brightBlack?: string;
    brightRed?: string;
    brightGreen?: string;
    brightYellow?: string;
    brightBlue?: string;
    brightMagenta?: string;
    brightCyan?: string;
    brightWhite?: string;
  };
  ui: {
    background: string;
    panelBackground: string;
    panelBorder: string;
    panelHeaderBackground: string;
    hintBarBackground: string;
    hintBarColor: string;
    accent: string;
  };
}

/** How Settings should be opened. 'terminal' = renderer opens a new terminal tab running `command`. */
export type ConfigOpenResult =
  | { mode: 'external' }
  | { mode: 'terminal'; command: string }
  | { mode: 'error'; error: string };

// ---------- App / platform ----------

export type ShellFamily = 'posix' | 'fish' | 'powershell' | 'cmd' | 'nu' | 'other';

export interface ShellInfo {
  /** Basename without extension, lowercased: 'bash', 'zsh', 'fish', 'pwsh', 'powershell', 'cmd', 'nu', 'sh'... */
  name: string;
  /** Path or command that was spawned. */
  path: string;
  family: ShellFamily;
}

export interface AppInfo {
  version: string;
  platform: 'linux' | 'darwin' | 'win32' | string;
  /** Windows build number (e.g. 22631), 0 elsewhere. Used for xterm's windowsPty option. */
  windowsBuildNumber: number;
  /** True when the OS reports an active screen reader / accessibility client. */
  accessibilitySupport: boolean;
}

// ---------- Tabs / PTY ----------

export interface TabCreateOptions {
  /** Start in the working directory of this (terminal) tab, if it can be resolved. */
  inheritCwdFromTabId?: string;
}

export type TabCreateResult =
  | { ok: true; shell: ShellInfo; cwd: string }
  | { ok: false; error: string };

// ---------- Ollama ----------

export interface ModelSummary {
  name: string;
  /** e.g. "7B", "" when unknown. */
  parameterSize: string;
  /** Capabilities as reported by Ollama: 'completion' | 'tools' | 'thinking' | 'vision' | 'embedding' | ... */
  capabilities: string[];
  /** Max context length reported by /api/tags (0 when unknown). */
  contextLength: number;
  /** Cloud model proxied by the local Ollama (remote_host present). */
  remote: boolean;
}

export type ModelListResult =
  | { ok: true; models: ModelSummary[] }
  | { ok: false; error: string };

export interface ModelDetails {
  name: string;
  family: string;
  families: string[];
  parameterSize: string;
  quantization: string;
  format: string;
  /** Max context length from model_info['<arch>.context_length'] (0 when unknown). */
  contextLength: number;
  capabilities: string[];
  remote: boolean;
}

// ---------- AI queries & streaming events ----------

export interface InlineQueryRequest {
  tabId: string;
  /** Renderer-generated id; every event for this query echoes it. */
  requestId: number;
  prompt: string;
  /** Cleaned terminal context captured by the renderer (may be ''). */
  context: string;
  /** Working directory reported by the shell via OSC 7 (may be null; main falls back to its own detection). */
  cwd: string | null;
}

export interface ChatQueryRequest {
  tabId: string;
  requestId: number;
  prompt: string;
}

export interface ResponseMetrics {
  totalDuration: number;      // ns
  loadDuration: number;       // ns
  promptEvalCount: number;
  promptEvalDuration: number; // ns
  evalCount: number;
  evalDuration: number;       // ns
  /** 'stop' | 'length' | ... from Ollama. */
  doneReason: string;
  /** Context window actually loaded by Ollama (from /api/ps), 0 when unknown. */
  contextLength: number;
}

interface AiEventBase {
  tabId: string;
  requestId: number;
}

export type AiEvent =
  | (AiEventBase & { type: 'chunk'; text: string })
  | (AiEventBase & { type: 'thinking'; text: string })
  | (AiEventBase & { type: 'tool-call'; name: string; args: Record<string, unknown> })
  | (AiEventBase & { type: 'tool-result'; name: string; preview: string; ok: boolean })
  | (AiEventBase & { type: 'done'; metrics: ResponseMetrics | null })
  | (AiEventBase & { type: 'error'; message: string });

// ---------- Main -> renderer app commands (menus, shortcuts) ----------

export type AppCommand =
  | { type: 'new-tab' }
  | { type: 'new-chat-tab' }
  | { type: 'close-tab' }
  | { type: 'next-tab' }
  | { type: 'prev-tab' }
  | { type: 'goto-tab'; index: number }   // 0-based
  | { type: 'toggle-ai' }
  | { type: 'copy' }
  | { type: 'paste'; text: string }
  | { type: 'select-all' }
  | { type: 'clear' }
  | { type: 'zoom'; delta: 1 | -1 | 0 }    // 0 = reset to config size
  | { type: 'open-settings' };

// ---------- The API exposed on window.electronAPI by the preload ----------

export type Unsubscribe = () => void;

export interface ElectronAPI {
  /** process.platform of the host (synchronous, captured in preload). */
  platform: string;

  // PTY
  ptyWrite(tabId: string, data: string): void;
  ptyResize(tabId: string, cols: number, rows: number): void;
  onPtyData(cb: (tabId: string, data: string) => void): Unsubscribe;
  onPtyExit(cb: (tabId: string, exitCode: number) => void): Unsubscribe;
  /** Report a cwd learned from OSC 7. */
  reportCwd(tabId: string, cwd: string): void;

  // Tabs
  tabCreate(tabId: string, opts?: TabCreateOptions): Promise<TabCreateResult>;
  tabCreateChat(tabId: string): void;
  tabClose(tabId: string): void;

  // AI
  aiQuery(req: InlineQueryRequest): void;
  chatQuery(req: ChatQueryRequest): void;
  /** Abort the running query of a tab (no-op when idle). */
  aiCancel(tabId: string): void;
  /** Forget a chat tab's conversation history (used by "Clear"). */
  chatReset(tabId: string): void;
  onAiEvent(cb: (evt: AiEvent) => void): Unsubscribe;

  // Filesystem completion for the inline prompt
  fsComplete(tabId: string, partial: string): Promise<string[]>;

  // App
  getAppInfo(): Promise<AppInfo>;
  /** Open an http(s)/mailto URL in the system browser (validated in main). */
  openExternal(url: string): void;
  onAppCommand(cb: (cmd: AppCommand) => void): Unsubscribe;

  // Config
  configGet(): Promise<ResolvedConfig>;
  configGetTheme(): Promise<ThemeColors>;
  configOpen(): Promise<ConfigOpenResult>;
  configSaveModel(model: string): Promise<ResolvedConfig>;
  /** Fired when config.conf or the active theme file changes on disk. */
  onConfigChanged(cb: (config: ResolvedConfig, theme: ThemeColors) => void): Unsubscribe;

  // Ollama
  ollamaListModels(): Promise<ModelListResult>;
  ollamaShowModel(name: string): Promise<ModelDetails | null>;
}

// ---------- IPC channel names (single place) ----------

export const IPC = {
  // renderer -> main (send)
  ptyWrite: 'pty:write',
  ptyResize: 'pty:resize',
  ptyReportCwd: 'pty:report-cwd',
  tabCreateChat: 'tab:create-chat',
  tabClose: 'tab:close',
  aiQuery: 'ai:query',
  chatQuery: 'chat:query',
  aiCancel: 'ai:cancel',
  chatReset: 'chat:reset',
  openExternal: 'app:open-external',
  // renderer -> main (invoke)
  tabCreate: 'tab:create',
  fsComplete: 'fs:complete',
  appInfo: 'app:info',
  configGet: 'config:get',
  configGetTheme: 'config:get-theme',
  configOpen: 'config:open',
  configSaveModel: 'config:save-model',
  ollamaListModels: 'ollama:list-models',
  ollamaShowModel: 'ollama:show-model',
  // main -> renderer
  ptyData: 'pty:data',
  ptyExit: 'pty:exit',
  aiEvent: 'ai:event',
  appCommand: 'app:command',
  configChanged: 'config:changed',
} as const;
