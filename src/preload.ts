// ============================================================
// ELECTRON PRELOAD
//
// Bridge between main and the renderer: exposes the typed
// ElectronAPI (src/shared/types.ts) on window.electronAPI via
// contextBridge. The renderer never touches Node or Electron.
//
// This script runs SANDBOXED: it may only require 'electron'.
// Anything else it imports must be bundled by esbuild (the IPC
// channel table from the shared contract is).
// ============================================================

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type AiEvent, type AppCommand, type ElectronAPI, type ResolvedConfig, type ThemeColors, type Unsubscribe } from './shared/types';

/** Adds a listener and returns the function that removes it (the raw event never reaches the renderer). */
function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A));
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

/** Max chars per pty:write message (main rejects anything over 1 MiB). */
const PTY_WRITE_CHUNK = 256 * 1024;

/** Sends a (possibly huge) paste in slices, never splitting a surrogate pair. */
function sendPtyWrite(tabId: string, data: string): void {
  let i = 0;
  while (i < data.length) {
    let end = Math.min(i + PTY_WRITE_CHUNK, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--;
    ipcRenderer.send(IPC.ptyWrite, tabId, data.slice(i, end));
    i = end;
  }
}

const api: ElectronAPI = {
  platform: process.platform,

  // PTY
  ptyWrite: (tabId, data) => sendPtyWrite(tabId, data),
  ptyResize: (tabId, cols, rows) => ipcRenderer.send(IPC.ptyResize, tabId, cols, rows),
  onPtyData: (cb) => subscribe<[string, string]>(IPC.ptyData, cb),
  onPtyExit: (cb) => subscribe<[string, number]>(IPC.ptyExit, cb),
  reportCwd: (tabId, cwd) => ipcRenderer.send(IPC.ptyReportCwd, tabId, cwd),

  // Tabs
  tabCreate: (tabId, opts) => ipcRenderer.invoke(IPC.tabCreate, tabId, opts ?? {}),
  tabCreateChat: (tabId) => ipcRenderer.send(IPC.tabCreateChat, tabId),
  tabClose: (tabId) => ipcRenderer.send(IPC.tabClose, tabId),

  // AI
  aiQuery: (req) => ipcRenderer.send(IPC.aiQuery, req),
  chatQuery: (req) => ipcRenderer.send(IPC.chatQuery, req),
  aiCancel: (tabId) => ipcRenderer.send(IPC.aiCancel, tabId),
  chatReset: (tabId) => ipcRenderer.send(IPC.chatReset, tabId),
  onAiEvent: (cb) => subscribe<[AiEvent]>(IPC.aiEvent, cb),

  // Filesystem completion
  fsComplete: (tabId, partial) => ipcRenderer.invoke(IPC.fsComplete, tabId, partial),

  // App
  getAppInfo: () => ipcRenderer.invoke(IPC.appInfo),
  openExternal: (url) => ipcRenderer.send(IPC.openExternal, url),
  onAppCommand: (cb) => subscribe<[AppCommand]>(IPC.appCommand, cb),

  // Config
  configGet: () => ipcRenderer.invoke(IPC.configGet),
  configGetTheme: () => ipcRenderer.invoke(IPC.configGetTheme),
  configOpen: () => ipcRenderer.invoke(IPC.configOpen),
  configSaveModel: (model) => ipcRenderer.invoke(IPC.configSaveModel, model),
  onConfigChanged: (cb) => subscribe<[ResolvedConfig, ThemeColors]>(IPC.configChanged, cb),

  // Ollama
  ollamaListModels: () => ipcRenderer.invoke(IPC.ollamaListModels),
  ollamaShowModel: (name) => ipcRenderer.invoke(IPC.ollamaShowModel, name),
};

contextBridge.exposeInMainWorld('electronAPI', api);
