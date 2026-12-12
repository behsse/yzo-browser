// Signatures of Yzo's update files. Each installer, zip or AppImage of a release comes with a
// "<file>.sig": an Ed25519 signature, made in the release workflow with a key kept as a GitHub secret,
// over the file's name and SHA-512. Installed builds carry the public key (update-public-key.cjs) and
// install an update only if its signature is valid: a file replaced on the release page, by someone
// who took over the GitHub account for example, is refused even though latest.yml matches it.
// The file name holds the version, so an older genuine installer cannot pass for a newer one.

const crypto = require("node:crypto");
const fs = require("node:fs");

/**
 * SHA-512 of a file, read in chunks (installers weigh 100 MB and more).
 * @param {string} file File path.
 * @returns {Promise<string>} Base64 digest, as latest.yml writes it.
 */
function sha512File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha512");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("base64")));
  });
}

/**
 * Bytes covered by an update's signature.
 * @param {string} fileName File name on the release page.
 * @param {string} sha512 Its base64 SHA-512.
 * @returns {Buffer} Signed message.
 */
function signedMessage(fileName, sha512) {
  return Buffer.from(`yzo-update-v1\n${fileName}\n${sha512}`, "utf8");
}

/**
 * Signs an update file (release workflow).
 * @param {string} file File path.
 * @param {string} fileName Its name on the release page.
 * @param {string} privateKeyPem Ed25519 private key, PEM.
 * @returns {Promise<string>} Base64 signature.
 */
async function signUpdateFile(file, fileName, privateKeyPem) {
  const sha512 = await sha512File(file);
  return crypto.sign(null, signedMessage(fileName, sha512), crypto.createPrivateKey(privateKeyPem)).toString("base64");
}

/**
 * Checks an update file's signature against Yzo's public keys.
 * @param {string} fileName File name on the release page.
 * @param {string} sha512 The downloaded file's base64 SHA-512.
 * @param {string} signature Base64 signature from "<file>.sig".
 * @param {string[]} publicKeysPem Accepted Ed25519 public keys, PEM (more than one while a key is replaced).
 * @returns {boolean} True when one of the keys signed this file.
 */
function isSignatureValid(fileName, sha512, signature, publicKeysPem) {
  const bytes = Buffer.from(signature.trim(), "base64");
  if (bytes.length !== 64) return false;
  const message = signedMessage(fileName, sha512);
  return publicKeysPem.some((pem) => {
    try {
      return crypto.verify(null, message, crypto.createPublicKey(pem), bytes);
    } catch {
      return false;
    }
  });
}

module.exports = { sha512File, signedMessage, signUpdateFile, isSignatureValid };
