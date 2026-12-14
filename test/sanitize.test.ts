import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  stripControls, toTerminalText, sanitizeCommand, sanitizeInlineInput, stripPasteMarkers,
  sanitizeTitle, keepWinStartupModes, isTerminalReport,
} from '../src/frontend/ansi';
import { withMonospaceFallback, formatParamSize, formatContextSize, clamp, parseOsc7Cwd } from '../src/frontend/format';

test('stripControls removes CSI, OSC, lone ESC, C0 and C1 but keeps \\t and \\n', () => {
  assert.equal(stripControls('a\x1b[31mred\x1b[0m b'), 'ared b');
  assert.equal(stripControls('x\x1b]0;evil title\x07y'), 'xy');
  assert.equal(stripControls('x\x1b]8;;http://e\x1b\\y'), 'xy');
  assert.equal(stripControls('a\x1bb'), 'a');
  assert.equal(stripControls('a\x07\x08\x7f\x9b31mb'), 'ab');
  assert.equal(stripControls('a\tb\nc'), 'a\tb\nc');
  assert.equal(stripControls('a\r\nb\rc'), 'a\nb\nc');
});

test('toTerminalText converts newlines for xterm', () => {
  assert.equal(toTerminalText('a\nb\x1b[2J'), 'a\r\nb');
});

test('sanitizeCommand: spoofing via CR + erase-line is neutralized and reported', () => {
  const r = sanitizeCommand('rm -rf ~/x\r\x1b[2Kls -la');
  assert.equal(r.command, 'rm -rf ~/x\nls -la');
  assert.equal(r.removed, true);
});

test('sanitizeCommand: clean commands are untouched; CRLF is normalized silently', () => {
  assert.deepEqual(sanitizeCommand('ls -la | grep "x"'), { command: 'ls -la | grep "x"', removed: false });
  assert.deepEqual(sanitizeCommand('a\r\nb\tc'), { command: 'a\nb\tc', removed: false });
  assert.deepEqual(sanitizeCommand('echo \x03hi'), { command: 'echo hi', removed: true });
});

test('sanitizeInlineInput flattens pastes and drops controls', () => {
  assert.equal(sanitizeInlineInput('\x1b[200~line1\rline2\x1b[201~'), 'line1 line2');
  assert.equal(sanitizeInlineInput('a\tb\x1b[Ac'), 'a bc');
  assert.equal(sanitizeInlineInput('日本語🙂'), '日本語🙂');
});

test('stripPasteMarkers removes bracketed paste markers', () => {
  assert.equal(stripPasteMarkers('a\x1b[201~b\x1b[200~'), 'ab');
});

test('sanitizeTitle strips controls and truncates', () => {
  assert.deepEqual(sanitizeTitle('  user@host:\x1b[1m~  '), { short: 'user@host:~', full: 'user@host:~' });
  const long = 'x'.repeat(100);
  const t = sanitizeTitle(long, 10);
  assert.equal(t.short, 'xxxxxxxxx…');
  assert.equal(t.full, long);
});

test('keepWinStartupModes keeps only 9001/2004/1004 mode sets', () => {
  assert.equal(keepWinStartupModes('\x1b[?25l\x1b[2J\x1b[?9001h\x1b[?1004h'), '\x1b[?9001h\x1b[?1004h');
  assert.equal(keepWinStartupModes('\x1b[?25;2004h'), '\x1b[?2004h');
  assert.equal(keepWinStartupModes('\x1b[?2004l plain text'), '\x1b[?2004l');
  assert.equal(keepWinStartupModes('PS C:\\> '), '');
});

test('isTerminalReport recognizes xterm-generated replies only', () => {
  assert.equal(isTerminalReport('\x1b[I'), true);
  assert.equal(isTerminalReport('\x1b[O'), true);
  assert.equal(isTerminalReport('\x1b[12;40R'), true);
  assert.equal(isTerminalReport('\x1b[?1;2c'), true);
  assert.equal(isTerminalReport('\x1b]11;rgb:0000/0000/0000\x1b\\'), true);
  assert.equal(isTerminalReport('\x1b[A'), false);
  assert.equal(isTerminalReport('\x1b'), false);
  assert.equal(isTerminalReport('a'), false);
  assert.equal(isTerminalReport('\x1b]10;rgb:ffff/ffff/ffff\x07'), true);
  // Pasted text starting with OSC must not bypass the inline prompt.
  assert.equal(isTerminalReport('\x1b]0;x\x07rm -rf ~\r'), false);
  assert.equal(isTerminalReport('\x1b]11;rgb:0/0/0\x07\r'), false);
  assert.equal(isTerminalReport('\x1b]11;a\rb\x07'), false);
});

test('format helpers', () => {
  assert.equal(withMonospaceFallback('"Cascadia Code", Menlo'), '"Cascadia Code", Menlo, monospace');
  assert.equal(withMonospaceFallback('Menlo, monospace'), 'Menlo, monospace');
  assert.equal(withMonospaceFallback(''), 'monospace');
  assert.equal(formatParamSize('756162687872'), '756B');
  assert.equal(formatParamSize('7B'), '7B');
  assert.equal(formatContextSize(4096), '4K');
  assert.equal(formatContextSize(1048576), '1M');
  assert.equal(clamp(100, 6, 72), 72);
});

test('parseOsc7Cwd', () => {
  assert.equal(parseOsc7Cwd('file://host/home/me/my%20dir', false), '/home/me/my dir');
  assert.equal(parseOsc7Cwd('file:///C:/Users/me', true), 'C:\\Users\\me');
  assert.equal(parseOsc7Cwd('http://x/y', false), null);
  assert.equal(parseOsc7Cwd('not a url', false), null);
  assert.equal(parseOsc7Cwd('file:///a%0Ab', false), null);
  // Network paths from untrusted output are rejected (UNC -> SMB credential leak on Windows).
  assert.equal(parseOsc7Cwd('file:////attacker/share', true), null);
  assert.equal(parseOsc7Cwd('file:////attacker/share', false), null);
  assert.equal(parseOsc7Cwd('file:///%2F%2Fattacker/share', true), null);
  assert.equal(parseOsc7Cwd('file:///no/drive', true), null);
  assert.equal(parseOsc7Cwd('file:///C:', true), 'C:');
  assert.equal(parseOsc7Cwd('file:///C:x', true), null);
});
