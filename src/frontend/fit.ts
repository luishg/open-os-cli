// ============================================================
// Terminal sizing: computes cols/rows from the pane's content box,
// resizes xterm and keeps the PTY in sync.
//
// The pane has padding with border-box sizing, which @xterm/addon-fit
// measures incorrectly, so the cell size is read from xterm's private
// render service — the same private API addon-fit 0.11 itself uses
// (there is no public cell-size API). If it is unavailable we fall back
// to FitAddon.proposeDimensions(). Fits are coalesced per animation
// frame and skipped while the pane has no size (hidden/minimized).
// ============================================================

import { api } from './api';
import { getActiveTab, type TerminalTab } from './state';

interface RenderServiceLike {
  dimensions?: { css?: { cell?: { width: number; height: number } } };
  clear(): void;
}

/** Private xterm API (see module header). */
function renderService(tab: TerminalTab): RenderServiceLike | undefined {
  return (tab.term as unknown as { _core?: { _renderService?: RenderServiceLike } })._core?._renderService;
}

function px(value: string): number {
  return parseFloat(value) || 0;
}

/** Sends the terminal size to the PTY if it changed since the last report. */
export function syncPtySize(tab: TerminalTab): void {
  if (!tab.ptyReady || tab.disposed) return;
  const { cols, rows } = tab.term;
  if (tab.ptySize && tab.ptySize.cols === cols && tab.ptySize.rows === rows) return;
  tab.ptySize = { cols, rows };
  api.ptyResize(tab.id, cols, rows);
}

function fitNow(tab: TerminalTab): void {
  const pane = tab.paneEl;
  if (tab.disposed || !pane.isConnected || pane.clientWidth === 0 || pane.clientHeight === 0) return;

  const service = renderService(tab);
  const cell = service?.dimensions?.css?.cell;
  let cols: number;
  let rows: number;
  if (cell && cell.width > 0 && cell.height > 0) {
    const style = getComputedStyle(pane);
    const width = pane.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
    const height = pane.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
    cols = Math.floor(width / cell.width);
    rows = Math.floor(height / cell.height);
  } else {
    const proposed = tab.fitAddon.proposeDimensions();
    if (!proposed) return;
    cols = proposed.cols;
    rows = proposed.rows;
  }
  if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
  cols = Math.max(2, cols);
  rows = Math.max(1, rows);

  if (cols !== tab.term.cols || rows !== tab.term.rows) {
    service?.clear();
    tab.term.resize(cols, rows);
  }
  syncPtySize(tab);
}

/** Fits on the next animation frame (multiple requests in one frame collapse into one). */
export function scheduleFit(tab: TerminalTab): void {
  if (tab.fitScheduled || tab.disposed) return;
  tab.fitScheduled = true;
  requestAnimationFrame(() => {
    tab.fitScheduled = false;
    fitNow(tab);
  });
}

export function fitActiveTab(): void {
  const tab = getActiveTab();
  if (tab?.type === 'terminal') scheduleFit(tab);
}

/** Refits when the container resizes, fonts finish loading, or the window moves to a display with another DPI. */
export function watchLayout(container: HTMLElement): void {
  new ResizeObserver(fitActiveTab).observe(container);
  void document.fonts.ready.then(fitActiveTab);
  const watchDpr = (): void => {
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      .addEventListener('change', () => { fitActiveTab(); watchDpr(); }, { once: true });
  };
  watchDpr();
}
