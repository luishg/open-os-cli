// Tests HTML text extraction, entity decoding and charset handling (src/tools/html.ts)
// plus fetch_url's content-type dispatch (bodyToText).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { charsetFromContentType, decodeBody, decodeEntities, htmlToText, sniffMetaCharset, stripTags } from '../src/tools/html';
import { bodyToText } from '../src/tools/fetch-url';

test('decodeEntities: single pass, named, numeric, invalid code points', () => {
  assert.equal(decodeEntities('&amp;lt;'), '&lt;');
  assert.equal(decodeEntities('a &lt;b&gt; &quot;c&quot; &#39;d&#x27; &apos;'), 'a <b> "c" \'d\' \'');
  assert.equal(decodeEntities('Espa&ntilde;a &eacute;t&eacute; &copy; &euro; &hellip;'), 'España été © € …');
  assert.equal(decodeEntities('&#99999999;&#x110000;&#0;&#xD800;'), '����');
  assert.equal(decodeEntities('&#128512;'), '😀');
  assert.equal(decodeEntities('&unknown; & alone &amp'), '&unknown; & alone &amp');
  assert.equal(decodeEntities('&constructor;'), '&constructor;');
});

test('stripTags collapses whitespace', () => {
  assert.equal(stripTags('<b>Hello</b>\n  <i>world</i> &amp; co'), 'Hello world & co');
});

test('htmlToText drops chrome, keeps paragraphs and prefixes the title', () => {
  const html = `<!doctype html><html><head><title>My &amp; Page</title><style>body{}</style></head>
  <body><nav>Home | About</nav><script>alert(1)</script><!-- hidden -->
  <h1>Heading</h1><p>First   paragraph.</p><p>Second<br>line</p>
  <ul><li>one</li><li>two</li></ul><form><p>Inside form</p></form><footer>© footer</footer></body></html>`;
  const text = htmlToText(html);
  assert.ok(text.startsWith('Title: My & Page\n\n'));
  assert.ok(text.includes('Heading\n'));
  assert.ok(text.includes('First paragraph.'));
  assert.ok(text.includes('Second\nline'));
  assert.ok(text.includes('one\n'));
  assert.ok(text.includes('Inside form'));
  for (const bad of ['Home | About', 'alert', 'hidden', 'footer', 'body{}']) assert.ok(!text.includes(bad), bad);
  assert.ok(!/\n{3,}/.test(text));
});

test('htmlToText truncates and handles empty pages', () => {
  const long = htmlToText(`<p>${'x'.repeat(10000)}</p>`, 100);
  assert.ok(long.endsWith('[... truncated]'));
  assert.equal(long.length, 100 + '\n[... truncated]'.length);
  assert.equal(htmlToText('<script>x</script>'), '(empty page)');
});

test('charset detection and decoding', () => {
  assert.equal(charsetFromContentType('text/html; charset="ISO-8859-1"'), 'iso-8859-1');
  assert.equal(charsetFromContentType('text/html'), '');
  assert.equal(sniffMetaCharset('<meta charset="windows-1252">'), 'windows-1252');
  assert.equal(sniffMetaCharset('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">'), 'shift_jis');
  const latin1 = Buffer.from([0x45, 0x73, 0x70, 0x61, 0xf1, 0x61]); // "España" in ISO-8859-1
  assert.equal(decodeBody(latin1, 'text/plain; charset=iso-8859-1'), 'España');
  assert.equal(decodeBody(latin1, 'text/plain'), 'España'); // invalid UTF-8 -> windows-1252
  assert.equal(decodeBody(Buffer.from('<meta charset="iso-8859-1"><p>\xf1</p>', 'latin1'), 'text/html'), '<meta charset="iso-8859-1"><p>ñ</p>');
  assert.equal(decodeBody(Buffer.from('España ✓'), 'text/html'), 'España ✓');
  assert.equal(decodeBody(Buffer.from('ok'), 'text/plain; charset=bogus-charset'), 'ok');
  const cut = Buffer.from('añ').subarray(0, 2); // multi-byte char cut by the size cap
  assert.equal(decodeBody(cut, 'text/plain'), 'a');
});

test('bodyToText dispatches on content type', () => {
  assert.equal(bodyToText(Buffer.from('{"a":[1]}'), 'application/json'), '{\n  "a": [\n    1\n  ]\n}');
  assert.equal(bodyToText(Buffer.from('plain\n'), 'text/plain; charset=utf-8'), 'plain');
  assert.match(bodyToText(Buffer.from('<title>T</title><p>x</p>'), 'text/html'), /^Title: T\n\nx$/);
  assert.equal(bodyToText(Buffer.from('no type'), ''), 'no type');
  assert.throws(() => bodyToText(Buffer.from([0x89, 0x50, 0x00, 0x01]), ''), /unsupported content type/);
  assert.throws(() => bodyToText(Buffer.from('x'), 'image/png'), /image\/png/);
});

test('htmlToText: unclosed comments/elements are kept harmlessly, closed ones still dropped', () => {
  const t = htmlToText('<p>a</p><nav>menu</nav><!-- c --><nav>unclosed <p>b</p><!-- never closed <script>x</script>');
  assert.ok(!t.includes('menu'));
  assert.ok(!t.includes(' c '));
  assert.ok(t.includes('a') && t.includes('b'));
  assert.ok(!t.includes('x'));
  assert.equal(htmlToText('<TITLE lang=en>T</TITLE><p>body</p>'), 'Title: T\n\nbody');
  assert.equal(htmlToText('<title>no close <p>body</p>').includes('body'), true);
});

test('htmlToText is linear on pathological input (no catastrophic backtracking)', () => {
  const cases = ['<'.repeat(2e6), '<!--'.repeat(5e5), '<nav>'.repeat(4e5), '<p '.repeat(7e5), '<title>'.repeat(3e5)];
  for (const html of cases) {
    const t0 = Date.now();
    htmlToText(html);
    stripTags(html.slice(0, 2e5));
    const ms = Date.now() - t0;
    assert.ok(ms < 500, `${html.slice(0, 8)}... took ${ms} ms`);
  }
});
