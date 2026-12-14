// ============================================================
// fetch_url tool
//
// Fetches one public page through the SSRF-guarded safeGet and
// returns readable text: HTML is converted with htmlToText, JSON
// is pretty-printed, plain text is passed through; everything is
// truncated to 6000 characters. Binary content is refused.
// (Ollama's hosted web_fetch API is intentionally not used: the
// fetch stays local and needs no key.)
// ============================================================

import { safeGet } from './http';
import { MAX_TEXT_CHARS, decodeBody, htmlToText, truncate } from './html';
import type { ToolContext } from './index';

/** Convert a fetched body to text for the model, or throw for unsupported content. Pure. */
export function bodyToText(body: Buffer, contentType: string): string {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (mime === 'text/html' || mime === 'application/xhtml+xml') {
    return htmlToText(decodeBody(body, contentType), MAX_TEXT_CHARS);
  }
  if (mime === 'application/json' || mime.endsWith('+json')) {
    const text = decodeBody(body, contentType);
    try {
      return truncate(JSON.stringify(JSON.parse(text), null, 2));
    } catch {
      return truncate(text.trim()); // possibly cut by the size cap
    }
  }
  const looksText = mime.startsWith('text/') || (!mime && !body.subarray(0, 512).includes(0));
  if (!looksText) throw new Error(`unsupported content type: ${mime || 'unknown (binary)'}`);
  const text = decodeBody(body, contentType).trim();
  return truncate(text || '(empty page)');
}

export async function fetchUrl(url: string, ctx: ToolContext): Promise<string> {
  const res = await safeGet(url, { signal: ctx.signal });
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status} for ${res.url}`);
  const text = bodyToText(res.body, res.contentType);
  // Tell the model where it ended up after redirects (safeGet already validated `url`).
  return res.url !== new URL(url).toString() ? `URL: ${res.url}\n\n${text}` : text;
}
