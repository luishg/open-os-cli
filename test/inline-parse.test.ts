import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAiResponse, extractCommands, formatCommandPreview, isReviewable, MAX_PREVIEW_LINES,
} from '../src/frontend/inline-parse';
import { softNewline, clearLineSequence } from '../src/frontend/shell-keys';

test('plain schema JSON', () => {
  assert.deepEqual(parseAiResponse('{"text":"List files","commands":["ls -la"]}'),
    { text: 'List files', commands: ['ls -la'], removedControlChars: false });
});

test('fenced JSON and JSON embedded in prose', () => {
  assert.deepEqual(parseAiResponse('```json\n{"text":"t","commands":["pwd"]}\n```').commands, ['pwd']);
  const r = parseAiResponse('Sure! Here you go: {"text":"x","commands":["whoami"]} hope it helps');
  assert.deepEqual(r.commands, ['whoami']);
  assert.equal(r.text, 'x');
});

test('field aliases and shapes', () => {
  assert.deepEqual(parseAiResponse('{"explanation":"e","command":"ls"}').commands, ['ls']);
  assert.equal(parseAiResponse('{"answer":"a"}').text, 'a');
  assert.equal(parseAiResponse('{"message":"m","cmds":[]}').text, 'm');
  assert.deepEqual(parseAiResponse('{"text":"t","commands":[{"command":"df -h","description":"d"},{"cmd":"du"}]}').commands,
    ['df -h', 'du']);
  assert.deepEqual(parseAiResponse('{"text":"t","commands":["", "  ", 3, null, "ls"]}').commands, ['ls']);
  assert.deepEqual(parseAiResponse('"just a string"'), { text: 'just a string', commands: [], removedControlChars: false });
});

test('prompt prefixes, fences and backticks are stripped from commands', () => {
  assert.deepEqual(parseAiResponse('{"text":"","commands":["$ ls","PS> Get-ChildItem","PS C:\\\\Users> dir","`pwd`"]}').commands,
    ['ls', 'Get-ChildItem', 'dir', 'pwd']);
  assert.deepEqual(parseAiResponse('{"text":"","commands":["```bash\\necho hi\\n```"]}').commands, ['echo hi']);
  assert.deepEqual(parseAiResponse('{"text":"","commands":["$ cd x\\n$ ls"]}').commands, ['cd x\nls']);
  // A heredoc body line starting with "> " is kept when only some lines have it
  assert.deepEqual(parseAiResponse('{"text":"","commands":["cat <<EOF\\n> a\\nEOF"]}').commands, ['cat <<EOF\n> a\nEOF']);
});

test('control characters in commands are stripped and reported; text is sanitized', () => {
  const r = parseAiResponse('{"text":"hi\\u001b]0;pwned\\u0007 there","commands":["rm -rf ~/x\\r\\u001b[2Kls -la"]}');
  assert.equal(r.text, 'hi there');
  assert.deepEqual(r.commands, ['rm -rf ~/x\nls -la']);
  assert.equal(r.removedControlChars, true);
});

test('empty and non-JSON answers', () => {
  assert.deepEqual(parseAiResponse(''), { text: '', commands: [], removedControlChars: false });
  assert.deepEqual(parseAiResponse('{}'), { text: '', commands: [], removedControlChars: false });
  const r = parseAiResponse('Run this:\n```sh\nls -la\n```');
  assert.deepEqual(r.commands, ['ls -la']);
  assert.match(r.text, /Run this/);
  assert.deepEqual(parseAiResponse('Try:\n$ uname -a\n').commands, ['uname -a']);
});

test('extractCommands accepts any fence info string', () => {
  assert.deepEqual(extractCommands('```c++\na\n```\n```objective-c\nb\n```'), ['a', 'b']);
  assert.deepEqual(extractCommands('no commands'), []);
});

test('formatCommandPreview shows every line that will run', () => {
  assert.equal(formatCommandPreview('a\nb'), 'a\r\n  b');
  assert.equal(formatCommandPreview('1\n2\n3\n4\n5\n6'), '1\r\n  2\r\n  3\r\n  4\r\n  5\r\n  6');
  const forty = Array.from({ length: MAX_PREVIEW_LINES }, (_, i) => `l${i}`).join('\n');
  assert.equal(isReviewable(forty), true);
  assert.doesNotMatch(formatCommandPreview(forty), /more lines/);
  const long = forty + '\nhidden1\nhidden2';
  assert.equal(isReviewable(long), false);
  const p = formatCommandPreview(long);
  assert.match(p, /\+2 more lines \(too long to review\)/);
  assert.doesNotMatch(p, /hidden/);
});

test('shell key sequences', () => {
  const sh = (name: string, family: 'posix' | 'fish' | 'powershell' | 'cmd' | 'nu' | 'other') => ({ name, path: name, family });
  assert.equal(softNewline(sh('fish', 'fish'), 'linux'), '\x1b\r');
  assert.equal(softNewline(sh('bash', 'posix'), 'darwin'), '\x16\n');
  assert.equal(softNewline(sh('zsh', 'posix'), 'linux'), '\x16\n');
  assert.equal(softNewline(sh('powershell', 'powershell'), 'win32'), '\x1b[13;28;13;1;16;1_');
  assert.equal(softNewline(sh('pwsh', 'powershell'), 'linux'), null);
  assert.equal(softNewline(sh('sh', 'posix'), 'linux'), null);
  assert.equal(softNewline(null, 'linux'), null);
  assert.equal(clearLineSequence(sh('bash', 'posix'), 'linux'), '\x05\x15');
  assert.equal(clearLineSequence(sh('pwsh', 'powershell'), 'win32'), '\x1b');
  assert.equal(clearLineSequence(sh('cmd', 'cmd'), 'win32'), '\x1b');
  assert.equal(clearLineSequence(sh('bash', 'posix'), 'win32'), '\x05\x15');
});
