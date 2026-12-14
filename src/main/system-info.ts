// ============================================================
// HOST SYSTEM INFO (main process, cached)
//
// Describes the machine for the AI prompts: OS label with
// version, architecture, package manager and user name.
// Computed once (the first query) and cached: none of it changes
// while the app runs. The parsing/mapping helpers are exported as
// pure functions for unit tests. No electron import: the macOS
// version comes from Electron's process.getSystemVersion() when
// present (guarded, so plain Node works too).
// ============================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface HostInfo {
  platform: NodeJS.Platform;
  arch: string;
  /** e.g. "Fedora Linux 43 (Workstation Edition)", "macOS 15.2", "Windows 11 (build 22631)". */
  osLabel: string;
  /** e.g. "dnf", "apt", "brew", "winget"; may include a short note. null when unknown. */
  packageManager: string | null;
  userName: string;
}

// ---------- Pure helpers ----------

/** Parse an os-release file (KEY=value, optionally quoted). */
export function parseOsRelease(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(raw.trim());
    if (!m) continue;
    let value = m[2].trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) {
      value = value.slice(1, -1).replace(/\\(["'$`\\])/g, '$1');
    }
    out[m[1]] = value;
  }
  return out;
}

/** Package manager from os-release ID / ID_LIKE. `ostree` = /run/ostree-booted exists (Silverblue, Kinoite...). */
export function packageManagerFromOsRelease(fields: Record<string, string>, ostree: boolean): string | null {
  const ids = [fields.ID ?? '', ...(fields.ID_LIKE ?? '').split(/\s+/)].map((s) => s.toLowerCase()).filter(Boolean);
  const has = (...names: string[]): boolean => ids.some((id) => names.includes(id));
  if (has('fedora', 'rhel', 'centos', 'rocky', 'almalinux')) {
    return ostree ? 'rpm-ostree (immutable system: prefer flatpak or toolbox for apps)' : 'dnf';
  }
  if (has('debian', 'ubuntu', 'linuxmint', 'pop')) return 'apt';
  if (has('arch', 'manjaro', 'endeavouros')) return 'pacman';
  if (ids.some((id) => id.startsWith('opensuse')) || has('suse', 'sles')) return 'zypper';
  if (has('alpine')) return 'apk';
  if (has('void')) return 'xbps-install';
  if (has('gentoo')) return 'emerge';
  if (has('nixos')) return 'nix';
  return null;
}

/** "Windows 11 (build 22631)" from os.release() like "10.0.22631". */
export function windowsLabel(release: string): string {
  const build = Number(release.split('.')[2]) || 0;
  if (!build) return 'Windows';
  return `${build >= 22000 ? 'Windows 11' : 'Windows 10'} (build ${build})`;
}

// ---------- Detection (cached) ----------

const LINUX_PM_FALLBACK = ['apt', 'dnf', 'pacman', 'zypper', 'apk', 'xbps-install', 'emerge', 'nix-env'];

function readOsRelease(): Record<string, string> {
  for (const file of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      return parseOsRelease(fs.readFileSync(file, 'utf-8'));
    } catch {
      // try the next location
    }
  }
  return {};
}

function onPath(cmd: string): boolean {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

function macVersion(): string {
  const getVersion = (process as { getSystemVersion?: () => string }).getSystemVersion;
  if (typeof getVersion === 'function') {
    try {
      return getVersion.call(process);
    } catch {
      // fall through
    }
  }
  return '';
}

function detectUserName(): string {
  try {
    return os.userInfo().username;
  } catch {
    // no passwd entry (some containers / LDAP setups)
    return process.env.USER ?? process.env.USERNAME ?? '';
  }
}

function detect(): HostInfo {
  const platform = process.platform;
  let osLabel: string;
  let packageManager: string | null = null;
  if (platform === 'darwin') {
    const v = macVersion();
    osLabel = v ? `macOS ${v}` : 'macOS';
    // Finder-launched apps lack /opt/homebrew/bin in PATH: probe the fixed locations.
    if (fs.existsSync('/opt/homebrew/bin/brew') || fs.existsSync('/usr/local/bin/brew')) packageManager = 'brew';
  } else if (platform === 'win32') {
    osLabel = windowsLabel(os.release());
    packageManager = 'winget';
  } else {
    const rel = readOsRelease();
    osLabel = rel.PRETTY_NAME || rel.NAME || (platform === 'linux' ? 'Linux' : platform);
    packageManager = packageManagerFromOsRelease(rel, fs.existsSync('/run/ostree-booted'))
      ?? LINUX_PM_FALLBACK.find(onPath) ?? null;
  }
  return { platform, arch: os.arch(), osLabel, packageManager, userName: detectUserName() };
}

let cached: HostInfo | null = null;

export function getHostInfo(): HostInfo {
  if (!cached) cached = detect();
  return cached;
}
