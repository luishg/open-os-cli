import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureContext, capturePromptLine, isWindowsShellPrompt, promptRestoreSequence, type BufferLike,
} from '../src/frontend/context-capture';

/** Fake xterm buffer: each row is [text, isWrapped]; rows are padded to `cols`. */
function fakeBuffer(rows: Array<[string, boolean?]>, cols = 20): BufferLike {
  return {
    getLine(y) {
      const row = rows[y];
      if (!row) return undefined;
      return {
        isWrapped: row[1] ?? false,
        translateToString: (trimRight?: boolean) => (trimRight ? row[0].replace(/\s+$/, '') : row[0].padEnd(cols)),
      };
    },
  };
}

test('joins wrapped rows and reads only up to the end row', () => {
  const buf = fakeBuffer([
    ['$ echo aaaaaaaaaaaaa'],
    ['aaaa', true],
    ['aaaaaaaaaaaaaaaaa'],
    ['$ '],
    [''],
    [''],
  ]);
  assert.equal(captureContext(buf, 3), '$ echo aaaaaaaaaaaaaaaaa\naaaaaaaaaaaaaaaaa\n$');
});

test('skips our inline UI blocks and respects the banner floor', () => {
  const sep = '─'.repeat(20);
  const buf = fakeBuffer([
    ['BANNER'],
    ['$ ls'],
    ['file1'],
    ['─────── open-os ─────'],
    ['> what is this'],
    ['answer text'],
    [sep],
    ['$ cat x'],
    ['error: nope'],
    ['$ '],
  ]);
  assert.equal(captureContext(buf, 9, { floor: 1 }), '$ ls\nfile1\n$ cat x\nerror: nope\n$');
});

test('caps lines and characters, collapses blank runs', () => {
  const rows: Array<[string]> = [];
  for (let i = 0; i < 100; i++) rows.push([`line ${i}`]);
  const ctx = captureContext(fakeBuffer(rows), 99, { maxLines: 5 });
  assert.equal(ctx, 'line 95\nline 96\nline 97\nline 98\nline 99');
  const capped = captureContext(fakeBuffer(rows), 99, { maxChars: 20 });
  assert.ok(capped.length <= 20);
  assert.ok(capped.endsWith('line 99'));
  assert.ok(capped.startsWith('line'));
  assert.equal(captureContext(fakeBuffer([['a'], [''], [''], [''], ['b']]), 4), 'a\n\nb');
});

test('prompt line snapshot and restore sequence', () => {
  const buf = fakeBuffer([
    ['old output'],
    ['user@host:~$ git commit -m "a l'],
    ['ong message"', true],
  ], 31);
  const snap = capturePromptLine(buf, 2, 12);
  assert.equal(snap.rows.length, 2);
  assert.equal(snap.cursorRow, 1);
  assert.equal(promptRestoreSequence(snap), '\r' + 'user@host:~$ git commit -m "a l' + 'ong message"' + '\x1b[13G');

  const mid = capturePromptLine(buf, 1, 5);
  assert.equal(promptRestoreSequence(mid), '\r' + 'user@host:~$ git commit -m "a l' + 'ong message"' + '\x1b[1A\x1b[6G');

  const single = capturePromptLine(fakeBuffer([['$ ']]), 0, 2);
  assert.equal(promptRestoreSequence(single), '\r$\x1b[3G');
});

test('a program\'s own rule of ─ does not hide earlier output', () => {
  const rule = '─'.repeat(20);
  const buf = fakeBuffer([
    ['$ python report.py'],
    ['Title'],
    [rule],
    ['row 1'],
    ['$ '],
  ]);
  assert.equal(captureContext(buf, 4), '$ python report.py\nTitle\n' + rule + '\nrow 1\n$');
});

test('a program rule above one of our blocks is kept; our block is skipped', () => {
  const rule = '─'.repeat(20);
  const buf = fakeBuffer([
    ['out'],
    [rule],
    ['more'],
    ['─────── open-os ─────'],
    ['> q'],
    [rule],
    ['$ '],
  ]);
  assert.equal(captureContext(buf, 6), 'out\n' + rule + '\nmore\n$');
});

test('isWindowsShellPrompt', () => {
  const snap = (line: string) => ({ rows: [line], cursorRow: 0, cursorX: line.length });
  assert.equal(isWindowsShellPrompt(snap('PS C:\\Users\\me> ')), true);
  assert.equal(isWindowsShellPrompt(snap('PS C:\\Users\\me> git sta')), true);
  assert.equal(isWindowsShellPrompt(snap('C:\\Windows> dir')), true);
  assert.equal(isWindowsShellPrompt(snap('[Y] Yes  [A] Yes to All  [N] No (default is "Y"):')), false);
  assert.equal(isWindowsShellPrompt(snap('>>> ')), false);
  assert.equal(isWindowsShellPrompt(null), false);
});
