// ============================================================
// SAFE HTTP GET for the web tools
//
// Every request made on behalf of the model goes through here:
//  - http/https only; at most 5 redirects, each one re-checked.
//  - SSRF guard on the address actually connected: a custom DNS
//    `lookup` refuses private/local results, and IP-literal hosts
//    are checked before connecting (Node skips lookup for them).
//  - One deadline for the whole chain (15 s) plus the caller's
//    AbortSignal; a body size cap (2 MB) that still settles.
//  - Asks for identity encoding but decodes gzip/deflate/br if a
//    server sends it anyway.
// ============================================================

import * as dns from 'dns';
import * as http from 'http';
import * as https from 'https';
import type { LookupFunction } from 'net';
import * as zlib from 'zlib';
import { checkLiteralHost, isBlockedAddress } from './ssrf';

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const BLOCKED_MESSAGE = 'refusing to fetch a private, local or reserved address';

export interface SafeGetOptions {
  signal: AbortSignal;
  accept?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface SafeGetResult {
  /** Final HTTP status (any non-redirect status is returned, callers decide). */
  status: number;
  /** URL after redirects. */
  url: string;
  contentType: string;
  body: Buffer;
  /** True when the body hit the size cap and was cut. */
  truncated: boolean;
}

/** DNS lookup that fails when ANY resolved address is internal (defeats DNS names pointing at 127.0.0.1). */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      callback(err, '');
      return;
    }
    if (addresses.length === 0) {
      callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), '');
      return;
    }
    if (addresses.some((a) => isBlockedAddress(a.address))) {
      callback(Object.assign(new Error(BLOCKED_MESSAGE), { code: 'EBLOCKED' }), '');
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};

interface Hop {
  status: number;
  location: string;
  contentType: string;
  encoding: string;
  body: Buffer;
  truncated: boolean;
}

function requestOnce(url: URL, accept: string, signal: AbortSignal, maxBytes: number): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(
      url,
      {
        lookup: safeLookup,
        signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: accept,
          'Accept-Language': 'en-US,en;q=0.8',
          'Accept-Encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const header = (name: string): string => String(res.headers[name] ?? '');
        const hop: Hop = {
          status,
          location: header('location'),
          contentType: header('content-type').toLowerCase(),
          encoding: header('content-encoding').toLowerCase().trim(),
          body: Buffer.alloc(0),
          truncated: false,
        };
        if (status >= 300 && status < 400) {
          res.resume();
          resolve(hop);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          hop.body = Buffer.concat(chunks);
          resolve(hop);
        };
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          if (size + chunk.length > maxBytes) {
            chunks.push(chunk.subarray(0, maxBytes - size));
            hop.truncated = true;
            finish();
            req.destroy();
            return;
          }
          size += chunk.length;
          chunks.push(chunk);
        });
        res.on('end', finish);
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        res.on('close', () => {
          if (!settled) {
            settled = true;
            reject(new Error('connection closed before the response finished'));
          }
        });
      },
    );
    req.on('error', reject);
  });
}

function decompress(body: Buffer, encoding: string, maxBytes: number): Buffer {
  const opts = { maxOutputLength: maxBytes, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  try {
    switch (encoding) {
      case '':
      case 'identity':
        return body;
      case 'gzip':
      case 'x-gzip':
        return zlib.gunzipSync(body, opts);
      case 'deflate':
        return zlib.inflateSync(body, opts);
      case 'br':
        return zlib.brotliDecompressSync(body, {
          maxOutputLength: maxBytes,
          finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH,
        });
    }
  } catch {
    throw new Error(`could not decode the ${encoding} response`);
  }
  throw new Error(`unsupported content-encoding: ${encoding}`);
}

/** GET a public http(s) URL with the SSRF guard, redirects, deadline and size cap. Throws Error with a short message. */
export async function safeGet(rawUrl: string, opts: SafeGetOptions): Promise<SafeGetResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const accept = opts.accept ?? 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5';
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([opts.signal, deadline]);

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('invalid URL');
  }

  try {
    for (let redirects = 0; ; redirects++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('only http and https URLs are allowed');
      if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
      const blocked = checkLiteralHost(url.hostname);
      if (blocked) throw new Error(blocked);

      const hop = await requestOnce(url, accept, signal, maxBytes);
      if (hop.status >= 300 && hop.status < 400 && hop.location) {
        if (redirects >= maxRedirects) throw new Error('too many redirects');
        url = new URL(hop.location, url);
        continue;
      }
      return {
        status: hop.status,
        url: url.toString(),
        contentType: hop.contentType,
        body: decompress(hop.body, hop.encoding, maxBytes),
        truncated: hop.truncated,
      };
    }
  } catch (err) {
    if (opts.signal.aborted) throw new Error('cancelled');
    if (deadline.aborted) throw new Error(`request timed out after ${timeoutMs / 1000} s`);
    if ((err as { code?: unknown }).code === 'EBLOCKED') throw new Error(BLOCKED_MESSAGE);
    throw err instanceof Error ? err : new Error(String(err));
  }
}
