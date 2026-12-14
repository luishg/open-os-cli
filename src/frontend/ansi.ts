// ============================================================
// ANSI styles and sanitizers (pure — no DOM, no Electron).
//
// Everything the renderer writes into xterm that did not come from
// the PTY (model answers, errors, titles, pasted text) goes through
// one of these sanitizers so it cannot inject escape sequences:
// a model influenced by prompt injection must never be able to make
// the command preview differ from what is sent to the shell.
// ============================================================

/** SGR styles used by the inline AI UI. */
export const S = {
  reset: '\x1b[0m',
  prompt: '\x1b[96m',         // bright cyan — prompt marker
  input: '\x1b[38;5;117m',    // sky blue — user typing
  dim: '\x1b[2;3m',           // dim italic — thinking indicator
  response: '\x1b[36m',       // cyan — response text
  approval: '\x1b[93m',       // bright yellow — action options
  error: '\x1b[31m',          // red — errors
  brand: '\x1b[38;5;39m',     // dodger blue — branding
  white: '\x1b[1;97m',        // bold bright white
  gray: '\x1b[38;5;245m',     // dim gray
  sep: '\x1b[38;5;39m',       // separator lines (dodger blue — matches logo)
  cmd: '\x1b[1;97m',          // bold bright white — command text
} as const;

/**
 * 7-bit escape sequences: CSI, OSC (BEL/ST terminated or unterminated),
 * DCS/SOS/PM/APC strings, nF/Fp/Fe two-byte sequences and a lone ESC.
 */
const ESC_SEQUENCE =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[ -/]*[0-~])?/g;
/** 8-bit (C1) equivalents: xterm.js interprets U+009B as CSI, U+009D as OSC, etc. */
const C1_SEQUENCE = /\x9b[0-?]*[ -/]*[@-~]|[\x90\x98\x9d\x9e\x9f][^\x07\x9c\x1b]*[\x07\x9c]?/g;
/** C0 controls except \t and \n, DEL and C1 controls. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
/** Same set, non-global (safe to use with .test()). */
const CONTROL_TEST = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

/** Normalizes CRLF / lone CR to LF, then removes escape sequences and control characters (keeps \t and \n). */
export function stripControls(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(ESC_SEQUENCE, '')
    .replace(C1_SEQUENCE, '')
    .replace(CONTROL, '');
}

/** Converts sanitized text to xterm line endings. */
export function toTerminalText(text: string): string {
  return stripControls(text).replace(/\n/g, '\r\n');
}

/**
 * Sanitizes a command suggested by the model. Line endings are
 * normalized (a lone CR becomes a newline, so it can never act as a
 * hidden Enter); any other control character or escape sequence is
 * removed and reported so the UI can warn the user.
 */
export function sanitizeCommand(cmd: string): { command: string; removed: boolean } {
  const normalized = cmd.replace(/\r\n?/g, '\n');
  if (!CONTROL_TEST.test(normalized)) return { command: normalized, removed: false };
  return { command: stripControls(normalized), removed: true };
}

/**
 * Cleans text typed or pasted into the single-line inline prompt:
 * bracketed-paste markers removed, newlines/tabs become spaces,
 * escape sequences and control characters dropped.
 */
export function sanitizeInlineInput(data: string): string {
  return stripControls(data.replace(/\x1b\[20[01]~/g, '')).replace(/[\n\t]+/g, ' ');
}

/** Removes bracketed-paste markers so pasted text cannot end the paste early. */
export function stripPasteMarkers(text: string): string {
  return text.replace(/\x1b\[20[01]~/g, '');
}

/** Tab title from OSC 0/2: control characters removed, whitespace collapsed. */
export function sanitizeTitle(raw: string, maxLength = 80): { short: string; full: string } {
  const full = stripControls(raw).replace(/\s+/g, ' ').trim().slice(0, 500);
  const short = full.length > maxLength ? full.slice(0, maxLength - 1) + '…' : full;
  return { short, full };
}

/** DEC private modes the Windows startup filter must let through to xterm. */
const KEEP_WIN_MODES = new Set(['9001', '2004', '1004']);

/**
 * Windows startup filter helper: from a chunk of ConPTY output that is
 * otherwise discarded, keep only the mode-set sequences xterm needs to
 * track (win32-input-mode, bracketed paste, focus reporting).
 */
export function keepWinStartupModes(data: string): string {
  let out = '';
  for (const m of data.matchAll(/\x1b\[\?([\d;]*)([hl])/g)) {
    const kept = m[1].split(';').filter((p) => KEEP_WIN_MODES.has(p));
    if (kept.length > 0) out += `\x1b[?${kept.join(';')}${m[2]}`;
  }
  return out;
}

/**
 * True for data xterm generates on its own (focus reports, cursor
 * position / device attribute replies, OSC replies). These must reach
 * the shell even while the inline AI prompt owns the keyboard.
 */
export function isTerminalReport(data: string): boolean {
  return /^\x1b\[(?:[IO]|\d+;\d+R|[?>][\d;]*c)$/.test(data)
    // A single complete OSC color reply (OSC 4 / 10-12), never with CR/LF.
    || /^\x1b\](?:4;\d+|1[0-2]);[^\x07\x1b\r\n]*(?:\x07|\x1b\\)$/.test(data);
}
