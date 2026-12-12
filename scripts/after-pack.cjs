// electron-builder afterPack hook: hardens the Electron binary with fuses, then VMP-signs macOS.
// Both change the binary, so they run here, before code signing. macOS must be VMP-signed after the
// fuses are flipped (they live in the Electron Framework the VMP signature covers) and before code
// signing. Windows is VMP-signed after code signing (scripts/after-sign.cjs).
const { FuseV1Options, FuseVersion } = require("@electron/fuses");
const { vmpSign } = require("./vmp.cjs");

/**
 * Fuses of packaged builds. Development runs (`electron .`) use the stock binary and are not hardened.
 * - Cookies are encrypted on disk with the OS keychain (DPAPI on Windows, Keychain on macOS, the
 *   Secret Service on Linux), like Chrome's: another program cannot read the sessions from the file.
 * - Yzo cannot be started as a plain Node.js (ELECTRON_RUN_AS_NODE), take NODE_OPTIONS from the
 *   environment, or accept --inspect: none of them can then be used to run code with Yzo's access.
 * - The app only loads from its app.asar, and Electron checks that file against the hash embedded at
 *   build time: a modified app.asar does not start.
 */
const FUSES = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
};

/**
 * Flips the security fuses of the packaged binary, then VMP-signs it on macOS.
 * @param {import("electron-builder").AfterPackContext} context Packaging context.
 */
exports.default = async function afterPack(context) {
  const darwin = context.electronPlatformName === "darwin";
  // Flipping a fuse breaks the ad-hoc signature of arm64 macOS binaries: it is reset, and the app is
  // signed again afterwards.
  await context.packager.addElectronFuses(context, { ...FUSES, resetAdHocDarwinSignature: darwin });
  if (darwin) vmpSign(context.appOutDir);
};
