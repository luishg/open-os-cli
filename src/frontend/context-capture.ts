// ============================================================
// Terminal context capture for inline AI (pure — works on any object
// shaped like xterm's IBuffer, so it can be unit-tested with a fake).
//
// captureContext(): the shell output the model sees, read backwards
// from the cursor, with soft-wrapped rows joined, our own inline UI
// blocks (open-os separators) skipped, and a floor at the end of the
// welcome banner.
// capturePromptLine()/promptRestoreSequence(): snapshot the line the
// cursor is on so it can be re-printed after the inline UI, leaving
// the screen consistent with the shell's line editor.
// ============================================================

export interface LineLike {
  readonly isWrapped: boolean;
  translateToString(trimRight?: boolean): string;
}

export interface BufferLike {
  getLine(y: number): LineLike | undefined;
}

export interface CaptureOptions {
  /** First buffer row that may be included (e.g. end of the welcome banner). */
  floor?: number;
  maxLines?: number;
  maxChars?: number;
  /** Upper bound on rows scanned (protects against huge scrollback). */
  maxScan?: number;
}

/** Matches the inline UI opening separator: "──── open-os ────". */
const OPEN_SEPARATOR = /^─+ open-os ─+$/;
/** Matches the inline UI closing separator: a full line of "─". */
const CLOSE_SEPARATOR = /^─{8,}$/;

/** Reads the logical (unwrapped) line that ends at row `y`; returns its text and first row. */
function readLogicalLine(buf: BufferLike, y: number, floor: number): { text: string; start: number } {
  let text = buf.getLine(y)?.translateToString(true) ?? '';
  let row = y;
  while (row > floor && buf.getLine(row)?.isWrapped) {
    row--;
    text = (buf.getLine(row)?.translateToString(false) ?? '') + text;
  }
  return { text, start: row };
}

/** Whether an opening separator appears at or above row `y` before any other closing separator. */
function hasOpenSeparatorAbove(buf: BufferLike, y: number, minRow: number): boolean {
  while (y >= minRow) {
    const { text, start } = readLogicalLine(buf, y, minRow);
    const trimmed = text.trim();
    if (OPEN_SEPARATOR.test(trimmed)) return true;
    if (CLOSE_SEPARATOR.test(trimmed)) return false;
    y = start - 1;
  }
  return false;
}

/**
 * Whether a prompt-line snapshot looks like an idle PowerShell ("PS C:\x>")
 * or cmd ("C:\x>") prompt, whatever was typed after it.
 */
export function isWindowsShellPrompt(snap: PromptLineSnapshot | null): boolean {
  if (!snap) return false;
  return /^\s*(?:PS [^>\r\n]*>|[A-Za-z]:\\[^>]*>)/.test(snap.rows.join(''));
}

/**
 * Captures up to `maxLines` logical lines ending at row `end` (inclusive),
 * newest last, capped to the last `maxChars` characters.
 */
export function captureContext(buf: BufferLike, end: number, opts: CaptureOptions = {}): string {
  const floor = Math.max(0, opts.floor ?? 0);
  const maxLines = opts.maxLines ?? 40;
  const maxChars = opts.maxChars ?? 4000;
  const minRow = Math.max(floor, end - (opts.maxScan ?? 2000));

  const lines: string[] = [];
  let skipping = false; // inside one of our inline UI blocks (between close and open separators)
  for (let y = end; y >= minRow && lines.length < maxLines;) {
    const { text, start } = readLogicalLine(buf, y, minRow);
    y = start - 1;
    const trimmed = text.trim();
    if (skipping) {
      if (OPEN_SEPARATOR.test(trimmed)) skipping = false;
      continue;
    }
    // A rule of "─" is ours only if an opening separator pairs with it above;
    // otherwise it is a program's own output (rich, glow, prompt themes…).
    if (CLOSE_SEPARATOR.test(trimmed) && hasOpenSeparatorAbove(buf, y, minRow)) {
      skipping = true;
      continue;
    }
    if (OPEN_SEPARATOR.test(trimmed)) continue;
    lines.unshift(text.replace(/\s+$/, ''));
  }

  let ctx = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (ctx.length > maxChars) {
    ctx = ctx.slice(-maxChars);
    const nl = ctx.indexOf('\n');
    if (nl >= 0 && nl < ctx.length - 1) ctx = ctx.slice(nl + 1);
  }
  return ctx;
}

export interface PromptLineSnapshot {
  /** Rows of the logical line (all untrimmed except the last), in order. */
  rows: string[];
  /** Index in `rows` of the row holding the cursor. */
  cursorRow: number;
  /** Cursor column on that row. */
  cursorX: number;
}

/** Snapshots the logical line containing the cursor at absolute row `cursorY`. */
export function capturePromptLine(buf: BufferLike, cursorY: number, cursorX: number): PromptLineSnapshot {
  let first = cursorY;
  while (first > 0 && buf.getLine(first)?.isWrapped) first--;
  let last = cursorY;
  while (buf.getLine(last + 1)?.isWrapped) last++;

  const rows: string[] = [];
  for (let y = first; y <= last; y++) {
    rows.push(buf.getLine(y)?.translateToString(y === last) ?? '');
  }
  return { rows, cursorRow: cursorY - first, cursorX };
}

/**
 * Escape sequence that re-prints a snapshot at the start of the current
 * row and puts the cursor back where it was. The text is already plain
 * (translateToString drops attributes), so it cannot contain escapes.
 */
export function promptRestoreSequence(snap: PromptLineSnapshot): string {
  let seq = '\r' + snap.rows.join('');
  const up = snap.rows.length - 1 - snap.cursorRow;
  if (up > 0) seq += `\x1b[${up}A`;
  return seq + `\x1b[${snap.cursorX + 1}G`;
}
