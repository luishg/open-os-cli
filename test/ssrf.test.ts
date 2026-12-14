// Tests the SSRF guard (src/tools/ssrf.ts) used by fetch_url on every connection.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLiteralHost, isBlockedAddress } from '../src/tools/ssrf';

test('blocks private, loopback, link-local, CGNAT, multicast and reserved IPv4', () => {
  for (const ip of ['127.0.0.1', '127.255.0.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '100.127.255.255', '0.0.0.0', '192.0.0.8', '198.18.0.1', '224.0.0.1', '255.255.255.255']) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test('allows public IPv4', () => {
  for (const ip of ['8.8.8.8', '93.184.215.14', '172.32.0.1', '100.128.0.1', '192.169.0.1', '1.1.1.1']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('blocks internal IPv6 incl. mapped / compatible / NAT64-wrapped private IPv4', () => {
  for (const ip of ['::1', '::', '[::1]', 'fe80::1%eth0', 'fd12:3456::1', 'fc00::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::127.0.0.1', '64:ff9b::a00:1', '64:ff9b::192.168.0.1']) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test('allows public IPv6 and NAT64-wrapped public IPv4', () => {
  for (const ip of ['2606:4700:4700::1111', '2a00:1450:4001:80b::200e', '::ffff:8.8.8.8', '64:ff9b::808:808', '64:ff9b::1.1.1.1']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('non-IP input is refused', () => {
  assert.equal(isBlockedAddress('localhost'), true);
  assert.equal(isBlockedAddress(''), true);
});

test('checkLiteralHost handles URL hostnames (brackets, WHATWG-normalized IPv4)', () => {
  assert.ok(checkLiteralHost(new URL('http://[::1]:11434/').hostname));
  assert.ok(checkLiteralHost(new URL('http://2130706433/').hostname)); // -> 127.0.0.1
  assert.ok(checkLiteralHost(new URL('http://127.1/').hostname));
  assert.equal(checkLiteralHost('example.com'), null); // names are checked at DNS lookup time
  assert.equal(checkLiteralHost('fdroid.org'), null);
  assert.equal(checkLiteralHost('8.8.8.8'), null);
});
