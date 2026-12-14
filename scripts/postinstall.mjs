// npm postinstall: prepares node-pty for Electron.
//
// 1. Makes node-pty's macOS prebuilt `spawn-helper` binaries executable. The
//    node-pty 1.1.0 tarball ships them as 0644 (node-pty issue #919); they are
//    only a fallback for the compiled build/Release copy, but a non-executable
//    fallback fails with "posix_spawnp failed". Doing it here (not at runtime)
//    means electron-builder copies the exec bit into app.asar.unpacked.
// 2. Rebuilds node-pty against the installed Electron's headers with the local
//    @electron/rebuild. A failure here is fatal: a silently broken native
//    module would otherwise only show up as dead terminal tabs at runtime.
//    If @electron/rebuild is not installed (production-only install) the step
//    is skipped with a warning.

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');

function fixSpawnHelperModes() {
  if (process.platform === 'win32') return;
  const prebuilds = join(modules, 'node-pty', 'prebuilds');
  if (!existsSync(prebuilds)) return;
  for (const dir of readdirSync(prebuilds)) {
    if (!dir.startsWith('darwin-')) continue;
    const helper = join(prebuilds, dir, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}

function rebuildNodePty() {
  const pkgPath = join(modules, '@electron', 'rebuild', 'package.json');
  if (!existsSync(pkgPath)) {
    console.warn('[postinstall] @electron/rebuild not installed; skipping node-pty rebuild.');
    return;
  }
  const { bin } = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const cli = join(dirname(pkgPath), typeof bin === 'string' ? bin : bin['electron-rebuild']);
  const result = spawnSync(process.execPath, [cli, '-f', '-w', 'node-pty'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) {
    if (result.error) console.error(result.error);
    console.error(
      '\n[postinstall] Rebuilding node-pty for Electron FAILED.\n' +
        'A C++ toolchain is required:\n' +
        '  Linux:   make, g++ and python3 (e.g. build-essential / gcc-c++ / base-devel)\n' +
        '  macOS:   xcode-select --install\n' +
        '  Windows: Visual Studio 2022 Build Tools with "Desktop development with C++"\n',
    );
    process.exit(result.status || 1);
  }
}

fixSpawnHelperModes();
rebuildNodePty();
