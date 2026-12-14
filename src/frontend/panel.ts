// ============================================================
// Model panel: slide-up overlay to pick the Ollama model and see its
// details (family, size, context, capabilities, cloud). It has no
// query functionality. All Ollama-provided values are escaped or set
// through textContent.
// ============================================================

import type { ModelSummary } from '../shared/types';
import { api } from './api';
import { capabilityBadgesHtml } from './chat-render';
import { refreshAllChatModelInfo } from './chat-tab';
import { fitActiveTab } from './fit';
import { formatContextSize, formatParamSize } from './format';
import { onHintBarClick, setHintBarHidden, updateHintBar } from './hint-bar';
import { escapeHtml } from './markdown';
import { app, currentModel, getActiveTab } from './state';

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const panel = byId<HTMLDivElement>('ai-panel');
const setup = byId<HTMLDivElement>('ai-setup');
const info = byId<HTMLDivElement>('ai-model-info');
const details = byId<HTMLDivElement>('ai-model-details');
const modelLabel = byId<HTMLSpanElement>('ai-model-label');
const statusEl = byId<HTMLSpanElement>('ai-status');
const setupMessage = byId<HTMLParagraphElement>('setup-message');
const modelList = byId<HTMLDivElement>('model-list');

let open = false;
/** Increments on every view change so slow Ollama replies cannot overwrite a newer view. */
let viewToken = 0;

export function isPanelOpen(): boolean {
  return open;
}

export function openPanel(): void {
  open = true;
  panel.classList.add('open');
  setHintBarHidden(true);
  fitActiveTab();
  if (currentModel()) void showModelInfo();
  else void showSetup();
}

export function closePanel(): void {
  open = false;
  viewToken++;
  panel.classList.remove('open');
  setHintBarHidden(false);
  statusEl.textContent = '';
  getActiveTab()?.activate();
  fitActiveTab();
}

/** Re-renders the open panel after the model changed outside it (config file edit). */
export function refreshPanel(): void {
  if (!open) return;
  if (currentModel()) void showModelInfo();
  else void showSetup();
}

function modelButton(model: ModelSummary, current: string | null): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = model.name === current ? 'model-btn current' : 'model-btn';
  const name = document.createElement('span');
  name.className = 'model-btn-name';
  name.textContent = model.name;
  btn.appendChild(name);
  const meta = document.createElement('span');
  meta.className = 'model-btn-meta';
  const size = model.parameterSize ? `<span class="model-btn-size">${escapeHtml(formatParamSize(model.parameterSize))}</span> ` : '';
  meta.innerHTML = size + capabilityBadgesHtml(model.capabilities, model.remote, 'panel-badge');
  btn.appendChild(meta);
  btn.addEventListener('click', () => void selectModel(model.name));
  return btn;
}

async function showSetup(): Promise<void> {
  const token = ++viewToken;
  setup.classList.remove('hidden');
  info.classList.add('hidden');
  modelLabel.textContent = '';
  setupMessage.textContent = 'Loading models from Ollama...';
  modelList.textContent = '';

  const result = await api.ollamaListModels()
    .catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));
  if (token !== viewToken) return;
  if (!result.ok) {
    setupMessage.textContent = result.error;
    return;
  }
  if (result.models.length === 0) {
    setupMessage.textContent = 'No models found. Install one first:\n  ollama pull llama3\nThen reopen this panel.';
    return;
  }
  setupMessage.textContent = 'Select a model';
  const current = currentModel();
  for (const model of result.models) modelList.appendChild(modelButton(model, current));
}

async function selectModel(model: string): Promise<void> {
  const saved = await api.configSaveModel(model).catch(() => null);
  // On a write error main answers with the unchanged config, so compare.
  if (!saved || saved.model !== model.trim()) {
    setupMessage.textContent = 'Could not save the model to config.conf (is the file writable?).';
    return;
  }
  app.config = saved;
  updateHintBar();
  refreshAllChatModelInfo();
  if (open) await showModelInfo();
}

function row(label: string, valueHtml: string): string {
  return `<div class="panel-model-row"><span class="label">${label}</span> ${valueHtml}</div>`;
}

async function showModelInfo(): Promise<void> {
  const token = ++viewToken;
  const model = currentModel() ?? '';
  setup.classList.add('hidden');
  info.classList.remove('hidden');
  modelLabel.textContent = `[${model}]`;
  details.innerHTML = '<span class="panel-loading">Loading model info...</span>';

  const d = await api.ollamaShowModel(model).catch(() => null);
  if (token !== viewToken) return;
  let html = `<div class="panel-model-name">${escapeHtml(model)}</div>`;
  if (!d) {
    details.innerHTML = html + row('Status', 'Could not load model details (is Ollama running and the model pulled?)');
    return;
  }
  const family = d.families.length > 0 ? d.families.join(', ') : d.family;
  if (family) html += row('Family', escapeHtml(family));
  if (d.parameterSize) {
    html += row('Parameters', escapeHtml(formatParamSize(d.parameterSize)) + (d.quantization ? ` (${escapeHtml(d.quantization)})` : ''));
  }
  if (d.contextLength > 0) {
    html += row('Context', `${d.contextLength.toLocaleString()} tokens max (${formatContextSize(d.contextLength)})`);
  }
  if (d.format) html += row('Format', escapeHtml(d.format));
  if (d.remote) html += row('Location', '<span class="panel-badge cloud">cloud</span> runs on ollama.com');
  if (d.capabilities.length > 0) {
    const known = ['thinking', 'vision', 'tools', 'completion'];
    html += row('Capabilities', d.capabilities
      .map((c) => `<span class="panel-badge${known.includes(c) ? ` ${c}` : ''}">${escapeHtml(c)}</span>`)
      .join(''));
  }
  details.innerHTML = html;
}

export function initPanel(onOpenSettings: () => void): void {
  byId<HTMLButtonElement>('ai-close').addEventListener('click', closePanel);
  byId<HTMLButtonElement>('ai-settings').addEventListener('click', onOpenSettings);
  byId<HTMLButtonElement>('ai-change-model').addEventListener('click', () => void showSetup());
  modelLabel.addEventListener('click', () => {
    if (open) void showSetup();
  });
  onHintBarClick(() => {
    if (!open) openPanel();
  });
}
