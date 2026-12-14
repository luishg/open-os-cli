// ============================================================
// Tab bar and tab lifecycle shared by terminal and chat tabs:
// DOM entries, activation, closing (focus moves to the neighbour;
// closing the last tab closes the window), cycling and titles.
// Type-specific work is delegated to each tab's activate()/dispose().
// ============================================================

import { api } from './api';
import { app, getActiveTab, tabs, type Tab } from './state';

const tabBar = document.getElementById('tab-bar') as HTMLDivElement;
const addBtn = document.getElementById('tab-add') as HTMLButtonElement;
const container = document.getElementById('terminal-container') as HTMLDivElement;

/** Creates the tab-bar entry and the pane for a new tab (not yet registered). */
export function createTabDom(id: string, title: string, paneClass: string): {
  tabEl: HTMLDivElement; titleEl: HTMLSpanElement; paneEl: HTMLDivElement;
} {
  const tabEl = document.createElement('div');
  tabEl.className = 'tab';
  tabEl.dataset.tabId = id;
  tabEl.title = title;

  const titleEl = document.createElement('span');
  titleEl.className = 'tab-title';
  titleEl.textContent = title;
  tabEl.appendChild(titleEl);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'tab-close';
  closeBtn.type = 'button';
  closeBtn.title = 'Close tab';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(id);
  });
  tabEl.appendChild(closeBtn);
  tabEl.addEventListener('click', () => switchToTab(id));
  tabEl.addEventListener('auxclick', (e) => {
    if (e.button === 1) closeTab(id);
  });

  tabBar.insertBefore(tabEl, addBtn);

  const paneEl = document.createElement('div');
  paneEl.className = paneClass;
  paneEl.dataset.tabId = id;
  container.appendChild(paneEl);
  return { tabEl, titleEl, paneEl };
}

function updateTabCount(): void {
  tabBar.dataset.tabCount = String(tabs.size);
}

function updateDocumentTitle(): void {
  const tab = getActiveTab();
  document.title = tab ? `${tab.title} — open-os cli` : 'open-os cli';
}

export function registerTab(tab: Tab): void {
  tabs.set(tab.id, tab);
  updateTabCount();
}

export function setTabTitle(tab: Tab, short: string, full: string): void {
  tab.titleEl.textContent = short;
  tab.tabEl.title = full;
  tab.title = full;
  if (tab.id === app.activeTabId) updateDocumentTitle();
}

export function switchToTab(tabId: string): void {
  const next = tabs.get(tabId);
  if (!next) return;
  if (tabId !== app.activeTabId) {
    const prev = getActiveTab();
    prev?.paneEl.classList.remove('active');
    prev?.tabEl.classList.remove('active');
    next.paneEl.classList.add('active');
    next.tabEl.classList.add('active');
    app.activeTabId = tabId;
    next.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateDocumentTitle();
  }
  next.activate();
}

/**
 * Closes a tab. Closing the last tab closes the window (and quits the app):
 * directly after a clean shell exit, otherwise only after confirmation.
 */
export function closeTab(tabId: string, opts: { fromExit?: boolean } = {}): void {
  const tab = tabs.get(tabId);
  if (!tab) return;
  if (tabs.size <= 1) {
    if (opts.fromExit || window.confirm('Close the last tab and quit open-os cli?')) window.close();
    return;
  }
  const order = [...tabs.keys()];
  const idx = order.indexOf(tabId);

  tab.dispose();
  api.tabClose(tabId);
  tab.tabEl.remove();
  tab.paneEl.remove();
  tabs.delete(tabId);
  updateTabCount();

  if (app.activeTabId === tabId) {
    app.activeTabId = '';
    const nextId = order[idx + 1] ?? order[idx - 1];
    if (nextId) switchToTab(nextId);
  }
}

/** Activates the next (+1) or previous (-1) tab, wrapping around. */
export function cycleTab(delta: 1 | -1): void {
  const order = [...tabs.keys()];
  if (order.length < 2) return;
  const idx = order.indexOf(app.activeTabId);
  switchToTab(order[(idx + delta + order.length) % order.length]);
}

/** 0-based; index 8 (Cmd+9) means the last tab, as in browsers. */
export function gotoTab(index: number): void {
  const order = [...tabs.keys()];
  const id = index === 8 ? order[order.length - 1] : order[index];
  if (id) switchToTab(id);
}
