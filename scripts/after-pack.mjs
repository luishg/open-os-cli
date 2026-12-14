// electron-builder afterPack hook: flips Electron fuses on the packaged binary
// (runs before signing, and on macOS also on the merged universal app).
//
// Hardening: the packaged app ignores NODE_OPTIONS and --inspect, and only
// loads its code from app.asar. ELECTRON_RUN_AS_NODE is disabled too (stops
// other local processes from running arbitrary JS under this terminal's macOS
// privacy grants), except on Windows: node-pty's ConPTY backend kills a tab's
// process tree via child_process.fork(), which needs RunAsNode.
//
// Done in a hook instead of `build.electronFuses` because that option is
// global and RunAsNode must differ per platform.

import { FuseV1Options, FuseVersion } from '@electron/fuses';

export default async function afterPack(context) {
  await context.packager.addElectronFuses(context, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: context.electronPlatformName === 'win32',
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
}
