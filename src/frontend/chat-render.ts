// ============================================================
// Chat bubble rendering (pure — no DOM, no Electron).
//
// An assistant turn is a list of segments appended in arrival order
// (text, thinking, tool calls, tool results), so tool activity appears
// inline between paragraphs of the same bubble. These functions turn
// segments, response metrics and model details into HTML strings; all
// model/Ollama-provided values are escaped.
// ============================================================

import type { ModelDetails, ResponseMetrics } from '../shared/types';
import { escapeHtml, renderMarkdown, renderPlainWithLinks } from './markdown';
import { formatContextSize, formatParamSize } from './format';

export type ChatSegment =
  | { type: 'text'; content: string }
  | { type: 'thinking'; content: string }
  | { type: 'tool-call'; name: string; args: Record<string, unknown> }
  | { type: 'tool-result'; name: string; content: string; ok: boolean };

/** Older reasoning models put <think>…</think> in the text stream instead of the thinking field. */
export function extractLegacyThink(buf: string): { thinking: string; rest: string } {
  const start = buf.indexOf('<think>');
  if (start === -1) return { thinking: '', rest: buf };
  const end = buf.indexOf('</think>', start);
  if (end === -1) return { thinking: buf.slice(start + 7), rest: buf.slice(0, start) };
  return {
    thinking: buf.slice(start + 7, end),
    rest: (buf.slice(0, start) + buf.slice(end + 8)).trimStart(),
  };
}

function formatToolArgs(args: Record<string, unknown>): string {
  return Object.entries(args)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('\n');
}

function thinkingHtml(content: string, streaming: boolean): string {
  return `<div class="chat-thinking-label">${streaming ? 'Thinking...' : 'Thinking'}</div>` +
    `<div class="chat-thinking">${escapeHtml(content)}</div>`;
}

/** Builds the inner HTML of an assistant bubble. */
export function renderSegmentsHtml(segments: readonly ChatSegment[], streaming: boolean): string {
  let html = '';
  for (const seg of segments) {
    switch (seg.type) {
      case 'thinking':
        if (seg.content) html += thinkingHtml(seg.content, streaming);
        break;
      case 'text': {
        const { thinking, rest } = extractLegacyThink(seg.content);
        if (thinking) html += thinkingHtml(thinking, streaming);
        if (rest) html += renderMarkdown(rest);
        break;
      }
      case 'tool-call': {
        const args = formatToolArgs(seg.args);
        html += '<div class="chat-tool-call">' +
          `<div class="chat-tool-call-header">🔧 ${escapeHtml(seg.name)}</div>` +
          (args ? `<div class="chat-tool-call-args">${renderPlainWithLinks(args)}</div>` : '') +
          '</div>';
        break;
      }
      case 'tool-result':
        html += `<div class="chat-tool-result${seg.ok ? '' : ' error'}">${renderPlainWithLinks(seg.content)}</div>`;
        break;
    }
  }
  if (!html && !streaming) html = '<em class="chat-empty">(empty response)</em>';
  return html;
}

function finite(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Metrics line under a finished answer. The context bar compares the
 * tokens in play (prompt + answer) with the context window Ollama
 * actually loaded (from /api/ps) when known, else with the model's max.
 */
export function renderMetricsHtml(metrics: ResponseMetrics | null, maxContextLength: number): string {
  if (!metrics) return '';
  const evalCount = finite(metrics.evalCount);
  if (evalCount === 0) return '';
  const evalSec = finite(metrics.evalDuration) / 1e9;
  const tokPerSec = evalSec > 0 ? (evalCount / evalSec).toFixed(1) : '—';
  const promptMs = finite(metrics.promptEvalDuration) / 1e6;
  const ttft = promptMs > 0 ? `${promptMs.toFixed(0)}ms` : '—';
  const totalSec = (finite(metrics.totalDuration) / 1e9).toFixed(1);

  let html = '<div class="chat-response-metrics">' +
    `<span>${evalCount} tokens</span><span>${tokPerSec} tok/s</span>` +
    `<span>TTFT ${ttft}</span><span>${totalSec}s total</span>`;

  const loaded = finite(metrics.contextLength);
  const ctx = loaded || finite(maxContextLength);
  const used = finite(metrics.promptEvalCount) + evalCount;
  if (ctx > 0 && finite(metrics.promptEvalCount) > 0) {
    const ratio = used / ctx;
    const title = loaded ? 'context used / context loaded by Ollama' : 'context used / model maximum context';
    html += `<span class="chat-context-bar" title="${title}">` +
      `ctx ${used.toLocaleString()}/${formatContextSize(ctx)}${loaded ? '' : ' max'} (${(ratio * 100).toFixed(1)}%) ` +
      '<span class="chat-context-bar-track">' +
      `<span class="chat-context-bar-fill" style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></span>` +
      '</span></span>';
  }
  return html + '</div>';
}

const BADGE_CAPABILITIES = ['thinking', 'vision', 'tools'];

/** Capability badges (+ cloud tag) shared by the chat info bar and the model list. */
export function capabilityBadgesHtml(capabilities: readonly string[], remote: boolean, cls: string): string {
  const badges = BADGE_CAPABILITIES
    .filter((c) => capabilities.includes(c))
    .map((c) => `<span class="${cls} ${c}">${c}</span>`);
  if (remote) badges.push(`<span class="${cls} cloud">cloud</span>`);
  return badges.join(' ');
}

/** Model info bar under the chat input. */
export function renderModelInfoBarHtml(model: string | null, details: ModelDetails | null): string {
  const hint = '<span class="chat-model-info-hint">' +
    '<kbd>Enter</kbd> send <span class="chat-model-info-sep">·</span> ' +
    '<kbd>Shift</kbd>+<kbd>Enter</kbd> newline <span class="chat-model-info-sep">·</span> ' +
    '<kbd>Esc</kbd> stop</span>';
  if (!model) return '<span class="chat-model-info-detail">No model configured</span>' + hint;

  const groups = [`<span class="chat-model-info-group"><span class="chat-model-info-name">${escapeHtml(model)}</span></span>`];
  if (details) {
    const parts: string[] = [];
    if (details.parameterSize) parts.push(formatParamSize(details.parameterSize));
    if (details.quantization) parts.push(details.quantization);
    if (details.contextLength > 0) parts.push(`${formatContextSize(details.contextLength)} max ctx`);
    if (parts.length > 0) {
      groups.push(`<span class="chat-model-info-group"><span class="chat-model-info-detail">${escapeHtml(parts.join(' · '))}</span></span>`);
    }
    const badges = capabilityBadgesHtml(details.capabilities, details.remote, 'chat-capability-badge');
    if (badges) groups.push(`<span class="chat-model-info-group">${badges}</span>`);
  }
  return groups.join(' <span class="chat-model-info-sep">·</span> ') + hint;
}
