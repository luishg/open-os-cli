// ============================================================
// Per-terminal keyboard handling (xterm attachCustomKeyEventHandler).
//
// Returning false stops xterm from processing the key. App-wide
// shortcuts (tabs, zoom, AI trigger, Ctrl+Shift+C/V) are intercepted
// in the main process and arrive as AppCommands; the copy/paste cases
// here are a fallback in case a key still reaches the renderer.
// ============================================================

import { api, isMac, isWin, platform } from './api';
import { softNewline } from './shell-keys';
import type { TerminalTab } from './state';

export function copyText(text: string): void {
  if (text) navigator.clipboard.writeText(text).catch(() => undefined);
}

function onlyCtrl(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
}

export function terminalKeyHandler(tab: TerminalTab): (e: KeyboardEvent) => boolean {
  return (e) => {
    if (e.type !== 'keydown') return true;
    const term = tab.term;

    if (!isMac && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      if (e.code === 'KeyC') {
        if (term.hasSelection()) copyText(term.getSelection());
        e.preventDefault();
        return false;
      }
      // Ctrl+Shift+V is handled in main (AppCommand paste); if it still arrives, keep it from the shell.
      if (e.code === 'KeyV') return false;
    }

    if (isWin && onlyCtrl(e)) {
      // Windows Terminal convention: Ctrl+C copies when there is a selection, otherwise it is ^C.
      if (e.code === 'KeyC' && term.hasSelection()) {
        copyText(term.getSelection());
        term.clearSelection();
        e.preventDefault();
        return false;
      }
      // Ctrl+V pastes: the native paste event is routed through pasteIntoTerminal (terminal-tab.ts).
      if (e.code === 'KeyV') return false;
    }

    const atShellPrompt = tab.inline.state === 'idle' && !tab.exited && term.buffer.active.type === 'normal';
    if (!atShellPrompt) return true;

    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const seq = softNewline(tab.shell, platform);
      if (!seq) return true;
      e.preventDefault();
      api.ptyWrite(tab.id, seq);
      return false;
    }

    // xterm 6 no longer maps Option+Left/Right to word jumps on macOS: send ESC b / ESC f.
    if (isMac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      api.ptyWrite(tab.id, e.key === 'ArrowLeft' ? '\x1bb' : '\x1bf');
      return false;
    }
    return true;
  };
}
