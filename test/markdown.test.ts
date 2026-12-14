import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, renderMarkdown, renderPlainWithLinks } from '../src/frontend/markdown';
import { renderSegmentsHtml, renderMetricsHtml, renderModelInfoBarHtml, extractLegacyThink } from '../src/frontend/chat-render';

test('escapeHtml escapes all five characters', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`),
    '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('model HTML is escaped everywhere', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> **<b>** `<i>`');
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('<i>'));
  assert.ok(html.includes('&lt;img'));
});

test('code fences with any info string, and copy button', () => {
  const html = renderMarkdown('before\n```c++\nint a = 1 < 2;\n```\nafter');
  assert.ok(html.includes('class="chat-code-copy"'));
  assert.ok(html.includes('<code>int a = 1 &lt; 2;</code>'));
  assert.ok(html.startsWith('before'));
  assert.ok(html.endsWith('after'));
});

test('unterminated fence while streaming renders as code', () => {
  const html = renderMarkdown('x\n```sh\nls -la');
  assert.ok(html.includes('<code>ls -la</code>'));
});

test('inline formatting', () => {
  assert.equal(renderMarkdown('**b** and *i* and `c`'),
    '<strong>b</strong> and <em>i</em> and <code class="chat-inline-code">c</code>');
  assert.equal(renderMarkdown('a * b * c'), 'a * b * c');
  assert.equal(renderMarkdown('# T\ntext'), '<h1>T</h1>text');
  assert.equal(renderMarkdown('#### deep'), '<h3>deep</h3>');
});

test('separate ul and ol lists', () => {
  assert.equal(renderMarkdown('- a\n- b\n1. c\n2. d'),
    '<ul><li>a</li><li>b</li></ul><ol><li>c</li><li>d</li></ol>');
  assert.equal(renderMarkdown('a\n\nb'), 'a<br><br>b');
});

test('links: only http(s), escaped, rendered with data-href', () => {
  const html = renderMarkdown('see https://example.com/a_b_c?x=1&y=2. and [docs](https://d.io/x)');
  assert.ok(html.includes('data-href="https://example.com/a_b_c?x=1&amp;y=2"'));
  assert.ok(html.includes('</a>. and'));
  assert.ok(html.includes('data-href="https://d.io/x"'));
  assert.ok(html.includes('>docs</a>'));
  assert.ok(!html.includes('<em>'));
  const js = renderMarkdown('[x](javascript:alert(1)) "onmouseover=x"');
  assert.ok(!js.includes('<a'));
  const quoted = renderMarkdown('https://e.com/"onmouseover="x');
  assert.ok(!/data-href="[^"]*"onmouseover/.test(quoted));
  assert.ok(renderMarkdown('`https://in.code`').includes('<code class="chat-inline-code">https://in.code</code>'));
  assert.ok(renderMarkdown('(see https://en.wikipedia.org/wiki/A_(b))').includes('data-href="https://en.wikipedia.org/wiki/A_(b)"'));
});

test('renderPlainWithLinks', () => {
  assert.equal(renderPlainWithLinks('<x> http://a.b/c, done'),
    '&lt;x&gt; <a href="#" class="chat-link" data-href="http://a.b/c" title="http://a.b/c">http://a.b/c</a>, done');
});

test('segments render in order, tool errors styled, empty response', () => {
  const html = renderSegmentsHtml([
    { type: 'thinking', content: 'hmm' },
    { type: 'text', content: 'Let me search.' },
    { type: 'tool-call', name: 'web_search', args: { query: 'q <x>' } },
    { type: 'tool-result', name: 'web_search', content: 'ERROR: blocked', ok: false },
  ], false);
  assert.ok(html.indexOf('chat-thinking') < html.indexOf('Let me search.'));
  assert.ok(html.indexOf('Let me search.') < html.indexOf('chat-tool-call'));
  assert.ok(html.includes('query: q &lt;x&gt;'));
  assert.ok(html.includes('chat-tool-result error'));
  assert.equal(renderSegmentsHtml([], false), '<em class="chat-empty">(empty response)</em>');
  assert.equal(renderSegmentsHtml([], true), '');
});

test('legacy <think> extraction', () => {
  assert.deepEqual(extractLegacyThink('<think>a</think> b'), { thinking: 'a', rest: 'b' });
  assert.deepEqual(extractLegacyThink('<think>partial'), { thinking: 'partial', rest: '' });
});

test('metrics prefer the loaded context length', () => {
  const m = {
    totalDuration: 2e9, loadDuration: 0, promptEvalCount: 1000, promptEvalDuration: 1e8,
    evalCount: 24, evalDuration: 1e9, doneReason: 'stop', contextLength: 4096,
  };
  const html = renderMetricsHtml(m, 131072);
  assert.ok(html.includes('24 tokens'));
  assert.ok(html.includes('ctx 1,024/4K ('));
  assert.ok(!html.includes('max'));
  assert.ok(renderMetricsHtml({ ...m, contextLength: 0 }, 131072).includes('/131K max'));
  assert.equal(renderMetricsHtml(null, 0), '');
});

test('model info bar escapes values', () => {
  const html = renderModelInfoBarHtml('<m>', {
    name: '<m>', family: 'f', families: [], parameterSize: '<7B>', quantization: 'Q4',
    format: 'gguf', contextLength: 8192, capabilities: ['tools', '<x>'], remote: true,
  });
  assert.ok(html.includes('&lt;m&gt;'));
  assert.ok(html.includes('&lt;7B&gt; · Q4 · 8K max ctx'));
  assert.ok(html.includes('chat-capability-badge tools'));
  assert.ok(html.includes('chat-capability-badge cloud'));
  assert.ok(!html.includes('<x>'));
});
