// ============================================================
// web_search tool — providers
//
//  - duckduckgo (default): scrapes html.duckduckgo.com/html/.
//    DuckDuckGo sometimes answers with a bot challenge (HTTP 202,
//    "anomaly" page). That is reported honestly to the model and
//    the user; it is never worked around.
//  - ollama: POST https://ollama.com/api/web_search (API key).
//  - searxng: GET {searxng-url}/search?format=json (self-hosted,
//    may be on localhost, so it does not use the SSRF guard).
// All providers return the same SearchResult[] and the same text
// format. Parsers are exported for unit tests.
// ============================================================

import { safeGet } from './http';
import { decodeBody, stripTags } from './html';
import type { ToolContext } from './index';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const MAX_RESULTS = 5;
const MAX_SNIPPET_CHARS = 400;
const API_TIMEOUT_MS = 15_000;

export const DDG_BLOCKED_MESSAGE =
  'DuckDuckGo blocked the automated search (bot challenge). Tell the user web search is temporarily unavailable; ' +
  'they can configure web-search-provider = ollama (needs an ollama.com API key) or searxng in Settings.';

// ---------- Pure parsing / formatting ----------

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** DuckDuckGo wraps outbound links: //duckduckgo.com/l/?uddg=<encoded>&rut=... */
export function decodeDuckRedirect(href: string): string {
  const raw = href.replace(/&amp;/g, '&');
  const m = /[?&]uddg=([^&]+)/.exec(raw);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      // fall through
    }
  }
  return raw.startsWith('//') ? 'https:' + raw : raw;
}

/** True for DuckDuckGo's bot-challenge page (HTTP 202 / anomaly modal). */
export function isDuckDuckGoChallenge(status: number, html: string): boolean {
  return status === 202 || /anomaly-modal|challenge-form|bots use DuckDuckGo/i.test(html);
}

function isUsableUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) && !/^https?:\/\/(?:[^/]*\.)?duckduckgo\.com\//i.test(url);
}

const RESULT_DIV = /<div\b[^>]*\bclass="((?:[^"]*\s)?result(?:\s[^"]*)?)"[^>]*>/gi;
const TITLE_LINK = /<a\b[^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i;
const HREF = /\bhref="([^"]*)"/i;
const SNIPPET = /<[a-z]+\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i;

/** Parse DuckDuckGo's HTML results page block by block, so titles, URLs and snippets stay aligned. Ads are skipped. */
export function parseDuckDuckGoHtml(html: string): SearchResult[] {
  const starts: Array<{ index: number; cls: string }> = [];
  for (const m of html.matchAll(RESULT_DIV)) starts.push({ index: m.index ?? 0, cls: m[1] });

  const results: SearchResult[] = [];
  for (let i = 0; i < starts.length && results.length < MAX_RESULTS; i++) {
    if (/\bresult--ad\b/.test(starts[i].cls)) continue;
    const block = html.slice(starts[i].index, i + 1 < starts.length ? starts[i + 1].index : undefined);
    const link = TITLE_LINK.exec(block);
    if (!link) continue;
    const url = decodeDuckRedirect(HREF.exec(link[0])?.[1] ?? '');
    if (!isUsableUrl(url)) continue;
    const snippet = SNIPPET.exec(block);
    results.push({
      title: stripTags(link[1]) || url,
      url,
      snippet: snippet ? clip(stripTags(snippet[1]), MAX_SNIPPET_CHARS) : '',
    });
  }
  if (results.length > 0 || starts.length > 0) return results;

  // Markup changed and no result containers were found: fall back to bare title links.
  for (const m of html.matchAll(new RegExp(TITLE_LINK.source, 'gi'))) {
    const url = decodeDuckRedirect(HREF.exec(m[0])?.[1] ?? '');
    if (!isUsableUrl(url)) continue;
    results.push({ title: stripTags(m[1]) || url, url, snippet: '' });
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

/** {results:[{title,url,content}]} — the shape of both SearXNG (format=json) and Ollama's web_search API. */
export function parseResultsJson(json: unknown): SearchResult[] {
  const list = typeof json === 'object' && json !== null ? (json as { results?: unknown }).results : undefined;
  if (!Array.isArray(list)) return [];
  const out: SearchResult[] = [];
  for (const r of list) {
    if (typeof r !== 'object' || r === null) continue;
    const { title, url, content } = r as { title?: unknown; url?: unknown; content?: unknown };
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
    out.push({
      title: typeof title === 'string' && title.trim() ? title.trim() : url,
      url,
      snippet: typeof content === 'string' ? clip(content.replace(/\s+/g, ' ').trim(), MAX_SNIPPET_CHARS) : '',
    });
    if (out.length >= MAX_RESULTS) break;
  }
  return out;
}

/** Numbered list: title / URL / snippet, one blank line between results. */
export function formatResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) return `No results found for "${query}".`;
  return results
    .slice(0, MAX_RESULTS)
    .map((r, i) => [`${i + 1}. ${r.title}`, `   ${r.url}`, ...(r.snippet ? [`   ${r.snippet}`] : [])].join('\n'))
    .join('\n\n');
}

// ---------- Providers ----------

async function searchDuckDuckGo(query: string, ctx: ToolContext): Promise<SearchResult[]> {
  const res = await safeGet(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    signal: ctx.signal,
    accept: 'text/html',
  });
  const html = decodeBody(res.body, res.contentType);
  if (isDuckDuckGoChallenge(res.status, html)) throw new Error(DDG_BLOCKED_MESSAGE);
  if (res.status < 200 || res.status >= 300) throw new Error(`DuckDuckGo answered HTTP ${res.status}`);
  return parseDuckDuckGoHtml(html);
}

async function fetchJson(url: string, init: RequestInit, ctx: ToolContext, label: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(API_TIMEOUT_MS)]) });
  } catch (err) {
    if (ctx.signal.aborted) throw new Error('cancelled');
    const cause = (err as { cause?: { code?: unknown } }).cause;
    const code = typeof cause?.code === 'string' ? ` (${cause.code})` : '';
    throw new Error(`cannot reach ${label}${code}`);
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        label === 'SearXNG'
          ? `SearXNG refused the request (HTTP ${res.status}); enable the json format in its settings.yml (search.formats)`
          : `${label} rejected the API key (HTTP ${res.status})`,
      );
    }
    throw new Error(`${label} answered HTTP ${res.status}`);
  }
  try {
    return await res.json();
  } catch {
    throw new Error(`${label} returned an invalid response`);
  }
}

async function searchOllama(query: string, ctx: ToolContext): Promise<SearchResult[]> {
  if (!ctx.apiKey) {
    throw new Error('web-search-provider = ollama needs an ollama.com API key (ollama-api-key in Settings or OLLAMA_API_KEY)');
  }
  const json = await fetchJson(
    'https://ollama.com/api/web_search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.apiKey}` },
      body: JSON.stringify({ query, max_results: MAX_RESULTS }),
    },
    ctx,
    'Ollama web search',
  );
  return parseResultsJson(json);
}

async function searchSearxng(query: string, ctx: ToolContext): Promise<SearchResult[]> {
  const base = ctx.config.chat.searxngUrl?.trim();
  if (!base) throw new Error('web-search-provider = searxng needs searxng-url in Settings');
  let url: URL;
  try {
    url = new URL('search', base.endsWith('/') ? base : base + '/');
  } catch {
    throw new Error(`invalid searxng-url: ${base}`);
  }
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  return parseResultsJson(await fetchJson(url.toString(), { headers: { Accept: 'application/json' } }, ctx, 'SearXNG'));
}

/** web_search entry point: runs the configured provider and formats the results. Throws on failure. */
export async function webSearch(query: string, ctx: ToolContext): Promise<string> {
  const provider = ctx.config.chat.webSearchProvider;
  const results =
    provider === 'ollama' ? await searchOllama(query, ctx)
    : provider === 'searxng' ? await searchSearxng(query, ctx)
    : await searchDuckDuckGo(query, ctx);
  return formatResults(query, results);
}
