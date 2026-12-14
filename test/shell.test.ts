// Unit tests for src/main/shell.ts (shell resolution, quoting, completion paths).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isLocalAbsolutePath,
  completionTarget,
  defaultShellArgs,
  fallbackShell,
  findOnPath,
  resolveShellWith,
  shellFamily,
  shellName,
  shellQuote,
  type ShellResolveContext,
} from '../src/main/shell';

function ctx(over: Partial<ShellResolveContext> & { files?: string[] } = {}): ShellResolveContext {
  const files = new Set(over.files ?? []);
  return {
    platform: over.platform ?? 'linux',
    env: over.env ?? {},
    userShell: over.userShell ?? '',
    isExecutable: over.isExecutable ?? ((f) => files.has(f)),
    isFile: over.isFile ?? ((f) => files.has(f)),
  };
}

test('shellName and shellFamily', () => {
  assert.equal(shellName('/usr/bin/zsh'), 'zsh');
  assert.equal(shellName('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'pwsh');
  assert.equal(shellName('CMD.EXE'), 'cmd');
  assert.equal(shellFamily('bash'), 'posix');
  assert.equal(shellFamily('dash'), 'posix');
  assert.equal(shellFamily('fish'), 'fish');
  assert.equal(shellFamily('powershell'), 'powershell');
  assert.equal(shellFamily('pwsh'), 'powershell');
  assert.equal(shellFamily('cmd'), 'cmd');
  assert.equal(shellFamily('nu'), 'nu');
  assert.equal(shellFamily('xonsh'), 'other');
});

test('login args only on macOS', () => {
  assert.deepEqual(defaultShellArgs('zsh', 'darwin'), ['-l']);
  assert.deepEqual(defaultShellArgs('fish', 'darwin'), ['-l']);
  assert.deepEqual(defaultShellArgs('pwsh', 'darwin'), ['-Login', '-NoLogo']);
  assert.deepEqual(defaultShellArgs('xonsh', 'darwin'), []);
  assert.deepEqual(defaultShellArgs('bash', 'linux'), []);
  assert.deepEqual(defaultShellArgs('powershell', 'win32'), ['-NoLogo']);
  assert.deepEqual(defaultShellArgs('cmd', 'win32'), []);
});

test('Unix: $SHELL, then passwd shell, then platform default, then /bin/sh', () => {
  const c1 = ctx({ env: { SHELL: '/usr/bin/fish' }, files: ['/usr/bin/fish'] });
  assert.deepEqual(resolveShellWith(null, c1), { name: 'fish', path: '/usr/bin/fish', family: 'fish', args: [] });

  const stale = ctx({ env: { SHELL: '/usr/bin/gone' }, userShell: '/bin/zsh', files: ['/bin/zsh'] });
  assert.equal(resolveShellWith(null, stale).path, '/bin/zsh');

  const relative = ctx({ env: { SHELL: 'bash' }, files: ['bash', '/bin/bash'] });
  assert.equal(resolveShellWith(null, relative).path, '/bin/bash');

  const mac = ctx({ platform: 'darwin', files: ['/bin/zsh'] });
  assert.deepEqual(resolveShellWith(null, mac), { name: 'zsh', path: '/bin/zsh', family: 'posix', args: ['-l'] });

  assert.equal(resolveShellWith(null, ctx()).path, '/bin/sh');
});

test('config shell: bare command on PATH, explicit args, path with spaces', () => {
  const c = ctx({ env: { PATH: '/usr/local/bin:/usr/bin' }, files: ['/usr/bin/fish'] });
  assert.deepEqual(resolveShellWith('fish', c), { name: 'fish', path: '/usr/bin/fish', family: 'fish', args: [] });
  assert.deepEqual(resolveShellWith('fish --private', c).args, ['--private']);
  assert.equal(resolveShellWith('  ', c).path, '/bin/sh');

  const spaced = ctx({ files: ['/opt/my shells/zsh'] });
  assert.equal(resolveShellWith('/opt/my shells/zsh', spaced).path, '/opt/my shells/zsh');

  // Unknown or non-executable command on Unix: falls through to $SHELL/passwd/default
  // (node-pty would not throw; the tab would just exit 1 forever).
  assert.equal(resolveShellWith('nosuchshell', c).path, '/bin/sh');
  assert.equal(resolveShellWith('/usr/bin/fsh', ctx({ env: { SHELL: '/usr/bin/fish' }, files: ['/usr/bin/fish'] })).path, '/usr/bin/fish');
  const notExec = ctx({ files: ['/bin/bash'], isFile: () => true, isExecutable: (f) => f === '/bin/bash' });
  assert.equal(resolveShellWith('/opt/shell', notExec).path, '/bin/bash');

  // Unix path with spaces plus args.
  const spacedArgs = ctx({ files: ['/opt/my shells/zsh'] });
  assert.deepEqual(resolveShellWith('/opt/my shells/zsh -i', spacedArgs).args, ['-i']);
  assert.equal(resolveShellWith('/opt/my shells/zsh -i', spacedArgs).path, '/opt/my shells/zsh');
});

test('config shell on macOS: Homebrew/Nix dirs searched even with a launchd PATH', () => {
  const c = ctx({ platform: 'darwin', env: { PATH: '/usr/bin:/bin', HOME: '/Users/u' }, files: ['/opt/homebrew/bin/fish', '/bin/zsh'] });
  assert.deepEqual(resolveShellWith('fish', c), { name: 'fish', path: '/opt/homebrew/bin/fish', family: 'fish', args: ['-l'] });
  const nix = ctx({ platform: 'darwin', env: { PATH: '/usr/bin', HOME: '/Users/u' }, files: ['/Users/u/.nix-profile/bin/nu'] });
  assert.equal(resolveShellWith('nu', nix).path, '/Users/u/.nix-profile/bin/nu');
});

test('Windows: config shell with spaces in the path plus args', () => {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const c = ctx({ platform: 'win32', files: [bash, pwsh] });
  assert.deepEqual(resolveShellWith(`${bash} --login -i`, c), { name: 'bash', path: bash, family: 'posix', args: ['--login', '-i'] });
  assert.deepEqual(resolveShellWith(`"${pwsh}" -NoLogo -NoProfile`, c), {
    name: 'pwsh', path: pwsh, family: 'powershell', args: ['-NoLogo', '-NoProfile'],
  });
  // Quoted path without args keeps default args.
  assert.deepEqual(resolveShellWith(`'${pwsh}'`, c).args, ['-NoLogo']);
});

test('Windows: PowerShell by default, config pwsh/cmd', () => {
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const c = ctx({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', Path: 'C:\\Program Files\\PowerShell\\7;C:\\Windows\\System32' },
    files: [ps, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Windows\\System32\\cmd.exe'],
  });
  assert.deepEqual(resolveShellWith(null, c), { name: 'powershell', path: ps, family: 'powershell', args: ['-NoLogo'] });
  assert.deepEqual(resolveShellWith('pwsh', c), {
    name: 'pwsh', path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', family: 'powershell', args: ['-NoLogo'],
  });
  assert.deepEqual(resolveShellWith('cmd.exe', c), { name: 'cmd', path: 'C:\\Windows\\System32\\cmd.exe', family: 'cmd', args: [] });
  assert.equal(resolveShellWith(null, ctx({ platform: 'win32' })).path, 'powershell.exe');
});

test('findOnPath and fallbackShell', () => {
  const c = ctx({ env: { PATH: '/a:/b' }, files: ['/b/nano'] });
  assert.equal(findOnPath('nano', c), '/b/nano');
  assert.equal(findOnPath('vi', c), null);
  assert.equal(fallbackShell('linux', {}).path, '/bin/sh');
  assert.equal(fallbackShell('win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }).path, 'C:\\Windows\\system32\\cmd.exe');
  assert.equal(fallbackShell('win32', {}).path, 'cmd.exe');
});

test('shellQuote', () => {
  assert.equal(shellQuote('/home/u/.config/open-os-cli/config.conf'), '/home/u/.config/open-os-cli/config.conf');
  assert.equal(shellQuote('/home/my user/x'), "'/home/my user/x'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote(''), "''");
});

test('completionTarget', () => {
  assert.deepEqual(completionTarget('', '/w', '/h', 'linux'), { dir: '/w', prefix: '' });
  assert.deepEqual(completionTarget('src/ma', '/w', '/h', 'linux'), { dir: '/w/src', prefix: 'ma' });
  assert.deepEqual(completionTarget('src/', '/w', '/h', 'linux'), { dir: '/w/src', prefix: '' });
  assert.deepEqual(completionTarget('~/Doc', '/w', '/h', 'linux'), { dir: '/h', prefix: 'Doc' });
  assert.deepEqual(completionTarget('/etc/pa', '/w', '/h', 'linux'), { dir: '/etc', prefix: 'pa' });
  assert.deepEqual(completionTarget('..', '/w/x', '/h', 'linux'), { dir: '/w/x', prefix: '..' });
  assert.deepEqual(completionTarget('../sr', '/w/x', '/h', 'linux'), { dir: '/w', prefix: 'sr' });
  assert.deepEqual(completionTarget('C:\\Us', 'C:\\h', 'C:\\h', 'win32'), { dir: 'C:\\', prefix: 'Us' });
  assert.deepEqual(completionTarget('docs\\', 'C:\\h', 'C:\\h', 'win32'), { dir: 'C:\\h\\docs', prefix: '' });
  assert.deepEqual(completionTarget('~/Desk', 'C:\\w', 'C:\\h', 'win32'), { dir: 'C:\\h', prefix: 'Desk' });
});

test('isLocalAbsolutePath rejects UNC/network paths', () => {
  assert.equal(isLocalAbsolutePath('/home/u', 'linux'), true);
  assert.equal(isLocalAbsolutePath('//host/share', 'linux'), false);
  assert.equal(isLocalAbsolutePath('relative', 'linux'), false);
  assert.equal(isLocalAbsolutePath('C:\\Users\\u', 'win32'), true);
  assert.equal(isLocalAbsolutePath('C:/Users/u', 'win32'), true);
  assert.equal(isLocalAbsolutePath('\\\\attacker\\share', 'win32'), false);
  assert.equal(isLocalAbsolutePath('//attacker/share', 'win32'), false);
  assert.equal(isLocalAbsolutePath('/no-drive', 'win32'), false);
});
