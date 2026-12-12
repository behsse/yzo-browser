// Protection against malware and phishing sites, in place of Chrome's Safe Browsing (not part of
// Electron). Two public lists from the malware-filter project are downloaded and checked on the
// computer, so no visited address is sent anywhere:
// - urlhaus-filter (online entries): sites and files that spread malware, from abuse.ch URLhaus (CC0).
// - phishing-filter: phishing pages, from OpenPhish, PhishTank and IPThreat (CC BY-SA 4.0).
// Popular sites are never listed as a whole; their bad pages are listed by address.
// A page in the lists is not loaded: the tab shows Yzo's warning page instead, which lets the user go
// back or, knowingly, continue to the site for the rest of the session.

const fs = require("node:fs/promises");
const path = require("node:path");

const REFRESH_MS = 12 * 60 * 60 * 1000;
const CACHE_FILE = "safe-browsing.json";
const FETCH_TIMEOUT_MS = 60_000;
const MAX_LIST_BYTES = 64 * 1024 * 1024;

/** Lists, each with mirrors tried in order. */
const LISTS = [
  { threat: "malware", file: "urlhaus-filter-online.txt" },
  { threat: "phishing", file: "phishing-filter.txt" },
];
const MIRRORS = ["https://malware-filter.gitlab.io/malware-filter/", "https://curbengh.github.io/malware-filter/", "https://malware-filter.pages.dev/"];

/**
 * @typedef {"malware" | "phishing"} Threat
 * @typedef {{ updatedAt: number, domains: Record<string, Threat>, prefixes: Record<string, [string, Threat][]> }} CompiledLists
 */

/**
 * Turns the text of a list into blocked hosts and blocked address prefixes. A line is either a host
 * (or IP), or an adblock rule `||host/path^$all` that blocks the addresses starting with host/path.
 * @param {string} text List contents.
 * @param {Threat} threat What the list is about.
 * @param {CompiledLists} into Lists being built.
 */
function compileList(text, threat, into) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("!") || line.startsWith("#") || line.startsWith("[")) continue;
    let rule = line.startsWith("||") ? line.slice(2) : line;
    rule = rule.replace(/\$all$/, "").replace(/\^$/, "").replace(/&amp;/g, "&");
    if (rule.includes("$") || rule.includes("*") || rule.includes("#")) continue;
    const slash = rule.indexOf("/");
    const host = (slash === -1 ? rule : rule.slice(0, slash)).toLowerCase().replace(/\.$/, "");
    if (!/^[a-z0-9.:[\]-]+$/.test(host)) continue;
    if (slash === -1) {
      into.domains[host] ??= threat;
    } else {
      (into.prefixes[host] ??= []).push([rule.slice(slash), threat]);
    }
  }
}

/**
 * Hosts an address's host is part of: itself, then each parent domain (a.b.example.com, b.example.com,
 * example.com, com).
 * @param {string} host Hostname.
 * @returns {string[]} Candidates, most specific first.
 */
function hostCandidates(host) {
  if (/^[\d.]+$/.test(host) || host.includes(":")) return [host];
  const labels = host.split(".");
  return labels.map((_, i) => labels.slice(i).join("."));
}

/**
 * Finds whether an address is listed.
 * @param {CompiledLists | null} lists Lists.
 * @param {string} url Address.
 * @returns {Threat | null} The threat, or null when the address is not listed.
 */
function lookUp(lists, url) {
  if (!lists) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  const rest = parsed.pathname + parsed.search;
  for (const candidate of hostCandidates(host)) {
    const threat = lists.domains[candidate];
    if (threat) return threat;
    for (const [prefix, prefixThreat] of lists.prefixes[candidate] ?? []) {
      if (!rest.startsWith(prefix)) continue;
      // `^` in the rules: the prefix ends the address or is followed by a separator.
      const next = rest.charAt(prefix.length);
      if (next === "" || prefix.endsWith("/") || /[/?&=:#]/.test(next)) return prefixThreat;
    }
  }
  return null;
}

/**
 * Downloads one list, trying each mirror.
 * @param {string} file List file name.
 * @returns {Promise<string>} Its text.
 */
async function downloadList(file) {
  let lastError;
  for (const mirror of MIRRORS) {
    try {
      const response = await fetch(mirror + file, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_LIST_BYTES) throw new Error("list too large");
      return text;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("no mirror answered");
}

/**
 * Starts the protection: loads the lists kept on disk, then refreshes them twice a day.
 * @param {{ dataPath: string, readOnly: boolean }} options Profile folder; a private window only reads.
 * @returns {{ check(url: string): Threat | null, allow(url: string): boolean }} check returns the threat
 *   of an address the user did not choose to open anyway; allow lets a site through until Yzo quits.
 */
function setupSafeBrowsing({ dataPath, readOnly }) {
  const cachePath = path.join(dataPath, CACHE_FILE);
  /** @type {CompiledLists | null} */
  let lists = null;
  /** Sites the user chose to open despite the warning, in this session. */
  const allowedHosts = new Set();

  const refresh = async () => {
    /** @type {CompiledLists} */
    const next = { updatedAt: Date.now(), domains: Object.create(null), prefixes: Object.create(null) };
    for (const { threat, file } of LISTS) compileList(await downloadList(file), threat, next);
    lists = next;
    if (!readOnly) await fs.writeFile(cachePath, JSON.stringify(next)).catch((error) => console.error("[safe-browsing] lists not saved:", error));
  };

  const start = async () => {
    try {
      const cached = JSON.parse(await fs.readFile(cachePath, "utf8"));
      if (cached && typeof cached.updatedAt === "number" && cached.domains && cached.prefixes) {
        lists = { updatedAt: cached.updatedAt, domains: Object.assign(Object.create(null), cached.domains), prefixes: Object.assign(Object.create(null), cached.prefixes) };
      }
    } catch {
      // First launch or damaged file: downloaded below.
    }
    if (!lists || Date.now() - lists.updatedAt > REFRESH_MS) await refresh().catch((error) => console.error("[safe-browsing] lists unavailable:", error));
  };
  void start();
  setInterval(() => void refresh().catch((error) => console.error("[safe-browsing] refresh failed:", error)), REFRESH_MS).unref();

  return {
    check(url) {
      const threat = lookUp(lists, url);
      if (!threat) return null;
      try {
        if (allowedHosts.has(new URL(url).hostname.toLowerCase())) return null;
      } catch {
        return null;
      }
      return threat;
    },
    allow(url) {
      try {
        const { protocol, hostname } = new URL(url);
        if (protocol !== "http:" && protocol !== "https:") return false;
        allowedHosts.add(hostname.toLowerCase());
        return true;
      } catch {
        return false;
      }
    },
  };
}

module.exports = { setupSafeBrowsing, compileList, lookUp };
