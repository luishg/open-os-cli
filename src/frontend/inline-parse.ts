// ============================================================
// Inline AI response parsing (pure — no DOM, no Electron).
//
// The inline query asks Ollama for {"text": string, "commands": string[]}
// constrained by a JSON schema, but small local models still deviate:
// fenced JSON, JSON inside prose, renamed fields, a string instead of an
// array, objects instead of strings. parseAiResponse() accepts all of
// these and returns sanitized strings only, so the preview shown to the
// user and the bytes sent to the shell are always identical.
// ============================================================

import { S, sanitizeCommand, stripControls } from './ansi';

export interface AiResponse {
  /** Explanation text, sanitized (may contain \n and \t only). */
  text: string;
  /** Commands, sanitized, trimmed, never empty strings. */
  commands: string[];
  /** True when control characters / escape sequences were removed from a command. */
  removedControlChars: boolean;
}

const TEXT_FIELDS = ['text', 'explanation', 'response', 'answer', 'message'] as const;
const COMMAND_FIELDS = ['commands', 'command', 'cmds'] as const;
/** Shell prompt prefixes models like to copy into commands: "$ ", "> ", "PS> ", "PS C:\dir> ". */
const PROMPT_PREFIX = /^(?:\$|>|PS(?: [^>\n]*)?>)[ \t]+/;

/** Fallback extraction from free text: fenced code blocks first, then "$ cmd" lines. */
export function extractCommands(response: string): string[] {
  const text = response.replace(/\r\n?/g, '\n');
  const fenced: string[] = [];
  for (const m of text.matchAll(/```[^\n`]*\n([\s\S]*?)```/g)) {
    const cmd = m[1].trim();
    if (cmd) fenced.push(cmd);
  }
  if (fenced.length > 0) return fenced;
  return text
    .split('\n')
    .filter((l) => l.trimStart().startsWith('$ '))
    .map((l) => l.trimStart().slice(2).trim())
    .filter((cmd) => cmd.length > 0);
}

function stripPromptPrefixes(cmd: string): string {
  const lines = cmd.split('\n');
  const nonEmpty = lines.filter((l) => l.trim());
  if (nonEmpty.length > 1 && nonEmpty.every((l) => PROMPT_PREFIX.test(l))) {
    return lines.map((l) => l.replace(PROMPT_PREFIX, '')).join('\n');
  }
  lines[0] = lines[0].replace(PROMPT_PREFIX, '');
  return lines.join('\n');
}

function cleanCommand(raw: string): { command: string; removed: boolean } {
  const { command, removed } = sanitizeCommand(raw);
  let c = command.trim();
  const fence = /^```[^\n`]*\n([\s\S]*?)\n?```$/.exec(c);
  if (fence) c = fence[1].trim();
  const tick = /^`([^`\n]+)`$/.exec(c);
  if (tick) c = tick[1].trim();
  return { command: stripPromptPrefixes(c).trim(), removed };
}

function commandFromEntry(entry: unknown): string {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    const obj = entry as Record<string, unknown>;
    for (const key of ['command', 'cmd']) {
      if (typeof obj[key] === 'string') return obj[key] as string;
    }
  }
  return '';
}

function finish(text: string, rawCommands: string[]): AiResponse {
  let removedControlChars = false;
  const commands: string[] = [];
  for (const raw of rawCommands) {
    const { command, removed } = cleanCommand(raw);
    removedControlChars ||= removed;
    if (command) commands.push(command);
  }
  return { text: stripControls(text).trim(), commands, removedControlChars };
}

/** Maps a parsed JSON value to an AiResponse, or null when it has no usable shape. */
function fromJson(value: unknown): AiResponse | null {
  if (typeof value === 'string') return finish(value, []);
  if (Array.isArray(value)) return finish('', value.map(commandFromEntry));
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  const textKey = TEXT_FIELDS.find((k) => typeof obj[k] === 'string');
  const text = textKey ? (obj[textKey] as string) : '';
  const cmdKey = COMMAND_FIELDS.find((k) => obj[k] !== undefined && obj[k] !== null);
  const rawCmds = cmdKey ? obj[cmdKey] : [];
  const list = Array.isArray(rawCmds) ? rawCmds : [rawCmds];
  return finish(text, list.map(commandFromEntry));
}

function tryJson(candidate: string): AiResponse | null {
  try {
    return fromJson(JSON.parse(candidate));
  } catch {
    return null;
  }
}

/** Parses the accumulated inline answer. Never throws. */
export function parseAiResponse(raw: string): AiResponse {
  const trimmed = raw.trim();
  if (!trimmed) return { text: '', commands: [], removedControlChars: false };

  const candidates = [trimmed];
  const fenced = /```(?:json)?[^\S\n]*\n?([\s\S]*?)\n?\s*```/i.exec(trimmed);
  if (fenced) candidates.push(fenced[1].trim());
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));

  for (const candidate of candidates) {
    const parsed = tryJson(candidate);
    if (parsed) return parsed;
  }
  return finish(trimmed, extractCommands(trimmed));
}

/** Longest command (in lines) the approval prompt shows in full; longer ones cannot be [R]un. */
export const MAX_PREVIEW_LINES = 40;

/** Whether every line of `cmd` fits in the approval preview (the user must see all it will run). */
export function isReviewable(cmd: string): boolean {
  return cmd.split('\n').length <= MAX_PREVIEW_LINES;
}

/**
 * Renders a (sanitized) command for the approval prompt. Every line is
 * shown, up to MAX_PREVIEW_LINES; beyond that a counter is shown and the
 * UI refuses [R]un (see isReviewable).
 */
export function formatCommandPreview(cmd: string): string {
  const lines = cmd.split('\n');
  const shown = isReviewable(cmd)
    ? lines
    : [...lines.slice(0, MAX_PREVIEW_LINES), `${S.gray}… +${lines.length - MAX_PREVIEW_LINES} more lines (too long to review)${S.reset}${S.cmd}`];
  return shown.join('\r\n  ');
}
