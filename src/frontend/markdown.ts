// ============================================================
// Lightweight markdown -> HTML for chat bubbles (pure — no DOM).
//
// Security model: every piece of model text is HTML-escaped before it
// is wrapped in tags; generated markup (inline code, links) is stashed
// in placeholders so later regexes (bold/italic) can never reach into
// an attribute. Links are only produced for http(s) URLs and never use
// a real href: they render as <a href="#" data-href="..."> and the
// chat tab opens them through the main process (openExternal).
// ============================================================

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linkHtml(url: string, labelHtml?: string): string {
  const safe = escapeHtml(url);
  return `<a href="#" class="chat-link" data-href="${safe}" title="${safe}">${labelHtml ?? safe}</a>`;
}

/** Splits trailing punctuation (and unbalanced ')') off a bare URL. */
function splitUrl(match: string): [string, string] {
  let url = match;
  let tail = '';
  for (;;) {
    const last = url.charAt(url.length - 1);
    const unbalancedParen = last === ')' && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0);
    if (/[.,;:!?'"*_\]]/.test(last) || unbalancedParen) {
      tail = last + tail;
      url = url.slice(0, -1);
    } else {
      return [url, tail];
    }
  }
}

const BARE_URL = /\bhttps?:\/\/[^\s<>"`\u0000]+/g;

/** Inline markdown for one line: `code`, [label](url), bare URLs, **bold**, *italic*. */
function renderInline(line: string): string {
  const stash: string[] = [];
  const hold = (html: string): string => `\u0000${stash.push(html) - 1}\u0000`;

  let s = line.replace(/\u0000/g, '');
  s = s.replace(/`([^`]+)`/g, (_m, code: string) =>
    hold(`<code class="chat-inline-code">${escapeHtml(code)}</code>`));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) =>
    hold(linkHtml(url, escapeHtml(label))));
  s = s.replace(BARE_URL, (m) => {
    const [url, tail] = splitUrl(m);
    return hold(linkHtml(url)) + tail;
  });

  s = escapeHtml(s);
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(?<![*\w])\*(?![\s*])(.+?)(?<![\s*])\*(?![*\w])/g, '<em>$1</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stash[Number(i)] ?? '');
}

/** Text outside code fences: headers, separate <ul>/<ol> lists, line breaks. */
function renderBlocks(text: string): string {
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let needBreak = false;
  const closeList = (): void => {
    if (list) out.push(`</${list}>`);
    list = null;
  };

  for (const line of text.split('\n')) {
    const ul = /^\s*[-*+] (.+)$/.exec(line);
    const ol = ul ? null : /^\s*\d+[.)] (.+)$/.exec(line);
    const item = ul ?? ol;
    if (item) {
      const type = ul ? 'ul' : 'ol';
      if (list !== type) {
        closeList();
        out.push(`<${type}>`);
        list = type;
      }
      out.push(`<li>${renderInline(item[1])}</li>`);
      needBreak = false;
      continue;
    }
    closeList();
    const header = /^(#{1,6}) (.+)$/.exec(line);
    if (header) {
      const level = Math.min(3, header[1].length);
      out.push(`<h${level}>${renderInline(header[2])}</h${level}>`);
      needBreak = false;
      continue;
    }
    if (needBreak) out.push('<br>');
    out.push(renderInline(line));
    needBreak = true;
  }
  closeList();
  return out.join('');
}

function codeBlockHtml(code: string): string {
  return '<div class="chat-code">' +
    '<button type="button" class="chat-code-copy" title="Copy code">Copy</button>' +
    `<pre class="chat-code-block"><code>${escapeHtml(code)}</code></pre>` +
    '</div>';
}

/**
 * Renders markdown to HTML. Fenced code blocks accept any info string
 * (c++, objective-c, shell session...). An unterminated fence (while
 * streaming) is rendered as code up to the end of the text.
 */
export function renderMarkdown(text: string): string {
  const src = text.replace(/\r\n?/g, '\n');
  const parts: string[] = [];
  const fence = /```[^\n`]*\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  for (let m = fence.exec(src); m !== null; m = fence.exec(src)) {
    if (m[0].length === 0) break;
    if (m.index > last) parts.push(renderBlocks(src.slice(last, m.index).replace(/\n$/, '')));
    parts.push(codeBlockHtml(m[1].replace(/\s+$/, '')));
    last = m.index + m[0].length;
    if (src.charAt(last) === '\n') last++;
  }
  if (last < src.length) parts.push(renderBlocks(src.slice(last)));
  return parts.join('');
}

/** Plain text with clickable http(s) URLs (tool results, tool arguments). */
export function renderPlainWithLinks(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(BARE_URL)) {
    const [url, tail] = splitUrl(m[0]);
    out += escapeHtml(text.slice(last, m.index)) + linkHtml(url) + escapeHtml(tail);
    last = (m.index ?? 0) + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}
