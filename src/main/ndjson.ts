// ============================================================
// PURE OLLAMA WIRE HELPERS (no electron, no network)
//
// - NdjsonDecoder: turns a byte stream into parsed JSON lines.
//   Multi-byte UTF-8 characters split across chunks are decoded
//   correctly (TextDecoder stream mode) and a trailing line
//   without '\n' is flushed at the end.
// - Error mapping: HTTP status / network failures -> short,
//   actionable messages for the user.
// - Normalizers: raw /api/tags, /api/show, /api/chat payloads ->
//   the typed shapes of the IPC contract.
//
// Kept separate from ollama.ts so it can be unit-tested with
// plain Node (ollama.ts reads the app config).
// ============================================================

import type { ModelDetails, ModelSummary, ResponseMetrics } from '../shared/types';

// ---------- NDJSON ----------

export class NdjsonDecoder {
  private readonly decoder = new TextDecoder('utf-8');
  private buffer = '';

  /** Feed raw bytes; returns every complete JSON line parsed so far. */
  push(bytes: Uint8Array): unknown[] {
    this.buffer += this.decoder.decode(bytes, { stream: true });
    const out: unknown[] = [];
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      parseLineInto(line, out);
    }
    return out;
  }

  /** Flush the decoder and parse a final line that had no trailing newline. */
  end(): unknown[] {
    this.buffer += this.decoder.decode();
    const out: unknown[] = [];
    parseLineInto(this.buffer, out);
    this.buffer = '';
    return out;
  }
}

function parseLineInto(line: string, out: unknown[]): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    out.push(JSON.parse(trimmed));
  } catch {
    // Not JSON (e.g. a proxy banner). Ignored: a stream that never
    // reaches done:true is reported as incomplete by the caller.
  }
}

// ---------- Small type guards ----------

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

// ---------- Errors ----------

/** Extract `error` from an Ollama JSON error body; '' when the body is not one. */
export function parseErrorBody(body: string): string {
  try {
    const json: unknown = JSON.parse(body);
    if (isRecord(json) && typeof json.error === 'string') return json.error;
  } catch {
    // not JSON
  }
  return '';
}

/** User-facing message for a non-2xx Ollama response. */
export function friendlyHttpError(status: number, serverMessage: string, model: string | null, host: string): string {
  const detail = serverMessage ? ` (${serverMessage})` : '';
  switch (status) {
    case 400:
      return serverMessage ? `Ollama rejected the request: ${serverMessage}` : 'Ollama rejected the request (HTTP 400).';
    case 401:
      return 'Ollama cloud model requires sign-in: run "ollama signin"';
    case 402:
      return `This cloud model needs an Ollama subscription or credits (ollama.com/plans).${detail}`;
    case 404:
      if (model && /not found/i.test(serverMessage)) {
        return `Model "${model}" not found in Ollama. Pick another model (click the bar below) or run: ollama pull ${model}`;
      }
      return `Ollama at ${host} answered HTTP 404${detail}. Is ollama-host pointing to an Ollama server?`;
    case 429:
      return `Ollama is rate-limiting requests (HTTP 429). Wait a moment and try again.${detail}`;
    case 503:
      return `Ollama is busy or unavailable (HTTP 503).${detail}`;
    default:
      return `Ollama error (HTTP ${status})${detail}`;
  }
}

/** Error code of a failed fetch: undici puts it on `cause` (sometimes an AggregateError with an empty message). */
export function networkErrorCode(err: unknown): string {
  const candidates: unknown[] = [err];
  if (isRecord(err) || err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    candidates.push(cause);
    const errors = (cause as { errors?: unknown } | undefined)?.errors ?? (err as { errors?: unknown }).errors;
    if (Array.isArray(errors)) candidates.push(...errors);
  }
  for (const c of candidates) {
    const code = (c as { code?: unknown } | null | undefined)?.code;
    if (typeof code === 'string' && code) return code;
  }
  return '';
}

/** User-facing message for a request that never got an HTTP response. */
export function describeNetworkError(err: unknown, host: string): string {
  const code = networkErrorCode(err);
  switch (code) {
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EADDRNOTAVAIL':
      return `Cannot connect to Ollama at ${host}. Is Ollama running? (ollama serve)`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Cannot resolve the Ollama host ${host}. Check ollama-host in Settings.`;
    case 'ETIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
      return `Ollama at ${host} did not respond in time.`;
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'CERT_HAS_EXPIRED':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return `TLS certificate error talking to Ollama at ${host} (${code}).`;
  }
  const message = err instanceof Error ? err.message : String(err);
  const parts = [message && message !== 'fetch failed' ? message : `Request to Ollama at ${host} failed`];
  if (code) parts.push(`(${code})`);
  return parts.join(' ');
}

// ---------- Normalizers ----------

/** Max context from /api/show model_info: '<general.architecture>.context_length', else any '*.context_length'. */
export function contextLengthFromModelInfo(modelInfo: unknown): number {
  if (!isRecord(modelInfo)) return 0;
  const arch = modelInfo['general.architecture'];
  if (typeof arch === 'string') {
    const v = num(modelInfo[`${arch}.context_length`]);
    if (v) return v;
  }
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith('.context_length') && num(value)) return num(value);
  }
  return 0;
}

/** Cloud models are proxied by the local Ollama; /api/show omits remote_host, so also look at the tag. */
function looksRemote(name: string, json: Record<string, unknown>): boolean {
  return (typeof json.remote_host === 'string' && json.remote_host !== '') || /(?:^|[:-])cloud$/i.test(name);
}

/** /api/tags -> ModelSummary[] (fields absent on older Ollama versions become ''/[]/0). */
export function normalizeTags(json: unknown): ModelSummary[] {
  const models = isRecord(json) && Array.isArray(json.models) ? json.models : [];
  const out: ModelSummary[] = [];
  for (const m of models) {
    if (!isRecord(m)) continue;
    const name = str(m.name) || str(m.model);
    if (!name) continue;
    const details = isRecord(m.details) ? m.details : {};
    out.push({
      name,
      parameterSize: str(details.parameter_size),
      capabilities: strArray(m.capabilities),
      contextLength: num(details.context_length),
      remote: looksRemote(name, m),
    });
  }
  return out;
}

/** /api/show -> ModelDetails. */
export function normalizeShow(name: string, json: unknown): ModelDetails {
  const j = isRecord(json) ? json : {};
  const details = isRecord(j.details) ? j.details : {};
  return {
    name,
    family: str(details.family),
    families: strArray(details.families),
    parameterSize: str(details.parameter_size),
    quantization: str(details.quantization_level),
    format: str(details.format),
    contextLength: contextLengthFromModelInfo(j.model_info),
    capabilities: strArray(j.capabilities),
    remote: looksRemote(name, j),
  };
}

/** /api/ps -> context length the model is actually loaded with (0 when not loaded / unknown). */
export function loadedContextFromPs(json: unknown, model: string): number {
  const models = isRecord(json) && Array.isArray(json.models) ? json.models : [];
  // "llava" and "llava:latest" name the same model (/api/ps always reports the tag).
  const norm = (n: unknown): string => {
    if (typeof n !== 'string') return '';
    return n.slice(n.lastIndexOf('/') + 1).includes(':') ? n : `${n}:latest`; // a registry host:port is not a tag
  };
  const want = norm(model);
  for (const m of models) {
    if (isRecord(m) && (norm(m.name) === want || norm(m.model) === want)) return num(m.context_length);
  }
  return 0;
}

/** Final /api/chat chunk (done:true) -> ResponseMetrics. */
export function metricsFromFinalChunk(chunk: Record<string, unknown>, contextLength: number): ResponseMetrics {
  return {
    totalDuration: num(chunk.total_duration),
    loadDuration: num(chunk.load_duration),
    promptEvalCount: num(chunk.prompt_eval_count),
    promptEvalDuration: num(chunk.prompt_eval_duration),
    evalCount: num(chunk.eval_count),
    evalDuration: num(chunk.eval_duration),
    doneReason: str(chunk.done_reason),
    contextLength,
  };
}
