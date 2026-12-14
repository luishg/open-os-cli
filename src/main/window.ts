// ============================================================
// MAIN WINDOW
//
// Creates the single BrowserWindow and everything attached to it:
// security handlers (no navigation, no popups, no webviews, links
// open in the system browser, permission allowlist), the AI-trigger
// and built-in keyboard shortcuts, the application/context menus,
// crash recovery, and the safe renderer sender used by all main
// modules (a no-op once the window or its renderer is gone).
// ============================================================

import { app, BrowserWindow, clipboard, session, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { IPC, type AppCommand, type ResolvedConfig } from '../shared/types';
import { getTheme } from './config';
import { DEFAULT_THEME, keybindingMatches, parseKeybindingOrDefault, shortcutFor, type ParsedKeybinding } from './config-parse';
import { installAppMenu, showContextMenu, type MenuActions } from './menu';

let mainWindow: BrowserWindow | null = null;
let aiTrigger: ParsedKeybinding = parseKeybindingOrDefault('');
/** Called when the renderer process dies (before it is reloaded). */
let onRendererGone: () => void = () => {};

/** Recent renderer crashes, to stop reloading in a crash loop. */
const crashTimes: number[] = [];
const MAX_CRASHES_PER_MINUTE = 3;

/** Sends to the renderer; silently does nothing when it cannot receive. */
export function send(channel: string, ...args: unknown[]): void {
  const w = mainWindow;
  if (!w || w.isDestroyed()) return;
  const wc = w.webContents;
  if (wc.isDestroyed() || wc.isCrashed()) return;
  try {
    wc.send(channel, ...args);
  } catch (err) {
    console.warn(`[window] send ${channel} failed:`, (err as Error).message);
  }
}

export function sendCommand(cmd: AppCommand): void {
  send(IPC.appCommand, cmd);
}

/** Reads the clipboard (async since Electron 44) and sends it as a paste command. */
function pasteFromClipboard(): void {
  clipboard
    .readText()
    .then((text) => {
      if (text) sendCommand({ type: 'paste', text });
    })
    .catch((err: unknown) => console.warn('[window] clipboard read failed:', err));
}

const menuActions: MenuActions = { command: sendCommand, paste: pasteFromClipboard };

/** Opens http(s)/mailto URLs in the system browser; everything else is ignored. */
export function openExternalSafe(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return;
  shell.openExternal(url.toString()).catch((err: unknown) => console.warn('[window] openExternal failed:', err));
}

/** Re-reads the AI trigger chord (call after config changes). */
export function applyKeybindings(config: ResolvedConfig): void {
  aiTrigger = parseKeybindingOrDefault(config.keybindings.aiTrigger);
}

/** Registers what to clean up when the renderer crashes (PTYs, AI requests). */
export function setRendererGoneHandler(handler: () => void): void {
  onRendererGone = handler;
}

/**
 * Denies every Chromium permission except clipboard writes, and
 * clipboard reads for our own file:// page (navigator.clipboard).
 */
export function installPermissionHandlers(): void {
  const allowed = (permission: string, origin: string): boolean =>
    permission === 'clipboard-sanitized-write' || (permission === 'clipboard-read' && origin.startsWith('file:'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed(permission, origin));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl ?? '')),
  );
}

function validBackground(color: string): string {
  return /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : DEFAULT_THEME.ui.background;
}

function linuxIcon(): { icon?: string } {
  if (process.platform !== 'linux') return {};
  const icon = path.join(__dirname, 'icon.png');
  return fs.existsSync(icon) ? { icon } : {};
}

function handleRendererGone(win: BrowserWindow, reason: string): void {
  console.error(`[window] renderer gone (${reason})`);
  onRendererGone();
  if (reason === 'clean-exit' || win.isDestroyed()) return;
  const now = Date.now();
  crashTimes.push(now);
  while (crashTimes.length && now - crashTimes[0] > 60_000) crashTimes.shift();
  if (crashTimes.length > MAX_CRASHES_PER_MINUTE) {
    console.error('[window] renderer keeps crashing; not reloading');
    return;
  }
  win.webContents.reload();
}

/** Creates the main window (single-window app). */
export function createWindow(config: ResolvedConfig): BrowserWindow {
  applyKeybindings(config);
  installAppMenu(app.name, menuActions);

  const win = new BrowserWindow({
    width: 960,
    height: 640,
    minWidth: 400,
    minHeight: 240,
    title: 'open-os cli',
    backgroundColor: validBackground(getTheme().ui.background),
    ...linuxIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload runs sandboxed: it may only require 'electron'.
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const wc = win.webContents;

  // Links (OSC 8, window.open, chat links) go to the system browser; never in-app.
  wc.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  // Dropped files or stray links must not replace the app page.
  wc.on('will-navigate', (event, url) => {
    if (url !== wc.getURL()) event.preventDefault();
  });
  wc.on('will-attach-webview', (event) => event.preventDefault());

  wc.on('render-process-gone', (_event, details) => handleRendererGone(win, details.reason));

  // AI trigger and built-in shortcuts are intercepted before xterm.js sees the key.
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing) return;
    if (keybindingMatches(input, aiTrigger)) {
      event.preventDefault();
      if (!input.isAutoRepeat) sendCommand({ type: 'toggle-ai' });
      return;
    }
    const action = shortcutFor(input, process.platform);
    if (!action) return;
    event.preventDefault();
    if (action.type === 'paste-clipboard') pasteFromClipboard();
    else sendCommand(action);
  });

  wc.on('context-menu', () => showContextMenu(win, menuActions));

  win.loadFile(path.join(__dirname, 'frontend', 'index.html')).catch((err: unknown) => {
    console.error('[window] failed to load UI:', err);
  });
  return win;
}
