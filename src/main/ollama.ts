// ============================================================
// OLLAMA HTTP CLIENT (main process)
//
// The only module that talks to Ollama. Uses the global fetch
// with AbortSignals (cancel + timeouts) and the pure helpers in
// ./ndjson for stream decoding, error messages and normalizing
// responses into the IPC contract types.
//
//   listModels()       GET  /api/tags   -> ModelListResult (never throws)
//   showModel(name)    POST /api/show   -> ModelDetails | null (cached 5 min, failures not cached)
//   getCapabilities()  capabilities of a model ([] when unknown)
//   getLoadedContext() GET  /api/ps     -> context the model is loaded with (0 when unknown)
//   streamChat()       POST /api/chat   streaming; throws OllamaError with a friendly message
// ============================================================

import { getConfig } from './config';
import type { ModelDetails, ModelListResult } from '../shared/types';
import {
  NdjsonDecoder,
  describeNetworkError,
  friendlyHttpError,
  isRecord,
  loadedContextFromPs,
  normalizeShow,
  normalizeTags,
  parseErrorBody,
} from './ndjson';

const META_TIMEOUT_MS = 8_000;          // /api/tags, /api/show, /api/ps
const FIRST_BYTE_TIMEOUT_MS = 295_000;  // headers come only once the model is loaded and the prompt evaluated
                                        // (cold loads, queued requests, CPU); just under undici's 300 s headersTimeout
const IDLE_TIMEOUT_MS = 120_000;        // max silence between two stream chunks
const SHOW_CACHE_TTL_MS = 5 * 60_000;

// ---------- Wire types ----------

/** A tool call as streamed by Ollama. `arguments` is normally an object but some models send a JSON string. */
export interface RawToolCall {
  id?: string;
  function: { index?: number; name: string; arguments: unknown };
}

/** A tool call as echoed back in history (arguments MUST be an object, a string is rejected with HTTP 400). */
export interface ToolCall {
  id?: string;
  function: { index?: number; name: string; arguments: Record<string, unknown> };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

export interface ChatRoundResult {
  content: string;
  thinking: string;
  toolCalls: RawToolCall[];
  /** The final done:true chunk (metrics, done_reason). */
  final: Record<string, unknown>;
}

export interface StreamChatOptions {
  /** Caller cancellation. When it fires, streamChat rejects and the caller must stay silent. */
  signal: AbortSignal;
  /** Model name, only used to word "model not found" errors. */
  model: string;
  onContent?: (text: string) => void;
  onThinking?: (text: string) => void;
}

export class OllamaError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = 'OllamaError';
  }
}

function baseUrl(): string {
  return getConfig().ollama.host;
}

// ---------- Non-streaming JSON requests ----------

async function requestJson(path: string, body?: unknown, model: string | null = null): Promise<unknown> {
  const host = baseUrl();
  let res: Response;
  try {
    res = await fetch(host + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(META_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new OllamaError(`Ollama at ${host} did not respond within ${META_TIMEOUT_MS / 1000} s.`);
    }
    throw new OllamaError(describeNetworkError(err, host));
  }
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new OllamaError(`Incomplete response from Ollama at ${host}.`);
  }
  if (!res.ok) throw new OllamaError(friendlyHttpError(res.status, parseErrorBody(text), model, host), res.status);
  try {
    return JSON.parse(text);
  } catch {
    throw new OllamaError(`Ollama at ${host} returned an invalid response. Is ollama-host pointing to an Ollama server?`);
  }
}

export async function listModels(): Promise<ModelListResult> {
  try {
    return { ok: true, models: normalizeTags(await requestJson('/api/tags')) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------- /api/show cache ----------

const showCache = new Map<string, { details: ModelDetails; expires: number }>();

export function invalidateModelCache(): void {
  showCache.clear();
}

export async function showModel(name: string): Promise<ModelDetails | null> {
  const key = `${baseUrl()}\n${name}`;
  const hit = showCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.details;
  try {
    const details = normalizeShow(name, await requestJson('/api/show', { model: name }, name));
    showCache.set(key, { details, expires: Date.now() + SHOW_CACHE_TTL_MS });
    return details;
  } catch {
    return null; // not cached: Ollama may simply not be up yet
  }
}

/** Capabilities reported by Ollama ('tools', 'thinking', ...). [] when unknown, so optional fields are omitted. */
export async function getCapabilities(model: string): Promise<string[]> {
  return (await showModel(model))?.capabilities ?? [];
}

/** Context window the model is currently loaded with (from /api/ps), 0 when unknown. */
export async function getLoadedContext(model: string): Promise<number> {
  try {
    return loadedContextFromPs(await requestJson('/api/ps'), model);
  } catch {
    return 0;
  }
}

// ---------- Streaming chat ----------

/**
 * POST /api/chat with stream:true. Content/thinking deltas are delivered through the callbacks;
 * resolves with the accumulated round once the done:true chunk arrives.
 * Rejects with OllamaError (friendly message) on HTTP errors, in-stream {"error"} lines,
 * timeouts and truncated streams, or with the abort reason when opts.signal fires.
 */
export async function streamChat(payload: Record<string, unknown>, opts: StreamChatOptions): Promise<ChatRoundResult> {
  const host = baseUrl();
  const timer = new AbortController();
  let timeoutMessage = '';
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number, message: string): void => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => {
      timeoutMessage = message;
      timer.abort();
    }, ms);
  };
  const signal = AbortSignal.any([opts.signal, timer.signal]);

  const result: ChatRoundResult = { content: '', thinking: '', toolCalls: [], final: {} };
  let done = false;
  const handle = (obj: unknown): void => {
    if (!isRecord(obj)) return;
    if (typeof obj.error === 'string') throw new OllamaError(`Ollama error: ${obj.error}`);
    const msg = isRecord(obj.message) ? obj.message : null;
    if (msg) {
      if (typeof msg.thinking === 'string' && msg.thinking) {
        result.thinking += msg.thinking;
        opts.onThinking?.(msg.thinking);
      }
      if (typeof msg.content === 'string' && msg.content) {
        result.content += msg.content;
        opts.onContent?.(msg.content);
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (isRecord(tc) && isRecord(tc.function) && typeof tc.function.name === 'string' && tc.function.name) {
            result.toolCalls.push(tc as unknown as RawToolCall);
          }
        }
      }
    }
    if (obj.done === true) {
      done = true;
      result.final = obj;
    }
  };

  arm(FIRST_BYTE_TIMEOUT_MS, `Ollama did not start answering within ${FIRST_BYTE_TIMEOUT_MS / 1000} s (model still loading, or busy with another request).`);
  try {
    let res: Response;
    try {
      res = await fetch(host + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, stream: true }),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new OllamaError(describeNetworkError(err, host));
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new OllamaError(friendlyHttpError(res.status, parseErrorBody(text), opts.model, host), res.status);
    }
    if (!res.body) throw new OllamaError('Empty response from Ollama.');

    const reader = res.body.getReader();
    const decoder = new NdjsonDecoder();
    try {
      for (;;) {
        arm(IDLE_TIMEOUT_MS, `Ollama stopped sending data for ${IDLE_TIMEOUT_MS / 1000} s.`);
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch (err) {
          if (signal.aborted) throw err;
          throw new OllamaError('Incomplete response from Ollama (connection closed).');
        }
        if (chunk.done) break;
        for (const obj of decoder.push(chunk.value)) handle(obj);
      }
      for (const obj of decoder.end()) handle(obj);
    } finally {
      reader.cancel().catch(() => { /* already closed */ });
    }
    if (!done) throw new OllamaError('Incomplete response from Ollama (connection closed).');
    return result;
  } catch (err) {
    if (opts.signal.aborted) throw opts.signal.reason ?? err;
    if (timeoutMessage) throw new OllamaError(timeoutMessage);
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}
