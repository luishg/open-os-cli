// ============================================================
// LAUNCH ENVIRONMENT
//
// LAUNCH_ENV is a snapshot of process.env taken when this module
// is first imported. src/main/index.ts imports it FIRST, before
// Electron/Chromium initialise and inject their own variables
// (e.g. GDK_BACKEND=x11 on Wayland), so it reflects the
// environment the user actually launched us with.
//
// buildPtyEnv() derives the environment for terminal shells from
// that snapshot: it removes variables that belong to Electron,
// the AppImage runtime or whichever terminal launched us, and
// adds the standard terminal identification variables.
//
// Pure module: no 'electron' import (values are passed in).
// ============================================================

import * as fs from 'fs';

export type EnvMap = Record<string, string>;

function snapshot(source: NodeJS.ProcessEnv): EnvMap {
  const out: EnvMap = {};
  for (const [k, v] of Object.entries(source)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/** process.env as it was at launch (frozen copy). */
export const LAUNCH_ENV: Readonly<EnvMap> = Object.freeze(snapshot(process.env));

/** Case-insensitive lookup (Windows env keys are case-insensitive). */
export function getEnvVar(env: Readonly<EnvMap>, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  for (const k of Object.keys(env)) {
    if (k.toUpperCase() === upper) return env[k];
  }
  return undefined;
}

/** Exact variable names that must not leak into the user's shell. */
const DROP_EXACT = new Set([
  // Electron / Chromium internals
  'CHROME_DESKTOP', 'ORIGINAL_XDG_CURRENT_DESKTOP', 'GDK_BACKEND',
  // Identity of whatever terminal (or multiplexer) launched us
  'VTE_VERSION', 'WT_SESSION', 'WT_PROFILE_ID', 'TERMINAL_EMULATOR',
  'ITERM_SESSION_ID', 'ITERM_PROFILE', 'TERM_SESSION_ID',
  'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'TMUX', 'TMUX_PANE', 'STY',
]);

/** Variable-name prefixes that must not leak into the user's shell. */
const DROP_PREFIXES = [
  'ELECTRON_', 'TERM_PROGRAM', 'KITTY_', 'ALACRITTY_', 'WEZTERM_', 'GHOSTTY_', 'KONSOLE_', 'VSCODE_',
];

/** Path-list variables the AppImage runtime (AppRun) prepends its own entries to. */
const APPIMAGE_PATH_VARS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR'];
const APPIMAGE_VARS = ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD'];

function hasUtf8(v: string | undefined): boolean {
  return !!v && /utf-?8/i.test(v);
}

/**
 * Maps a BCP-47 system locale ('es-ES', 'zh-Hans-CN', 'es-419', 'en')
 * to a POSIX UTF-8 locale name ('es_ES.UTF-8'), or null when no
 * language_REGION pair can be derived.
 */
export function posixUtf8Locale(bcp47: string): string | null {
  const parts = bcp47.trim().split(/[-_]/);
  const lang = parts[0]?.toLowerCase() ?? '';
  if (!/^[a-z]{2,3}$/.test(lang)) return null;
  const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p));
  return region ? `${lang}_${region.toUpperCase()}.UTF-8` : null;
}

function macLocaleExists(name: string): boolean {
  try {
    return fs.existsSync(`/usr/share/locale/${name}`);
  } catch {
    return false;
  }
}

export interface PtyEnvOptions {
  /** App version, for TERM_PROGRAM_VERSION. */
  version: string;
  /** app.getSystemLocale() (macOS only, used to pick a UTF-8 LANG). */
  systemLocale?: string;
  /** Defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** Defaults to LAUNCH_ENV. */
  base?: Readonly<EnvMap>;
  /** Whether a POSIX locale is installed (macOS). Defaults to checking /usr/share/locale. */
  localeExists?: (name: string) => boolean;
}

/** Environment for a new PTY shell. */
export function buildPtyEnv(opts: PtyEnvOptions): EnvMap {
  const platform = opts.platform ?? process.platform;
  const env: EnvMap = { ...(opts.base ?? LAUNCH_ENV) };

  // Electron replaces XDG_CURRENT_DESKTOP (e.g. with "Unity") and keeps the original aside.
  if (env.ORIGINAL_XDG_CURRENT_DESKTOP) env.XDG_CURRENT_DESKTOP = env.ORIGINAL_XDG_CURRENT_DESKTOP;

  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (DROP_EXACT.has(upper) || DROP_PREFIXES.some((p) => upper.startsWith(p))) delete env[key];
  }

  // AppImage: AppRun prepends its mount point (and relative './' entries) to path lists.
  const appdir = env.APPDIR;
  if (platform === 'linux' && env.APPIMAGE && appdir) {
    const root = appdir.replace(/\/+$/, '');
    for (const key of APPIMAGE_PATH_VARS) {
      const value = env[key];
      if (value === undefined) continue;
      const kept = value
        .split(':')
        .filter((p) => p !== '' && !p.startsWith('.') && p !== root && !p.startsWith(root + '/'));
      if (kept.length > 0) env[key] = kept.join(':');
      else delete env[key];
    }
    for (const key of APPIMAGE_VARS) delete env[key];
  }

  if (platform !== 'win32') env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'open-os-cli';
  env.TERM_PROGRAM_VERSION = opts.version;

  // Locale: GUI launches on macOS have no LANG at all; some Linux sessions neither.
  if (platform === 'darwin') {
    if (!hasUtf8(env.LC_ALL) && !hasUtf8(env.LC_CTYPE) && !hasUtf8(env.LANG)) {
      const exists = opts.localeExists ?? macLocaleExists;
      const candidate = posixUtf8Locale(opts.systemLocale ?? '');
      env.LANG = candidate && exists(candidate) ? candidate : 'en_US.UTF-8';
    }
  } else if (platform === 'linux') {
    if (!env.LANG && !env.LC_ALL) env.LANG = 'C.UTF-8';
  }

  return env;
}
