// Prints the CHANGELOG.md section of one version (without its heading) to
// stdout. Used by CI as the GitHub Release body.
//
//   node scripts/extract-changelog.mjs <version|vX.Y.Z|tag> [changelog-path]
//
// Matches level-2 headings such as "## [0.8.0] — 2026-12-14" or "## 0.8.0".
// The section ends at the next level-2 heading. Exits 1 (printing nothing)
// when the version has no section or the section is empty, so callers can
// fall back to generated notes.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [rawVersion, fileArg] = process.argv.slice(2);
if (!rawVersion) {
  console.error('usage: node scripts/extract-changelog.mjs <version> [changelog-path]');
  process.exit(2);
}

const version = rawVersion.replace(/^refs\/tags\//, '').replace(/^v/, '');
const file = fileArg ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'CHANGELOG.md');
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const heading = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(\\s|$)`);

const lines = readFileSync(file, 'utf8').split(/\r?\n/);
const start = lines.findIndex((l) => heading.test(l));
if (start === -1) {
  console.error(`No section for ${version} in ${file}`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
if (end === -1) end = lines.length;

const body = lines.slice(start + 1, end).join('\n').trim();
if (!body) {
  console.error(`Section for ${version} in ${file} is empty`);
  process.exit(1);
}
process.stdout.write(body + '\n');
