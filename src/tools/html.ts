// ============================================================
// HTML / TEXT EXTRACTION (pure)
//
// Helpers shared by the web tools:
//  - decodeEntities: single pass (so "&amp;lt;" stays "&lt;"),
//    never throws on bad numeric entities (-> U+FFFD).
//  - htmlToText: readable plain text from a page (drops scripts,
//    styles and navigation chrome, keeps paragraph breaks).
//  - charset detection + decodeBody: header charset, then
//    <meta charset>, then UTF-8 (windows-1252 if not valid UTF-8).
// ============================================================

// Latin-1 named entities, code points 160..255 in order.
const LATIN1_NAMES = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 ' +
  'acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml ' +
  'Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde ' +
  'Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ' +
  'ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide ' +
  'oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  bull: '•', trade: '™', euro: '€', dagger: '†', Dagger: '‡', permil: '‰', prime: '′', Prime: '″',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', ensp: ' ', emsp: ' ', thinsp: ' ',
  zwj: '', zwnj: '', lrm: '', rlm: '', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ',
};
LATIN1_NAMES.forEach((name, i) => {
  NAMED[name] = String.fromCodePoint(160 + i);
});
NAMED.nbsp = ' '; // plain space reads better in extracted text

/** Decode HTML entities in one pass. Unknown names are kept verbatim; invalid code points become U+FFFD. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9]{1,31});/g, (match, ent: string) => {
    if (ent[0] === '#') {
      const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      const valid = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
      return valid ? String.fromCodePoint(cp) : '�';
    }
    return Object.prototype.hasOwnProperty.call(NAMED, ent) ? NAMED[ent] : match;
  });
}

/** Remove tags and decode entities (inline fragments: titles, snippets). Whitespace is collapsed. */
export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^<>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

/** Contents of <title>, '' when absent. Uses indexOf (linear) instead of a backtracking regex. */
export function extractTitle(html: string): string {
  const lower = html.toLowerCase();
  const open = lower.search(/<title(?=[\s/>])/);
  if (open < 0) return '';
  const start = lower.indexOf('>', open);
  if (start < 0) return '';
  const end = lower.indexOf('</title', start + 1);
  if (end < 0) return '';
  return stripTags(html.slice(start + 1, end));
}

export const MAX_TEXT_CHARS = 6000;
export const TRUNCATED_MARK = '\n[... truncated]';

/** Truncate to `max` chars, appending the truncation marker. */
export function truncate(text: string, max = MAX_TEXT_CHARS): string {
  return text.length > max ? text.slice(0, max) + TRUNCATED_MARK : text;
}

// Elements whose content is never useful as page text (plus comments, "!--").
// (Not <form>: some sites wrap the whole body in it.)
const DROP_OPEN = /<(!--|(?:script|style|noscript|svg|template|head|title|nav|footer|aside)(?=[\s/>]|$))/gi;
const BLOCK_TAGS = /<\/?(?:p|div|br|hr|h[1-6]|li|ul|ol|dl|dt|dd|tr|table|section|article|header|main|blockquote|pre|figure|figcaption|details|summary)\b[^<>]*>/gi;

// Input cap for extraction: the output is cut to a few KB anyway, and this bounds the work on
// the main process for huge or hostile pages.
const MAX_HTML_INPUT = 512 * 1024;

/**
 * Remove comments and DROP elements (with their content). Linear: each closer is searched once,
 * and an element name whose closer is missing is remembered so the failed search is not repeated
 * (a regex with a lazy body backtracks quadratically on many unclosed openers).
 */
function dropElements(html: string): string {
  const noCloser = new Set<string>();
  let out = '';
  let pos = 0;
  let m: RegExpExecArray | null;
  DROP_OPEN.lastIndex = 0;
  while ((m = DROP_OPEN.exec(html))) {
    if (m.index < pos) continue;
    const name = m[1].toLowerCase();
    if (noCloser.has(name)) continue;
    const close = name === '!--' ? /-->/g : new RegExp(`</${name}\\s*>`, 'gi');
    close.lastIndex = DROP_OPEN.lastIndex;
    const c = close.exec(html);
    if (!c) {
      noCloser.add(name);
      continue;
    }
    out += html.slice(pos, m.index) + ' ';
    pos = DROP_OPEN.lastIndex = c.index + c[0].length;
  }
  return out + html.slice(pos);
}

/** Readable plain text from an HTML page, prefixed with its title and truncated to `max` chars. */
export function htmlToText(html: string, max = MAX_TEXT_CHARS): string {
  html = html.slice(0, MAX_HTML_INPUT);
  const title = extractTitle(html);
  let t = dropElements(html)
    .replace(BLOCK_TAGS, '\n')
    .replace(/<[^<>]*>/g, '');
  t = decodeEntities(t)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!t) t = '(empty page)';
  return truncate(title ? `Title: ${title}\n\n${t}` : t, max);
}

// ---------- Charset ----------

/** charset parameter of a Content-Type header, lowercased ('' when absent). */
export function charsetFromContentType(contentType: string): string {
  const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType);
  return m ? m[1].toLowerCase() : '';
}

/** <meta charset="x"> or <meta http-equiv content="...charset=x"> within the first 4 KB. */
export function sniffMetaCharset(head: string): string {
  const m = /<meta[^<>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head.slice(0, 4096));
  return m ? m[1].toLowerCase() : '';
}

/**
 * Decode a response body: declared charset (header, then <meta> for HTML); without one, UTF-8,
 * or windows-1252 ("latin1") when the bytes are not valid UTF-8. Unknown labels fall back to UTF-8.
 */
export function decodeBody(body: Uint8Array, contentType: string): string {
  let charset = charsetFromContentType(contentType);
  if (!charset && /html|xml/i.test(contentType)) {
    charset = sniffMetaCharset(new TextDecoder('latin1').decode(body.subarray(0, 4096)));
  }
  if (charset) {
    try {
      return new TextDecoder(charset).decode(body);
    } catch {
      return new TextDecoder('utf-8').decode(body); // unknown label
    }
  }
  try {
    // stream:true tolerates a multi-byte character cut by the size cap at the very end
    return new TextDecoder('utf-8', { fatal: true }).decode(body, { stream: true });
  } catch {
    return new TextDecoder('latin1').decode(body);
  }
}
