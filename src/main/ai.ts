// ============================================================
// AI SESSIONS (main process)
//
// One session per tab: its conversation history and the
// AbortController of the running query. Two query kinds:
//  - inline (terminal tabs): JSON-schema constrained answer
//    {text, commands}; compact history (request + raw JSON reply,
//    the terminal context only goes with the current turn).
//  - chat (chat tabs): free text, optional agent loop with the
//    web tools when the model has the 'tools' capability.
// A new query on a tab aborts the previous one. A turn is
// committed to history only when it completes, so errors and
// cancels leave history exactly as before the turn. After a
// cancel nothing more is emitted for that request.
// Entry points never throw: failures become 'error' events.
// ============================================================

import * as fs from 'fs';
import * as path from 'path';
import type { AiEvent, ChatQueryRequest, InlineQueryRequest, ResolvedConfig, ShellInfo } from '../shared/types';
import { executeTool, getToolNames, getToolSchemas } from '../tools';
import {
  MAX_INLINE_HISTORY_MESSAGES,
  NO_ANSWER,
  normalizeToolCall,
  prepareChatHistory,
  toolPreview,
  trimToTurns,
} from './ai-history';
import { getConfig, getOllamaApiKey } from './config';
import { isRecord, metricsFromFinalChunk } from './ndjson';
import { OllamaError, getCapabilities, getLoadedContext, streamChat } from './ollama';
import type { ChatMessage, ChatRoundResult, StreamChatOptions } from './ollama';
import { INLINE_RESPONSE_SCHEMA, buildChatSystemPrompt, buildInlineSystemPrompt, buildInlineUserMessage, isoDate } from './prompts';
import { getTabCwd, getTabShell } from './pty';
import { isLocalAbsolutePath, resolveShell } from './shell';
import { getHostInfo } from './system-info';

export type Emit = (evt: AiEvent) => void;

const MAX_TOOL_ROUNDS = 5;           // the last round is sent without tools so the model must answer
const MAX_TOOL_CALLS_PER_ROUND = 3;
const INLINE_TEMPERATURE = 0.2;
/** Output cap for inline answers: a terminal answer never needs more, and it stops runaway repetition loops. */
const INLINE_NUM_PREDICT = 1536;
/** Ollama counts thinking tokens toward num_predict: allow more when the model reasons. */
const INLINE_NUM_PREDICT_THINKING = 4096;

interface Session {
  history: ChatMessage[];
  controller: AbortController | null;
}

const sessions = new Map<string, Session>();

function getSession(tabId: string): Session {
  let s = sessions.get(tabId);
  if (!s) {
    s = { history: [], controller: null };
    sessions.set(tabId, s);
  }
  return s;
}

/** Sends events for one request; silent once the request was aborted. */
type Send = (evt: DistributiveOmit<AiEvent, 'tabId' | 'requestId'>) => void;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** Start `body` as the tab's only running query; route its events and errors through a guarded sender. */
function launch(
  tabId: string,
  requestId: number,
  emit: Emit,
  body: (signal: AbortSignal, send: Send) => Promise<void>,
): void {
  const session = getSession(tabId);
  session.controller?.abort();
  const controller = new AbortController();
  session.controller = controller;
  const { signal } = controller;
  const send: Send = (evt) => {
    if (!signal.aborted) emit({ ...evt, tabId, requestId } as AiEvent);
  };

  body(signal, send)
    .catch((err: unknown) => send({ type: 'error', message: errorMessage(err) }))
    .catch((err: unknown) => console.error('[ai] failed to report error', err))
    .finally(() => {
      if (session.controller === controller) session.controller = null;
    });
}

/**
 * streamChat with a safety net: if a model with the 'thinking' capability still rejects the
 * `think` value (HTTP 400 mentioning think), retry once without it. Nothing has streamed yet then.
 */
async function streamWithThinkFallback(payload: Record<string, unknown>, opts: StreamChatOptions): Promise<ChatRoundResult> {
  try {
    return await streamChat(payload, opts);
  } catch (err) {
    const retry = 'think' in payload && !opts.signal.aborted
      && err instanceof OllamaError && err.status === 400 && /think/i.test(err.message);
    if (!retry) throw err;
    const withoutThink = { ...payload };
    delete withoutThink.think;
    // Without `think` the model reasons by default, and thinking tokens count toward num_predict.
    const options = withoutThink.options;
    if (isRecord(options) && typeof options.num_predict === 'number') {
      withoutThink.options = { ...options, num_predict: Math.max(options.num_predict, INLINE_NUM_PREDICT_THINKING) };
    }
    return streamChat(withoutThink, opts);
  }
}

function noModelMessage(config: ResolvedConfig): string {
  return `No model selected. Press ${config.keybindings.aiTrigger} or click the bar below to choose one.`;
}

// ---------- Inline (terminal) ----------

function fallbackShell(config: ResolvedConfig): ShellInfo {
  try {
    const { name, path: shellPath, family } = resolveShell(config);
    return { name, path: shellPath, family };
  } catch {
    return process.platform === 'win32'
      ? { name: 'powershell', path: 'powershell.exe', family: 'powershell' }
      : { name: 'sh', path: '/bin/sh', family: 'posix' };
  }
}

/** cwd reported by the renderer (OSC 7) if it is an existing directory, else main's own detection. */
async function resolveCwd(tabId: string, reported: string | null): Promise<string | null> {
  if (reported && isLocalAbsolutePath(reported)) {
    try {
      if ((await fs.promises.stat(reported)).isDirectory()) return reported;
    } catch {
      // stale or foreign path: fall back
    }
  }
  try {
    return await getTabCwd(tabId);
  } catch {
    return null;
  }
}

async function runInline(req: InlineQueryRequest, signal: AbortSignal, send: Send): Promise<void> {
  const config = getConfig();
  const model = config.model;
  if (!model) {
    send({ type: 'error', message: noModelMessage(config) });
    return;
  }
  const shell = getTabShell(req.tabId) ?? fallbackShell(config);
  const [cwd, caps] = await Promise.all([resolveCwd(req.tabId, req.cwd), getCapabilities(model)]);
  if (signal.aborted) return;

  const session = getSession(req.tabId);
  const base = trimToTurns(session.history, MAX_INLINE_HISTORY_MESSAGES - 2);
  const system = buildInlineSystemPrompt({ host: getHostInfo(), shell, cwd, date: isoDate(new Date()) });
  const payload: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: system },
      ...base,
      { role: 'user', content: buildInlineUserMessage(req.prompt, cwd, req.context) },
    ],
    format: INLINE_RESPONSE_SCHEMA,
  };
  // Never send `think` to a model without the capability (HTTP 400). Thinking models: keep it short.
  const thinkValue = caps.includes('thinking') ? (/gpt-oss/i.test(model) ? 'low' : false) : undefined;
  if (thinkValue !== undefined) payload.think = thinkValue;
  payload.options = {
    temperature: INLINE_TEMPERATURE,
    num_predict: thinkValue ? INLINE_NUM_PREDICT_THINKING : INLINE_NUM_PREDICT,
  };

  const round = await streamWithThinkFallback(payload, {
    signal,
    model,
    onContent: (text) => send({ type: 'chunk', text }),
    onThinking: (text) => send({ type: 'thinking', text }),
  });
  if (signal.aborted) return;

  // A turn cut by num_predict (often a repetition loop) is not kept: small models would copy it.
  if (round.content.trim() && round.final.done_reason !== 'length') {
    session.history = trimToTurns(
      [
        ...base,
        { role: 'user', content: buildInlineUserMessage(req.prompt, cwd, '') },
        { role: 'assistant', content: round.content },
      ],
      MAX_INLINE_HISTORY_MESSAGES,
    );
  }
  send({ type: 'done', metrics: metricsFromFinalChunk(round.final, 0) });
}

// ---------- Chat (agent loop) ----------

async function runChat(req: ChatQueryRequest, signal: AbortSignal, send: Send): Promise<void> {
  const config = getConfig();
  const model = config.model;
  if (!model) {
    send({ type: 'error', message: noModelMessage(config) });
    return;
  }
  const caps = await getCapabilities(model);
  if (signal.aborted) return;
  const useTools = config.chat.toolsEnabled && caps.includes('tools');
  const think = caps.includes('thinking');

  const session = getSession(req.tabId);
  // Earlier turns are compacted to user + final answer; tool traffic lives only inside the current turn.
  const base = prepareChatHistory(session.history);
  const turn: ChatMessage[] = [{ role: 'user', content: req.prompt }];
  // No system prompt without tools, so a Modelfile SYSTEM prompt keeps working.
  const system: ChatMessage[] = useTools
    ? [{
        role: 'system',
        content: buildChatSystemPrompt({ date: isoDate(new Date()), osLabel: getHostInfo().osLabel, toolNames: getToolNames() }),
      }]
    : [];
  const toolCtx = { signal, config, apiKey: useTools ? getOllamaApiKey() : null };
  const streamOpts: StreamChatOptions = {
    signal,
    model,
    onContent: (text) => send({ type: 'chunk', text }),
    onThinking: (text) => send({ type: 'thinking', text }),
  };

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const offerTools = useTools && round < MAX_TOOL_ROUNDS - 1;
    const payload: Record<string, unknown> = { model, messages: [...system, ...base, ...turn] };
    if (think) payload.think = true;
    if (offerTools) payload.tools = getToolSchemas();

    const result = await streamWithThinkFallback(payload, streamOpts);
    if (signal.aborted) return;

    if (result.toolCalls.length === 0 || !offerTools) {
      const contextLength = await getLoadedContext(model);
      if (signal.aborted) return;
      turn.push({ role: 'assistant', content: result.content || NO_ANSWER });
      session.history = [...base, ...turn];
      send({ type: 'done', metrics: metricsFromFinalChunk(result.final, contextLength) });
      return;
    }

    // Echo the calls we execute exactly as received (arguments as an object) plus the thinking.
    const calls = result.toolCalls.slice(0, MAX_TOOL_CALLS_PER_ROUND).map(normalizeToolCall);
    turn.push({
      role: 'assistant',
      content: result.content,
      ...(result.thinking ? { thinking: result.thinking } : {}),
      tool_calls: calls,
    });
    for (const call of calls) {
      const { name, arguments: args } = call.function;
      send({ type: 'tool-call', name, args });
      const output = await executeTool(name, args, toolCtx);
      if (signal.aborted) return;
      turn.push({ role: 'tool', tool_name: name, content: output });
      send({ type: 'tool-result', name, preview: toolPreview(output), ok: !output.startsWith('ERROR:') });
    }
  }
}

// ---------- Public API (used by ipc.ts) ----------

/** Start an inline query; aborts any previous query of the tab. */
export function startInlineQuery(req: InlineQueryRequest, emit: Emit): void {
  launch(req.tabId, req.requestId, emit, (signal, send) => runInline(req, signal, send));
}

/** Start a chat query; aborts any previous query of the tab. */
export function startChatQuery(req: ChatQueryRequest, emit: Emit): void {
  launch(req.tabId, req.requestId, emit, (signal, send) => runChat(req, signal, send));
}

/** Abort the running query of a tab (no-op when idle). The turn is not added to history. */
export function cancelQuery(tabId: string): void {
  sessions.get(tabId)?.controller?.abort();
}

/** Cancel and forget the conversation of a tab ("Clear"). */
export function resetChat(tabId: string): void {
  const s = sessions.get(tabId);
  if (!s) return;
  s.controller?.abort();
  s.history = [];
}

/** Tab closed: cancel and drop its session. */
export function disposeAiTab(tabId: string): void {
  sessions.get(tabId)?.controller?.abort();
  sessions.delete(tabId);
}

/** App quitting: cancel everything. */
export function disposeAll(): void {
  for (const s of sessions.values()) s.controller?.abort();
  sessions.clear();
}
