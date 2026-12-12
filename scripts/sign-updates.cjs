// electron-builder afterAllArtifactBuild hook: signs every installer, zip and AppImage with the update
// key (YZO_UPDATE_SIGNING_KEY, a GitHub secret) and has the "<file>.sig" files published with them.
// Installed builds refuse an update without a valid signature (electron/update-signature.cjs).
const path = require("node:path");
const fs = require("node:fs/promises");
const { signUpdateFile } = require("../electron/update-signature.cjs");

/** Files electron-updater reads but never installs: they need no signature. */
const UNSIGNED = /\.(blockmap|ya?ml)$/i;

/**
 * Name a file gets on the GitHub release page (GitHub turns spaces into dots).
 * @param {string} file Artifact path.
 * @returns {string} Asset name.
 */
function assetName(file) {
  return path.basename(file).replace(/ /g, ".");
}

/**
 * @param {import("electron-builder").BuildResult} result Built artifacts.
 * @returns {Promise<string[]>} Signature files to publish with them.
 */
exports.default = async function signUpdates(result) {
  const key = process.env.YZO_UPDATE_SIGNING_KEY;
  if (!key) {
    // A release without signatures could never be installed by an update: the workflow stops.
    if (process.env.CI) throw new Error("YZO_UPDATE_SIGNING_KEY is missing: update files cannot be signed.");
    console.warn("  • YZO_UPDATE_SIGNING_KEY not set: update files are not signed (local build).");
    return [];
  }
  const signatures = [];
  for (const file of result.artifactPaths) {
    if (UNSIGNED.test(file)) continue;
    const signature = await signUpdateFile(file, assetName(file), key);
    await fs.writeFile(`${file}.sig`, signature + "\n");
    signatures.push(`${file}.sig`);
  }
  return signatures;
};

exports.assetName = assetName;
