// ============================================================
// IPC
//
// Every ipcMain registration lives here. Each handler validates
// its payload (types, tab-id format, length caps) and the sender
// (our own file:// page) and ignores anything malformed, so a bad
// message can never throw inside the main process. Work is
// delegated to pty.ts (terminals), ai.ts / ollama.ts (AI) and
// config.ts; results go back through window.ts's safe sender.
// ============================================================

import { app, ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  IPC,
  type AppInfo,
  type ChatQueryRequest,
  type ConfigOpenResult,
  type InlineQueryRequest,
  type ModelDetails,
  type ModelListResult,
  type ResolvedConfig,
  type TabCreateOptions,
  type TabCreateResult,
  type ThemeColors,
} from '../shared/types';
import { cancelQuery, disposeAiTab, resetChat, startChatQuery, startInlineQuery, type Emit } from './ai';
import { invalidateModelCache, listModels, showModel } from './ollama';
import { CONFIG_FILE, ensureConfigFile, getConfig, getTheme, saveConfigKey } from './config';
import { LAUNCH_ENV } from './env';
import { createTerminal, getTabCwd, killTab, reportCwd, resizePty, writePty } from './pty';
import { completionTarget, isLocalAbsolutePath, shellQuote, which } from './shell';
import { openExternalSafe, send } from './window';

const MAX_PROMPT = 20_000;
const MAX_CONTEXT = 20_000;
const MAX_PTY_WRITE = 1024 * 1024;
const MAX_PARTIAL = 4096;
const MAX_PATH = 4096;
const MAX_URL = 8192;
const MAX_MODEL_NAME = 256;
const MAX_COMPLETIONS = 200;

// ---------- validation ----------

const isTabId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,9}$/.test(v);
const isRequestId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isString = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isModelName = (v: unknown): v is string =>
  isString(v, MAX_MODEL_NAME) && v.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(v);

/** Only our own page (loaded from file://) may talk to main. */
function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return event.senderFrame?.url.startsWith('file://') ?? false;
}

function on(channel: string, handler: (...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    if (!fromApp(event)) return;
    try {
      handler(...args);
    } catch (err) {
      console.error(`[ipc] ${channel} failed:`, err);
    }
  });
}

/** Registers an invoke handler; `fallback` answers rejected senders and failures. */
function handle<T>(channel: string, fallback: () => T, handler: (...args: unknown[]) => T | Promise<T>): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    if (!fromApp(event)) return fallback();
    try {
      return await handler(...args);
    } catch (err) {
      console.error(`[ipc] ${channel} failed:`, err);
      return fallback();
    }
  });
}

const emit: Emit = (evt) => send(IPC.aiEvent, evt);

// ---------- helpers ----------

/** Tab-completion candidates for a partial path typed in the inline prompt. */
async function completePath(tabId: string, partial: string): Promise<string[]> {
  if (partial === '~') return ['~/'];
  const home = os.homedir();
  const cwd = (await getTabCwd(tabId)) ?? home;
  const { dir, prefix } = completionTarget(partial, cwd, home);
  if (!isLocalAbsolutePath(dir)) return []; // never touch UNC/network paths
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const matches = entries
    .filter((e) => e.name.startsWith(prefix))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, MAX_COMPLETIONS);
  return Promise.all(
    matches.map(async (e) => {
      let isDir = e.isDirectory();
      if (!isDir && e.isSymbolicLink()) {
        isDir = (await fs.promises.stat(path.join(dir, e.name)).catch(() => null))?.isDirectory() ?? false;
      }
      return isDir ? `${e.name}/` : e.name;
    }),
  );
}

/** Spawns a detached GUI program; resolves false if it could not be started. */
function launchDetached(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

/**
 * Opens config.conf for editing. With $VISUAL/$EDITOR (not on Windows)
 * the renderer opens it in a new terminal tab; otherwise the platform's
 * text editor is used, falling back to a terminal editor on Linux.
 */
async function openConfigFile(): Promise<ConfigOpenResult> {
  try {
    ensureConfigFile();
  } catch (err) {
    // An existing but unwritable config can still be opened for viewing.
    if (!fs.existsSync(CONFIG_FILE)) {
      return { mode: 'error', error: `Cannot create ${CONFIG_FILE}: ${(err as Error).message}` };
    }
    console.warn('[config] ensureConfigFile failed:', (err as Error).message);
  }
  const file = CONFIG_FILE;
  const editor = (LAUNCH_ENV.VISUAL || LAUNCH_ENV.EDITOR || '').trim();
  if (editor && process.platform !== 'win32') {
    return { mode: 'terminal', command: `${editor} ${shellQuote(file)}` };
  }

  if (process.platform === 'darwin') {
    if (await launchDetached('open', ['-t', file])) return { mode: 'external' };
  } else if (process.platform === 'win32') {
    if (await launchDetached('notepad.exe', [file])) return { mode: 'external' };
  }

  const error = await shell.openPath(file);
  if (!error) return { mode: 'external' };
  if (process.platform === 'linux') {
    const fallback = which('nano') ? 'nano' : which('vi') ? 'vi' : null;
    if (fallback) return { mode: 'terminal', command: `${fallback} ${shellQuote(file)}` };
  }
  return { mode: 'error', error: `Cannot open ${file}: ${error}` };
}

function windowsBuildNumber(): number {
  if (process.platform !== 'win32') return 0;
  return Number(os.release().split('.')[2]) || 0;
}

function appInfo(): AppInfo {
  return {
    version: app.getVersion(),
    platform: process.platform,
    windowsBuildNumber: windowsBuildNumber(),
    accessibilitySupport: app.isAccessibilitySupportEnabled(),
  };
}

// ---------- registration ----------

/** Registers every IPC handler. Call once, before the window is created. */
export function registerIpc(): void {
  // --- PTY ---
  on(IPC.ptyWrite, (tabId, data) => {
    if (isTabId(tabId) && isString(data, MAX_PTY_WRITE)) writePty(tabId, data);
  });
  on(IPC.ptyResize, (tabId, cols, rows) => {
    if (isTabId(tabId) && typeof cols === 'number' && typeof rows === 'number') resizePty(tabId, cols, rows);
  });
  on(IPC.ptyReportCwd, (tabId, cwd) => {
    if (isTabId(tabId) && isString(cwd, MAX_PATH) && isLocalAbsolutePath(cwd)) reportCwd(tabId, cwd);
  });

  // --- Tabs ---
  handle<TabCreateResult>(IPC.tabCreate, () => ({ ok: false, error: 'Could not create the tab' }), (tabId, opts) => {
    if (!isTabId(tabId)) return { ok: false, error: 'Invalid tab id' };
    const options: TabCreateOptions = {};
    if (isObject(opts) && isTabId(opts.inheritCwdFromTabId)) options.inheritCwdFromTabId = opts.inheritCwdFromTabId;
    return createTerminal(tabId, options);
  });
  on(IPC.tabCreateChat, (tabId) => {
    if (isTabId(tabId)) resetChat(tabId);
  });
  on(IPC.tabClose, (tabId) => {
    if (!isTabId(tabId)) return;
    killTab(tabId);
    disposeAiTab(tabId);
  });

  // --- AI ---
  on(IPC.aiQuery, (req) => {
    if (!isObject(req) || !isTabId(req.tabId) || !isRequestId(req.requestId)) return;
    const { tabId, requestId } = req;
    if (typeof req.prompt !== 'string' || !req.prompt.trim() || req.prompt.length > MAX_PROMPT) {
      emit({ type: 'error', tabId, requestId, message: 'The request is empty or too long.' });
      return;
    }
    const context = typeof req.context === 'string' ? req.context.slice(-MAX_CONTEXT) : '';
    const cwd = isString(req.cwd, MAX_PATH) && req.cwd ? req.cwd : null;
    const query: InlineQueryRequest = { tabId, requestId, prompt: req.prompt, context, cwd };
    startInlineQuery(query, emit);
  });
  on(IPC.chatQuery, (req) => {
    if (!isObject(req) || !isTabId(req.tabId) || !isRequestId(req.requestId)) return;
    const { tabId, requestId } = req;
    if (typeof req.prompt !== 'string' || !req.prompt.trim() || req.prompt.length > MAX_PROMPT) {
      emit({ type: 'error', tabId, requestId, message: 'The message is empty or too long.' });
      return;
    }
    const query: ChatQueryRequest = { tabId, requestId, prompt: req.prompt };
    startChatQuery(query, emit);
  });
  on(IPC.aiCancel, (tabId) => {
    if (isTabId(tabId)) cancelQuery(tabId);
  });
  on(IPC.chatReset, (tabId) => {
    if (isTabId(tabId)) resetChat(tabId);
  });

  // --- Inline prompt path completion ---
  handle<string[]>(IPC.fsComplete, () => [], (tabId, partial) => {
    if (!isTabId(tabId) || !isString(partial, MAX_PARTIAL)) return [];
    return completePath(tabId, partial);
  });

  // --- App ---
  handle<AppInfo>(IPC.appInfo, appInfo, appInfo);
  on(IPC.openExternal, (url) => {
    if (isString(url, MAX_URL)) openExternalSafe(url);
  });

  // --- Config ---
  handle<ResolvedConfig>(IPC.configGet, getConfig, getConfig);
  handle<ThemeColors>(IPC.configGetTheme, getTheme, getTheme);
  handle<ConfigOpenResult>(IPC.configOpen, () => ({ mode: 'error', error: 'Could not open the settings file' }), openConfigFile);
  // Not via handle(): a failed write must reject so the renderer can tell the
  // user, instead of silently getting the unchanged config back.
  ipcMain.handle(IPC.configSaveModel, (event, model: unknown) => {
    if (!fromApp(event)) throw new Error('forbidden');
    if (!isModelName(model)) throw new Error('invalid model name');
    try {
      const config = saveConfigKey('model', model.trim());
      invalidateModelCache();
      return config;
    } catch (err) {
      console.error(`[ipc] ${IPC.configSaveModel} failed:`, err);
      throw err;
    }
  });

  // --- Ollama ---
  handle<ModelListResult>(IPC.ollamaListModels, () => ({ ok: false, error: 'Could not list models' }), listModels);
  handle<ModelDetails | null>(IPC.ollamaShowModel, () => null, (name) =>
    isModelName(name) ? showModel(name.trim()) : null,
  );
}
