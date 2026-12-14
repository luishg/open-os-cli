// Bundles the app into dist/ with esbuild (esbuild only strips types; run
// `npm run typecheck` for type errors).
//
//   dist/main.js               main process   (src/main/index.ts, Node/CJS)
//   dist/preload.js            preload        (src/preload.ts, sandboxed CJS)
//   dist/frontend/renderer.js  renderer       (src/frontend/renderer.ts, IIFE)
//   dist/frontend/{index.html,styles.css,xterm.css}, dist/icon.png
//
// dist/ is wiped first so files from removed sources never get packaged.
// `node build.mjs --dev` adds linked sourcemaps (kept out of release builds).

import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const r = (...p) => join(root, ...p);
const dev = process.argv.includes('--dev');

// Electron 45 embeds Node 24 and Chromium 156; targets are kept a little
// older on purpose (only affects syntax lowering, never runtime features).
const NODE_TARGET = 'node22';
const CHROME_TARGET = 'chrome140';

const common = {
  bundle: true,
  sourcemap: dev ? 'linked' : false,
  minify: false,
  logLevel: 'warning',
  absWorkingDir: root,
};

rmSync(r('dist'), { recursive: true, force: true });
mkdirSync(r('dist/frontend'), { recursive: true });

await Promise.all([
  // Main process. node-pty is a native module: it stays in node_modules
  // (unpacked from the asar by electron-builder) and is required at runtime.
  esbuild.build({
    ...common,
    entryPoints: [r('src/main/index.ts')],
    platform: 'node',
    format: 'cjs',
    target: NODE_TARGET,
    external: ['electron', 'node-pty'],
    outfile: r('dist/main.js'),
  }),
  // Preload runs sandboxed: only `electron` may be required.
  esbuild.build({
    ...common,
    entryPoints: [r('src/preload.ts')],
    platform: 'node',
    format: 'cjs',
    target: NODE_TARGET,
    external: ['electron'],
    outfile: r('dist/preload.js'),
  }),
  // Renderer: browser context, xterm.js and addons are bundled in.
  esbuild.build({
    ...common,
    entryPoints: [r('src/frontend/renderer.ts')],
    platform: 'browser',
    format: 'iife',
    target: CHROME_TARGET,
    outfile: r('dist/frontend/renderer.js'),
  }),
]);

cpSync(r('src/frontend/index.html'), r('dist/frontend/index.html'));
cpSync(r('src/frontend/styles.css'), r('dist/frontend/styles.css'));
cpSync(r('node_modules/@xterm/xterm/css/xterm.css'), r('dist/frontend/xterm.css'));
// Linux window icon, loaded at runtime from path.join(__dirname, 'icon.png').
// build/ itself is never packaged (it is electron-builder's buildResources).
cpSync(r('build/icon.png'), r('dist/icon.png'));

console.log(`Build complete${dev ? ' (dev, with sourcemaps)' : ''}.`);
