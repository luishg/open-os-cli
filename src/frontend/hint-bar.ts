// ============================================================
// Hint bar (bottom strip): shows the AI trigger, the model and a
// click target for the model panel; its tooltip lists the keyboard
// shortcuts. flashHint() shows a short-lived message in its place.
// ============================================================

import { isMac } from './api';
import { aiTriggerLabel, currentModel } from './state';

const hintBar = document.getElementById('hint-bar') as HTMLDivElement;
let flashTimer: number | null = null;

function shortcutsTooltip(): string {
  const trigger = aiTriggerLabel();
  const lines = isMac
    ? [
      `${trigger}  inline AI`,
      'Cmd+T  new tab · Cmd+Shift+T  new chat tab · Cmd+W  close tab',
      'Cmd+Shift+] / Cmd+Shift+[  next / previous tab · Cmd+1…9  go to tab',
      'Cmd+K  clear · Cmd+= / Cmd+- / Cmd+0  zoom',
      'Cmd+click a link to open it',
    ]
    : [
      `${trigger}  inline AI`,
      'Ctrl+Shift+T  new tab · Ctrl+Shift+W  close tab',
      'Ctrl+Tab / Ctrl+Shift+Tab  next / previous tab',
      'Ctrl+Shift+C / Ctrl+Shift+V  copy / paste',
      'Ctrl+= / Ctrl+- / Ctrl+0  zoom',
      'Ctrl+click a link to open it',
    ];
  return lines.join('\n');
}

export function updateHintBar(): void {
  hintBar.title = shortcutsTooltip();
  if (flashTimer !== null) return;
  const model = currentModel();
  hintBar.textContent = `${aiTriggerLabel()} — open-os inline  |  Click here — model panel${model ? ` · ${model}` : ''}`;
  hintBar.classList.remove('message');
}

/** Shows `message` in the hint bar for `ms` milliseconds. */
export function flashHint(message: string, ms = 4000): void {
  if (flashTimer !== null) window.clearTimeout(flashTimer);
  hintBar.textContent = message;
  hintBar.classList.add('message');
  flashTimer = window.setTimeout(() => {
    flashTimer = null;
    updateHintBar();
  }, ms);
}

export function setHintBarHidden(hidden: boolean): void {
  hintBar.classList.toggle('hidden', hidden);
}

export function onHintBarClick(handler: () => void): void {
  hintBar.addEventListener('click', handler);
}
