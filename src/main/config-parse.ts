// ============================================================
// CONFIG PARSING (pure)
//
// Everything about config.conf that does not touch the disk:
// the Ghostty/Kitty-style `key = value` parser, resolution of
// raw keys into a fully-typed ResolvedConfig (with defaults and
// validation), Ollama host normalisation, theme JSON parsing,
// the commented default template, single-key edits that keep the
// rest of the file intact, config-dir selection, keybinding
// parsing and the built-in shortcut table. src/main/config.ts does
// the I/O around these.
//
// No 'electron' / fs imports: unit-tested in test/config.test.ts
// and test/keybinding.test.ts.
// ============================================================

import * as path from 'path';
import type { AppCommand, CursorStyle, ResolvedConfig, ThemeColors, WebSearchProvider } from '../shared/types';

export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';
export const DEFAULT_AI_TRIGGER = 'Ctrl+Space';

export const DEFAULT_CONFIG: ResolvedConfig = {
  model: null,
  theme: null,
  shell: null,
  font: {
    family: '"Cascadia Code", "Fira Code", "JetBrains Mono", monospace',
    size: 14,
  },
  cursor: { blink: true, style: 'block' },
  window: {
    padding: { top: 16, right: 20, bottom: 16, left: 20 },
    scrollback: 10000,
    inheritWorkingDirectory: true,
  },
  keybindings: { aiTrigger: DEFAULT_AI_TRIGGER },
  ollama: { host: DEFAULT_OLLAMA_HOST },
  chat: {
    toolsEnabled: true,
    webSearchProvider: 'duckduckgo',
    searxngUrl: null,
    hasOllamaApiKey: false,
  },
};

export const DEFAULT_THEME: ThemeColors = {
  terminal: {
    background: '#1a1a2e',
    foreground: '#e0e0e0',
    cursor: '#00b4d8',
    selectionBackground: '#00b4d844',
  },
  ui: {
    background: '#1a1a2e',
    panelBackground: '#0d1b2a',
    panelBorder: '#00b4d8',
    panelHeaderBackground: '#0a1628',
    hintBarBackground: '#0a1628',
    hintBarColor: '#3a5a7c',
    accent: '#00b4d8',
  },
};

// ---------- .conf parsing ----------

/** Keys whose values legitimately contain quotes and must never be unquoted. */
const KEEP_QUOTES = new Set(['font-family']);

/** Removes one surrounding pair of matching quotes when no other quote of that kind is inside. */
export function stripQuotes(value: string): string {
  if (value.length < 2) return value;
  const q = value[0];
  if ((q !== '"' && q !== "'") || value[value.length - 1] !== q) return value;
  const inner = value.slice(1, -1);
  return inner.includes(q) ? value : inner;
}

/** Parses `key = value` lines; '#' starts a comment line. Later keys win. */
export function parseConf(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    if (!key) continue;
    const raw = trimmed.slice(eq + 1).trim();
    result[key] = KEEP_QUOTES.has(key) ? raw : stripQuotes(raw);
  }
  return result;
}

export function parseBool(value: string | undefined, fallback: boolean): boolean {
  switch (value?.trim().toLowerCase()) {
    case 'true': case 'yes': case 'on': case '1': return true;
    case 'false': case 'no': case 'off': case '0': return false;
    default: return fallback;
  }
}

function parseIntIn(value: string | undefined, min: number, max: number, fallback: number): number {
  // An optional "px" suffix is accepted: 0.7.x read these with parseFloat/parseInt.
  const m = value === undefined ? null : /^\s*(-?\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(value);
  if (!m) return fallback;
  return Math.max(min, Math.min(max, Math.round(Number(m[1]))));
}

/**
 * Normalises an Ollama host the way the ollama CLI reads OLLAMA_HOST:
 * no scheme -> http + port 11434; explicit scheme without port -> the
 * scheme's default port; unspecified bind addresses (0.0.0.0, ::) and
 * 'localhost' -> loopback IPv4/IPv6 (Ollama binds IPv4 by default).
 * Returns null for unusable values.
 */
export function normalizeOllamaHost(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (!hasScheme) {
    if (s.startsWith(':')) s = '127.0.0.1' + s;
    s = 'http://' + s;
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  if (u.hostname === '0.0.0.0' || u.hostname === 'localhost') u.hostname = '127.0.0.1';
  if (u.hostname === '[::]') u.hostname = '[::1]';
  if (!hasScheme && !u.port) u.port = '11434';
  const pathname = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${pathname}`;
}

function normalizeHttpUrl(raw: string | undefined): string | null {
  const s = raw?.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The ollama.com API key: config value first, then the OLLAMA_API_KEY env var. */
export function resolveApiKey(raw: Record<string, string>, envKey: string | undefined): string | null {
  return raw['ollama-api-key']?.trim() || envKey?.trim() || null;
}

export interface ResolveContext {
  /** OLLAMA_HOST from the launch environment. */
  envOllamaHost?: string;
  /** OLLAMA_API_KEY from the launch environment. */
  envApiKey?: string;
}

const CURSOR_STYLES: readonly CursorStyle[] = ['block', 'underline', 'bar'];
const SEARCH_PROVIDERS: readonly WebSearchProvider[] = ['duckduckgo', 'ollama', 'searxng'];

/** Flat raw keys -> fully-typed config (every field always valid). */
export function resolveConfig(raw: Record<string, string>, ctx: ResolveContext = {}): ResolvedConfig {
  const d = DEFAULT_CONFIG;
  const pad = d.window.padding;
  const cursorStyle = raw['cursor-style']?.trim().toLowerCase() as CursorStyle | undefined;
  const provider = raw['web-search-provider']?.trim().toLowerCase() as WebSearchProvider | undefined;
  const hasKey = resolveApiKey(raw, ctx.envApiKey) !== null;
  const trigger = raw['keybind-ai-trigger']?.trim();

  return {
    model: raw['model']?.trim() || null,
    theme: raw['theme']?.trim() || null,
    shell: raw['shell']?.trim() || null,
    font: {
      family: raw['font-family']?.trim() || d.font.family,
      size: parseIntIn(raw['font-size'], 6, 72, d.font.size),
    },
    cursor: {
      blink: parseBool(raw['cursor-blink'], d.cursor.blink),
      style: cursorStyle && CURSOR_STYLES.includes(cursorStyle) ? cursorStyle : d.cursor.style,
    },
    window: {
      padding: {
        top: parseIntIn(raw['window-padding-top'], 0, 200, pad.top),
        right: parseIntIn(raw['window-padding-right'], 0, 200, pad.right),
        bottom: parseIntIn(raw['window-padding-bottom'], 0, 200, pad.bottom),
        left: parseIntIn(raw['window-padding-left'], 0, 200, pad.left),
      },
      scrollback: parseIntIn(raw['window-scrollback'], 0, 100000, d.window.scrollback),
      inheritWorkingDirectory: parseBool(raw['window-inherit-working-directory'], d.window.inheritWorkingDirectory),
    },
    keybindings: {
      // An unparseable chord falls back to the default so the UI label matches what works.
      aiTrigger: trigger && parseKeybinding(trigger) ? trigger : d.keybindings.aiTrigger,
    },
    ollama: {
      host:
        normalizeOllamaHost(raw['ollama-host'] ?? '') ??
        normalizeOllamaHost(ctx.envOllamaHost ?? '') ??
        DEFAULT_OLLAMA_HOST,
    },
    chat: {
      toolsEnabled: parseBool(raw['chat-tools-enabled'], d.chat.toolsEnabled),
      webSearchProvider:
        provider && SEARCH_PROVIDERS.includes(provider) ? provider : hasKey ? 'ollama' : 'duckduckgo',
      searxngUrl: normalizeHttpUrl(raw['searxng-url']),
      hasOllamaApiKey: hasKey,
    },
  };
}

// ---------- Themes ----------

/** Theme names map to <dir>/themes/<name>.json: reject anything that could escape that dir. */
export function isSafeThemeName(name: string): boolean {
  return name.length > 0 && name.length <= 128 && !/[\\/\0]/.test(name) && !name.startsWith('.');
}

function color(v: unknown, fallback: string): string;
function color(v: unknown): string | undefined;
function color(v: unknown, fallback?: string): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 ? v : fallback;
}

const ANSI_KEYS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
  'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const;
const UI_KEYS = [
  'background', 'panelBackground', 'panelBorder', 'panelHeaderBackground',
  'hintBarBackground', 'hintBarColor', 'accent',
] as const;

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Parsed theme JSON merged over DEFAULT_THEME (invalid fields fall back to defaults). */
export function parseTheme(json: unknown): ThemeColors {
  const root = asRecord(json);
  const t = asRecord(root.terminal);
  const u = asRecord(root.ui);
  const dt = DEFAULT_THEME.terminal;

  const terminal: ThemeColors['terminal'] = {
    background: color(t.background, dt.background),
    foreground: color(t.foreground, dt.foreground),
    cursor: color(t.cursor, dt.cursor),
    selectionBackground: color(t.selectionBackground, dt.selectionBackground),
  };
  for (const k of ANSI_KEYS) {
    const c = color(t[k]);
    if (c !== undefined) terminal[k] = c;
  }
  const ui = { ...DEFAULT_THEME.ui };
  for (const k of UI_KEYS) ui[k] = color(u[k], ui[k]);
  return { terminal, ui };
}

// ---------- Template & editing ----------

interface KeySpec {
  key: string;
  /** Value shown in the commented default line. */
  example: string;
  /** One-line description written above the key. */
  doc: string;
}

/** Every known key, in template order. */
export const KNOWN_KEYS: readonly KeySpec[] = [
  { key: 'model', example: '', doc: 'Ollama model (normally chosen from the model panel)' },
  { key: 'ollama-host', example: DEFAULT_OLLAMA_HOST, doc: 'Ollama server (empty = OLLAMA_HOST env var, else http://127.0.0.1:11434)' },
  { key: 'theme', example: 'dracula', doc: 'Theme name: loads themes/<name>.json next to this file' },
  { key: 'font-family', example: DEFAULT_CONFIG.font.family, doc: 'Font' },
  { key: 'font-size', example: String(DEFAULT_CONFIG.font.size), doc: 'Font size in px (6-72)' },
  { key: 'cursor-blink', example: String(DEFAULT_CONFIG.cursor.blink), doc: 'Cursor blinking (true/false)' },
  { key: 'cursor-style', example: DEFAULT_CONFIG.cursor.style, doc: 'Cursor style: block | underline | bar' },
  { key: 'window-padding-top', example: String(DEFAULT_CONFIG.window.padding.top), doc: 'Padding around the terminal in px' },
  { key: 'window-padding-right', example: String(DEFAULT_CONFIG.window.padding.right), doc: 'Padding around the terminal in px' },
  { key: 'window-padding-bottom', example: String(DEFAULT_CONFIG.window.padding.bottom), doc: 'Padding around the terminal in px' },
  { key: 'window-padding-left', example: String(DEFAULT_CONFIG.window.padding.left), doc: 'Padding around the terminal in px' },
  { key: 'window-scrollback', example: String(DEFAULT_CONFIG.window.scrollback), doc: 'Scrollback lines per terminal tab' },
  { key: 'window-inherit-working-directory', example: 'true', doc: 'New terminal tabs start in the current tab\'s directory' },
  { key: 'shell', example: '', doc: 'Shell for new tabs (empty = auto). Examples: /usr/bin/fish, pwsh, cmd.exe' },
  { key: 'keybind-ai-trigger', example: DEFAULT_AI_TRIGGER, doc: 'AI trigger key, e.g. Ctrl+Space, Ctrl+Shift+A, Alt+Space, F12' },
  { key: 'chat-tools-enabled', example: 'true', doc: 'Chat agent web tools (needs a model with the "tools" capability)' },
  { key: 'web-search-provider', example: 'duckduckgo', doc: 'web_search provider: duckduckgo | ollama (needs API key) | searxng' },
  { key: 'searxng-url', example: 'http://localhost:8080', doc: 'SearXNG base URL (for web-search-provider = searxng)' },
  { key: 'ollama-api-key', example: '', doc: 'ollama.com API key for web search (or set OLLAMA_API_KEY)' },
];

function commented(spec: KeySpec): string {
  return spec.example ? `# ${spec.key} = ${spec.example}` : `# ${spec.key} =`;
}

/** Full commented template for a brand-new config file. */
export function renderDefaultConfig(): string {
  const lines = [
    '# open-os-cli configuration',
    '# Format: key = value   (lines starting with # are comments)',
    '# Every setting below shows its default. Remove the leading "# " to change it.',
    '# Changes are picked up automatically; "shell" applies to new tabs.',
    '',
  ];
  let lastDoc = '';
  for (const spec of KNOWN_KEYS) {
    if (spec.doc !== lastDoc) {
      if (lastDoc) lines.push('');
      lines.push(`# ${spec.doc}`);
      lastDoc = spec.doc;
    }
    lines.push(commented(spec));
  }
  lines.push('');
  return lines.join('\n');
}

export function detectEol(content: string): '\r\n' | '\n' {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

function keyLineRegex(key: string, allowComment: boolean): RegExp {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*${allowComment ? '#?\\s*' : ''}${escaped}\\s*=`, 'i');
}

/**
 * Text to append to an existing config so it documents keys added in
 * newer versions (as commented defaults). '' when nothing is missing.
 * Existing lines are never touched.
 */
export function missingKeysAppendix(content: string, version: string): string {
  const lines = content.split(/\r?\n/);
  const missing = KNOWN_KEYS.filter((spec) => !lines.some((l) => keyLineRegex(spec.key, true).test(l)));
  if (missing.length === 0) return '';
  const eol = detectEol(content);
  const out: string[] = [];
  if (content.length > 0 && !content.endsWith('\n')) out.push('');
  out.push('', `# Added by open-os-cli ${version}`);
  for (const spec of missing) out.push(`# ${spec.doc}`, commented(spec));
  out.push('');
  return out.join(eol);
}

/**
 * Sets `key = value` in a config file's content: replaces the first
 * active line for the key, else the first commented-out line, else
 * appends. Keeps every other line and the file's EOL style.
 */
export function setConfKey(content: string, key: string, value: string): string {
  const eol = detectEol(content);
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const bom = text === content ? '' : '﻿';
  const lines = text.length > 0 ? text.split(/\r?\n/) : [];
  const newLine = value ? `${key} = ${value}` : `${key} =`;

  let idx = lines.findIndex((l) => !l.trim().startsWith('#') && keyLineRegex(key, false).test(l));
  if (idx === -1) idx = lines.findIndex((l) => keyLineRegex(key, true).test(l));
  if (idx !== -1) {
    lines[idx] = newLine;
  } else {
    // Append before any trailing empty lines so the file does not grow blank lines.
    let at = lines.length;
    while (at > 0 && lines[at - 1].trim() === '') at--;
    lines.splice(at, 0, newLine);
    if (lines[lines.length - 1] !== '') lines.push('');
  }
  return bom + lines.join(eol);
}

// ---------- Config directory ----------

export interface ConfigDirContext {
  platform: NodeJS.Platform;
  home: string;
  xdgConfigHome: string | undefined;
  exists(file: string): boolean;
}

/**
 * Linux honours $XDG_CONFIG_HOME, but keeps reading the legacy
 * ~/.config/open-os-cli when only that one has a config.conf.
 * macOS and Windows always use ~/.config/open-os-cli.
 */
export function resolveConfigDir(ctx: ConfigDirContext): string {
  const legacy = path.join(ctx.home, '.config', 'open-os-cli');
  const xdg = ctx.xdgConfigHome;
  if (ctx.platform !== 'linux' || !xdg || !path.isAbsolute(xdg)) return legacy;
  const xdgDir = path.join(xdg, 'open-os-cli');
  if (xdgDir === legacy) return legacy;
  if (ctx.exists(path.join(xdgDir, 'config.conf')) || !ctx.exists(path.join(legacy, 'config.conf'))) return xdgDir;
  return legacy;
}

// ---------- Keybindings ----------

/** A key chord in Electron `before-input-event` terms. */
export interface ParsedKeybinding {
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  /** KeyboardEvent.code, e.g. 'Space', 'KeyA', 'Digit1', 'F12'. */
  code: string;
}

const NAMED_KEYS: Record<string, string> = {
  space: 'Space', enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape',
  backspace: 'Backspace', delete: 'Delete', del: 'Delete', insert: 'Insert', ins: 'Insert',
  home: 'Home', end: 'End', pageup: 'PageUp', pgup: 'PageUp', pagedown: 'PageDown', pgdn: 'PageDown',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
  ',': 'Comma', comma: 'Comma', '.': 'Period', period: 'Period', '/': 'Slash', slash: 'Slash',
  ';': 'Semicolon', semicolon: 'Semicolon', "'": 'Quote', quote: 'Quote',
  '[': 'BracketLeft', bracketleft: 'BracketLeft', ']': 'BracketRight', bracketright: 'BracketRight',
  '-': 'Minus', minus: 'Minus', '=': 'Equal', equal: 'Equal',
  '`': 'Backquote', backquote: 'Backquote', '\\': 'Backslash', backslash: 'Backslash',
};

const MODIFIERS: Record<string, keyof Omit<ParsedKeybinding, 'code'>> = {
  ctrl: 'control', control: 'control',
  shift: 'shift',
  alt: 'alt', option: 'alt', opt: 'alt',
  meta: 'meta', cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', windows: 'meta',
};

/**
 * Parses a human-readable chord ('Ctrl+Space', 'Ctrl+Shift+A', 'Cmd+1',
 * 'Ctrl++', 'F12'). Returns null when the key or a modifier is unknown,
 * or when a non-function key has no modifier (it would hijack typing).
 */
export function parseKeybinding(binding: string): ParsedKeybinding | null {
  const s = binding.trim();
  if (!s) return null;
  let keyPart: string;
  let modPart: string;
  if (s === '+' || s.endsWith('++')) {
    keyPart = '+';
    modPart = s.slice(0, -2);
  } else {
    const idx = s.lastIndexOf('+');
    keyPart = s.slice(idx + 1).trim();
    modPart = idx === -1 ? '' : s.slice(0, idx);
  }

  const kb: ParsedKeybinding = { control: false, shift: false, alt: false, meta: false, code: '' };
  for (const m of modPart.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    const mod = MODIFIERS[m];
    if (!mod) return null;
    kb[mod] = true;
  }

  const lower = keyPart.toLowerCase();
  let isFunctionKey = false;
  if (lower === '+' || lower === 'plus') {
    kb.code = 'Equal';
    kb.shift = true;
  } else if (/^[a-z]$/.test(lower)) {
    kb.code = `Key${lower.toUpperCase()}`;
  } else if (/^[0-9]$/.test(lower)) {
    kb.code = `Digit${lower}`;
  } else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) {
    kb.code = lower.toUpperCase();
    isFunctionKey = true;
  } else if (NAMED_KEYS[lower]) {
    kb.code = NAMED_KEYS[lower];
  } else if (/^(Key[A-Z]|Digit[0-9]|Numpad[A-Za-z0-9]+)$/.test(keyPart)) {
    kb.code = keyPart;
  } else {
    return null;
  }

  const hasModifier = kb.control || kb.alt || kb.meta || (kb.shift && kb.code !== 'Equal');
  if (!hasModifier && !isFunctionKey) return null;
  return kb;
}

const DEFAULT_CHORD: ParsedKeybinding = { control: true, shift: false, alt: false, meta: false, code: 'Space' };

/** parseKeybinding() with a fallback to the default trigger (Ctrl+Space). */
export function parseKeybindingOrDefault(binding: string): ParsedKeybinding {
  return parseKeybinding(binding) ?? { ...DEFAULT_CHORD };
}

/** Whether an Electron input event matches a chord exactly (all modifiers). */
export function keybindingMatches(
  input: { control: boolean; shift: boolean; alt: boolean; meta: boolean; code: string },
  kb: ParsedKeybinding,
): boolean {
  return (
    input.code === kb.code &&
    input.control === kb.control &&
    input.shift === kb.shift &&
    input.alt === kb.alt &&
    input.meta === kb.meta
  );
}

// ---------- Built-in shortcuts ----------

/** The subset of Electron's `Input` that shortcut matching needs. */
export interface KeyInput {
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  code: string;
  /** Layout-dependent key value (Electron Input.key); '' or absent when unknown. */
  key?: string;
  isAutoRepeat: boolean;
}

/** What a built-in shortcut asks main to do ('paste-clipboard': read the clipboard, then send a paste command). */
export type ShortcutAction = Exclude<AppCommand, { type: 'paste' }> | { type: 'paste-clipboard' };

/**
 * Built-in shortcuts handled in main's before-input-event (keyDown).
 * Linux/Windows use the usual terminal chords (Ctrl+Shift+C/V/T/W,
 * Ctrl+Tab, Ctrl+PageUp/PageDown, Ctrl+=/-/0). On macOS the app menu
 * owns the Cmd shortcuts, so only Ctrl+Tab / Ctrl+Shift+Tab are here.
 * Plain Ctrl+letter chords are never taken: shells need them.
 */
export function shortcutFor(input: KeyInput, platform: NodeJS.Platform): ShortcutAction | null {
  if (!input.control || input.alt || input.meta) return null;
  const { code, shift } = input;

  // Repeatable: tab cycling and zoom.
  if (code === 'Tab') return { type: shift ? 'prev-tab' : 'next-tab' };
  if (platform === 'darwin') return null;
  if (!shift && code === 'PageDown') return { type: 'next-tab' };
  if (!shift && code === 'PageUp') return { type: 'prev-tab' };
  if (code === 'Equal' || code === 'NumpadAdd') return { type: 'zoom', delta: 1 };
  if (!shift && (code === 'Minus' || code === 'NumpadSubtract')) return { type: 'zoom', delta: -1 };
  if (!shift && (code === 'Digit0' || code === 'Numpad0')) return { type: 'zoom', delta: 0 };

  if (!shift || input.isAutoRepeat) return null;
  // Letter chords follow the layout (Dvorak/AZERTY: the key labelled V pastes);
  // non-Latin layouts (Cyrillic, Greek…) fall back to the physical key.
  const key = input.key ?? '';
  const letter = /^[a-z]$/i.test(key) ? key.toLowerCase() : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : '';
  switch (letter) {
    case 't': return { type: 'new-tab' };
    case 'w': return { type: 'close-tab' };
    case 'c': return { type: 'copy' };
    case 'v': return { type: 'paste-clipboard' };
    default: return null;
  }
}
