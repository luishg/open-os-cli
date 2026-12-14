// ============================================================
// Applies the cached config/theme: CSS custom properties for the UI,
// xterm options for terminal tabs, inline styles for chat panes, and
// the session-only font zoom (Ctrl/Cmd +/-/0).
// ============================================================

import type { ITerminalOptions } from '@xterm/xterm';
import type { ThemeColors } from '../shared/types';
import { clamp, withMonospaceFallback } from './format';
import { fitActiveTab } from './fit';
import { app, tabs, type Tab } from './state';

const MIN_FONT = 6;
const MAX_FONT = 72;
const DEFAULT_FONT_SIZE = 14;

function effectiveFontSize(): number {
  return clamp((app.config?.font.size ?? DEFAULT_FONT_SIZE) + app.zoomOffset, MIN_FONT, MAX_FONT);
}

/** xterm options derived from the config (used at construction and on reload). */
export function terminalOptionsFromConfig(): ITerminalOptions {
  const cfg = app.config;
  const opts: ITerminalOptions = { fontSize: effectiveFontSize() };
  if (cfg) {
    opts.fontFamily = withMonospaceFallback(cfg.font.family);
    opts.cursorBlink = cfg.cursor.blink;
    opts.cursorStyle = cfg.cursor.style;
    opts.scrollback = cfg.window.scrollback;
  }
  if (app.theme) opts.theme = { ...app.theme.terminal };
  return opts;
}

function applyUiTheme(theme: ThemeColors): void {
  const root = document.documentElement.style;
  root.setProperty('--body-bg', theme.ui.background);
  root.setProperty('--panel-bg', theme.ui.panelBackground);
  root.setProperty('--panel-border', theme.ui.panelBorder);
  root.setProperty('--panel-header-bg', theme.ui.panelHeaderBackground);
  root.setProperty('--hint-bar-bg', theme.ui.hintBarBackground);
  root.setProperty('--hint-bar-color', theme.ui.hintBarColor);
  root.setProperty('--accent', theme.ui.accent);
}

export function applyConfigToTab(tab: Tab): void {
  const cfg = app.config;
  if (cfg) {
    const p = cfg.window.padding;
    tab.paneEl.style.padding = `${p.top}px ${p.right}px ${p.bottom}px ${p.left}px`;
  }
  if (tab.type === 'chat') {
    if (cfg) tab.paneEl.style.fontFamily = withMonospaceFallback(cfg.font.family);
    tab.paneEl.style.fontSize = `${effectiveFontSize()}px`;
    if (app.theme) {
      tab.paneEl.style.color = app.theme.terminal.foreground;
      tab.paneEl.style.background = app.theme.terminal.background;
    }
    return;
  }
  // Only assign changed values: font changes make xterm re-measure.
  const o = tab.term.options;
  const size = effectiveFontSize();
  if (o.fontSize !== size) o.fontSize = size;
  if (cfg) {
    const family = withMonospaceFallback(cfg.font.family);
    if (o.fontFamily !== family) o.fontFamily = family;
    if (o.cursorBlink !== cfg.cursor.blink) o.cursorBlink = cfg.cursor.blink;
    if (o.cursorStyle !== cfg.cursor.style) o.cursorStyle = cfg.cursor.style;
    if (o.scrollback !== cfg.window.scrollback) o.scrollback = cfg.window.scrollback;
  }
  if (app.theme) o.theme = { ...app.theme.terminal };
}

export function applyConfigToAll(): void {
  if (app.theme) applyUiTheme(app.theme);
  for (const tab of tabs.values()) applyConfigToTab(tab);
  fitActiveTab();
}

/** Font zoom for every tab: +1 / -1 px, 0 = back to the configured size. Not persisted. */
export function zoom(delta: 1 | -1 | 0): void {
  const base = app.config?.font.size ?? DEFAULT_FONT_SIZE;
  const target = delta === 0 ? base : clamp(effectiveFontSize() + delta, MIN_FONT, MAX_FONT);
  app.zoomOffset = target - base;
  const size = effectiveFontSize();
  for (const tab of tabs.values()) {
    if (tab.type === 'terminal') tab.term.options.fontSize = size;
    else tab.paneEl.style.fontSize = `${size}px`;
  }
  fitActiveTab();
}
