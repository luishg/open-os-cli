// Unit-test runner (`npm test`).
//
// Bundles every test/*.test.ts with esbuild into dist-test/*.test.cjs
// (Node platform, CommonJS; `electron` and `node-pty` stay external, so tests
// must only import pure modules) and runs them with the built-in `node --test`.
// The exit code of `node --test` is passed through.
//
// Optional arguments filter test files by substring:
//   npm test -- config markdown

import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const filters = process.argv.slice(2);

const testDir = join(root, 'test');
const tests = (existsSync(testDir) ? readdirSync(testDir) : [])
  .filter((f) => f.endsWith('.test.ts'))
  .filter((f) => filters.length === 0 || filters.some((s) => f.includes(s)))
  .sort();

if (tests.length === 0) {
  console.log(filters.length ? `No test files match: ${filters.join(' ')}` : 'No test files in test/.');
  process.exit(filters.length ? 1 : 0);
}

rmSync(join(root, 'dist-test'), { recursive: true, force: true });

await esbuild.build({
  absWorkingDir: root,
  entryPoints: tests.map((f) => `test/${f}`),
  outdir: 'dist-test',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node-pty'],
  sourcemap: 'inline',
  logLevel: 'warning',
});

// Relative, forward-slash paths: `node --test` treats its arguments as glob
// patterns, where Windows backslashes would be read as escapes.
const outputs = tests.map((f) => `dist-test/${f.replace(/\.ts$/, '.cjs')}`);
const result = spawnSync(process.execPath, ['--enable-source-maps', '--test', ...outputs], {
  cwd: root,
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
