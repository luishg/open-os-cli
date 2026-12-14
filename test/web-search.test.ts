// Tests the web_search result parsers and formatting (src/tools/web-search.ts)
// with small inline fixtures shaped like DuckDuckGo HTML, SearXNG JSON and Ollama's API.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeDuckRedirect,
  formatResults,
  isDuckDuckGoChallenge,
  parseDuckDuckGoHtml,
  parseResultsJson,
} from '../src/tools/web-search';

const ddgLink = (url: string): string => `//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}&amp;rut=abc`;

const DDG_HTML = `
<div id="links" class="results">
  <div class="result results_links results_links_deep result--ad">
    <div class="links_main links_deep result__body">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x">Ad title</a></h2>
      <a class="result__snippet" href="#">Buy now</a>
    </div>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <div class="links_main links_deep result__body">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="${ddgLink('https://ollama.com/blog')}">Ollama <b>Blog</b></a></h2>
      <a class="result__url" href="#">ollama.com/blog</a>
      <a class="result__snippet" href="#">Release notes &amp; news</a>
    </div>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <div class="links_main links_deep result__body">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="${ddgLink('https://example.com/no-snippet')}">No snippet here</a></h2>
    </div>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <div class="links_main links_deep result__body">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="${ddgLink('https://github.com/ollama/ollama')}">GitHub</a></h2>
      <a class="result__snippet" href="#">Get up and running</a>
    </div>
  </div>
</div>`;

test('DuckDuckGo: per-block parsing keeps snippets aligned and skips ads', () => {
  assert.deepEqual(parseDuckDuckGoHtml(DDG_HTML), [
    { title: 'Ollama Blog', url: 'https://ollama.com/blog', snippet: 'Release notes & news' },
    { title: 'No snippet here', url: 'https://example.com/no-snippet', snippet: '' },
    { title: 'GitHub', url: 'https://github.com/ollama/ollama', snippet: 'Get up and running' },
  ]);
});

test('DuckDuckGo: caps at 5 results and falls back to bare links when containers change', () => {
  const many = Array.from({ length: 8 }, (_, i) =>
    `<div class="result web-result"><a class="result__a" href="${ddgLink(`https://e.com/${i}`)}">R${i}</a></div>`).join('');
  assert.equal(parseDuckDuckGoHtml(many).length, 5);
  const bare = `<section><a class="result__a" href="${ddgLink('https://a.org/')}">A</a></section>`;
  assert.deepEqual(parseDuckDuckGoHtml(bare), [{ title: 'A', url: 'https://a.org/', snippet: '' }]);
  assert.deepEqual(parseDuckDuckGoHtml('<html>nothing</html>'), []);
});

test('DuckDuckGo: bot challenge detection', () => {
  assert.equal(isDuckDuckGoChallenge(202, ''), true);
  assert.equal(isDuckDuckGoChallenge(200, '<div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div>'), true);
  assert.equal(isDuckDuckGoChallenge(200, DDG_HTML), false);
});

test('decodeDuckRedirect', () => {
  assert.equal(decodeDuckRedirect(ddgLink('https://x.com/a?b=1&c=2')), 'https://x.com/a?b=1&c=2');
  assert.equal(decodeDuckRedirect('//example.com/x'), 'https://example.com/x');
  assert.equal(decodeDuckRedirect('https://direct.org/'), 'https://direct.org/');
});

test('SearXNG / Ollama JSON results', () => {
  const json = {
    results: [
      { title: ' SearX ', url: 'https://searx.org/', content: 'A  metasearch\nengine' },
      { title: 'bad', url: 'javascript:alert(1)', content: '' },
      { url: 'https://untitled.org/' },
      'junk',
    ],
  };
  assert.deepEqual(parseResultsJson(json), [
    { title: 'SearX', url: 'https://searx.org/', snippet: 'A metasearch engine' },
    { title: 'https://untitled.org/', url: 'https://untitled.org/', snippet: '' },
  ]);
  assert.deepEqual(parseResultsJson({}), []);
  assert.deepEqual(parseResultsJson(null), []);
  const long = parseResultsJson({ results: [{ title: 't', url: 'https://a.b/', content: 'y'.repeat(2000) }] });
  assert.equal(long[0].snippet.length, 400);
});

test('formatResults', () => {
  assert.equal(formatResults('q', []), 'No results found for "q".');
  assert.equal(
    formatResults('q', [{ title: 'A', url: 'https://a/', snippet: 'sa' }, { title: 'B', url: 'https://b/', snippet: '' }]),
    '1. A\n   https://a/\n   sa\n\n2. B\n   https://b/',
  );
});
