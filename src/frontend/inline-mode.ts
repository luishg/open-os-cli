// ============================================================
// Inline AI mode (the AI trigger inside a terminal tab).
//
// States: idle → input → streaming → approval → idle.
//
// Invariants:
// * The shell's line editor is never sent a bare Enter on exit: a
//   half-typed command must not run. On Linux/macOS leaving inline mode
//   does not touch the PTY at all (the saved prompt line is re-printed);
//   on Windows ConPTY repaints, so the line is reverted (Esc) and a
//   fresh prompt requested, but only when the saved line is an idle
//   PowerShell/cmd prompt (never Esc/Enter into a program awaiting input).
// * Before [I]nsert/[R]un the shell's current line is cleared first.
// * Everything from the model is sanitized (ansi.ts / inline-parse.ts)
//   so the preview shows exactly the bytes that will be sent; every line
//   of a command is shown, and commands too long to show cannot be [R]un.
// * Every query has a requestId; events of other ids are ignored, and
//   cancelling also aborts the request in main (aiCancel).
// * All delayed work is tracked in session timers that are cleared on
//   reset, PTY exit and tab close.
// ============================================================

import type { AiEvent } from '../shared/types';
import { api, isWin, platform } from './api';
import { S, isTerminalReport, sanitizeInlineInput, stripPasteMarkers, toTerminalText } from './ansi';
import { captureContext, capturePromptLine, isWindowsShellPrompt, promptRestoreSequence } from './context-capture';
import { flashHint } from './hint-bar';
import { formatCommandPreview, isReviewable, parseAiResponse } from './inline-parse';
import { clearLineSequence, softNewline } from './shell-keys';
import { clearTimers, later, nextRequestId, type InlineSession, type TerminalTab } from './state';

const PROMPT = `${S.prompt}> ${S.input}`;
const MAX_INPUT = 4000;
const MAX_RESPONSE = 200_000;
const MAX_HISTORY = 100;
/** Delay between clearing the shell line and writing the command (lets ConPTY parse a lone Esc). */
const WRITE_DELAY_MS = 50;
/** Delay before reviewing the next command, so the PTY can print the previous one's output. */
const NEXT_COMMAND_DELAY_MS = 500;

export function newInlineSession(): InlineSession {
  return {
    state: 'idle', session: 0, input: '', response: '', requestId: 0, commands: [], index: 0,
    single: false, busy: false, timers: new Set(), history: [], historyIndex: -1, historyStash: '',
    context: '', promptLine: null, outputSeen: false, promptMarker: null, redrawPending: false,
    completionBusy: false,
  };
}

// ---------- drawing helpers ----------

function openSeparator(tab: TerminalTab): void {
  const label = ' open-os ';
  const cols = tab.term.cols;
  const left = Math.max(1, Math.floor((cols - label.length) / 2));
  const right = Math.max(1, cols - left - label.length);
  tab.term.write(`\r\n\r\n${S.sep}${'─'.repeat(left)}${S.brand}${label}${S.sep}${'─'.repeat(right)}${S.reset}\r\n\r\n`);
}

function closeSeparator(tab: TerminalTab): void {
  tab.term.write(`\r\n${S.sep}${'─'.repeat(tab.term.cols)}${S.reset}\r\n`);
}

/**
 * Snapshots the shell's prompt line (and, on entry, the terminal context)
 * once all PTY output queued so far has been parsed, i.e. before our UI.
 */
function snapshotWhenParsed(tab: TerminalTab, withContext: boolean): void {
  const s = tab.inline;
  const session = s.session;
  tab.term.write('', () => {
    if (tab.disposed || s.session !== session) return;
    const buf = tab.term.buffer.active;
    const cursorY = buf.baseY + buf.cursorY;
    if (withContext) {
      const marker = tab.bannerEndMarker;
      const floor = marker && !marker.isDisposed ? marker.line : 0;
      s.context = captureContext(buf, cursorY, { floor });
    }
    s.promptLine = capturePromptLine(buf, cursorY, buf.cursorX);
    s.outputSeen = false;
  });
}

function resetInline(tab: TerminalTab): void {
  const s = tab.inline;
  clearTimers(s.timers);
  s.promptMarker?.dispose();
  Object.assign(s, {
    state: 'idle', session: s.session + 1, input: '', response: '', requestId: 0, commands: [], index: 0,
    single: false, busy: false, context: '', promptLine: null, outputSeen: false, promptMarker: null,
    redrawPending: false, completionBusy: false, historyIndex: -1, historyStash: '',
  } satisfies Partial<InlineSession>);
}

/** Windows: whether the PTY is (as far as we can tell) sitting at an idle PowerShell/cmd prompt. */
function winAtShellPrompt(tab: TerminalTab): boolean {
  return !tab.inline.outputSeen && isWindowsShellPrompt(tab.inline.promptLine);
}

/**
 * Gives the shell its prompt back after the closing separator.
 * Linux/macOS (and Windows when not at a recognizable prompt): re-print the
 * saved prompt line without touching the PTY.
 * Windows at a PowerShell/cmd prompt: revert the line and ask for a fresh
 * prompt (ConPTY repaints).
 */
function restorePrompt(tab: TerminalTab): void {
  const s = tab.inline;
  if (isWin && winAtShellPrompt(tab)) {
    api.ptyWrite(tab.id, clearLineSequence(tab.shell, platform));
    later(tab.timers, WRITE_DELAY_MS, () => {
      if (!tab.disposed && tab.ptyReady) api.ptyWrite(tab.id, '\r');
    });
    return;
  }
  if (s.promptLine && !s.outputSeen) tab.term.write(promptRestoreSequence(s.promptLine));
}

/** Closes the inline UI without running anything. */
function exitInline(tab: TerminalTab): void {
  tab.term.write(`${S.reset}\r\n`);
  closeSeparator(tab);
  restorePrompt(tab);
  resetInline(tab);
}

// ---------- entry points ----------

/** Opens the inline prompt (AI trigger). */
export function enterInlineMode(tab: TerminalTab): void {
  const s = tab.inline;
  if (s.state !== 'idle' || !tab.ptyReady || tab.exited) return;
  if (tab.term.buffer.active.type === 'alternate') {
    flashHint('Inline AI is not available while a full-screen program is running');
    return;
  }
  resetInline(tab);
  s.state = 'input';
  snapshotWhenParsed(tab, true);
  openSeparator(tab);
  const session = s.session;
  tab.term.write(PROMPT, () => {
    if (s.session === session && !tab.disposed) s.promptMarker = tab.term.registerMarker(0);
  });
}

/** AI trigger pressed while inline mode is active: cancel / close. */
export function leaveInlineMode(tab: TerminalTab): void {
  const s = tab.inline;
  if (s.state === 'streaming') cancelStreaming(tab);
  else if (s.state === 'input' || (s.state === 'approval' && !s.busy)) exitInline(tab);
}

/** Tab closing or PTY gone: abort everything without drawing. */
export function abortInline(tab: TerminalTab): void {
  if (tab.inline.state === 'streaming') api.aiCancel(tab.id);
  resetInline(tab);
}

/** Called once PTY output written during inline mode has been parsed: the prompt snapshot is stale. */
export function notePtyOutput(tab: TerminalTab): void {
  if (tab.inline.state !== 'idle') tab.inline.outputSeen = true;
}

/** Whether pasted text may be delivered now (only while typing the prompt or idle). */
export function inlineAcceptsPaste(tab: TerminalTab): boolean {
  return tab.inline.state === 'idle' || tab.inline.state === 'input';
}

/** Routes xterm onData while inline mode is active. */
export function handleInlineData(tab: TerminalTab, data: string): void {
  if (isTerminalReport(data)) {
    api.ptyWrite(tab.id, data);
    return;
  }
  switch (tab.inline.state) {
    case 'input':
      handleTyping(tab, data);
      break;
    case 'streaming':
      if (data === '\x1b' || data === '\x03') cancelStreaming(tab);
      break;
    case 'approval':
      handleApproval(tab, data);
      break;
    case 'idle':
      break;
  }
}

// ---------- input line editing ----------

/** Redraws "> input" from the prompt row; serialized through xterm's write queue. */
function scheduleRedraw(tab: TerminalTab): void {
  const s = tab.inline;
  if (s.redrawPending) return;
  s.redrawPending = true;
  const session = s.session;
  tab.term.write('', () => {
    if (s.session !== session || tab.disposed) return;
    s.redrawPending = false;
    if (s.state !== 'input') return;
    const buf = tab.term.buffer.active;
    const cursorY = buf.baseY + buf.cursorY;
    const marker = s.promptMarker;
    const up = marker && !marker.isDisposed && marker.line <= cursorY ? cursorY - marker.line : 0;
    tab.term.write(`${up > 0 ? `\x1b[${up}A` : ''}\r\x1b[J${PROMPT}${s.input}`);
  });
}

function setInput(tab: TerminalTab, value: string): void {
  tab.inline.input = value;
  scheduleRedraw(tab);
}

function appendInput(tab: TerminalTab, text: string): void {
  const s = tab.inline;
  const room = MAX_INPUT - s.input.length;
  if (room <= 0 || !text) return;
  const add = text.length > room ? Array.from(text).slice(0, room).join('') : text;
  s.input += add;
  // While a redraw is queued it will draw the latest input itself.
  if (!s.redrawPending) tab.term.write(add);
}

function historyStep(tab: TerminalTab, direction: -1 | 1): void {
  const s = tab.inline;
  if (direction < 0) {
    if (s.history.length === 0) return;
    if (s.historyIndex === -1) {
      s.historyStash = s.input;
      s.historyIndex = s.history.length - 1;
    } else if (s.historyIndex > 0) {
      s.historyIndex--;
    } else {
      return;
    }
    setInput(tab, s.history[s.historyIndex]);
    return;
  }
  if (s.historyIndex === -1) return;
  if (s.historyIndex < s.history.length - 1) {
    s.historyIndex++;
    setInput(tab, s.history[s.historyIndex]);
  } else {
    s.historyIndex = -1;
    setInput(tab, s.historyStash);
  }
}

function completePath(tab: TerminalTab): void {
  const s = tab.inline;
  if (s.completionBusy) return;
  const match = /(\S+)$/.exec(s.input);
  if (!match) return;
  const partial = match[1];
  const prefix = /[/\\]$/.test(partial) ? '' : (partial.split(/[/\\]/).pop() ?? '');
  const snapshot = s.input;
  const session = s.session;
  s.completionBusy = true;
  api.fsComplete(tab.id, partial)
    .then((matches) => {
      // Apply only if nothing changed while the request was in flight.
      if (tab.disposed || s.session !== session || s.state !== 'input' || s.input !== snapshot) return;
      if (matches.length === 0) return;
      let common = matches[0];
      for (const m of matches.slice(1)) {
        while (common && !m.startsWith(common)) common = common.slice(0, -1);
      }
      if (!common.toLowerCase().startsWith(prefix.toLowerCase())) return;
      appendInput(tab, sanitizeInlineInput(common.slice(prefix.length)));
    })
    .catch(() => undefined)
    .finally(() => {
      if (s.session === session) s.completionBusy = false;
    });
}

function handleTyping(tab: TerminalTab, data: string): void {
  const s = tab.inline;
  switch (data) {
    case '\r':
      submitQuery(tab);
      return;
    case '\x7f':
    case '\b':
      if (s.input) setInput(tab, Array.from(s.input).slice(0, -1).join(''));
      return;
    case '\x1b':
    case '\x03':
      exitInline(tab);
      return;
    case '\x15': // Ctrl+U: clear the input
      if (s.input) setInput(tab, '');
      return;
    case '\x17': // Ctrl+W: delete the previous word
      if (s.input) setInput(tab, s.input.replace(/\S*\s*$/, ''));
      return;
    case '\t':
      completePath(tab);
      return;
    case '\x1b[A':
    case '\x1bOA':
      historyStep(tab, -1);
      return;
    case '\x1b[B':
    case '\x1bOB':
      historyStep(tab, 1);
      return;
  }
  // Other keys that produce escape sequences (arrows, Home/End, F-keys, Alt+x) are ignored;
  // bracketed pastes, plain pastes and IME commits are flattened to one line.
  if (data.startsWith('\x1b') && !data.startsWith('\x1b[200~')) return;
  appendInput(tab, sanitizeInlineInput(data));
}

// ---------- query ----------

function submitQuery(tab: TerminalTab): void {
  const s = tab.inline;
  const prompt = s.input.trim();
  if (!prompt) {
    exitInline(tab);
    return;
  }
  if (s.history[s.history.length - 1] !== prompt) {
    s.history.push(prompt);
    if (s.history.length > MAX_HISTORY) s.history.shift();
  }
  s.historyIndex = -1;
  s.historyStash = '';
  s.state = 'streaming';
  s.response = '';
  s.requestId = nextRequestId();
  tab.term.write(`${S.reset}\r\n${S.dim}...${S.reset}`);
  api.aiQuery({ tabId: tab.id, requestId: s.requestId, prompt, context: s.context, cwd: tab.cwd });
}

function cancelStreaming(tab: TerminalTab): void {
  api.aiCancel(tab.id);
  tab.term.write(`\r\x1b[2K${S.error}[cancelled]${S.reset}`);
  exitInline(tab);
}

/** Handles an AiEvent addressed to this terminal tab. */
export function handleInlineAiEvent(tab: TerminalTab, evt: AiEvent): void {
  const s = tab.inline;
  if (s.state !== 'streaming' || s.requestId === 0 || evt.requestId !== s.requestId) return;
  switch (evt.type) {
    case 'chunk':
      if (s.response.length < MAX_RESPONSE) s.response += evt.text;
      break;
    case 'done':
      showAnswer(tab, evt.metrics?.doneReason === 'length');
      break;
    case 'error':
      s.requestId = 0;
      tab.term.write(`\r\x1b[2K${S.error}[Error] ${toTerminalText(evt.message)}${S.reset}`);
      exitInline(tab);
      break;
    default:
      break; // thinking / tool events are not shown inline
  }
}

function showAnswer(tab: TerminalTab, truncated: boolean): void {
  const s = tab.inline;
  s.requestId = 0;
  const { text, commands, removedControlChars } = parseAiResponse(s.response);

  const lines: string[] = [];
  if (text) lines.push(`${S.response}${text.replace(/\n/g, '\r\n')}${S.reset}`);
  if (removedControlChars) lines.push(`${S.approval}⚠ removed control characters from the suggested command${S.reset}`);
  if (truncated) lines.push(`${S.gray}(response truncated — model hit its output/context limit)${S.reset}`);
  else if (!text && commands.length === 0) lines.push(`${S.gray}(no answer from the model)${S.reset}`);
  // Replace the "..." indicator line.
  tab.term.write(`\r\x1b[2K${lines.join('\r\n')}`);

  if (commands.length === 0) {
    exitInline(tab);
    return;
  }
  s.commands = commands;
  s.index = 0;
  s.single = commands.length === 1;
  s.state = 'approval';
  if (s.single) showConfirm(tab);
  else showReview(tab);
}

// ---------- approval ----------

/** `afterSeparator`: drawn right below a fresh separator, which already ends with a blank line. */
function showReview(tab: TerminalTab, afterSeparator = false): void {
  const s = tab.inline;
  const cmd = s.commands[s.index];
  const options = isReviewable(cmd) ? '[R]un  [S]kip  [C]ancel' : '[S]kip  [C]ancel';
  tab.term.write(
    `${afterSeparator ? '' : '\r\n\r\n'}${S.gray}Command ${s.index + 1}/${s.commands.length} ─${S.reset}\r\n  ${S.cmd}${formatCommandPreview(cmd)}${S.reset}` +
    `\r\n${S.approval}  ${options}${S.reset}`,
  );
}

function showConfirm(tab: TerminalTab): void {
  const cmd = tab.inline.commands[0];
  const options = isReviewable(cmd) ? '[I]nsert  [R]un  [C]ancel' : '[I]nsert  [C]ancel';
  tab.term.write(
    `\r\n\r\n${S.gray}►${S.reset}\r\n  ${S.cmd}${formatCommandPreview(cmd)}${S.reset}` +
    `\r\n${S.approval}  ${options}${S.reset}`,
  );
}

const TOO_LONG_TO_RUN = `\r\n${S.gray}  Command too long to review here — use [I]nsert to see it in the shell, or [C]ancel${S.reset}`;

/** Bytes that type and execute `cmd` (each line break is an Enter, so heredocs work). */
function runPayload(cmd: string): string {
  return cmd.replace(/\t/g, '    ').replace(/\n/g, '\r') + '\r';
}

/** Bytes that put `cmd` on the prompt without executing it, or null if this shell cannot take it safely. */
function insertPayload(tab: TerminalTab, cmd: string): string | null {
  if (!cmd.includes('\n')) return cmd.replace(/\t/g, '    ');
  if (tab.term.modes.bracketedPasteMode) {
    return `\x1b[200~${stripPasteMarkers(cmd).replace(/\n/g, '\r')}\x1b[201~`;
  }
  const soft = softNewline(tab.shell, platform);
  return soft ? cmd.replace(/\t/g, '    ').split('\n').join(soft) : null;
}

/**
 * Closes the UI, clears the shell's line and, after a short delay,
 * writes `payload`; then either reviews the next command or resets.
 */
function deliver(tab: TerminalTab, payload: string, after: () => void): void {
  const s = tab.inline;
  s.busy = true;
  tab.term.write(`${S.reset}\r\n`);
  closeSeparator(tab);
  if (!isWin && s.promptLine && !s.outputSeen) tab.term.write(promptRestoreSequence(s.promptLine));
  // On Windows, Esc goes only to a recognizable shell prompt (not to a program awaiting input).
  if (!isWin || winAtShellPrompt(tab)) api.ptyWrite(tab.id, clearLineSequence(tab.shell, platform));
  later(s.timers, WRITE_DELAY_MS, () => {
    api.ptyWrite(tab.id, payload);
    after();
  });
}

function runNextReviewed(tab: TerminalTab): void {
  const s = tab.inline;
  const cmd = s.commands[s.index++];
  deliver(tab, runPayload(cmd), () => {
    if (s.index >= s.commands.length) {
      resetInline(tab);
      return;
    }
    later(s.timers, NEXT_COMMAND_DELAY_MS, () => {
      // The command started a full-screen program: do not draw over it or capture its keys.
      if (tab.term.buffer.active.type === 'alternate') {
        resetInline(tab);
        flashHint('Remaining suggested commands cancelled (full-screen program)');
        return;
      }
      s.busy = false;
      snapshotWhenParsed(tab, false);
      openSeparator(tab);
      showReview(tab, true);
    });
  });
}

function handleApproval(tab: TerminalTab, data: string): void {
  const s = tab.inline;
  if (s.busy) return;
  const key = data.toLowerCase();
  const cancel = key === 'c' || data === '\x1b' || data === '\x03';

  if (!s.single) {
    if (key === 'r') {
      if (!isReviewable(s.commands[s.index])) {
        tab.term.write(`\r\n${S.gray}  Command too long to review here — [S]kip or [C]ancel${S.reset}`);
        return;
      }
      runNextReviewed(tab);
    } else if (key === 's') {
      s.index++;
      if (s.index < s.commands.length) showReview(tab);
      else exitInline(tab);
    } else if (cancel) {
      exitInline(tab);
    }
    return;
  }

  const cmd = s.commands[0];
  if (key === 'r') {
    if (!isReviewable(cmd)) {
      tab.term.write(TOO_LONG_TO_RUN);
      return;
    }
    deliver(tab, runPayload(cmd), () => resetInline(tab));
  } else if (key === 'i') {
    const payload = insertPayload(tab, cmd);
    if (payload === null) {
      tab.term.write(`\r\n${S.gray}  This shell cannot insert multi-line commands safely — use [R]un or [C]ancel${S.reset}`);
      return;
    }
    deliver(tab, payload, () => resetInline(tab));
  } else if (cancel) {
    exitInline(tab);
  }
}
