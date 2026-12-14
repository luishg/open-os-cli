// Unit tests for src/main/config-parse.ts (config.conf parsing, resolution, editing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  DEFAULT_OLLAMA_HOST,
  DEFAULT_THEME,
  KNOWN_KEYS,
  isSafeThemeName,
  missingKeysAppendix,
  normalizeOllamaHost,
  parseBool,
  parseConf,
  parseTheme,
  renderDefaultConfig,
  resolveConfig,
  resolveConfigDir,
  setConfKey,
  stripQuotes,
} from '../src/main/config-parse';

test('parseConf handles comments, CRLF, BOM and "=" in values', () => {
  const raw = parseConf('﻿# comment\r\nmodel = llama3:8b\r\n\r\n  theme=nord  \r\nsearxng-url = http://x/?a=b\r\nbroken line\r\n');
  assert.deepEqual(raw, { model: 'llama3:8b', theme: 'nord', 'searxng-url': 'http://x/?a=b' });
});

test('parseConf strips one pair of surrounding quotes but never on font-family', () => {
  const raw = parseConf([
    'model = "llama3:8b"',
    "theme = 'nord'",
    'shell = "a"b"',
    'font-family = "Cascadia Code", monospace',
    'keybind-ai-trigger = "Ctrl+Space"',
  ].join('\n'));
  assert.equal(raw.model, 'llama3:8b');
  assert.equal(raw.theme, 'nord');
  assert.equal(raw.shell, '"a"b"');
  assert.equal(raw['font-family'], '"Cascadia Code", monospace');
  assert.equal(raw['keybind-ai-trigger'], 'Ctrl+Space');
});

test('stripQuotes leaves mismatched or short values alone', () => {
  assert.equal(stripQuotes('"'), '"');
  assert.equal(stripQuotes('"abc\''), '"abc\'');
  assert.equal(stripQuotes('""'), '');
});

test('parseBool accepts common spellings case-insensitively', () => {
  for (const v of ['true', 'TRUE', 'Yes', 'on', '1']) assert.equal(parseBool(v, false), true);
  for (const v of ['false', 'No', 'OFF', '0']) assert.equal(parseBool(v, true), false);
  assert.equal(parseBool('maybe', true), true);
  assert.equal(parseBool(undefined, false), false);
});

test('resolveConfig with no keys returns the defaults', () => {
  assert.deepEqual(resolveConfig({}), DEFAULT_CONFIG);
  assert.equal(DEFAULT_CONFIG.window.scrollback, 10000);
});

test('numeric values accept a px suffix (as 0.7.x did)', () => {
  const c = resolveConfig({ 'font-size': '15px', 'window-padding-top': ' 8 PX ', 'window-scrollback': '5000' });
  assert.equal(c.font.size, 15);
  assert.equal(c.window.padding.top, 8);
  assert.equal(c.window.scrollback, 5000);
  assert.equal(resolveConfig({ 'font-size': '15em' }).font.size, DEFAULT_CONFIG.font.size);
});

test('resolveConfig validates and clamps values', () => {
  const c = resolveConfig({
    'font-size': '200',
    'cursor-style': 'BAR',
    'cursor-blink': 'off',
    'window-scrollback': 'lots',
    'window-padding-top': '-5',
    'window-inherit-working-directory': 'no',
    'keybind-ai-trigger': 'Space',
    'chat-tools-enabled': 'False',
    shell: '  /usr/bin/fish ',
  });
  assert.equal(c.font.size, 72);
  assert.equal(c.cursor.style, 'bar');
  assert.equal(c.cursor.blink, false);
  assert.equal(c.window.scrollback, DEFAULT_CONFIG.window.scrollback);
  assert.equal(c.window.padding.top, 0);
  assert.equal(c.window.inheritWorkingDirectory, false);
  assert.equal(c.keybindings.aiTrigger, 'Ctrl+Space', 'invalid chord falls back to the default');
  assert.equal(c.chat.toolsEnabled, false);
  assert.equal(c.shell, '/usr/bin/fish');
});

test('resolveConfig: ollama host precedence config > env > default', () => {
  assert.equal(resolveConfig({}).ollama.host, DEFAULT_OLLAMA_HOST);
  assert.equal(resolveConfig({}, { envOllamaHost: '0.0.0.0' }).ollama.host, 'http://127.0.0.1:11434');
  assert.equal(
    resolveConfig({ 'ollama-host': 'box.lan:9999' }, { envOllamaHost: '0.0.0.0' }).ollama.host,
    'http://box.lan:9999',
  );
  assert.equal(resolveConfig({ 'ollama-host': 'ftp://x' }).ollama.host, DEFAULT_OLLAMA_HOST);
});

test('normalizeOllamaHost follows the ollama CLI rules', () => {
  assert.equal(normalizeOllamaHost(''), null);
  assert.equal(normalizeOllamaHost('localhost'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaHost('0.0.0.0:11434'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaHost(':11500'), 'http://127.0.0.1:11500');
  assert.equal(normalizeOllamaHost('[::]:11434'), 'http://[::1]:11434');
  assert.equal(normalizeOllamaHost('[::]'), 'http://[::1]:11434');
  assert.equal(normalizeOllamaHost('http://example.com'), 'http://example.com');
  assert.equal(normalizeOllamaHost('https://example.com/ollama/'), 'https://example.com/ollama');
  assert.equal(normalizeOllamaHost('http://10.0.0.5:8080/'), 'http://10.0.0.5:8080');
  assert.equal(normalizeOllamaHost('not a host'), null);
});

test('resolveConfig: web search provider and API key', () => {
  assert.equal(resolveConfig({}).chat.webSearchProvider, 'duckduckgo');
  const withEnvKey = resolveConfig({}, { envApiKey: 'abc' });
  assert.equal(withEnvKey.chat.webSearchProvider, 'ollama');
  assert.equal(withEnvKey.chat.hasOllamaApiKey, true);
  assert.equal(resolveConfig({ 'ollama-api-key': 'k', 'web-search-provider': 'duckduckgo' }).chat.webSearchProvider, 'duckduckgo');
  assert.equal(resolveConfig({ 'web-search-provider': 'SearXNG' }).chat.webSearchProvider, 'searxng');
  assert.equal(resolveConfig({ 'searxng-url': 'http://localhost:8080/' }).chat.searxngUrl, 'http://localhost:8080');
  assert.equal(resolveConfig({ 'searxng-url': 'javascript:alert(1)' }).chat.searxngUrl, null);
  // The key itself is never part of the resolved config.
  assert.ok(!JSON.stringify(resolveConfig({ 'ollama-api-key': 'secret-key' })).includes('secret-key'));
});

test('parseTheme merges over defaults and ignores invalid fields', () => {
  assert.deepEqual(parseTheme(null), DEFAULT_THEME);
  const t = parseTheme({ terminal: { background: '#000', red: '#f00', blue: 42 }, ui: { accent: '#0f0', bogus: 'x' } });
  assert.equal(t.terminal.background, '#000');
  assert.equal(t.terminal.foreground, DEFAULT_THEME.terminal.foreground);
  assert.equal(t.terminal.red, '#f00');
  assert.equal(t.terminal.blue, undefined);
  assert.equal(t.ui.accent, '#0f0');
  assert.equal(t.ui.background, DEFAULT_THEME.ui.background);
});

test('isSafeThemeName rejects path traversal', () => {
  assert.equal(isSafeThemeName('nord'), true);
  assert.equal(isSafeThemeName('Tokyo Night'), true);
  for (const bad of ['', '../x', 'a/b', 'a\\b', '.hidden']) assert.equal(isSafeThemeName(bad), false, bad);
});

test('renderDefaultConfig has every key commented out (defaults stay live)', () => {
  const text = renderDefaultConfig();
  assert.deepEqual(parseConf(text), {});
  for (const spec of KNOWN_KEYS) assert.match(text, new RegExp(`^# ${spec.key} =`, 'm'));
});

test('missingKeysAppendix never touches existing keys and appends only missing ones', () => {
  const existing = 'model = qwen3\n# theme = nord\nfont-size = 13\n';
  const appendix = missingKeysAppendix(existing, '0.8.0');
  assert.match(appendix, /# Added by open-os-cli 0\.8\.0/);
  assert.doesNotMatch(appendix, /# model =/);
  assert.doesNotMatch(appendix, /# theme =/);
  assert.doesNotMatch(appendix, /# font-size =/);
  assert.match(appendix, /# ollama-host = /);
  assert.deepEqual(parseConf(existing + appendix), { model: 'qwen3', 'font-size': '13' });
  assert.equal(missingKeysAppendix(renderDefaultConfig(), '0.8.0'), '');
});

test('missingKeysAppendix keeps CRLF files CRLF and starts on a new line', () => {
  const appendix = missingKeysAppendix('model = x', '1.0.0');
  assert.ok(appendix.startsWith('\n'));
  const crlf = missingKeysAppendix('model = x\r\n', '1.0.0');
  assert.ok(!/[^\r]\n/.test(crlf), 'only CRLF line endings');
});

test('setConfKey replaces the active line, keeps comments and EOL style', () => {
  const crlf = '# my comment\r\nmodel = old\r\ntheme = nord\r\n';
  assert.equal(setConfKey(crlf, 'model', 'new'), '# my comment\r\nmodel = new\r\ntheme = nord\r\n');
  const lf = '# model = \nfont-size = 12\n';
  assert.equal(setConfKey(lf, 'model', 'qwen3'), 'model = qwen3\nfont-size = 12\n');
  assert.equal(setConfKey('font-size = 12\n\n', 'model', 'x'), 'font-size = 12\nmodel = x\n\n');
  assert.equal(setConfKey('', 'model', 'x'), 'model = x\n');
  assert.equal(setConfKey('﻿model = a\n', 'model', 'b'), '﻿model = b\n');
});

test('resolveConfigDir honours XDG_CONFIG_HOME on Linux with legacy fallback', () => {
  const home = '/home/u';
  const legacy = '/home/u/.config/open-os-cli';
  const none = () => false;
  assert.equal(resolveConfigDir({ platform: 'linux', home, xdgConfigHome: undefined, exists: none }), legacy);
  assert.equal(resolveConfigDir({ platform: 'linux', home, xdgConfigHome: '/x', exists: none }), '/x/open-os-cli');
  assert.equal(resolveConfigDir({ platform: 'linux', home, xdgConfigHome: 'relative', exists: none }), legacy);
  const legacyOnly = (f: string) => f === `${legacy}/config.conf`;
  assert.equal(resolveConfigDir({ platform: 'linux', home, xdgConfigHome: '/x', exists: legacyOnly }), legacy);
  const both = (f: string) => f === `${legacy}/config.conf` || f === '/x/open-os-cli/config.conf';
  assert.equal(resolveConfigDir({ platform: 'linux', home, xdgConfigHome: '/x', exists: both }), '/x/open-os-cli');
  assert.equal(resolveConfigDir({ platform: 'darwin', home, xdgConfigHome: '/x', exists: none }), legacy);
});
