// ============================================================
// MENUS
//
// - macOS application menu: standard App/Edit/Window menus plus
//   Shell and View menus whose items send AppCommands to the
//   renderer (Cmd+T/W/K, Cmd+C/V/A, Cmd+=/-/0, Cmd+1..9...).
//   Linux and Windows have no menu bar (shortcuts are handled in
//   window.ts before-input-event instead).
// - The right-click context menu (all platforms).
// ============================================================

import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import type { AppCommand } from '../shared/types';

/** Sends an AppCommand to the renderer (no-op when the window is gone). */
export type CommandSender = (cmd: AppCommand) => void;

export interface MenuActions {
  command: CommandSender;
  /** Reads the clipboard and sends a 'paste' command. */
  paste: () => void;
}

/** Installs the application menu: a full menu on macOS, none elsewhere. */
export function installAppMenu(appName: string, actions: MenuActions): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const cmd = (c: AppCommand) => () => actions.command(c);
  const gotoTabs: MenuItemConstructorOptions[] = Array.from({ length: 9 }, (_, i) => ({
    label: `Select Tab ${i + 1}`,
    accelerator: `Cmd+${i + 1}`,
    visible: false,
    acceleratorWorksWhenHidden: true,
    click: cmd({ type: 'goto-tab', index: i }),
  }));

  const template: MenuItemConstructorOptions[] = [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: cmd({ type: 'open-settings' }) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Shell',
      submenu: [
        { label: 'New Tab', accelerator: 'Cmd+T', click: cmd({ type: 'new-tab' }) },
        { label: 'New Chat Tab', accelerator: 'Cmd+Shift+T', click: cmd({ type: 'new-chat-tab' }) },
        { label: 'Close Tab', accelerator: 'Cmd+W', click: cmd({ type: 'close-tab' }) },
        { type: 'separator' },
        { label: 'Clear', accelerator: 'Cmd+K', click: cmd({ type: 'clear' }) },
        { type: 'separator' },
        { label: 'Next Tab', accelerator: 'Cmd+Shift+]', click: cmd({ type: 'next-tab' }) },
        { label: 'Previous Tab', accelerator: 'Cmd+Shift+[', click: cmd({ type: 'prev-tab' }) },
        ...gotoTabs,
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        // Copy/Paste/Select All go through the renderer so the terminal gets
        // bracketed paste; the renderer forwards them to text fields itself.
        { label: 'Copy', accelerator: 'Cmd+C', click: cmd({ type: 'copy' }) },
        { label: 'Paste', accelerator: 'Cmd+V', click: () => actions.paste() },
        { label: 'Select All', accelerator: 'Cmd+A', click: cmd({ type: 'select-all' }) },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Zoom In', accelerator: 'Cmd+=', click: cmd({ type: 'zoom', delta: 1 }) },
        { label: 'Zoom In', accelerator: 'Cmd+Plus', visible: false, acceleratorWorksWhenHidden: true, click: cmd({ type: 'zoom', delta: 1 }) },
        { label: 'Zoom Out', accelerator: 'Cmd+-', click: cmd({ type: 'zoom', delta: -1 }) },
        { label: 'Actual Size', accelerator: 'Cmd+0', click: cmd({ type: 'zoom', delta: 0 }) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Shows the right-click menu for the window. */
export function showContextMenu(win: BrowserWindow, actions: MenuActions): void {
  const cmd = (c: AppCommand) => () => actions.command(c);
  Menu.buildFromTemplate([
    { label: 'New Tab', click: cmd({ type: 'new-tab' }) },
    { label: 'New Chat Tab', click: cmd({ type: 'new-chat-tab' }) },
    { type: 'separator' },
    { label: 'Copy', click: cmd({ type: 'copy' }) },
    { label: 'Paste', click: () => actions.paste() },
    { label: 'Select All', click: cmd({ type: 'select-all' }) },
    { type: 'separator' },
    { label: 'Clear', click: cmd({ type: 'clear' }) },
    { type: 'separator' },
    { label: 'Settings', click: cmd({ type: 'open-settings' }) },
  ]).popup({ window: win });
}
