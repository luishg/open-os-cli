// ============================================================
// SHELL RESOLUTION & PROCESS HELPERS
//
// resolveShell() decides which shell a new terminal tab runs
// (config `shell` -> $SHELL -> passwd shell -> platform default)
// and with which arguments (login shell on macOS). The result is
// the single source of truth for both the PTY and the AI prompt.
//
// Also: shell-family detection, cwd lookup of a process, quoting
// for POSIX shells, and the path logic for inline Tab completion.
//
// No 'electron' import: everything here is unit-testable.
// ============================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import type { ResolvedConfig, ShellFamily, ShellInfo } from '../shared/types';
import { LAUNCH_ENV, getEnvVar, type EnvMap } from './env';

export type ResolvedShell = ShellInfo & { args: string[] };

const POSIX_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh', 'mksh', 'tcsh', 'csh']);
/** Shells that accept `-l` (start as login shell). */
const LOGIN_FLAG_SHELLS = new Set(['bash', 'zsh', 'fish', 'sh', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'nu']);

/** 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -> 'pwsh', '/usr/bin/zsh' -> 'zsh'. */
export function shellName(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  return base.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase();
}

export function shellFamily(name: string): ShellFamily {
  if (POSIX_SHELLS.has(name)) return 'posix';
  if (name === 'fish') return 'fish';
  if (name === 'pwsh' || name === 'powershell') return 'powershell';
  if (name === 'cmd') return 'cmd';
  if (name === 'nu') return 'nu';
  return 'other';
}

/** Default arguments for a shell on a platform (used when the user gave none). */
export function defaultShellArgs(name: string, platform: NodeJS.Platform): string[] {
  if (name === 'pwsh' || name === 'powershell') {
    // PowerShell ignores -Login unless it is the very first argument.
    return platform === 'darwin' && name === 'pwsh' ? ['-Login', '-NoLogo'] : ['-NoLogo'];
  }
  // macOS terminals start login shells so /etc/zprofile (path_helper) and ~/.zprofile run.
  if (platform === 'darwin' && LOGIN_FLAG_SHELLS.has(name)) return ['-l'];
  return [];
}

/** Everything resolveShell needs from the outside world (injectable for tests). */
export interface ShellResolveContext {
  platform: NodeJS.Platform;
  env: Readonly<EnvMap>;
  /** Login shell from the passwd database ('' when unknown). */
  userShell: string;
  isExecutable(file: string): boolean;
  isFile(file: string): boolean;
}

function defaultContext(): ShellResolveContext {
  let userShell = '';
  try {
    userShell = os.userInfo().shell ?? '';
  } catch {
    // No passwd entry (some containers).
  }
  return {
    platform: process.platform,
    env: LAUNCH_ENV,
    userShell,
    isExecutable: (file) => {
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
    isFile: (file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
  };
}

function isAbsoluteFor(platform: NodeJS.Platform, p: string): boolean {
  return platform === 'win32' ? path.win32.isAbsolute(p) : path.posix.isAbsolute(p);
}

/**
 * Package-manager bin dirs that a Finder/Dock launch on macOS does not
 * have on its PATH (launchd only gives /usr/bin:/bin:/usr/sbin:/sbin).
 */
function extraDarwinDirs(env: Readonly<EnvMap>): string[] {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/run/current-system/sw/bin'];
  const home = getEnvVar(env, 'HOME');
  if (home) dirs.push(path.posix.join(home, '.nix-profile/bin'));
  return dirs;
}

/** Looks a bare command up on PATH (with PATHEXT-ish extensions on Windows). */
export function findOnPath(cmd: string, ctx: ShellResolveContext): string | null {
  const win = ctx.platform === 'win32';
  const pathMod = win ? path.win32 : path.posix;
  const dirs = (getEnvVar(ctx.env, 'PATH') ?? '').split(win ? ';' : ':').filter(Boolean);
  if (ctx.platform === 'darwin') dirs.push(...extraDarwinDirs(ctx.env));
  const exts = win && !/\.[a-z0-9]+$/i.test(cmd) ? ['.exe', '.cmd', '.bat', '.com', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = pathMod.join(dir, cmd + ext);
      if (win ? ctx.isFile(candidate) : ctx.isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function make(file: string, args: string[] | null, platform: NodeJS.Platform): ResolvedShell {
  const name = shellName(file);
  return { name, path: file, family: shellFamily(name), args: args ?? defaultShellArgs(name, platform) };
}

/**
 * Splits the config `shell` value into file + explicit args (null = use defaults).
 * Handles a quoted first token (`"C:\Program Files\...\pwsh.exe" -NoLogo`) and an
 * unquoted path with spaces followed by args (longest prefix that is a file).
 */
export function splitShellValue(value: string, ctx: ShellResolveContext): { file: string; args: string[] | null } {
  const splitArgs = (rest: string | undefined): string[] | null => {
    const parts = (rest ?? '').split(/\s+/).filter(Boolean);
    return parts.length ? parts : null;
  };
  const quoted = /^\s*(["'])(.+?)\1(?:\s+(.*))?$/.exec(value);
  if (quoted) return { file: quoted[2], args: splitArgs(quoted[3]) };
  if (!/\s/.test(value) || ctx.isFile(value)) return { file: value, args: null };
  const parts = value.split(/\s+/).filter(Boolean);
  for (let i = parts.length - 1; i >= 1; i--) {
    const head = parts.slice(0, i).join(' ');
    if (ctx.isFile(head)) return { file: head, args: parts.slice(i) };
  }
  return { file: parts[0], args: parts.slice(1) };
}

/**
 * Resolves the config `shell` value. Returns null on Unix when it does not
 * name an executable file: node-pty does not throw there (the child just
 * exits 1), so the caller must fall through to $SHELL/passwd/default.
 */
function fromConfig(value: string, ctx: ShellResolveContext): ResolvedShell | null {
  let { file, args } = splitShellValue(value, ctx);
  if (!isAbsoluteFor(ctx.platform, file)) file = findOnPath(file, ctx) ?? file;
  if (ctx.platform !== 'win32' && !(isAbsoluteFor(ctx.platform, file) && ctx.isExecutable(file))) {
    console.warn(`[shell] configured shell "${value}" not found or not executable; using the default shell`);
    return null;
  }
  return make(file, args, ctx.platform);
}

function windowsDefault(ctx: ShellResolveContext): ResolvedShell {
  const root = getEnvVar(ctx.env, 'SystemRoot') ?? 'C:\\Windows';
  const ps = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return make(ctx.isFile(ps) ? ps : 'powershell.exe', null, 'win32');
}

/** Absolute path of a command found on the launch PATH, or null. */
export function which(cmd: string): string | null {
  return findOnPath(cmd, defaultContext());
}

/** Resolution with an explicit context (exported for tests). */
export function resolveShellWith(configShell: string | null, ctx: ShellResolveContext): ResolvedShell {
  const configured = configShell?.trim();
  if (configured) {
    const fromCfg = fromConfig(configured, ctx);
    if (fromCfg) return fromCfg;
  }
  if (ctx.platform === 'win32') return windowsDefault(ctx);

  const candidates = [
    ctx.env.SHELL,
    ctx.userShell,
    ctx.platform === 'darwin' ? '/bin/zsh' : '/bin/bash',
  ];
  for (const c of candidates) {
    if (c && isAbsoluteFor(ctx.platform, c) && ctx.isExecutable(c)) return make(c, null, ctx.platform);
  }
  return make('/bin/sh', null, ctx.platform);
}

/** The shell a new terminal tab should run, per config and platform. */
export function resolveShell(cfg: ResolvedConfig): ResolvedShell {
  return resolveShellWith(cfg.shell, defaultContext());
}

/** Last-resort shell when spawning the resolved one fails. */
export function fallbackShell(platform: NodeJS.Platform = process.platform, env: Readonly<EnvMap> = LAUNCH_ENV): ResolvedShell {
  if (platform === 'win32') return make(getEnvVar(env, 'COMSPEC') ?? 'cmd.exe', null, 'win32');
  return make('/bin/sh', null, platform);
}

/**
 * Current working directory of a process: /proc on Linux, lsof on
 * macOS (1 s timeout, no shell involved), null on Windows.
 */
export async function getProcessCwd(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'linux') {
    return fs.promises.readlink(`/proc/${pid}/cwd`).catch(() => null);
  }
  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile(
        '/usr/sbin/lsof',
        ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'],
        { timeout: 1000, encoding: 'utf8' },
        (err, stdout) => {
          if (err) return resolve(null);
          const line = stdout.split('\n').find((l) => l.startsWith('n'));
          resolve(line ? line.slice(1) : null);
        },
      );
    });
  }
  return null;
}

/** Quotes a string as a single POSIX shell word. */
export function shellQuote(s: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface CompletionTarget {
  /** Absolute directory to list. */
  dir: string;
  /** Entry-name prefix to match. */
  prefix: string;
}

/**
 * Splits a partial path typed in the inline prompt into the directory
 * to list and the name prefix to match. '~/' expands to home; relative
 * paths resolve against cwd. Uses the path flavour of `platform`.
 * A bare '~' is left to the caller (it completes to '~/').
 */
export function completionTarget(
  partial: string,
  cwd: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): CompletionTarget {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const seps = platform === 'win32' ? /[\\/]/ : /\//;
  let expanded = partial;
  if (partial === '~' || /^~[\\/]/.test(partial)) expanded = home + partial.slice(1);
  const endsWithSep = partial.length > 0 && seps.test(partial[partial.length - 1]);
  if (endsWithSep || partial === '') return { dir: p.resolve(cwd, expanded), prefix: '' };
  const lastSep = Math.max(expanded.lastIndexOf('/'), platform === 'win32' ? expanded.lastIndexOf('\\') : -1);
  const dirPart = expanded.slice(0, lastSep + 1);
  return { dir: p.resolve(cwd, dirPart || '.'), prefix: expanded.slice(lastSep + 1) };
}

/**
 * True for an absolute path on a local filesystem. Rejects UNC / network paths
 * (\\host\share, //host/share): on Windows merely stat-ing one makes the OS
 * connect over SMB and can leak NTLM credentials, so untrusted input (OSC 7
 * from program output, typed completions) must never reach fs with them.
 */
export function isLocalAbsolutePath(p: string, platform: NodeJS.Platform = process.platform): boolean {
  if (/^[\\/]{2}/.test(p)) return false;
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(p);
  return p.startsWith('/');
}
