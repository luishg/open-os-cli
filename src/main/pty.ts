// ============================================================
// TERMINAL TABS (PTY registry)
//
// One node-pty process per terminal tab, keyed by the renderer's
// tab id. Responsibilities: spawn (with shell fallback), write,
// resize, kill, batched output to the renderer, exit reporting,
// and working-directory lookup (OSC 7 report, /proc, lsof).
//
// Each entry is a distinct object: PTY callbacks act only while
// their entry is still the registered one, so a late exit of an
// old shell can never touch a newer tab that reused the id.
// ============================================================

import { app } from 'electron';
import * as pty from 'node-pty';
import * as fs from 'fs';
import * as os from 'os';
import type { ShellInfo, TabCreateOptions, TabCreateResult } from '../shared/types';
import { IPC } from '../shared/types';
import { buildPtyEnv } from './env';
import { getConfig } from './config';
import { fallbackShell, getProcessCwd, resolveShell, type ResolvedShell } from './shell';

/** Sends to the renderer; must be a no-op when the window is gone. */
export type Sender = (channel: string, ...args: unknown[]) => void;

interface TerminalEntry {
  proc: pty.IPty;
  shell: ShellInfo;
  /** Last cwd reported by the shell via OSC 7. */
  reportedCwd: string | null;
  /** Output waiting to be flushed to the renderer. */
  pending: string;
  flushTimer: NodeJS.Timeout | null;
  disposables: pty.IDisposable[];
}

/** Output batching (Hyper-style): flush every 5 ms or once 64 KB accumulate. */
const FLUSH_INTERVAL_MS = 5;
const FLUSH_BYTES = 64 * 1024;
const MAX_DIMENSION = 2000;

const tabs = new Map<string, TerminalEntry>();
/** Latest pending createTerminal() per tab id (cleared by killTab, i.e. tab close). */
const pendingCreates = new Map<string, number>();
let createSeq = 0;
let send: Sender = () => {};

/** Installs the renderer sender used for pty:data / pty:exit. */
export function setPtySender(sender: Sender): void {
  send = sender;
}

function flush(tabId: string, entry: TerminalEntry): void {
  if (entry.flushTimer) {
    clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
  }
  if (!entry.pending) return;
  const data = entry.pending;
  entry.pending = '';
  send(IPC.ptyData, tabId, data);
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function spawnShell(shell: ResolvedShell, cwd: string): pty.IPty {
  return pty.spawn(shell.path, shell.args, {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd,
    env: buildPtyEnv({ version: app.getVersion(), systemLocale: app.getSystemLocale() }),
  });
}

async function startCwd(opts: TabCreateOptions | undefined): Promise<string> {
  const home = os.homedir();
  const source = opts?.inheritCwdFromTabId;
  if (source && getConfig().window.inheritWorkingDirectory) {
    const cwd = await getTabCwd(source);
    if (cwd) return cwd;
  }
  return home;
}

/**
 * Starts a shell for a terminal tab. An existing entry with the same
 * id is killed first. If the configured shell cannot be spawned, a
 * fallback (/bin/sh, or %COMSPEC% on Windows) is tried.
 */
export async function createTerminal(tabId: string, opts?: TabCreateOptions): Promise<TabCreateResult> {
  killTab(tabId);
  const token = ++createSeq;
  pendingCreates.set(tabId, token);
  const cwd = await startCwd(opts);
  // The tab may have been closed (or created again) while we awaited.
  if (pendingCreates.get(tabId) !== token) return { ok: false, error: 'Tab was closed' };
  pendingCreates.delete(tabId);

  const preferred = resolveShell(getConfig());
  const candidates = [preferred];
  const fallback = fallbackShell();
  if (fallback.path !== preferred.path) candidates.push(fallback);

  let proc: pty.IPty | null = null;
  let shell: ResolvedShell = preferred;
  const errors: string[] = [];
  for (const candidate of candidates) {
    // On Unix node-pty does not throw for a missing file (the child exits 1),
    // so check up front to make the fallback actually happen.
    if (process.platform !== 'win32' && !isExecutableFile(candidate.path)) {
      errors.push(`${candidate.path}: not found or not executable`);
      continue;
    }
    try {
      proc = spawnShell(candidate, cwd);
      shell = candidate;
      break;
    } catch (err) {
      errors.push(`${candidate.path}: ${(err as Error).message}`);
    }
  }
  if (!proc) {
    console.error('[pty] could not start a shell:', errors.join('; '));
    return { ok: false, error: `Could not start a shell (${errors.join('; ')})` };
  }
  if (errors.length) console.warn('[pty] fell back to', shell.path, 'after:', errors.join('; '));

  const info: ShellInfo = { name: shell.name, path: shell.path, family: shell.family };
  const entry: TerminalEntry = {
    proc,
    shell: info,
    reportedCwd: null,
    pending: '',
    flushTimer: null,
    disposables: [],
  };
  tabs.set(tabId, entry);

  entry.disposables.push(
    proc.onData((data) => {
      if (tabs.get(tabId) !== entry) return;
      entry.pending += data;
      if (entry.pending.length >= FLUSH_BYTES) flush(tabId, entry);
      else if (!entry.flushTimer) entry.flushTimer = setTimeout(() => flush(tabId, entry), FLUSH_INTERVAL_MS);
    }),
    proc.onExit(({ exitCode }) => {
      if (tabs.get(tabId) !== entry) return;
      flush(tabId, entry);
      disposeEntry(entry);
      tabs.delete(tabId);
      send(IPC.ptyExit, tabId, exitCode);
    }),
  );

  return { ok: true, shell: info, cwd };
}

function disposeEntry(entry: TerminalEntry): void {
  if (entry.flushTimer) clearTimeout(entry.flushTimer);
  entry.flushTimer = null;
  entry.pending = '';
  for (const d of entry.disposables) d.dispose();
  entry.disposables = [];
}

export function writePty(tabId: string, data: string): void {
  const entry = tabs.get(tabId);
  if (!entry) return;
  try {
    entry.proc.write(data);
  } catch (err) {
    // Writing to an exiting ConPTY can throw on Windows.
    console.warn('[pty] write failed:', (err as Error).message);
  }
}

export function resizePty(tabId: string, cols: number, rows: number): void {
  const entry = tabs.get(tabId);
  if (!entry) return;
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) return;
  if (cols < 1 || rows < 1 || cols > MAX_DIMENSION || rows > MAX_DIMENSION) return;
  try {
    entry.proc.resize(cols, rows);
  } catch (err) {
    console.warn('[pty] resize failed:', (err as Error).message);
  }
}

/** Kills a tab's shell (if any) and forgets it. No pty:exit is sent. */
export function killTab(tabId: string): void {
  pendingCreates.delete(tabId);
  const entry = tabs.get(tabId);
  if (!entry) return;
  tabs.delete(tabId);
  disposeEntry(entry);
  try {
    entry.proc.kill();
  } catch (err) {
    console.warn('[pty] kill failed:', (err as Error).message);
  }
}

/** Kills every shell (quit, renderer crash). */
export function killAll(): void {
  for (const id of [...tabs.keys()]) killTab(id);
}

/** Remembers the cwd a shell reported via OSC 7 (absolute paths only). */
export function reportCwd(tabId: string, cwd: string): void {
  const entry = tabs.get(tabId);
  if (entry) entry.reportedCwd = cwd;
}

export function getTabShell(tabId: string): ShellInfo | null {
  return tabs.get(tabId)?.shell ?? null;
}

/**
 * Working directory of a tab's shell: the OSC 7 report when it is an
 * existing directory, else /proc (Linux) or lsof (macOS); null when
 * unknown (always on Windows unless the shell reports OSC 7).
 */
export async function getTabCwd(tabId: string): Promise<string | null> {
  const entry = tabs.get(tabId);
  if (!entry) return null;
  if (entry.reportedCwd && (await isDirectory(entry.reportedCwd))) return entry.reportedCwd;
  const cwd = await getProcessCwd(entry.proc.pid);
  return cwd && (await isDirectory(cwd)) ? cwd : null;
}
