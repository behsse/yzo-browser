// Creates the key that signs Yzo's updates (run once, or to replace a key):
// - the public key goes into electron/update-public-key.cjs (shipped with the app);
// - the private key goes straight to the repository's YZO_UPDATE_SIGNING_KEY secret through the
//   GitHub CLI, and to a backup file if one is given. It is never printed.
//
//   node scripts/update-signing-key.mjs [--backup <file outside the repository>] [--keep-old]
//
// --keep-old keeps the previous public keys accepted, so builds already installed (which only know the
// old key) still take the next update: replace a key with --keep-old, ship one release, then drop the
// old key.
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const keysFile = path.join(root, "electron", "update-public-key.cjs");
const REPO = "behsse/yzo-browser";
const SECRET = "YZO_UPDATE_SIGNING_KEY";

/**
 * Reads the value following an option.
 * @param {string} name Option, e.g. --backup.
 * @returns {string | undefined} Its value.
 */
function option(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

/**
 * Public keys accepted today.
 * @returns {string[]} PEM keys.
 */
function currentKeys() {
  try {
    return [...readFileSync(keysFile, "utf8").matchAll(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g)].map((m) => m[0]);
  } catch {
    return [];
  }
}

/**
 * Writes the public keys file.
 * @param {string[]} keys PEM keys, newest first.
 */
function writeKeys(keys) {
  const list = keys.map((key) => `  \`${key.trim()}\`,`).join("\n");
  writeFileSync(
    keysFile,
    `// Public keys that sign Yzo's updates (electron/update-signature.cjs), written by
// scripts/update-signing-key.mjs. An update signed by none of them is not installed.
module.exports = [
${list}
];
`,
  );
}

const backup = option("--backup");
if (backup && path.resolve(backup).startsWith(root + path.sep)) {
  console.error("The backup must be outside the repository.");
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

// Backup first: an existing file stops everything before the secret changes.
if (backup) writeFileSync(backup, privateKey, { mode: 0o600, flag: "wx" });

const secret = spawnSync("gh", ["secret", "set", SECRET, "--repo", REPO], { input: privateKey, stdio: ["pipe", "inherit", "inherit"], shell: false });
if (secret.status !== 0) {
  console.error(`Could not set the ${SECRET} secret: nothing was changed.`);
  process.exit(1);
}

writeKeys([publicKey, ...(process.argv.includes("--keep-old") ? currentKeys() : [])]);
console.log(`${SECRET} set on ${REPO}; public key written to electron/update-public-key.cjs${backup ? `; backup in ${backup}` : ""}.`);
