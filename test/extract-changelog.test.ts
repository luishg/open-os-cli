// Tests scripts/extract-changelog.mjs (CI release-notes extraction) by running
// it as a child process against temporary changelog files.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// __dirname is dist-test/ once bundled (or test/ when run directly); both are
// siblings of scripts/.
const SCRIPT = join(__dirname, '..', 'scripts', 'extract-changelog.mjs');

const CHANGELOG = [
  '# Changelog',
  '',
  'Intro text.',
  '',
  '## [0.8.0] — 2026-12-14',
  '',
  '### Added',
  '- New thing.',
  '',
  '## [0.7.2] — 2026-04-17',
  '',
  '### Changed',
  '- New app icon.',
  '',
  '## [0.7.1]',
  '',
  '## 0.6.0',
  '- Plain heading.',
].join('\r\n');

function run(version: string, content = CHANGELOG): { status: number | null; stdout: string } {
  const dir = mkdtempSync(join(tmpdir(), 'changelog-test-'));
  try {
    const file = join(dir, 'CHANGELOG.md');
    writeFileSync(file, content);
    const r = spawnSync(process.execPath, [SCRIPT, version, file], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('extracts the section body without its heading', () => {
  const r = run('0.8.0');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '### Added\n- New thing.\n');
});

test('accepts v-prefixed tags and refs/tags/ refs', () => {
  assert.equal(run('v0.7.2').stdout, '### Changed\n- New app icon.\n');
  assert.equal(run('refs/tags/v0.7.2').stdout, '### Changed\n- New app icon.\n');
});

test('matches headings without brackets; last section runs to end of file', () => {
  assert.equal(run('0.6.0').stdout, '- Plain heading.\n');
});

test('fails for missing, empty or prerelease-only sections', () => {
  assert.equal(run('0.9.0').status, 1);
  assert.equal(run('0.7.1').status, 1);
  assert.equal(run('v0.8.0-rc1').status, 1);
  assert.equal(run('0.8').status, 1);
});
