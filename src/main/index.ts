// ============================================================
// ELECTRON MAIN PROCESS — entry point & app lifecycle
//
// Startup order matters:
//   1. './env' is imported FIRST so LAUNCH_ENV captures the
//      environment before Electron/Chromium modify it.
//   2. Before 'ready': on Linux the Chromium profile moves out of
//      the config dir into $XDG_CACHE_HOME/open-os-cli.
//   3. On 'ready': config, permission handlers, IPC handlers, then
//      the window, then the config file watcher.
//
// Single-window terminal: the app quits when its window closes, on
// macOS too (like Alacritty/Ghostty defaults). 'will-quit' kills
// every shell and aborts every AI request.
// ============================================================

import { LAUNCH_ENV } from './env';
import { app } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IPC } from '../shared/types';
import { disposeAll } from './ai';
import { invalidateModelCache } from './ollama';
import { CONFIG_DIR, getConfig, initConfig, watchConfig } from './config';
import { registerIpc } from './ipc';
import { killAll, setPtySender } from './pty';
import { applyKeybindings, createWindow, installPermissionHandlers, send, setRendererGoneHandler } from './window';

/** Chromium profile entries that older versions left in the config dir (Linux). */
const LEGACY_CHROMIUM_ENTRIES = [
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'blob_storage',
  'Crashpad', 'Local Storage', 'Session Storage', 'Shared Dictionary', 'SharedStorage',
  'Trust Tokens', 'Trust Tokens-journal', 'Network Persistent State', 'Preferences', 'Dictionaries',
];

/**
 * Linux: Electron's default userData is $XDG_CONFIG_HOME/<name>, which
 * mixed Chromium caches into the user's config dir. Move it to the
 * cache dir. Returns the old location for a one-time cleanup.
 */
function relocateUserData(): string | null {
  if (process.platform !== 'linux') return null;
  const oldDir = app.getPath('userData');
  const cacheHome =
    LAUNCH_ENV.XDG_CACHE_HOME && path.isAbsolute(LAUNCH_ENV.XDG_CACHE_HOME)
      ? LAUNCH_ENV.XDG_CACHE_HOME
      : path.join(os.homedir(), '.cache');
  const newDir = path.join(cacheHome, 'open-os-cli');
  app.setPath('userData', newDir);
  return oldDir === newDir ? null : oldDir;
}

/** Best-effort removal of the allowlisted Chromium leftovers; never touches config files or themes. */
function cleanLegacyChromiumData(dirs: string[]): void {
  for (const dir of new Set(dirs)) {
    for (const name of LEGACY_CHROMIUM_ENTRIES) {
      fs.promises.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

process.on('unhandledRejection', (reason) => console.error('[main] unhandled rejection:', reason));

const legacyUserData = relocateUserData();
if (process.platform === 'win32') app.setAppUserModelId('com.open-os.cli');

let stopWatching: (() => void) | null = null;

app.whenReady().then(() => {
  initConfig(app.getVersion());
  const config = getConfig();

  installPermissionHandlers();
  setPtySender(send);
  setRendererGoneHandler(() => {
    killAll();
    disposeAll();
  });
  registerIpc();
  createWindow(config);

  stopWatching = watchConfig((next, prev) => {
    if (next.config.model !== prev.config.model || next.config.ollama.host !== prev.config.ollama.host) {
      invalidateModelCache();
    }
    applyKeybindings(next.config);
    send(IPC.configChanged, next.config, next.theme);
  });

  if (legacyUserData) cleanLegacyChromiumData([legacyUserData, CONFIG_DIR]);
}).catch((err: unknown) => {
  console.error('[main] startup failed:', err);
  app.quit();
});

app.on('window-all-closed', () => app.quit());

app.on('will-quit', () => {
  stopWatching?.();
  stopWatching = null;
  killAll();
  disposeAll();
});
