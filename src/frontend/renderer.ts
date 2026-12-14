// ============================================================
// RENDERER ENTRY — runs in the sandboxed Electron page.
//
// Wires IPC events (PTY data/exit, AI events, app commands from menus
// and shortcuts, live config reloads) to the tab modules and boots the
// first terminal tab. The renderer never talks to Ollama, Node or the
// file system directly; everything goes through window.electronAPI.
//
// Modules:
//   state.ts        tab types, registry, cached config
//   tabs.ts         tab bar, switching, closing
//   terminal-tab.ts xterm + PTY lifecycle      keyboard.ts  terminal keys
//   inline-mode.ts  inline AI state machine    inline-parse.ts / context-capture.ts (pure)
//   chat-tab.ts     chat tabs                  chat-render.ts / markdown.ts (pure)
//   panel.ts        model panel                hint-bar.ts  bottom strip
//   config-apply.ts theme/font/zoom            fit.ts       terminal sizing
// ============================================================

import type { AppCommand, AiEvent, ConfigOpenResult, ResolvedConfig, ThemeColors } from '../shared/types';
import { api } from './api';
import { clearChat, handleChatAiEvent, openChatTab, pasteIntoChat, refreshAllChatModelInfo, stopChat } from './chat-tab';
import { applyConfigToAll, zoom } from './config-apply';
import { watchLayout } from './fit';
import { flashHint, updateHintBar } from './hint-bar';
import { enterInlineMode, handleInlineAiEvent, leaveInlineMode } from './inline-mode';
import { copyText } from './keyboard';
import { closePanel, initPanel, isPanelOpen, openPanel, refreshPanel } from './panel';
import { app, currentModel, getActiveTab, tabs } from './state';
import { closeTab, cycleTab, gotoTab } from './tabs';
import { clearTerminal, handlePtyData, handlePtyExit, openTerminalTab, pasteIntoTerminal } from './terminal-tab';

// ---------- settings ----------

async function openSettings(): Promise<void> {
  const result = await api.configOpen()
    .catch((err: unknown): ConfigOpenResult => ({ mode: 'error', error: err instanceof Error ? err.message : String(err) }));
  if (result.mode === 'terminal') {
    if (isPanelOpen()) closePanel();
    openTerminalTab(result.command);
  } else if (result.mode === 'error') {
    flashHint(`Could not open settings: ${result.error}`, 6000);
  }
}

// ---------- AI trigger ----------

function toggleAi(): void {
  if (isPanelOpen()) {
    closePanel();
    return;
  }
  const tab = getActiveTab();
  if (!tab) return;
  if (tab.type === 'chat') {
    if (!currentModel()) {
      openPanel();
      return;
    }
    if (!tab.inputEl.disabled) tab.inputEl.focus();
    return;
  }
  if (tab.inline.state !== 'idle') {
    leaveInlineMode(tab);
    return;
  }
  if (!currentModel()) {
    openPanel();
    return;
  }
  enterInlineMode(tab);
}

// ---------- clipboard / selection commands ----------

function isChatInput(node: Element | null): node is HTMLTextAreaElement {
  return node instanceof HTMLTextAreaElement && node.classList.contains('chat-input');
}

function copySelection(): void {
  const tab = getActiveTab();
  if (tab?.type === 'terminal') {
    if (tab.term.hasSelection()) copyText(tab.term.getSelection());
    return;
  }
  const focused = document.activeElement;
  if (isChatInput(focused)) {
    copyText(focused.value.slice(focused.selectionStart, focused.selectionEnd));
    return;
  }
  copyText(window.getSelection()?.toString() ?? '');
}

function selectAll(): void {
  const tab = getActiveTab();
  if (!tab) return;
  if (tab.type === 'terminal') {
    tab.term.selectAll();
    return;
  }
  if (isChatInput(document.activeElement)) {
    tab.inputEl.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(tab.messagesEl);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function paste(text: string): void {
  const tab = getActiveTab();
  if (!tab || !text) return;
  if (tab.type === 'terminal') pasteIntoTerminal(tab, text);
  else pasteIntoChat(tab, text);
}

function clearActive(): void {
  const tab = getActiveTab();
  if (!tab) return;
  if (tab.type === 'terminal') clearTerminal(tab);
  else clearChat(tab);
}

function handleAppCommand(cmd: AppCommand): void {
  switch (cmd.type) {
    case 'new-tab': openTerminalTab(); break;
    case 'new-chat-tab': openChatTab(); break;
    case 'close-tab': closeTab(app.activeTabId); break;
    case 'next-tab': cycleTab(1); break;
    case 'prev-tab': cycleTab(-1); break;
    case 'goto-tab': gotoTab(cmd.index); break;
    case 'toggle-ai': toggleAi(); break;
    case 'copy': copySelection(); break;
    case 'paste': paste(cmd.text); break;
    case 'select-all': selectAll(); break;
    case 'clear': clearActive(); break;
    case 'zoom': zoom(cmd.delta); break;
    case 'open-settings': void openSettings(); break;
  }
}

// ---------- IPC routing ----------

function routeAiEvent(evt: AiEvent): void {
  const tab = tabs.get(evt.tabId);
  if (!tab || tab.disposed) return;
  if (tab.type === 'terminal') handleInlineAiEvent(tab, evt);
  else handleChatAiEvent(tab, evt);
}

function onConfigChanged(config: ResolvedConfig, theme: ThemeColors): void {
  const prev = app.config;
  app.config = config;
  app.theme = theme;
  if (prev && prev.font.size !== config.font.size) app.zoomOffset = 0;
  applyConfigToAll();
  updateHintBar();
  if (prev?.model !== config.model) {
    refreshAllChatModelInfo();
    refreshPanel();
  }
}

// ---------- startup ----------

function wireUi(): void {
  // Dropping a file must never navigate the window away (that would orphan every tab).
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  // Esc stops a streaming chat answer (the input is disabled, so listen on the document).
  document.addEventListener('keydown', (e) => {
    const tab = getActiveTab();
    if (e.key === 'Escape' && tab?.type === 'chat' && tab.streaming) {
      e.preventDefault();
      stopChat(tab);
    }
  });

  (document.getElementById('tab-add') as HTMLButtonElement).addEventListener('click', () => openTerminalTab());
  (document.getElementById('tab-add-chat') as HTMLButtonElement).addEventListener('click', () => openChatTab());
  initPanel(() => void openSettings());
  watchLayout(document.getElementById('terminal-container') as HTMLDivElement);

  api.onPtyData(handlePtyData);
  api.onPtyExit(handlePtyExit);
  api.onAiEvent(routeAiEvent);
  api.onAppCommand(handleAppCommand);
  api.onConfigChanged(onConfigChanged);
}

async function start(): Promise<void> {
  wireUi();
  const [info, config, theme] = await Promise.all([
    api.getAppInfo().catch(() => null),
    api.configGet().catch(() => null),
    api.configGetTheme().catch(() => null),
  ]);
  if (info) app.info = info;
  // A config/theme that changed on disk while we were loading wins.
  app.config ??= config;
  app.theme ??= theme;
  applyConfigToAll();
  updateHintBar();
  openTerminalTab();
}

void start();
