// ============================================================
// Shell-specific key sequences (pure — no DOM, no Electron).
//
// Which bytes insert a newline into the shell's line editor without
// executing it, and which bytes discard a half-typed line, depend on
// the shell (and on Windows, on ConPTY). Unknown shells get null so
// callers fall back to safe default behaviour.
// ============================================================

import type { ShellInfo } from '../shared/types';

/** Shift+Enter as a win32-input-mode key event: VK_RETURN, scan 28, char 13, key down, SHIFT_PRESSED, repeat 1. */
const WIN32_SHIFT_ENTER = '\x1b[13;28;13;1;16;1_';

/**
 * Bytes that insert a line break into the shell's input without running it:
 * fish binds Alt+Enter to insert-line; bash/zsh take a quoted (Ctrl+V) LF;
 * PSReadLine on Windows receives a real Shift+Enter through ConPTY.
 */
export function softNewline(shell: ShellInfo | null, platform: string): string | null {
  if (!shell) return null;
  if (shell.name === 'fish') return '\x1b\r';
  if (shell.name === 'bash' || shell.name === 'zsh') return '\x16\n';
  if (platform === 'win32' && shell.family === 'powershell') return WIN32_SHIFT_ENTER;
  return null;
}

/**
 * Bytes that discard the line being edited: Esc (RevertLine) for
 * PowerShell/cmd on Windows, otherwise Ctrl+E (end of line) + Ctrl+U
 * (kill to start), which works in bash, zsh, fish, nu and PSReadLine's
 * Emacs mode; killed text stays recoverable with Ctrl+Y.
 */
export function clearLineSequence(shell: ShellInfo | null, platform: string): string {
  const family = shell?.family;
  if (platform === 'win32' && (family === undefined || family === 'powershell' || family === 'cmd')) return '\x1b';
  return '\x05\x15';
}
