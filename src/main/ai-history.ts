// ============================================================
// AI CONVERSATION HISTORY HELPERS (pure)
//
// History is a list of Ollama chat messages grouped in turns; a
// turn starts at a 'user' message. These helpers never split a
// turn (so no orphan assistant/tool messages are left at the
// head), compact finished chat turns to user + final answer, and
// normalize tool calls before they are echoed back to Ollama.
// ============================================================

import type { ChatMessage, RawToolCall, ToolCall } from './ollama';

export const MAX_INLINE_HISTORY_MESSAGES = 12; // 6 exchanges
export const MAX_CHAT_HISTORY_MESSAGES = 40;
export const NO_ANSWER = '(no answer)';
export const TOOL_PREVIEW_CHARS = 300;

/** Drop whole turns from the front until at most `max` messages remain. Result always starts with 'user'. */
export function trimToTurns(history: readonly ChatMessage[], max: number): ChatMessage[] {
  let start = 0;
  const skipToUser = (): void => {
    while (start < history.length && history[start].role !== 'user') start++;
  };
  skipToUser();
  while (history.length - start > max) {
    start++;
    skipToUser();
  }
  return history.slice(start);
}

/**
 * Reduce every turn to `user` + the final assistant answer (the last assistant message without
 * tool_calls). Tool traffic and thinking are dropped: they only matter within the turn that made them.
 */
export function compactTurns(history: readonly ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let i = 0;
  while (i < history.length) {
    if (history[i].role !== 'user') {
      i++;
      continue;
    }
    const user = history[i];
    let answer = '';
    for (i++; i < history.length && history[i].role !== 'user'; i++) {
      const m = history[i];
      if (m.role === 'assistant' && !m.tool_calls?.length) answer = m.content;
    }
    out.push({ role: 'user', content: user.content }, { role: 'assistant', content: answer || NO_ANSWER });
  }
  return out;
}

/** History to send before a new chat turn: compacted, then trimmed leaving room for the new user message. */
export function prepareChatHistory(history: readonly ChatMessage[], max = MAX_CHAT_HISTORY_MESSAGES): ChatMessage[] {
  return trimToTurns(compactTurns(history), max - 2);
}

/** Tool arguments normally arrive as an object; some models send a JSON string. Anything else -> {}. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Tool call as it must be echoed back to Ollama: same fields, arguments as an object. */
export function normalizeToolCall(call: RawToolCall): ToolCall {
  return { ...call, function: { ...call.function, arguments: parseToolArguments(call.function.arguments) } };
}

/** Short preview of a tool result for the UI (full text stays in history). */
export function toolPreview(result: string, max = TOOL_PREVIEW_CHARS): string {
  return result.length > max ? result.slice(0, max) + '…' : result;
}
