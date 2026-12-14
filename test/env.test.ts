// Unit tests for src/main/env.ts (PTY environment building).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPtyEnv, getEnvVar, posixUtf8Locale, LAUNCH_ENV } from '../src/main/env';

test('LAUNCH_ENV is a frozen string-only snapshot', () => {
  assert.ok(Object.isFrozen(LAUNCH_ENV));
  for (const v of Object.values(LAUNCH_ENV)) assert.equal(typeof v, 'string');
});

test('removes Electron and foreign-terminal variables, sets terminal identity', () => {
  const env = buildPtyEnv({
    version: '1.2.3',
    platform: 'linux',
    base: {
      HOME: '/home/u', LANG: 'es_ES.UTF-8', PATH: '/usr/bin',
      ELECTRON_RUN_AS_NODE: '1', CHROME_DESKTOP: 'x.desktop', GDK_BACKEND: 'x11',
      ORIGINAL_XDG_CURRENT_DESKTOP: 'GNOME', XDG_CURRENT_DESKTOP: 'Unity',
      TERM_PROGRAM: 'Apple_Terminal', TERM_PROGRAM_VERSION: '400', VTE_VERSION: '7000',
      KITTY_WINDOW_ID: '1', WT_SESSION: 'abc', VSCODE_INJECTION: '1', TMUX: '/tmp/t', GOOGLE_API_KEY: 'keep',
    },
  });
  for (const k of ['ELECTRON_RUN_AS_NODE', 'CHROME_DESKTOP', 'GDK_BACKEND', 'ORIGINAL_XDG_CURRENT_DESKTOP',
    'VTE_VERSION', 'KITTY_WINDOW_ID', 'WT_SESSION', 'VSCODE_INJECTION', 'TMUX']) {
    assert.equal(env[k], undefined, k);
  }
  assert.equal(env.XDG_CURRENT_DESKTOP, 'GNOME');
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.COLORTERM, 'truecolor');
  assert.equal(env.TERM_PROGRAM, 'open-os-cli');
  assert.equal(env.TERM_PROGRAM_VERSION, '1.2.3');
  assert.equal(env.GOOGLE_API_KEY, 'keep');
  assert.equal(env.LANG, 'es_ES.UTF-8');
  assert.equal(env.PATH, '/usr/bin');
});

test('strips AppImage pollution only when running as an AppImage', () => {
  const base = {
    APPIMAGE: '/home/u/app.AppImage', APPDIR: '/tmp/.mount_abc', ARGV0: 'app', OWD: '/home/u',
    PATH: '/tmp/.mount_abc:/tmp/.mount_abc/usr/sbin:/usr/local/bin:/usr/bin',
    LD_LIBRARY_PATH: '/tmp/.mount_abc/usr/lib:',
    XDG_DATA_DIRS: './share/:/tmp/.mount_abc/usr/share:/usr/share',
    GSETTINGS_SCHEMA_DIR: '/tmp/.mount_abc/usr/share/glib-2.0/schemas',
  };
  const env = buildPtyEnv({ version: '1', platform: 'linux', base });
  assert.equal(env.PATH, '/usr/local/bin:/usr/bin');
  assert.equal(env.LD_LIBRARY_PATH, undefined);
  assert.equal(env.XDG_DATA_DIRS, '/usr/share');
  assert.equal(env.GSETTINGS_SCHEMA_DIR, undefined);
  for (const k of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) assert.equal(env[k], undefined, k);

  // A sibling dir sharing the prefix is not part of the mount.
  const sibling = buildPtyEnv({ version: '1', platform: 'linux', base: { ...base, PATH: '/tmp/.mount_abcdef/bin:/usr/bin' } });
  assert.equal(sibling.PATH, '/tmp/.mount_abcdef/bin:/usr/bin');

  const notAppImage = buildPtyEnv({ version: '1', platform: 'linux', base: { APPDIR: '/x', PATH: '/x:/usr/bin' } });
  assert.equal(notAppImage.PATH, '/x:/usr/bin');
});

test('Linux locale: C.UTF-8 only when nothing is set', () => {
  assert.equal(buildPtyEnv({ version: '1', platform: 'linux', base: {} }).LANG, 'C.UTF-8');
  assert.equal(buildPtyEnv({ version: '1', platform: 'linux', base: { LC_ALL: 'C' } }).LANG, undefined);
  assert.equal(buildPtyEnv({ version: '1', platform: 'linux', base: { LANG: 'C' } }).LANG, 'C');
});

test('macOS locale from the system locale when no UTF-8 locale is set', () => {
  const yes = () => true;
  const no = () => false;
  assert.equal(buildPtyEnv({ version: '1', platform: 'darwin', base: {}, systemLocale: 'es-ES', localeExists: yes }).LANG, 'es_ES.UTF-8');
  assert.equal(buildPtyEnv({ version: '1', platform: 'darwin', base: {}, systemLocale: 'es-ES', localeExists: no }).LANG, 'en_US.UTF-8');
  assert.equal(buildPtyEnv({ version: '1', platform: 'darwin', base: {}, systemLocale: 'es-419', localeExists: yes }).LANG, 'en_US.UTF-8');
  assert.equal(buildPtyEnv({ version: '1', platform: 'darwin', base: { LC_CTYPE: 'UTF-8' }, systemLocale: 'de-DE', localeExists: yes }).LANG, undefined);
});

test('Windows: no TERM, PATH untouched, case-insensitive removal', () => {
  const env = buildPtyEnv({
    version: '1', platform: 'win32',
    base: { Path: 'C:\\Windows;C:\\tools', SystemRoot: 'C:\\Windows', Electron_Run_As_Node: '1', WT_SESSION: 'x' },
  });
  assert.equal(env.TERM, undefined);
  assert.equal(env.Path, 'C:\\Windows;C:\\tools');
  assert.equal(env.Electron_Run_As_Node, undefined);
  assert.equal(env.WT_SESSION, undefined);
  assert.equal(env.LANG, undefined);
});

test('posixUtf8Locale', () => {
  assert.equal(posixUtf8Locale('en-US'), 'en_US.UTF-8');
  assert.equal(posixUtf8Locale('zh-Hans-CN'), 'zh_CN.UTF-8');
  assert.equal(posixUtf8Locale('pt_br'), 'pt_BR.UTF-8');
  assert.equal(posixUtf8Locale('es-419'), null);
  assert.equal(posixUtf8Locale('en'), null);
  assert.equal(posixUtf8Locale(''), null);
});

test('getEnvVar is case-insensitive', () => {
  assert.equal(getEnvVar({ SystemRoot: 'C:\\W' }, 'SYSTEMROOT'), 'C:\\W');
  assert.equal(getEnvVar({}, 'X'), undefined);
});
