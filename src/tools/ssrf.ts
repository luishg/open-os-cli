// ============================================================
// SSRF GUARD (pure)
//
// Decides whether an IP address is off-limits for fetch_url:
// loopback, private, link-local, CGNAT, multicast, reserved...
// IPv4 addresses embedded in IPv6 (::ffff:a.b.c.d mapped, ::/96
// compatible, NAT64 64:ff9b::/96) are unwrapped and checked as
// IPv4, so public sites stay reachable on NAT64 networks while
// tricks like [::ffff:7f00:1] are refused.
// The network layer (http.ts) applies it to the address that is
// actually connected, on every redirect hop.
// ============================================================

import * as net from 'net';

const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],       // "this network"
  ['10.0.0.0', 8],      // private
  ['100.64.0.0', 10],   // CGNAT (Tailscale...)
  ['127.0.0.0', 8],     // loopback
  ['169.254.0.0', 16],  // link-local / cloud metadata
  ['172.16.0.0', 12],   // private
  ['192.0.0.0', 24],    // IETF protocol assignments
  ['192.168.0.0', 16],  // private
  ['198.18.0.0', 15],   // benchmarking
  ['224.0.0.0', 3],     // multicast + reserved + broadcast
];

const BLOCKED_V6: ReadonlyArray<readonly [string, number]> = [
  ['fc00::', 7],        // unique local
  ['fe80::', 10],       // link-local
  ['ff00::', 8],        // multicast
];

const blockList = new net.BlockList();
for (const [addr, prefix] of BLOCKED_V4) blockList.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of BLOCKED_V6) blockList.addSubnet(addr, prefix, 'ipv6');

/** Expand a valid IPv6 address into its 8 16-bit groups (supports a trailing dotted IPv4 part). */
function ipv6Groups(ip: string): number[] {
  let addr = ip;
  const tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4) {
    const o = v4[1].split('.').map(Number);
    tail.push((o[0] << 8) | o[1], (o[2] << 8) | o[3]);
    addr = addr.slice(0, -v4[1].length);
    if (addr.endsWith(':') && !addr.endsWith('::')) addr = addr.slice(0, -1);
  }
  const [head, rest] = addr.includes('::') ? addr.split('::') : [addr, null];
  const parse = (s: string): number[] => (s ? s.split(':').map((h) => parseInt(h, 16)) : []);
  const left = parse(head);
  const right = rest === null ? [] : parse(rest);
  const zeros = 8 - tail.length - left.length - right.length;
  return [...left, ...Array<number>(Math.max(0, zeros)).fill(0), ...right, ...tail];
}

function groupsToV4(g: number[]): string {
  return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff].join('.');
}

/** True when connecting to `ip` must be refused. Anything that is not a valid IP is refused too. */
export function isBlockedAddress(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, ''); // brackets, IPv6 zone id
  const version = net.isIP(addr);
  if (version === 4) return blockList.check(addr, 'ipv4');
  if (version !== 6) return true;

  const g = ipv6Groups(addr.toLowerCase());
  const firstFiveZero = g.slice(0, 5).every((x) => x === 0);
  const mapped = firstFiveZero && g[5] === 0xffff;                  // ::ffff:a.b.c.d
  const compatible = firstFiveZero && g[5] === 0;                   // ::a.b.c.d (also :: and ::1)
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0); // 64:ff9b::/96
  if (mapped || compatible || nat64) return blockList.check(groupsToV4(g), 'ipv4');
  return blockList.check(addr, 'ipv6');
}

/** Error message when a URL hostname is an IP literal that must not be fetched, else null. */
export function checkLiteralHost(hostname: string): string | null {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host.replace(/%.*$/, '')) && isBlockedAddress(host)) {
    return 'refusing to fetch a private, local or reserved address';
  }
  return null;
}
