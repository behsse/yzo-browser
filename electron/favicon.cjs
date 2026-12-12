// Finds a site's icon without opening it in a tab: used for tabs that were never loaded (imported
// from Arc, restored, synced), which otherwise only show the host's first letter.
//
// The page is fetched in the tabs' session (same cookies and user agent as a real visit), its
// <link rel="icon"> tags are read, and the best candidate that actually serves an image wins; the
// classic /favicon.ico is the last resort. The image itself is returned as a data URL: icons behind a
// sign-in (Gmail, Calendar…) only load with the tabs' cookies, which the UI does not have.

const PAGE_TIMEOUT_MS = 6000;
const ICON_TIMEOUT_MS = 4000;
const MAX_HTML_CHARS = 512 * 1024;
const MAX_ICON_BYTES = 100 * 1024;
/** Preferred icon size: the sidebar shows 16–20 px icons on 2× screens. */
const TARGET_SIZE = 32;

/**
 * Reads one attribute of an HTML tag.
 * @param {string} tag Tag source, e.g. `<link rel="icon" href="/a.png">`.
 * @param {string} name Attribute name.
 * @returns {string | null} Value, or null when absent.
 */
function attribute(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? (match[1] ?? match[2] ?? match[3] ?? "").trim() : null;
}

/**
 * Lists the icon URLs a page declares, best first: icons sized near 32 px (or SVG), then other
 * icons, then Apple touch icons. Relative URLs are resolved against the page URL.
 * @param {string} html Page source (only the <head> matters).
 * @param {string} pageUrl Final page URL, for relative hrefs.
 * @returns {string[]} Candidate icon URLs.
 */
function iconCandidates(html, pageUrl) {
  const head = html.slice(0, MAX_HTML_CHARS);
  /** @type {{ url: string, score: number }[]} */
  const found = [];
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    const href = attribute(tag, "href");
    if (!href || !(rel.includes("icon") || rel.includes("apple-touch-icon"))) continue;
    let url;
    try {
      url = new URL(href.replace(/&amp;/g, "&"), pageUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:|^data:image\//i.test(url)) continue;
    const sizes = (attribute(tag, "sizes") ?? "").toLowerCase();
    const size = Math.max(0, ...[...sizes.matchAll(/(\d+)x\d+/g)].map((m) => Number(m[1])));
    const type = (attribute(tag, "type") ?? "").toLowerCase();
    let score = rel.includes("icon") ? 100 : 50;
    if (type.includes("svg") || /\.svg(\?|$)/i.test(url) || sizes === "any") score += 40;
    else if (size) score += 40 - Math.min(39, Math.abs(size - TARGET_SIZE) / 4);
    found.push({ url, score });
  }
  return found.sort((a, b) => b.score - a.score).map((entry) => entry.url);
}

/** Most redirects followed for one icon or page. */
const MAX_REDIRECTS = 5;

/**
 * Fetches with a timeout in the given session, following redirects one by one so that each hop can
 * be checked before it is requested.
 * @param {Electron.Session} session Session to fetch in.
 * @param {string} url URL.
 * @param {number} timeoutMs Abort after this delay.
 * @param {(url: string) => boolean} [allowed] Each redirect target must pass it (all pass by default).
 * @returns {Promise<{ response: Response, url: string } | null>} Final response and its URL, or null
 *   on network error, timeout, too many redirects or a refused hop.
 */
async function fetchWithTimeout(session, url, timeoutMs, allowed = () => true) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await session.fetch(current, { signal: controller.signal, redirect: "manual" });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location) return { response, url: current };
      current = new URL(location, current).href;
      if (!/^https?:/i.test(current) || !allowed(current)) return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads an icon as a data URL.
 * @param {Electron.Session} session Session to fetch in.
 * @param {string} url Icon URL.
 * @param {(url: string) => boolean} [allowed] Redirect targets must pass it.
 * @returns {Promise<string | null>} data:image URL, or null when the URL does not serve a small image.
 */
async function fetchImage(session, url, allowed) {
  if (url.startsWith("data:image/")) return url.length <= MAX_ICON_BYTES * 2 ? url : null;
  const result = await fetchWithTimeout(session, url, ICON_TIMEOUT_MS, allowed);
  const response = result?.response;
  if (!response?.ok) return null;
  let type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  // Some servers send icons as octet-stream: trust the extension then, never an HTML or JSON page.
  if (!type.startsWith("image/")) {
    if (type.includes("html") || type.includes("json") || type.startsWith("text/")) return null;
    type = /\.svg(\?|$)/i.test(url) ? "image/svg+xml" : /\.png(\?|$)/i.test(url) ? "image/png" : "image/x-icon";
  }
  const bytes = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (!bytes.length || bytes.length > MAX_ICON_BYTES) return null;
  return `data:${type};base64,${bytes.toString("base64")}`;
}

/**
 * Tells whether a host is on this computer or the local network (localhost, private and link-local
 * addresses, .local and .internal names). Icons of tabs that were never opened are not looked up
 * there: the lookup sends the tabs' cookies, and a synced or imported URL must not make Yzo call a
 * router or another device of the network on its own.
 * @param {string} hostname URL hostname (IPv6 between brackets).
 * @returns {boolean} True for local and private hosts.
 */
function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(":")) return host === "::" || host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("::ffff:");
  // A single label (http://router/) is a local name.
  return !host.includes(".");
}

/**
 * Tells whether a URL is http(s) on a public host.
 * @param {string} url Candidate URL.
 * @returns {boolean} True when it may be fetched for a tab that was never opened.
 */
function isPublicWebUrl(url) {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && !isPrivateHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Icons already fetched for the UI, by URL (oldest first). */
const imageCache = new Map();
const IMAGE_CACHE_SIZE = 500;

/**
 * Downloads the icon a page declared, for the UI: through the tabs' session, so the shield applies and
 * signed-in icons load, and never from the UI itself (its content security policy only allows images
 * it already has). Results are kept in memory.
 * @param {Electron.Session} session Tabs' session.
 * @param {unknown} url Icon URL reported by a page.
 * @returns {Promise<string | null>} data:image URL, or null.
 */
async function faviconImage(session, url) {
  if (typeof url !== "string" || url.length > 4096 || !/^https?:\/\//i.test(url)) return null;
  if (imageCache.has(url)) return imageCache.get(url);
  const image = await fetchImage(session, url);
  imageCache.set(url, image);
  if (imageCache.size > IMAGE_CACHE_SIZE) imageCache.delete(imageCache.keys().next().value);
  return image;
}

/**
 * Finds the icon of a site.
 * @param {Electron.Session} session Tabs' session.
 * @param {unknown} pageUrl Page URL from the UI.
 * @returns {Promise<string | null>} Icon as a data URL, or null when none could be found.
 */
async function resolveFavicon(session, pageUrl) {
  if (typeof pageUrl !== "string" || pageUrl.length > 4096 || !isPublicWebUrl(pageUrl)) return null;
  // Redirects to the local network are not followed.
  const fetched = await fetchWithTimeout(session, pageUrl, PAGE_TIMEOUT_MS, isPublicWebUrl);
  const page = fetched?.response ?? null;
  const finalUrl = fetched?.url ?? pageUrl;
  const html = page?.ok && (page.headers.get("content-type") ?? "").includes("html") ? await page.text().catch(() => "") : "";
  // Signed-out redirects (Google Calendar to a marketing page…) can lose the icon: the original
  // site's /favicon.ico is the last resort.
  // The parent domain's icon (google.com for calendar.google.com) beats a letter when the site itself
  // only answers signed-in users.
  const host = new URL(pageUrl).hostname;
  const parent = host.split(".").length > 2 && !/^\d+(\.\d+){3}$/.test(host) ? "https://" + host.split(".").slice(-2).join(".") + "/favicon.ico" : null;
  const candidates = [...iconCandidates(html, finalUrl), new URL("/favicon.ico", finalUrl).href, new URL("/favicon.ico", pageUrl).href, ...(parent ? [parent] : [])];
  for (const candidate of [...new Set(candidates)].filter((url) => url.startsWith("data:") || isPublicWebUrl(url)).slice(0, 7)) {
    const image = await fetchImage(session, candidate, isPublicWebUrl);
    if (image) return image;
  }
  return null;
}

module.exports = { resolveFavicon, faviconImage, iconCandidates, isPrivateHost };
