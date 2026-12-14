// ============================================================
// Small pure formatting helpers shared by the panel, chat tabs
// and terminal setup (no DOM, no Electron).
// ============================================================

/** 4096 -> "4K", 1048576 -> "1M". */
export function formatContextSize(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return Math.round(tokens / 1_000_000) + 'M';
  if (tokens >= 1000) return Math.round(tokens / 1000) + 'K';
  return String(Math.round(tokens));
}

/**
 * Ollama reports "7B" for local models but a raw count such as
 * "756162687872" for some cloud models: show that as "756B".
 */
export function formatParamSize(size: string): string {
  const s = size.trim();
  if (!/^\d+$/.test(s)) return s;
  const n = Number(s);
  if (n >= 1e9) return `${Math.round(n / 1e9)}B`;
  if (n >= 1e6) return `${Math.round(n / 1e6)}M`;
  return s;
}

/** Makes sure a CSS font-family list ends with the generic 'monospace' family. */
export function withMonospaceFallback(family: string): string {
  const trimmed = family.trim().replace(/,\s*$/, '');
  if (!trimmed) return 'monospace';
  return /(^|,)\s*monospace\s*$/i.test(trimmed) ? trimmed : `${trimmed}, monospace`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Working directory from an OSC 7 payload ("file://host/path", percent-encoded).
 * Windows paths arrive as "/C:/Users/me" and are converted to "C:\Users\me";
 * anything else (UNC, no drive letter) is rejected on Windows.
 */
export function parseOsc7Cwd(data: string, windows: boolean): string | null {
  let url: URL;
  try {
    url = new URL(data);
  } catch {
    return null;
  }
  if (url.protocol !== 'file:') return null;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!path || /[\x00-\x1f]/.test(path)) return null;
  // Program output can print OSC 7 too: never accept a network path
  // ("file:////host/share" -> "//host/share"; on Windows a UNC path would
  // make every stat() open an SMB connection and leak NTLM credentials).
  if (path.startsWith('//')) return null;
  if (windows) {
    if (!/^\/[A-Za-z]:(\/|$)/.test(path)) return null;
    path = path.slice(1).replace(/\//g, '\\');
  }
  return path;
}
