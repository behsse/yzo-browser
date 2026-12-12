// Extension permissions in plain words, like Chrome's install warnings: what a manifest gives access
// to, and what a downloaded package asks beyond what the user agreed to (electron/extensions.cjs).
const { t } = require("./i18n.cjs");

/**
 * Permissions that come with a warning, like Chrome's (install prompt and extension details). The
 * others (storage, alarms, contextMenus…) give no access to the user's data and are not listed.
 */
const LABELLED_PERMISSIONS = new Set([
  "<all_urls>",
  "tabs",
  "history",
  "bookmarks",
  "downloads",
  "clipboardRead",
  "clipboardWrite",
  "notifications",
  "declarativeNetRequest",
  "privacy",
  "geolocation",
  "management",
  "nativeMessaging",
  "topSites",
  "desktopCapture",
  "debugger",
  "contentSettings",
]);

/** Permissions that share another one's warning, as in Chrome. */
const PERMISSION_ALIASES = { proxy: "<all_urls>", webNavigation: "tabs", tabCapture: "desktopCapture", pageCapture: "desktopCapture" };

/** Host patterns that mean every site. */
const ALL_SITES_PATTERN = /^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*)$/;

/**
 * Site a host pattern covers, as shown to the user ("*://*.example.com/*" gives "example.com").
 * @param {string} pattern Match pattern.
 * @returns {string} Host.
 */
function patternHost(pattern) {
  const host = /^[^:]+:\/\/([^/]+)/.exec(pattern)?.[1] ?? pattern;
  return host.replace(/^\*\./, "");
}

/**
 * Sorts out what an extension's manifest gives it access to, like Chrome's install warnings: every
 * site, some sites (permissions, host permissions and content scripts), and the sensitive APIs.
 * @param {chrome.runtime.Manifest} manifest Extension manifest.
 * @returns {{ allSites: boolean, hosts: Set<string>, apis: Set<string> }} Access, apis by warning label.
 */
function permissionScope(manifest) {
  const hosts = [
    ...(manifest.permissions ?? []),
    ...(/** @type {string[]} */ (manifest.host_permissions ?? [])),
    ...(manifest.optional_host_permissions ?? []),
    ...(manifest.content_scripts ?? []).flatMap((script) => script.matches ?? []),
  ].filter((p) => typeof p === "string" && (p.includes("://") || p === "<all_urls>"));
  const declared = (manifest.permissions ?? []).filter((p) => typeof p === "string" && !p.includes("://"));
  const allSites = hosts.some((p) => ALL_SITES_PATTERN.test(p)) || declared.includes("proxy");
  const apis = new Set();
  for (const permission of declared) {
    const label = PERMISSION_ALIASES[permission] ?? permission;
    // Access to every site already covers the browsing history.
    if (label === "<all_urls>" || (allSites && label === "tabs")) continue;
    if (LABELLED_PERMISSIONS.has(label)) apis.add(label);
  }
  return { allSites, hosts: allSites ? new Set() : new Set(hosts.map(patternHost)), apis };
}

/**
 * Lists the warnings of an extension's permissions in plain words, like Chrome: access to sites
 * first, then the sensitive APIs.
 * @param {chrome.runtime.Manifest} manifest Extension manifest.
 * @returns {string[]} One line per warning.
 */
function describePermissions(manifest) {
  const { allSites, hosts, apis } = permissionScope(manifest);
  const lines = allSites ? [t("permission.<all_urls>")] : [...hosts].map((host) => t("permission.host", { host }));
  for (const label of apis) lines.push(t("permission." + label));
  return lines;
}

/**
 * Lists the warnings an extension's real manifest has beyond what the user agreed to.
 * @param {chrome.runtime.Manifest} manifest Manifest of the downloaded package.
 * @param {chrome.runtime.Manifest} granted Manifest the user saw (install prompt, previous version).
 * @returns {string[]} Warning lines the user never saw; empty when nothing more is asked.
 */
function addedPermissions(manifest, granted) {
  const real = permissionScope(manifest);
  const known = permissionScope(granted);
  const lines = [];
  if (real.allSites && !known.allSites) lines.push(t("permission.<all_urls>"));
  if (!known.allSites) for (const host of real.hosts) if (!known.hosts.has(host)) lines.push(t("permission.host", { host }));
  for (const label of real.apis) if (!known.apis.has(label)) lines.push(t("permission." + label));
  return lines;
}

module.exports = { permissionScope, describePermissions, addedPermissions };
