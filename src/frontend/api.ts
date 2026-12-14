// ============================================================
// Typed access to the preload bridge (window.electronAPI) and the
// host platform. The renderer never talks to Node, Ollama or the
// file system directly: everything goes through this object, whose
// shape is the shared IPC contract in src/shared/types.ts.
// ============================================================

import type { ElectronAPI } from '../shared/types';

export const api: ElectronAPI = (window as unknown as { electronAPI: ElectronAPI }).electronAPI;

export const platform = api.platform;
export const isWin = platform === 'win32';
export const isMac = platform === 'darwin';
