// ============================================================
// Chat tabs: a DOM conversation with the configured model (no PTY).
//
// Each query carries a requestId; events of other ids (a stopped or
// superseded query) are ignored. While streaming, the input is
// disabled and the hidden Send button becomes a visible "Stop" button
// (Esc also stops). Re-renders are coalesced per animation frame and
// only auto-scroll when the user is already near the bottom.
// ============================================================

import type { AiEvent, ResponseMetrics } from '../shared/types';
import { api } from './api';
import { renderMetricsHtml, renderModelInfoBarHtml, renderSegmentsHtml, type ChatSegment } from './chat-render';
import { applyConfigToTab } from './config-apply';
import { copyText } from './keyboard';
import { escapeHtml } from './markdown';
import { aiTriggerLabel, app, currentModel, nextRequestId, nextTabId, tabs, type ChatTab } from './state';
import { createTabDom, registerTab, switchToTab } from './tabs';
import { chatWelcomeHtml, type OllamaStatus } from './welcome';

const MAX_PROMPT = 20_000;
const STICK_TO_BOTTOM_PX = 40;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function nearBottom(container: HTMLElement): boolean {
  return container.scrollHeight - container.scrollTop - container.clientHeight < STICK_TO_BOTTOM_PX;
}

function createChatTab(): ChatTab {
  const id = nextTabId();
  const title = `Chat ${id}`;
  const { tabEl, titleEl, paneEl } = createTabDom(id, title, 'terminal-pane chat-pane');

  const messagesEl = el('div', 'chat-messages');
  const inputRow = el('div', 'chat-input-row');
  const promptEl = el('span', 'chat-input-prompt');
  promptEl.textContent = '>';
  const inputEl = el('textarea', 'chat-input');
  inputEl.placeholder = 'Type a message...';
  inputEl.rows = 1;
  const sendBtn = el('button', 'chat-send');
  sendBtn.type = 'button';
  sendBtn.textContent = 'Send';
  inputRow.append(promptEl, inputEl, sendBtn);
  const modelInfoEl = el('div', 'chat-model-info');
  paneEl.append(messagesEl, inputRow, modelInfoEl);

  const tab: ChatTab = {
    type: 'chat', id, tabEl, titleEl, paneEl, title, disposed: false, timers: new Set(),
    messagesEl, inputEl, sendBtn, modelInfoEl, streamEl: null, segments: [], requestId: 0,
    streaming: false, renderPending: false, modelContextLength: 0, modelInfoToken: 0,
    activate: () => {
      if (!inputEl.disabled) inputEl.focus();
    },
    dispose: () => {
      tab.disposed = true;
      if (tab.streaming) api.aiCancel(id);
    },
  };

  inputEl.addEventListener('keydown', (e) => {
    // Enter sends, Shift+Enter is a newline; Enter that confirms an IME composition is ignored.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      sendChatMessage(tab);
    }
  });
  inputEl.addEventListener('input', () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 150)}px`;
  });
  sendBtn.addEventListener('click', () => {
    if (tab.streaming) stopChat(tab);
    else sendChatMessage(tab);
  });
  messagesEl.addEventListener('click', (e) => onMessagesClick(e));
  messagesEl.addEventListener('auxclick', (e) => {
    if (e.target instanceof Element && e.target.closest('a')) e.preventDefault();
  });

  api.tabCreateChat(id);
  applyConfigToTab(tab);
  registerTab(tab);
  return tab;
}

/** Links open in the system browser (validated by main); code blocks have a Copy button. */
function onMessagesClick(e: MouseEvent): void {
  if (!(e.target instanceof Element)) return;
  const link = e.target.closest('a');
  if (link) {
    e.preventDefault();
    const href = link.getAttribute('data-href');
    if (href) api.openExternal(href);
    return;
  }
  const copyBtn = e.target.closest('button.chat-code-copy');
  if (copyBtn instanceof HTMLButtonElement) {
    const code = copyBtn.parentElement?.querySelector('code')?.textContent ?? '';
    copyText(code);
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
  }
}

async function showChatWelcome(tab: ChatTab): Promise<void> {
  const pre = el('pre', 'chat-welcome');
  const render = (status: OllamaStatus | null): void => {
    pre.innerHTML = chatWelcomeHtml(app.info.version, currentModel(), status, aiTriggerLabel());
  };
  render(null);
  tab.messagesEl.prepend(pre);
  const status = await api.ollamaListModels()
    .then((r): OllamaStatus => ({ running: r.ok, hasModels: r.ok && r.models.length > 0 }))
    .catch((): OllamaStatus => ({ running: false, hasModels: false }));
  if (!tab.disposed && pre.isConnected) render(status);
}

function setStreaming(tab: ChatTab, on: boolean): void {
  tab.streaming = on;
  tab.inputEl.disabled = on;
  tab.sendBtn.textContent = on ? 'Stop' : 'Send';
  tab.sendBtn.title = on ? 'Stop generating (Esc)' : 'Send (Enter)';
  tab.sendBtn.classList.toggle('stop', on);
  if (!on && tab.id === app.activeTabId) tab.inputEl.focus();
}

function appendMessage(tab: ChatTab, className: string, label: string): HTMLDivElement {
  const msg = el('div', `chat-msg ${className}`);
  const labelEl = el('div', 'chat-msg-label');
  labelEl.textContent = label;
  const content = el('div', 'chat-msg-content');
  msg.append(labelEl, content);
  tab.messagesEl.appendChild(msg);
  return content;
}

function sendChatMessage(tab: ChatTab): void {
  if (tab.streaming) return;
  const prompt = tab.inputEl.value.trim();
  if (!prompt) return;
  if (prompt.length > MAX_PROMPT) {
    appendMessage(tab, 'chat-msg-error', 'Error').textContent =
      `Message too long (${prompt.length.toLocaleString()} characters, max ${MAX_PROMPT.toLocaleString()}).`;
    return;
  }

  tab.segments = [];
  tab.requestId = nextRequestId();
  appendMessage(tab, 'chat-msg-user', 'You').textContent = prompt;
  tab.streamEl = appendMessage(tab, 'chat-msg-assistant', currentModel() ?? 'Assistant');
  setStreaming(tab, true);
  renderStreaming(tab);
  tab.messagesEl.scrollTop = tab.messagesEl.scrollHeight;
  tab.inputEl.value = '';
  tab.inputEl.style.height = 'auto';

  api.chatQuery({ tabId: tab.id, requestId: tab.requestId, prompt });
}

function renderStreaming(tab: ChatTab): void {
  if (!tab.streamEl) return;
  const stick = nearBottom(tab.messagesEl);
  tab.streamEl.innerHTML = renderSegmentsHtml(tab.segments, true) + '<span class="chat-streaming-cursor"></span>';
  if (stick) tab.messagesEl.scrollTop = tab.messagesEl.scrollHeight;
}

function scheduleRender(tab: ChatTab): void {
  if (tab.renderPending) return;
  tab.renderPending = true;
  requestAnimationFrame(() => {
    tab.renderPending = false;
    if (!tab.disposed) renderStreaming(tab);
  });
}

/** Final render of the assistant bubble; ends the streaming state. */
function finishStream(tab: ChatTab, metrics: ResponseMetrics | null, trailerHtml: string): void {
  if (tab.streamEl) {
    const stick = nearBottom(tab.messagesEl);
    const body = trailerHtml && tab.segments.length === 0 ? '' : renderSegmentsHtml(tab.segments, false);
    tab.streamEl.innerHTML = body + renderMetricsHtml(metrics, tab.modelContextLength) + trailerHtml;
    if (stick) tab.messagesEl.scrollTop = tab.messagesEl.scrollHeight;
  }
  tab.streamEl = null;
  tab.segments = [];
  tab.requestId = 0;
  setStreaming(tab, false);
}

export function stopChat(tab: ChatTab): void {
  if (!tab.streaming) return;
  api.aiCancel(tab.id);
  finishStream(tab, null, '<div class="chat-stopped">[stopped]</div>');
}

function appendSegmentText(segments: ChatSegment[], type: 'text' | 'thinking', text: string): void {
  const last = segments[segments.length - 1];
  if (last && last.type === type) last.content += text;
  else segments.push({ type, content: text });
}

export function handleChatAiEvent(tab: ChatTab, evt: AiEvent): void {
  if (!tab.streaming || evt.requestId !== tab.requestId) return;
  switch (evt.type) {
    case 'chunk':
      appendSegmentText(tab.segments, 'text', evt.text);
      break;
    case 'thinking':
      appendSegmentText(tab.segments, 'thinking', evt.text);
      break;
    case 'tool-call':
      tab.segments.push({ type: 'tool-call', name: evt.name, args: evt.args });
      break;
    case 'tool-result':
      tab.segments.push({ type: 'tool-result', name: evt.name, content: evt.preview, ok: evt.ok });
      break;
    case 'done':
      finishStream(tab, evt.metrics, '');
      return;
    case 'error':
      finishStream(tab, null, `<div class="chat-msg-error">[Error] ${escapeHtml(evt.message)}</div>`);
      return;
  }
  scheduleRender(tab);
}

/** Reloads the model info bar (model name, size, capabilities, max context). */
async function refreshChatModelInfo(tab: ChatTab): Promise<void> {
  const token = ++tab.modelInfoToken;
  const model = currentModel();
  tab.modelContextLength = 0;
  tab.modelInfoEl.innerHTML = renderModelInfoBarHtml(model, null);
  if (!model) return;
  const details = await api.ollamaShowModel(model).catch(() => null);
  if (tab.disposed || token !== tab.modelInfoToken) return;
  tab.modelContextLength = details?.contextLength ?? 0;
  tab.modelInfoEl.innerHTML = renderModelInfoBarHtml(model, details);
}

export function refreshAllChatModelInfo(): void {
  for (const tab of tabs.values()) {
    if (tab.type === 'chat') void refreshChatModelInfo(tab);
  }
}

/** Clear: removes the transcript and forgets the conversation history in main. */
export function clearChat(tab: ChatTab): void {
  if (tab.streaming) {
    api.aiCancel(tab.id);
    tab.streamEl = null;
    tab.segments = [];
    tab.requestId = 0;
    setStreaming(tab, false);
  }
  tab.messagesEl.textContent = '';
  api.chatReset(tab.id);
}

/** Inserts text at the caret of the chat input (menu / shortcut paste). */
export function pasteIntoChat(tab: ChatTab, text: string): void {
  const input = tab.inputEl;
  if (input.disabled) return;
  input.focus();
  // execCommand records an undo step (Cmd/Ctrl+Z) and fires 'input' itself.
  if (!document.execCommand('insertText', false, text)) {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input'));
  }
}

export function openChatTab(): ChatTab {
  const tab = createChatTab();
  switchToTab(tab.id);
  void showChatWelcome(tab);
  void refreshChatModelInfo(tab);
  return tab;
}
