// Unit tests for keybinding parsing and built-in shortcuts (src/main/config-parse.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  keybindingMatches,
  parseKeybinding,
  parseKeybindingOrDefault,
  shortcutFor,
  type KeyInput,
} from '../src/main/config-parse';

const chord = (control: boolean, shift: boolean, alt: boolean, meta: boolean, code: string) => ({ control, shift, alt, meta, code });

test('parses common chords', () => {
  assert.deepEqual(parseKeybinding('Ctrl+Space'), chord(true, false, false, false, 'Space'));
  assert.deepEqual(parseKeybinding('ctrl+shift+a'), chord(true, true, false, false, 'KeyA'));
  assert.deepEqual(parseKeybinding('Alt + Enter'), chord(false, false, true, false, 'Enter'));
  assert.deepEqual(parseKeybinding('Cmd+1'), chord(false, false, false, true, 'Digit1'));
  assert.deepEqual(parseKeybinding('Option+Space'), chord(false, false, true, false, 'Space'));
  assert.deepEqual(parseKeybinding('Super+,'), chord(false, false, false, true, 'Comma'));
  assert.deepEqual(parseKeybinding('Ctrl+/'), chord(true, false, false, false, 'Slash'));
  assert.deepEqual(parseKeybinding('Ctrl+PageDown'), chord(true, false, false, false, 'PageDown'));
});

test('plus key forms', () => {
  assert.deepEqual(parseKeybinding('Ctrl++'), chord(true, true, false, false, 'Equal'));
  assert.deepEqual(parseKeybinding('Ctrl+Plus'), chord(true, true, false, false, 'Equal'));
  assert.equal(parseKeybinding('+'), null);
});

test('function keys work without modifiers; other keys need one', () => {
  assert.deepEqual(parseKeybinding('F12'), chord(false, false, false, false, 'F12'));
  assert.deepEqual(parseKeybinding('Shift+F1'), chord(false, true, false, false, 'F1'));
  assert.equal(parseKeybinding('Space'), null);
  assert.equal(parseKeybinding('A'), null);
  assert.equal(parseKeybinding('F25'), null);
});

test('rejects unknown keys and modifiers', () => {
  assert.equal(parseKeybinding(''), null);
  assert.equal(parseKeybinding('Ctrl+'), null);
  assert.equal(parseKeybinding('Hyper+A'), null);
  assert.equal(parseKeybinding('Ctrl+Banana'), null);
});

test('parseKeybindingOrDefault falls back to Ctrl+Space', () => {
  assert.deepEqual(parseKeybindingOrDefault('nonsense'), chord(true, false, false, false, 'Space'));
  assert.deepEqual(parseKeybindingOrDefault('Alt+X'), chord(false, false, true, false, 'KeyX'));
});

test('keybindingMatches compares every modifier', () => {
  const kb = chord(true, false, false, false, 'Space');
  assert.equal(keybindingMatches(chord(true, false, false, false, 'Space'), kb), true);
  assert.equal(keybindingMatches(chord(true, true, false, false, 'Space'), kb), false);
  assert.equal(keybindingMatches(chord(true, false, false, false, 'KeyA'), kb), false);
});

const key = (code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  control: false, shift: false, alt: false, meta: false, isAutoRepeat: false, code, ...mods,
});

test('Linux/Windows built-in shortcuts', () => {
  for (const platform of ['linux', 'win32'] as const) {
    assert.deepEqual(shortcutFor(key('KeyT', { control: true, shift: true }), platform), { type: 'new-tab' });
    assert.deepEqual(shortcutFor(key('KeyW', { control: true, shift: true }), platform), { type: 'close-tab' });
    assert.deepEqual(shortcutFor(key('KeyC', { control: true, shift: true }), platform), { type: 'copy' });
    assert.deepEqual(shortcutFor(key('KeyV', { control: true, shift: true }), platform), { type: 'paste-clipboard' });
    assert.deepEqual(shortcutFor(key('Tab', { control: true }), platform), { type: 'next-tab' });
    assert.deepEqual(shortcutFor(key('Tab', { control: true, shift: true }), platform), { type: 'prev-tab' });
    assert.deepEqual(shortcutFor(key('PageUp', { control: true }), platform), { type: 'prev-tab' });
    assert.deepEqual(shortcutFor(key('Equal', { control: true, shift: true }), platform), { type: 'zoom', delta: 1 });
    assert.deepEqual(shortcutFor(key('Minus', { control: true }), platform), { type: 'zoom', delta: -1 });
    assert.deepEqual(shortcutFor(key('Digit0', { control: true }), platform), { type: 'zoom', delta: 0 });
  }
});

test('Ctrl+Shift letter chords follow the keyboard layout', () => {
  const cs = { control: true, shift: true };
  // Dvorak: the key labelled V sits on physical Period; physical KeyV types K.
  assert.deepEqual(shortcutFor(key('Period', { ...cs, key: 'V' }), 'linux'), { type: 'paste-clipboard' });
  assert.equal(shortcutFor(key('KeyV', { ...cs, key: 'K' }), 'linux'), null);
  // AZERTY: labelled W is physical KeyZ.
  assert.deepEqual(shortcutFor(key('KeyZ', { ...cs, key: 'W' }), 'win32'), { type: 'close-tab' });
  // Cyrillic: no Latin letter, fall back to the physical key.
  assert.deepEqual(shortcutFor(key('KeyV', { ...cs, key: 'М' }), 'linux'), { type: 'paste-clipboard' });
});

test('shell keys are never taken', () => {
  for (const code of ['KeyC', 'KeyV', 'KeyT', 'KeyW', 'KeyA', 'KeyL', 'KeyD']) {
    assert.equal(shortcutFor(key(code, { control: true }), 'linux'), null, code);
  }
  assert.equal(shortcutFor(key('KeyT', { control: true, shift: true, alt: true }), 'linux'), null);
  assert.equal(shortcutFor(key('Digit1', { alt: true }), 'linux'), null);
  assert.equal(shortcutFor(key('KeyT', { control: true, shift: true, isAutoRepeat: true }), 'linux'), null);
});

test('macOS leaves Cmd shortcuts to the menu', () => {
  assert.equal(shortcutFor(key('KeyT', { control: true, shift: true }), 'darwin'), null);
  assert.equal(shortcutFor(key('Equal', { control: true }), 'darwin'), null);
  assert.equal(shortcutFor(key('KeyT', { meta: true }), 'darwin'), null);
  assert.deepEqual(shortcutFor(key('Tab', { control: true }), 'darwin'), { type: 'next-tab' });
});
