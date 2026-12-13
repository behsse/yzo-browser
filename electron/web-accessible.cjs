// Which extension pages a web site may open, as in Chrome: only those the extension declares in
// "web_accessible_resources" for that site. Yzo opens new tabs itself (loadURL), where Chromium does
// not apply this rule, so it checks it before (electron/main.cjs).

/**
 * Turns a glob ("*" for any run of characters) into a regular expression.
 * @param {string} glob Glob.
 * @returns {RegExp} Anchored expression.
 */
function globToRegExp(glob) {
  return new RegExp("^" + glob.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
}

/**
 * Tells whether an address matches an extension match pattern ("<all_urls>", "https://*.example.com/*").
 * @param {string} pattern Match pattern.
 * @param {string} url Page address.
 * @returns {boolean} True when it matches.
 */
function matchesPattern(pattern, url) {
  let page;
  try {
    page = new URL(url);
  } catch {
    return false;
  }
  if (pattern === "<all_urls>") return ["http:", "https:", "file:", "ftp:"].includes(page.protocol);
  const parts = /^(\*|https?|file|ftp|wss?):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!parts) return false;
  const [, scheme, host, pathGlob] = parts;
  const pageScheme = page.protocol.slice(0, -1);
  if (scheme === "*" ? !["http", "https"].includes(pageScheme) : scheme !== pageScheme) return false;
  if (host !== "*") {
    const bare = host.startsWith("*.") ? host.slice(2) : host;
    if (page.hostname !== bare && !(host.startsWith("*.") && page.hostname.endsWith("." + bare))) return false;
  }
  return globToRegExp(pathGlob).test(page.pathname + page.search);
}

/**
 * Tells whether a web page may open a file of an extension, from its manifest.
 * @param {chrome.runtime.Manifest | undefined} manifest Extension manifest.
 * @param {string} filePath Path inside the extension ("/options.html").
 * @param {string} pageUrl Address of the page asking.
 * @returns {boolean} True only for a file the manifest lists as web accessible for that page (resources
 *   reachable only through their dynamic address are refused at their fixed one, as in Chrome).
 */
function isWebAccessible(manifest, filePath, pageUrl) {
  const entries = manifest?.web_accessible_resources;
  if (!Array.isArray(entries)) return false;
  const file = filePath.replace(/^\/+/, "");
  const listed = (resources) => Array.isArray(resources) && resources.some((r) => typeof r === "string" && globToRegExp(r.replace(/^\/+/, "")).test(file));
  return entries.some((entry) => {
    // Manifest V2: a plain list of files, open to every site.
    if (typeof entry === "string") return listed([entry]);
    if (!entry || typeof entry !== "object" || entry.use_dynamic_url) return false;
    return listed(entry.resources) && Array.isArray(entry.matches) && entry.matches.some((m) => typeof m === "string" && matchesPattern(m, pageUrl));
  });
}

module.exports = { isWebAccessible, matchesPattern };
