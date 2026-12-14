// ============================================================
// CONFIG I/O
//
// Owns ~/.config/open-os-cli (or $XDG_CONFIG_HOME/open-os-cli on
// Linux): reads config.conf and the active theme, caches the
// resolved values, writes single keys atomically, creates the
// commented template on demand and watches both files so changes
// apply live. Parsing/validation lives in config-parse.ts.
//
// No 'electron' import (the app version is passed to initConfig).
// ============================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ResolvedConfig, ThemeColors } from '../shared/types';
import { LAUNCH_ENV } from './env';
import {
  DEFAULT_THEME,
  isSafeThemeName,
  missingKeysAppendix,
  parseConf,
  parseKeybinding,
  parseTheme,
  renderDefaultConfig,
  resolveApiKey,
  resolveConfig,
  resolveConfigDir,
  setConfKey,
} from './config-parse';

export const CONFIG_DIR = resolveConfigDir({
  platform: process.platform,
  home: os.homedir(),
  xdgConfigHome: LAUNCH_ENV.XDG_CONFIG_HOME,
  exists: (f) => fs.existsSync(f),
});
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.conf');
export const THEMES_DIR = path.join(CONFIG_DIR, 'themes');

export interface ConfigState {
  config: ResolvedConfig;
  theme: ThemeColors;
}

let appVersion = '0.0.0';
let rawCache: Record<string, string> | null = null;
let stateCache: ConfigState | null = null;
let lastThemeWarning = '';

function readRaw(): Record<string, string> {
  try {
    return parseConf(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function themeFile(name: string | null): string | null {
  return name && isSafeThemeName(name) ? path.join(THEMES_DIR, `${name}.json`) : null;
}

function loadTheme(name: string | null): ThemeColors {
  const file = themeFile(name);
  if (!file) return DEFAULT_THEME;
  try {
    return parseTheme(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    const warning = `[config] theme "${name}" not loaded: ${(err as Error).message}`;
    if (warning !== lastThemeWarning) console.warn(warning);
    lastThemeWarning = warning;
    return DEFAULT_THEME;
  }
}

function load(): ConfigState {
  rawCache = readRaw();
  const trigger = rawCache['keybind-ai-trigger'];
  if (trigger && !parseKeybinding(trigger)) {
    console.warn(`[config] invalid keybind-ai-trigger "${trigger}", using the default`);
  }
  const config = resolveConfig(rawCache, {
    envOllamaHost: LAUNCH_ENV.OLLAMA_HOST,
    envApiKey: LAUNCH_ENV.OLLAMA_API_KEY,
  });
  stateCache = { config, theme: loadTheme(config.theme) };
  return stateCache;
}

function state(): ConfigState {
  return stateCache ?? load();
}

/** Resolved config (cached; refreshed when the file changes). */
export function getConfig(): ResolvedConfig {
  return state().config;
}

/** Active theme merged over the defaults. */
export function getTheme(): ThemeColors {
  return state().theme;
}

/** ollama.com API key from config or OLLAMA_API_KEY. Never sent to the renderer. */
export function getOllamaApiKey(): string | null {
  if (!rawCache) load();
  return resolveApiKey(rawCache ?? {}, LAUNCH_ENV.OLLAMA_API_KEY);
}

/**
 * Writes a file atomically (tmp + rename in the real file's directory,
 * so symlinked dotfiles stay symlinks) keeping its permission bits.
 * Falls back to a direct write when rename is refused (Windows
 * EPERM/EBUSY while an editor or antivirus holds the file).
 */
function atomicWrite(file: string, content: string): void {
  let target = file;
  try {
    target = fs.realpathSync(file);
  } catch {
    // Does not exist yet.
  }
  let mode = 0o600;
  try {
    // Keep the owner's bits but never group/other access (the file may hold an API key).
    mode = (fs.statSync(target).mode & 0o777 & ~0o077) | 0o600;
  } catch {
    // New file: private by default (it may hold an API key).
  }
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode });
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES' && code !== 'EXDEV') throw err;
    fs.writeFileSync(target, content, { mode });
  }
}

/** Removes group/other access from config.conf (0.7.x created it 0644). Best effort. */
function makePrivate(file: string): void {
  if (process.platform === 'win32') return;
  try {
    if (fs.statSync(file).mode & 0o077) fs.chmodSync(file, 0o600);
  } catch {
    // Read-only filesystem (e.g. a Nix store symlink) or not ours: leave it.
  }
}

/** Remembers the app version (for the "Added by" header) and migrates config.json. */
export function initConfig(version: string): void {
  appVersion = version;
  migrateJsonConfig();
}

/** 0.x stored only `model` in config.json: move it into a fresh config.conf once. */
function migrateJsonConfig(): void {
  const oldFile = path.join(CONFIG_DIR, 'config.json');
  try {
    if (!fs.existsSync(oldFile) || fs.existsSync(CONFIG_FILE)) return;
    const old: unknown = JSON.parse(fs.readFileSync(oldFile, 'utf8'));
    const model = typeof old === 'object' && old !== null ? (old as { model?: unknown }).model : undefined;
    if (typeof model !== 'string' || !model || /[\r\n]/.test(model)) return;
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    atomicWrite(CONFIG_FILE, setConfKey(renderDefaultConfig(), 'model', model));
    // The old file is left in place for safety.
  } catch (err) {
    console.warn('[config] config.json migration skipped:', (err as Error).message);
  }
}

/**
 * Makes sure config.conf exists. A missing file gets the commented
 * template; an existing one only gets newly-introduced keys appended
 * as commented defaults — existing lines are never rewritten.
 */
export function ensureConfigFile(): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  let content: string;
  try {
    content = fs.readFileSync(CONFIG_FILE, 'utf8');
  } catch {
    atomicWrite(CONFIG_FILE, renderDefaultConfig());
    return;
  }
  makePrivate(CONFIG_FILE);
  const appendix = missingKeysAppendix(content, appVersion);
  if (!appendix) return;
  try {
    fs.appendFileSync(CONFIG_FILE, appendix);
  } catch (err) {
    // Read-only config (chmod 444, home-manager symlink): still let the user open it.
    console.warn('[config] could not document new keys:', (err as Error).message);
  }
}

/** Sets one key (value must be single-line), keeping the rest of the file. Returns the new config. */
export function saveConfigKey(key: string, value: string): ResolvedConfig {
  if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) throw new Error('config values must be single-line');
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  let content: string;
  try {
    content = fs.readFileSync(CONFIG_FILE, 'utf8');
  } catch {
    content = renderDefaultConfig();
  }
  atomicWrite(CONFIG_FILE, setConfKey(content, key, value));
  return load().config;
}

/**
 * Polls config.conf and the active theme file (1 s) and calls
 * `listener` when the resolved config or theme actually changed.
 * Returns a function that stops watching.
 */
export function watchConfig(listener: (next: ConfigState, prev: ConfigState) => void): () => void {
  let prev = state();
  let watchedTheme: string | null = null;

  const check = (): void => {
    const next = load();
    syncThemeWatch(next.config.theme);
    if (JSON.stringify(next) === JSON.stringify(prev)) return;
    const old = prev;
    prev = next;
    listener(next, old);
  };

  const syncThemeWatch = (name: string | null): void => {
    const file = themeFile(name);
    if (file === watchedTheme) return;
    if (watchedTheme) fs.unwatchFile(watchedTheme, check);
    watchedTheme = file;
    if (file) fs.watchFile(file, { interval: 1000 }, check);
  };

  fs.watchFile(CONFIG_FILE, { interval: 1000 }, check);
  syncThemeWatch(prev.config.theme);

  return () => {
    fs.unwatchFile(CONFIG_FILE, check);
    if (watchedTheme) fs.unwatchFile(watchedTheme, check);
    watchedTheme = null;
  };
}
