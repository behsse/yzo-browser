// Electron main process: owns the frameless windows, persistence and every tab page (WebContentsView).
const electron = require("electron");
const { app, BaseWindow, WebContentsView, ipcMain, Menu, clipboard, screen, session } = electron;
const path = require("node:path");
const fs = require("node:fs");
const shortcuts = require("../shared/shortcuts.json");
const { createViewManager, windowOf, windowOfTab, tabIdOf } = require("./views.cjs");
const { createMenuPopup } = require("./menu-popup.cjs");
const { setupExtensions, describePermissions } = require("./extensions.cjs");
const { createAccount, AccountError } = require("./account.cjs");
const { readArc, countTabs, EXTENSION_ID } = require("./arc-import.cjs");
const { resolveFavicon, faviconImage } = require("./favicon.cjs");
const { startNativeWindowDrag } = require("./window-drag.cjs");
const { isPrivateInstance, launchPrivateInstance, claimPrivateProfile, cleanUpPrivateProfiles, mainProfilePath } = require("./private-mode.cjs");
const { setupShield } = require("./shield.cjs");
const { hasPrivateExtensions, localize } = require("./extension-store.cjs");
const { createSiteInfo } = require("./site-info.cjs");
const { setupDownloads } = require("./downloads.cjs");
const { createUpdater } = require("./updater.cjs");
const { setupSafeBrowsing } = require("./safe-browsing.cjs");
const { createNotice } = require("./notice.cjs");
const { isWebAccessible } = require("./web-accessible.cjs");
const { t } = require("./i18n.cjs");

/**
 * Chromium switches that would hand the browser to another program on the computer: the debugging
 * port and pipe read every cookie and page in clear text (the on-disk encryption does not help then),
 * the others turn off the sandbox, site isolation or certificate checks. Chrome refuses remote
 * debugging on its real profile for the same reason. Development runs keep them.
 */
const FORBIDDEN_SWITCHES = [
  "remote-debugging-port",
  "remote-debugging-pipe",
  "remote-debugging-address",
  "remote-allow-origins",
  "no-sandbox",
  "disable-web-security",
  "disable-site-isolation-trials",
  "ignore-certificate-errors",
  "ignore-certificate-errors-spki-list",
  "allow-insecure-localhost",
  "user-data-dir-for-debugging",
];

/**
 * Tells whether the packaged app was started with a switch from FORBIDDEN_SWITCHES.
 * @returns {boolean} True when Yzo must not start.
 */
function hasForbiddenSwitch() {
  return app.isPackaged && FORBIDDEN_SWITCHES.some((name) => app.commandLine.hasSwitch(name));
}

if (hasForbiddenSwitch()) {
  console.error("Yzo refuses to start with debugging or security-disabling switches.");
  app.exit(1);
}

// Development runs keep their own profile (%APPDATA%\Yzo Dev), apart from the installed Yzo's
// (%APPDATA%\Yzo): both would otherwise share tabs, extensions, settings and the account. An explicit
// --user-data-dir (private instances, tests) wins. Must run before anything reads the profile path.
if (!app.isPackaged && !process.argv.some((arg) => arg.startsWith("--user-data-dir"))) {
  app.setPath("userData", path.join(app.getPath("appData"), "Yzo Dev"));
}

/** Private instance (electron/private-mode.cjs): nothing it browses or changes is kept. */
const PRIVATE = isPrivateInstance();
/**
 * Private windows that run extensions (allowed by the user) need an on-disk session: Electron cannot
 * load extensions in an in-memory one. It lives in the throwaway profile and is wiped when the
 * window closes (below); the others stay in memory only (no "persist:" prefix).
 */
const PRIVATE_EXTENSIONS = PRIVATE && hasPrivateExtensions(mainProfilePath());
const PARTITION = PRIVATE ? (PRIVATE_EXTENSIONS ? "persist:yzo-private" : "yzo-private") : "persist:yzo";
const STATE_FILE = () => path.join(app.getPath("userData"), "yzo-state.json");
const MAX_STATE_BYTES = 10 * 1024 * 1024;
// Development only: an installed Yzo never takes its UI from elsewhere (an environment variable set by
// another program would otherwise hand the privileged UI to any web server).
const DEV_URL = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
// "mediaKeySystem" lets sites use the Widevine CDM (Netflix, Spotify, Disney+…).
const ALLOWED_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock", "mediaKeySystem"]);
/** Longest wait for the Widevine CDM at startup, so an offline first launch still opens the window. */
const WIDEVINE_TIMEOUT_MS = 15_000;

/**
 * User agent sent to sites: the default Electron one minus the "yzo/x" and "Electron/x" tokens, with
 * the reduced "Chrome/<major>.0.0.0" form real Chrome uses. Google and other services refuse sign-in
 * from "embedded" browsers and mostly detect them through the Electron token.
 */
const USER_AGENT = app.userAgentFallback
  .replace(/ yzo\/\S+/i, "")
  .replace(/ Electron\/\S+/, "")
  .replace(/Chrome\/[\d.]+/, `Chrome/${process.versions.chrome.split(".")[0]}.0.0.0`);
app.userAgentFallback = USER_AGENT;

// Chromium's overlay scrollbars, like Arc's: drawn over the page (no column, no track), thin and rounded,
// shown while scrolling, dark on light pages and light on dark ones. A site that styles its own
// scrollbars keeps them.
app.commandLine.appendSwitch("enable-features", "OverlayScrollbar");

/**
 * One browser window. The UI is a view of its own (not the window's built-in contents) so it can be
 * stacked above the tab views while an overlay is open, with a transparent background where the pages
 * are. Windows share the sidebar (one state, see state:save) and each shows its own tab.
 * @typedef {{
 *   win: BaseWindow,
 *   ui: WebContentsView,
 *   views: ReturnType<typeof createViewManager>,
 *   menuPopup: ReturnType<typeof createMenuPopup>,
 *   lastStateJson?: string,
 *   closing?: boolean,
 *   closeReady?: boolean,
 *   closeTimer?: NodeJS.Timeout,
 * }} BrowserWindowContext
 */

/** Longest wait for a closing window's UI to archive its tabs before it closes anyway. */
const CLOSE_TIMEOUT_MS = 2000;
/** Set once the app is quitting: windows then close as they are (their tabs come back next time). */
let quitting = false;

/** Open windows, oldest first. The oldest runs the account sync. @type {BrowserWindowContext[]} */
const windows = [];
/** Window the user used last: extensions and outside requests act in it. @type {BrowserWindowContext | null} */
let focusedContext = null;
/** Last state saved by any window, and its part shared by all windows (everything but `window`). */
let lastStateJson = null;
let lastSharedJson = null;
/** @type {Awaited<ReturnType<typeof setupExtensions>> | null} */
let extensionController = null;
/** @type {ReturnType<typeof createAccount> | null} */
let account = null;
/** @type {ReturnType<typeof setupShield> | null} */
let shield = null;
/** @type {ReturnType<typeof createSiteInfo> | null} */
let siteInfo = null;
/** @type {ReturnType<typeof setupDownloads> | null} */
let downloads = null;
/** @type {ReturnType<typeof setupSafeBrowsing> | null} */
let safeBrowsing = null;

/**
 * Threat of an address in the malware and phishing lists (electron/safe-browsing.cjs).
 * @param {string} url Address about to load.
 * @returns {string | null} "malware", "phishing" or null.
 */
function threatOf(url) {
  return safeBrowsing?.check(url) ?? null;
}

/**
 * Stops a page from going to a listed address and has its tab show the warning page instead.
 * @param {Electron.WebContents} contents Page (tab, Peek or popup).
 * @param {string} url Listed address.
 * @param {string} threat Its threat.
 */
function showThreat(contents, url, threat) {
  const tabId = tabIdOf(contents);
  // "Back to safety" must not lead to another listed page.
  const current = contents.getURL();
  const from = threatOf(current) ? "" : current;
  if (tabId) uiFor(contents)?.send("tab:event", { tabId, type: "blocked", url, threat, from });
}

/** Official Yzo sync server (private yzo-cloud deployment). */
const PRODUCTION_SYNC_URL = "https://yzo-browser-backend.vercel.app";

/**
 * Sync server used until the user picks another one in the Account panel: the official server in
 * packaged builds (YZO_SYNC_URL is ignored there), YZO_SYNC_URL or the local yzo-cloud dev server in
 * development.
 */
const DEFAULT_SYNC_URL = app.isPackaged ? PRODUCTION_SYNC_URL : (process.env.YZO_SYNC_URL ?? "http://127.0.0.1:3100");

/**
 * Tells whether a URL may be loaded in a tab.
 * @param {string} url Candidate URL.
 * @returns {boolean} True for http(s), extension pages (options, extension tabs) and about:blank.
 */
function isNavigableUrl(url) {
  if (url === "about:blank") return true;
  try {
    return ["http:", "https:", "chrome-extension:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/**
 * Tells whether a page may open an address in a new tab or window. Yzo loads new tabs itself, where
 * Chromium does not check extension pages: a site may only open those its extension declares web
 * accessible for it (as in Chrome); an extension page may open its own extension's pages.
 * @param {Electron.WebContents} contents Page asking.
 * @param {string} url Address to open.
 * @returns {boolean} False for an extension page the page may not open.
 */
function mayOpenFrom(contents, url) {
  if (!url.startsWith("chrome-extension:")) return true;
  let target;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  const pageUrl = contents.getURL();
  if (pageUrl.startsWith(`chrome-extension://${target.host}/`)) return true;
  const extension = contents.session.extensions.getExtension(target.host);
  return Boolean(extension) && isWebAccessible(extension.manifest, target.pathname, pageUrl);
}

/**
 * Finds the shortcut action bound to a key press (same table and rules as src/lib/shortcuts.ts).
 * @param {Electron.Input} input Keyboard input from before-input-event.
 * @returns {string | null} Action name or null.
 */
function matchShortcut(input) {
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const found = shortcuts.find(
    (b) =>
      b.key === key &&
      Boolean(b.ctrl) === input.control &&
      Boolean(b.shift) === input.shift &&
      Boolean(b.alt) === input.alt,
  );
  return found ? found.action : null;
}

/**
 * Finds the window whose browser UI sent an IPC message.
 * @param {Electron.IpcMainEvent | Electron.IpcMainInvokeEvent} event IPC event.
 * @returns {BrowserWindowContext | null} The window, or null when a web page (or anything else) sent it.
 */
function contextOf(event) {
  return windows.find((ctx) => !ctx.ui.webContents.isDestroyed() && event.sender === ctx.ui.webContents) ?? null;
}

/**
 * Tells whether an IPC message comes from a browser UI itself and not from a web page.
 * @param {Electron.IpcMainEvent | Electron.IpcMainInvokeEvent} event IPC event.
 * @returns {boolean} True when the sender is one of the windows' own renderer.
 */
function isTrustedSender(event) {
  return contextOf(event) !== null;
}

/**
 * Finds the context of a native window.
 * @param {Electron.BaseWindow | null} win Window.
 * @returns {BrowserWindowContext | null} Its context, or null.
 */
function contextOfWindow(win) {
  return (win && windows.find((ctx) => ctx.win === win)) ?? null;
}

/**
 * Window the user used last (falls back to the newest open one).
 * @returns {BrowserWindowContext | null} Context, or null when no window is open.
 */
function currentContext() {
  return focusedContext && windows.includes(focusedContext) ? focusedContext : (windows.at(-1) ?? null);
}

/**
 * UI of the window the user used last.
 * @returns {Electron.WebContents | null} UI contents.
 */
function currentUi() {
  const ctx = currentContext();
  return ctx && !ctx.ui.webContents.isDestroyed() ? ctx.ui.webContents : null;
}

/**
 * UI of the window a page is in (the window used last for pages not in a window yet).
 * @param {Electron.WebContents} contents Tab or Peek page.
 * @returns {Electron.WebContents | null} UI contents.
 */
function uiFor(contents) {
  const ctx = contextOfWindow(windowOf(contents)) ?? currentContext();
  return ctx && !ctx.ui.webContents.isDestroyed() ? ctx.ui.webContents : null;
}

/**
 * Sends a message to every window's UI.
 * @param {string} channel IPC channel.
 * @param {...unknown} args Payload.
 */
function sendToAllUis(channel, ...args) {
  for (const ctx of windows) if (!ctx.ui.webContents.isDestroyed()) ctx.ui.webContents.send(channel, ...args);
}

/**
 * Part of a saved state that all windows share: everything but the window's own layout, selection and
 * today tabs (each window has its own, see withLocalToday in src/state/reducer.ts). Comparing it tells
 * whether the other windows need the state, and keeps them from echoing it back and forth.
 * @param {string} json Serialized state.
 * @returns {string | null} Shared part, or null when the JSON is invalid.
 */
function sharedPartOf(json) {
  try {
    const { window: _window, ...shared } = JSON.parse(json);
    const items = { ...shared.items };
    const spaces = {};
    for (const [id, space] of Object.entries(shared.spaces ?? {})) {
      const stack = [space.todayId];
      while (stack.length) {
        const item = items[stack.pop()];
        if (!item) continue;
        stack.push(...item.childrenIds);
        delete items[item.id];
      }
      const { todayId: _today, ...rest } = space;
      spaces[id] = rest;
    }
    return JSON.stringify({ ...shared, items, spaces });
  } catch {
    return null;
  }
}

/**
 * Reads the persisted UI state.
 * @returns {string | null} Raw JSON, or null on first launch or unreadable file.
 */
function readState() {
  try {
    return fs.readFileSync(STATE_FILE(), "utf8");
  } catch {
    return null;
  }
}

/**
 * Writes the UI state atomically (temp file + rename) so a crash never leaves a truncated file.
 * The previous version is kept as a .bak copy, like Arc's timestamped Storable*.json backups.
 * @param {string} json Serialized state, already validated.
 */
function writeState(json) {
  const file = STATE_FILE();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, json, "utf8");
  if (fs.existsSync(file)) fs.copyFileSync(file, file + ".bak");
  fs.renameSync(tmp, file);
}

/**
 * Builds the right-click menu shown inside web pages.
 * @param {Electron.WebContents} guest Tab page.
 * @param {Electron.ContextMenuParams} params Click context.
 * @returns {Electron.Menu} Menu to pop up.
 */
function buildPageMenu(guest, params) {
  const host = uiFor(guest);
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [];
  if (params.linkURL && isNavigableUrl(params.linkURL) && mayOpenFrom(guest, params.linkURL)) {
    template.push(
      { label: t("page.openInNewTab"), click: () => host?.send("tab:open", { url: params.linkURL, background: true }) },
      { label: t("common.peek"), click: () => host?.send("peek:open", { url: params.linkURL }) },
      { label: t("common.copyLink"), click: () => void Promise.resolve(clipboard.writeText(params.linkURL)).catch(() => {}) },
      { type: "separator" },
    );
  }
  if (params.selectionText) template.push({ role: "copy", label: t("common.copy") });
  if (params.isEditable) template.push({ role: "cut", label: t("page.cut") }, { role: "paste", label: t("page.paste") });
  if (params.selectionText || params.isEditable) template.push({ type: "separator" });
  const extensionItems = extensionController?.contextMenuItems(guest, params) ?? [];
  if (extensionItems.length) template.push(...extensionItems, { type: "separator" });
  template.push(
    { label: t("page.back"), enabled: guest.navigationHistory.canGoBack(), click: () => guest.navigationHistory.goBack() },
    { label: t("page.forward"), enabled: guest.navigationHistory.canGoForward(), click: () => guest.navigationHistory.goForward() },
    { label: t("page.reload"), click: () => guest.reload() },
    { type: "separator" },
    { label: t("page.inspect"), click: () => guest.inspectElement(params.x, params.y) },
  );
  return Menu.buildFromTemplate(template);
}

/**
 * Browser-window options for real popups opened by pages (window.open with features, used by "Sign
 * in with Google" and other OAuth flows). They share the tabs' session so the login lands in the
 * same cookies, and stay above the window of the page that opened them. Size and position come from
 * the page's features.
 * @param {Electron.BaseWindow | null} parent Window of the opening page.
 * @returns {Electron.BrowserWindowConstructorOptions} Popup options.
 */
function popupWindowOptions(parent) {
  return {
    parent: parent ?? currentContext()?.win ?? undefined,
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // As in tabs (electron/views.cjs): session preloads run in iframes, still without Node.js.
      nodeIntegrationInSubFrames: true,
      // Pages' alert() and confirm() are Yzo's own dialogs (electron/dialogs.preload.cjs).
      disableDialogs: true,
    },
  };
}

/** How long a click or key press lets a page open one window or tab, like Chrome's user activation. */
const ACTIVATION_MS = 5000;
/**
 * Last click, tap or key press per page (webContents id), and the frame that got it (reported by
 * electron/activation.preload.cjs); removed once used to open a window.
 * @type {Map<number, { at: number, frame: Electron.WebFrameMain }>}
 */
const lastActivation = new Map();

// A frame of a tab, popup or extension popup: the user acted in it.
ipcMain.on("page:activation", (event) => {
  if (event.senderFrame) lastActivation.set(event.sender.id, { at: Date.now(), frame: event.senderFrame });
  event.returnValue = null;
});
/** Longest page text shown in a dialog, like Chrome's limit. */
const DIALOG_TEXT_MAX = 2000;
/**
 * Dialogs per page (webContents id): how many each site showed, and the sites the user stopped.
 * @type {Map<number, { shown: Map<string, number>, stopped: Set<string> }>}
 */
const pageDialogs = new Map();

/**
 * Window to attach a page's dialog to: the tab's window, or the popup itself.
 * @param {Electron.WebContents} contents Page.
 * @returns {Electron.BaseWindow | null} Window, or null when none is known.
 */
function dialogWindowOf(contents) {
  return windowOf(contents) ?? electron.BrowserWindow.fromWebContents(contents) ?? currentContext()?.win ?? null;
}

// alert() and confirm() of a page (electron/dialogs.preload.cjs): the dialog names the site that shows
// it, and from its second dialog offers to stop that site's dialogs on this page, so a page cannot
// lock the window with one dialog after another.
ipcMain.on("page:dialog", (event, kind, message) => {
  const silent = kind === "confirm" ? false : null;
  const contents = event.sender;
  const frame = event.senderFrame;
  if ((kind !== "alert" && kind !== "confirm") || typeof message !== "string" || !frame) {
    event.returnValue = silent;
    return;
  }
  const site = frame.origin;
  if (!pageDialogs.has(contents.id)) {
    pageDialogs.set(contents.id, { shown: new Map(), stopped: new Set() });
    contents.once("destroyed", () => pageDialogs.delete(contents.id));
  }
  const dialogs = /** @type {{ shown: Map<string, number>, stopped: Set<string> }} */ (pageDialogs.get(contents.id));
  if (dialogs.stopped.has(site)) {
    event.returnValue = silent;
    return;
  }
  const count = (dialogs.shown.get(site) ?? 0) + 1;
  dialogs.shown.set(site, count);
  const host = hostOf(frame.url) || site;
  /** @type {Electron.MessageBoxOptions} */
  const options = {
    type: "none",
    title: host,
    message: t("page.dialogFrom", { host }),
    detail: message.length > DIALOG_TEXT_MAX ? `${message.slice(0, DIALOG_TEXT_MAX)}…` : message,
    buttons: kind === "confirm" ? [t("common.ok"), t("common.cancel")] : [t("common.ok")],
    defaultId: 0,
    cancelId: kind === "confirm" ? 1 : 0,
    noLink: true,
    ...(count > 1 && { checkboxLabel: t("page.stopDialogs") }),
  };
  const win = dialogWindowOf(contents);
  (win && !win.isDestroyed() ? electron.dialog.showMessageBox(win, options) : electron.dialog.showMessageBox(options))
    .then(({ response, checkboxChecked }) => {
      if (checkboxChecked) dialogs.stopped.add(site);
      event.returnValue = kind === "confirm" ? response === 0 : null;
    })
    .catch(() => {
      event.returnValue = silent;
    });
});

/**
 * Asks before a page that wants to keep the user (beforeunload) is left, reloaded or closed by its own
 * navigation: without an answer Electron silently cancels, and the address bar and reload do nothing.
 * @param {Electron.WebContents} contents Tab, Peek or popup contents.
 */
function askBeforeLeaving(contents) {
  contents.on("will-prevent-unload", (event) => {
    const host = hostOf(contents.getURL());
    const win = dialogWindowOf(contents);
    /** @type {Electron.MessageBoxSyncOptions} */
    const options = {
      type: "question",
      title: host,
      message: t("page.leaveTitle"),
      detail: t("page.leaveDetail", { host }),
      buttons: [t("page.leave"), t("page.stay")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    const answer = win && !win.isDestroyed() ? electron.dialog.showMessageBoxSync(win, options) : electron.dialog.showMessageBoxSync(options);
    if (answer === 0) event.preventDefault();
  });
}

/** Sites the user let open popups without a click, until Yzo quits. */
const popupSites = new Set();

/**
 * Site of a page, as shown to the user.
 * @param {string} url Page address.
 * @returns {string} Host, or "".
 */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Longest host shown whole in a popup's title bar. */
const TITLE_HOST_MAX = 60;

/**
 * Shortens a long host from its start, so a title bar that cuts its end still shows the site's own
 * domain ("…verify-account.example.com", not "accounts.google.com.verify-…").
 * @param {string} host Host name.
 * @returns {string} The host, or its end after "…".
 */
function elideHostStart(host) {
  return host.length > TITLE_HOST_MAX ? `…${host.slice(host.length - TITLE_HOST_MAX + 1)}` : host;
}

/**
 * Tells whether two addresses have the same origin.
 * @param {string} a Address.
 * @param {string} b Address.
 * @returns {boolean} False when either is empty or invalid, or for opaque origins.
 */
function sameOrigin(a, b) {
  try {
    const origin = new URL(a).origin;
    return origin !== "null" && origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Tells whether the frame opening a window is the one the user acted in, or one of its parents, as in
 * Chrome: a click on the page does not let a frame of another site in it (an ad) open windows, and a
 * click on a sign-in button in another site's frame lets that frame open its window. The opener is
 * known by its referrer. A link or window opened with "noreferrer" (or from a page whose policy sends
 * none) gives no referrer: the click alone counts then, or such links would never open.
 * @param {Electron.WebFrameMain} clicked Frame the user acted in.
 * @param {string} openerUrl Referrer of the request, "" when none was sent.
 * @returns {boolean} True when the opener's origin is the clicked frame's or an ancestor's, or unknown.
 */
function openerWasClicked(clicked, openerUrl) {
  if (!openerUrl) return true;
  try {
    for (let frame = clicked; frame; frame = frame.parent) {
      if (sameOrigin(openerUrl, frame.url)) return true;
    }
  } catch {
    // The frame is gone.
  }
  return false;
}

/**
 * Forgets a page's last click when it closes (pop-up blocker).
 * @param {Electron.WebContents} contents Tab, Peek or popup contents.
 */
function trackActivation(contents) {
  contents.once("destroyed", () => lastActivation.delete(contents.id));
}

/**
 * Pop-up blocker: a page opens a window or tab only right after a click or key press of the user,
 * once per input (a click cannot open a burst of windows), unless the user allowed its site.
 * @param {Electron.WebContents} contents Page asking to open a window.
 * @param {string} openerUrl Address of the frame that asks (the request's referrer).
 * @returns {boolean} Whether it may.
 */
function mayOpenWindow(contents, openerUrl) {
  if (popupSites.has(hostOf(contents.getURL()))) return true;
  const activation = lastActivation.get(contents.id);
  if (!activation || Date.now() - activation.at > ACTIVATION_MS || !openerWasClicked(activation.frame, openerUrl)) return false;
  lastActivation.delete(contents.id);
  return true;
}

/**
 * Tells the user a popup was blocked, with a way to allow the site (the blocked address then opens in
 * a new tab).
 * @param {Electron.WebContents} contents Page whose popup was blocked.
 * @param {string} url Address it wanted to open.
 */
function reportBlockedPopup(contents, url) {
  const host = hostOf(contents.getURL());
  const views = contextOfWindow(windowOf(contents))?.views;
  if (!host || !views) return;
  views.notify(t("popup.blocked", { host }), {
    actionLabel: t("popup.allow"),
    ms: 6000,
    onAction: () => {
      popupSites.add(host);
      if (threatOf(url)) return;
      uiFor(contents)?.send("tab:open", { url, background: false });
    },
  });
}

/**
 * Decides what happens when a page opens a new window. Real popups are kept as windows because
 * OAuth flows need `window.opener` to send the result back to the page; destroying that link (by
 * opening the URL elsewhere) leaves the site waiting forever. Links meant for a new tab
 * (target=_blank, middle click) open as Yzo tabs instead.
 * @param {Electron.WebContents} contents Page that may open windows (tab or popup).
 */
function routeWindowOpen(contents) {
  trackActivation(contents);
  contents.setWindowOpenHandler(({ url, disposition, referrer }) => {
    if (!isNavigableUrl(url) || !mayOpenFrom(contents, url)) return { action: "deny" };
    if (!mayOpenWindow(contents, referrer.url)) {
      reportBlockedPopup(contents, url);
      return { action: "deny" };
    }
    // A listed popup is not opened; a new tab opens and shows the warning page.
    if (disposition === "new-window" && threatOf(url)) return { action: "deny" };
    if (disposition === "new-window") return { action: "allow", overrideBrowserWindowOptions: popupWindowOptions(windowOf(contents)) };
    uiFor(contents)?.send("tab:open", { url, background: disposition === "background-tab" });
    return { action: "deny" };
  });
  contents.on("did-create-window", (popup) => setupPopup(popup));
}

/**
 * Refuses Web Bluetooth: Yzo has no device picker, and Electron picks the first device found when the request
 * is not handled. No page gets a device (see lockDownDevices for the other device APIs).
 * @param {Electron.WebContents} contents Page or popup contents.
 */
function refuseBluetooth(contents) {
  contents.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
}

/** Answers given for client certificates, per site, until Yzo quits (fingerprint, or "" for none). */
const certificateChoices = new Map();

// A site asking for a client certificate (TLS client authentication): Electron would send the first
// certificate of the system store without asking, which tells the site who the user is. Yzo asks, with
// "Don't send" as the default, and remembers the answer for the site until it quits.
app.on("select-client-certificate", (event, contents, url, certificates, callback) => {
  event.preventDefault();
  // Since Electron 45 the event also comes for Yzo's own requests (updates, lists, favicons), with no
  // page: those never send a certificate.
  if (!contents) {
    callback();
    return;
  }
  const host = hostOf(url);
  const remembered = certificateChoices.get(host);
  if (remembered !== undefined) {
    callback(certificates.find((c) => c.fingerprint === remembered));
    return;
  }
  const shown = certificates.slice(0, 5);
  const win = windowOf(contents) ?? currentContext()?.win ?? null;
  const options = {
    type: /** @type {const} */ ("question"),
    buttons: [...shown.map((c) => `${c.subjectName} (${c.issuerName})`), t("clientCert.none")],
    defaultId: shown.length,
    cancelId: shown.length,
    noLink: true,
    title: t("clientCert.title"),
    message: t("clientCert.message", { host }),
    detail: t("clientCert.detail"),
  };
  (win ? electron.dialog.showMessageBox(win, options) : electron.dialog.showMessageBox(options))
    .then(({ response }) => {
      const chosen = shown[response];
      certificateChoices.set(host, chosen?.fingerprint ?? "");
      callback(chosen);
    })
    .catch(() => callback());
});

// Every web contents (tabs, popups, extension pages and popups, the UI): no Bluetooth device and no
// <webview> guest, whoever asks.
app.on("web-contents-created", (_event, contents) => {
  refuseBluetooth(contents);
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

/**
 * Keeps a page away from listed malware and phishing addresses: links, redirects and frames to them
 * do not load, and a tab shows the warning page in their place.
 * @param {Electron.WebContents} contents Tab, Peek or popup contents.
 */
function guardThreats(contents) {
  const guard = (event, url, isMainFrame) => {
    const threat = threatOf(url);
    if (!threat) return;
    event.preventDefault();
    if (isMainFrame) showThreat(contents, url, threat);
  };
  contents.on("will-frame-navigate", (event) => guard(event, event.url, event.isMainFrame));
  contents.on("will-redirect", (event) => guard(event, event.url, event.isMainFrame));
  // Navigations the events above do not see (back and forward through history, reloads): stopped as
  // soon as they start.
  // Stopping inside the event crashes Electron: done right after it.
  contents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    const threat = threatOf(event.url);
    if (!threat) return;
    setImmediate(() => {
      if (contents.isDestroyed()) return;
      contents.stop();
      showThreat(contents, event.url, threat);
    });
  });
}

/**
 * Shows a popup's site in its title bar instead of the page's title, which the page chooses: popups
 * have no address bar, and a fake "Sign in with Google" window would otherwise look genuine.
 * @param {BrowserWindow} popup Popup window.
 */
function showPopupAddress(popup) {
  const update = () => {
    if (popup.isDestroyed()) return;
    const url = popup.webContents.getURL();
    const host = elideHostStart(hostOf(url)) || url || "about:blank";
    popup.setTitle(url.startsWith("http:") ? `${t("site.notSecure")} — ${host}` : host);
  };
  popup.on("page-title-updated", (event) => event.preventDefault());
  popup.webContents.on("did-navigate", update);
  popup.webContents.on("did-navigate-in-page", update);
  popup.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) update();
  });
  update();
}

/**
 * Locks down a popup window: same scheme filter as tabs, nested popups follow the same rules.
 * @param {BrowserWindow} popup Popup window created for a page.
 */
function setupPopup(popup) {
  protectWindowContents(popup.webContents);
  popup.setMenu(null);
  showPopupAddress(popup);
  // Full screen in a popup gets the same notice as in a tab.
  const notice = createNotice(() => (popup.isDestroyed() ? null : popup));
  popup.webContents.on("enter-html-full-screen", () => notice.show(t("fullscreen.notice", { host: hostOf(popup.webContents.getURL()) || "?" })));
  popup.webContents.on("leave-html-full-screen", () => notice.hide());
  popup.on("resize", () => notice.place());
}

/**
 * Rules of every page outside the tabs (popups, extension popups): malware lists, scheme filter, and
 * the same window and tab opening as tabs (pop-up blocker included).
 * @param {Electron.WebContents} contents Window contents.
 */
function protectWindowContents(contents) {
  guardThreats(contents);
  askBeforeLeaving(contents);
  contents.on("will-navigate", (event, url) => {
    if (!isNavigableUrl(url)) event.preventDefault();
  });
  routeWindowOpen(contents);
}

/**
 * Applies page-level policy to a tab's contents: shortcut forwarding (so browser shortcuts work while
 * the page has focus), popup and new-tab routing, scheme filtering and the page context menu.
 * @param {Electron.WebContents} guest Tab page contents.
 */
function setupPageContents(guest) {
  guest.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const action = matchShortcut(input);
    if (!action) return;
    event.preventDefault();
    uiFor(guest)?.send("shortcut", action);
  });

  routeWindowOpen(guest);
  askBeforeLeaving(guest);

  guest.on("will-navigate", (event, url) => {
    if (!isNavigableUrl(url)) event.preventDefault();
  });

  guardThreats(guest);

  guest.on("context-menu", (_event, params) => {
    const win = windowOf(guest) ?? currentContext()?.win;
    buildPageMenu(guest, params).popup({ window: /** @type {Electron.BaseWindow} */ (win) ?? undefined });
  });
}

/**
 * Stacks a window's UI above or below its tab views. Below, the pages cover their slots as usual;
 * above (overlay open, floating sidebar, divider drag), the UI draws over live pages through its
 * transparent slots, so videos keep playing behind command bars, panels and the floating sidebar.
 * Peek and the popup menu stay on top in both cases.
 * @param {BrowserWindowContext} ctx Window.
 * @param {boolean} raised Whether the UI goes above the pages.
 */
function stackUi(ctx, raised) {
  const { win, ui } = ctx;
  if (win.isDestroyed()) return;
  if (raised) {
    win.contentView.addChildView(ui);
    ctx.views.bringPeekToFront();
    ctx.menuPopup.bringToFront();
    // Overlays (command bar, panels) need the keyboard.
    ui.webContents.focus();
  } else {
    win.contentView.addChildView(ui, 0);
  }
}

/**
 * Lets a closing window go, once its UI has archived its tabs (or did not answer in time).
 * @param {BrowserWindowContext} ctx Closing window.
 */
function finishClose(ctx) {
  clearTimeout(ctx.closeTimer);
  ctx.closeReady = true;
  if (!ctx.win.isDestroyed()) ctx.win.close();
}

/**
 * Creates a frameless browser window: the UI view at the bottom, tab views above it. The first one
 * opens the saved state; the next ones ("New window") share its sidebar and start without a tab.
 * @returns {BrowserWindowContext} The new window.
 */
function createWindow() {
  const additional = windows.length > 0;
  const previous = currentContext()?.win;
  const win = new BaseWindow({
    width: 1400,
    height: 900,
    minWidth: 760,
    minHeight: 480,
    frame: false,
    backgroundColor: "#1d1d22",
    show: false,
    ...(PRIVATE && { title: `Yzo (${t("topbar.private")})` }),
  });
  // A new window opens a little below and right of the one it was opened from, like other browsers.
  if (additional && previous && !previous.isDestroyed() && !previous.isMaximized() && !previous.isFullScreen()) {
    const { x, y } = previous.getBounds();
    win.setPosition(x + 28, y + 28);
  }
  const ui = new WebContentsView({
    webPreferences: {
      // Generated from preload.cjs by scripts/build-preload.mjs (adds extension icon support).
      preload: path.join(__dirname, "preload.generated.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The UI drives the native tab views (layout sync) from animation frames and timers; they must
      // keep running when the window is occluded or in the background.
      backgroundThrottling: false,
    },
  });
  // Transparent so that, once stacked above the tabs, the pages show through the UI's empty slots.
  ui.setBackgroundColor("#00000000");

  /** @type {BrowserWindowContext} */
  const ctx = /** @type {BrowserWindowContext} */ ({ win, ui });
  ctx.menuPopup = createMenuPopup({ getWindow: () => (win.isDestroyed() ? null : win), getUi: () => (ui.webContents.isDestroyed() ? null : ui.webContents) });
  ctx.views = createViewManager({
    getWindow: () => (win.isDestroyed() ? null : win),
    getUi: () => (ui.webContents.isDestroyed() ? null : ui.webContents),
    partition: PARTITION,
    isNavigableUrl,
    checkUrl: threatOf,
    setupContents: setupPageContents,
    // Every tab page is exposed to extensions as a Chrome tab of the window it is in.
    hooks: {
      onCreated: (_id, contents) => extensionController?.addTab(contents, win),
      onDestroyed: (_id, contents) => extensionController?.removeTab(contents),
      onMoved: (_id, contents) => extensionController?.moveTab(contents, win),
      onActivated: (_id, contents) => extensionController?.selectTab(contents),
      onRaise: (raised) => stackUi(ctx, raised),
    },
  });
  windows.push(ctx);
  focusedContext = ctx;

  const fitUi = () => {
    const { width, height } = win.getContentBounds();
    ui.setBounds({ x: 0, y: 0, width, height });
  };
  win.contentView.addChildView(ui);
  fitUi();
  win.on("resize", () => {
    fitUi();
    ctx.views.relayout();
  });
  win.on("focus", () => {
    focusedContext = ctx;
  });
  ui.webContents.once("did-finish-load", () => win.show());
  // A reloaded UI lost the pages' colors; the views keep them.
  ui.webContents.on("did-finish-load", () => ctx.views.resendColors());
  win.on("maximize", () => ui.webContents.send("window:maximized", true));
  win.on("unmaximize", () => ui.webContents.send("window:maximized", false));
  win.on("enter-full-screen", () => ui.webContents.send("window:fullscreen", true));
  win.on("leave-full-screen", () => {
    ui.webContents.send("window:fullscreen", false);
    ctx.views.exitFullScreen();
  });
  // Lets the UI keep a revealed top bar open while the user drags the window by it.
  win.on("move", () => ui.webContents.send("window:moved"));
  // A window closed while others stay open archives its today tabs first (its UI does, then answers
  // window:closeReady). The last window, or quitting, keeps them for the next launch.
  win.on("close", (event) => {
    if (ctx.closeReady || quitting || windows.length <= 1 || ui.webContents.isDestroyed()) return;
    event.preventDefault();
    if (ctx.closing) return;
    ctx.closing = true;
    ui.webContents.send("window:closing");
    ctx.closeTimer = setTimeout(() => finishClose(ctx), CLOSE_TIMEOUT_MS);
  });
  win.on("closed", () => {
    clearTimeout(ctx.closeTimer);
    const wasLeader = windows[0] === ctx;
    windows.splice(windows.indexOf(ctx), 1);
    if (focusedContext === ctx) focusedContext = windows.at(-1) ?? null;
    ctx.menuPopup.dispose();
    ctx.views.destroyAll();
    if (!ui.webContents.isDestroyed()) ui.webContents.close();
    // The oldest window runs the account sync and writes the state file: the next one takes over.
    const leader = windows[0];
    if (wasLeader && leader && !leader.ui.webContents.isDestroyed()) {
      leader.ui.webContents.send("sync:leader", true);
      if (leader.lastStateJson && !PRIVATE) writeState(leader.lastStateJson);
    }
  });

  // The UI never navigates or opens windows itself; only guests do.
  ui.webContents.on("will-navigate", (event) => event.preventDefault());
  ui.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  ui.webContents.on("before-input-event", (event, input) => {
    // Ctrl+R / F5 would reload the whole UI instead of the page: route them to the renderer.
    if (input.type === "keyDown" && matchShortcut(input) === "reload") {
      event.preventDefault();
      ui.webContents.send("shortcut", "reload");
    }
  });

  // Tabs are native views managed here; the UI is not allowed to embed <webview> guests.
  ui.webContents.on("will-attach-webview", (event) => event.preventDefault());

  // The UI reads "?private" to show the private look and leave out account and import, "partition"
  // to reach the extensions of the tabs' session, and "window=new" to start without a tab.
  const query = {
    ...(PRIVATE && { private: "1", partition: PARTITION }),
    ...(additional && { window: "new" }),
  };
  const search = new URLSearchParams(query).toString();
  if (DEV_URL) ui.webContents.loadURL(`${DEV_URL}${search ? `?${search}` : ""}`);
  else ui.webContents.loadFile(path.join(__dirname, "..", "dist", "index.html"), { query });
  return ctx;
}

// The first window reads the saved state; the next ones get the latest state of the open windows. A
// private instance starts from a fresh state and keeps it in memory only.
ipcMain.handle("state:load", (event) => {
  if (!isTrustedSender(event)) return null;
  if (lastStateJson !== null) return lastStateJson;
  return PRIVATE ? null : readState();
});

// Every window saves its whole state. When the shared part changed, the other windows take it, so they
// all show the same spaces, pinned tabs and favorites. Only the oldest window writes the file: its today
// tabs are the ones a relaunch brings back (the others' are archived when they close).
ipcMain.handle("state:save", (event, json) => {
  const ctx = contextOf(event);
  // A window that has archived its tabs and is closing: a late save (page unload) must not undo that.
  if (!ctx || ctx.closeReady || typeof json !== "string" || json.length > MAX_STATE_BYTES) return false;
  const shared = sharedPartOf(json);
  if (shared === null) return false;
  lastStateJson = json;
  ctx.lastStateJson = json;
  if (shared !== lastSharedJson) {
    lastSharedJson = shared;
    for (const other of windows) if (other !== ctx && !other.ui.webContents.isDestroyed()) other.ui.webContents.send("state:shared", json);
  }
  if (PRIVATE || windows[0] !== ctx) return true;
  try {
    writeState(json);
    return true;
  } catch {
    return false;
  }
});

// The account sync runs in one window only (the oldest), or two windows would push the same changes.
ipcMain.handle("sync:isLeader", (event) => {
  const ctx = contextOf(event);
  return ctx !== null && windows[0] === ctx;
});

ipcMain.on("app:newWindow", (event) => {
  if (isTrustedSender(event)) createWindow();
});

// The closing window's UI archived its today tabs and saved.
ipcMain.on("window:closeReady", (event) => {
  const ctx = contextOf(event);
  if (ctx?.closing) finishClose(ctx);
});

ipcMain.on("window:control", (event, action) => {
  const win = contextOf(event)?.win;
  if (!win || win.isDestroyed()) return;
  if (action === "minimize") win.minimize();
  else if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === "fullscreen") win.setFullScreen(!win.isFullScreen());
  else if (action === "close") win.close();
  else if (action === "quit") app.quit();
});

// Floating top bar pressed: Windows moves the window like from its title bar (electron/window-drag.cjs).
ipcMain.on("window:drag", (event) => {
  const win = contextOf(event)?.win;
  if (!win || win.isDestroyed()) return;
  const cursor = screen.dipToScreenPoint(screen.getCursorScreenPoint());
  startNativeWindowDrag(win, cursor);
});

// Menus are drawn above the live pages (electron/menu-popup.cjs); resolves to the picked index or null.
ipcMain.handle("menu:popup", (event, entries, x, y) => contextOf(event)?.menuPopup.show(entries, x, y) ?? null);
ipcMain.on("menu:updateZoom", (event, index, value) => {
  contextOf(event)?.menuPopup.updateZoom(index, value);
});

/**
 * "Import from Arc": reads Arc's spaces, tabs, favorites and extensions, asks for confirmation, then
 * installs the extensions Yzo does not have yet (in the background) and returns the sidebar data for
 * the UI to add.
 * @returns {Promise<{ status: "notFound" | "cancelled" | "imported", data?: object, extensions?: number }>} Outcome.
 */
async function importFromArc() {
  const arc = readArc();
  const win = currentContext()?.win;
  if (!arc || !win) return { status: "notFound" };
  const installed = new Set((await extensionController?.list())?.map((ext) => ext.id) ?? []);
  const extensions = arc.extensions.filter((ext) => EXTENSION_ID.test(ext.id) && !installed.has(ext.id));
  const tabs = arc.spaces.reduce((sum, space) => sum + countTabs(space.pinned) + countTabs(space.today), 0) + arc.favorites.length;
  // Each extension is listed with its permissions, like the Web Store prompt the import skips.
  const lines = [];
  for (const ext of extensions) {
    const name = (await localize(ext.dir, ext.manifest, ext.manifest.name)) || ext.id;
    const permissions = describePermissions(ext.manifest);
    lines.push(`• ${name}: ${permissions.length ? permissions.join(", ") : t("arcImport.noPermissions")}`);
  }
  const detail = t("arcImport.detail", { spaces: arc.spaces.length, tabs, extensions: extensions.length }) + (lines.length ? `\n\n${t("arcImport.extensionsList")}\n${lines.join("\n")}` : "");
  const buttons = extensions.length
    ? [t("arcImport.import"), t("arcImport.importWithoutExtensions"), t("common.cancel")]
    : [t("arcImport.import"), t("common.cancel")];
  const { response } = await electron.dialog.showMessageBox(win, {
    type: "question",
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    title: t("arcImport.title"),
    message: t("arcImport.title"),
    detail,
  });
  if (response === buttons.length - 1) return { status: "cancelled" };
  const chosen = response === 0 ? extensions : [];
  // Web Store installs, one at a time; failures (removed from the store, more permissions than
  // listed) are skipped.
  void (async () => {
    for (const ext of chosen) await extensionController?.install(ext.id, ext.manifest).catch(() => undefined);
  })();
  return { status: "imported", data: { spaces: arc.spaces, favorites: arc.favorites }, extensions: chosen.length };
}

// Icon of a tab that was never opened (imported, restored, synced), found without loading it.
ipcMain.handle("favicon:resolve", (event, url) => (isTrustedSender(event) ? resolveFavicon(session.fromPartition(PARTITION), url) : null));
// Icon a page declared, as a data URL: the UI shows no image from the web itself (strict CSP), so
// icons load in the tabs' session, behind the shield.
ipcMain.handle("favicon:image", (event, url) => (isTrustedSender(event) ? faviconImage(session.fromPartition(PARTITION), url) : null));

ipcMain.handle("arc:import", (event) => (isTrustedSender(event) && !PRIVATE ? importFromArc() : null));

ipcMain.handle("window:isMaximized", (event) => Boolean(contextOf(event)?.win.isMaximized()));
ipcMain.handle("window:isFullScreen", (event) => Boolean(contextOf(event)?.win.isFullScreen()));

// Cursor position relative to the window content, in DIPs. Used by the floating sidebar because
// pointer events over a webview are delivered to the guest process, not to the UI.
ipcMain.handle("window:cursor", (event) => {
  const win = contextOf(event)?.win;
  if (!win || win.isDestroyed()) return null;
  const point = screen.getCursorScreenPoint();
  const bounds = win.getContentBounds();
  return { x: point.x - bounds.x, y: point.y - bounds.y, width: bounds.width, height: bounds.height };
});

ipcMain.on("views:sync", (event, payload) => {
  contextOf(event)?.views.sync(payload);
});

// Placeholder of a tab whose page another window shows: bring the page here, or go to that window.
ipcMain.on("views:claim", (event, tabId) => {
  contextOf(event)?.views.claim(tabId);
});
ipcMain.on("views:showOwner", (event, tabId) => {
  if (!isTrustedSender(event) || typeof tabId !== "string") return;
  const win = windowOfTab(tabId);
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});


ipcMain.handle("extensions:list", (event) => (isTrustedSender(event) ? (extensionController?.list() ?? []) : []));

ipcMain.handle("extensions:setEnabled", (event, id, enabled) => {
  if (!isTrustedSender(event) || typeof id !== "string" || !/^[a-p]{32}$/.test(id) || typeof enabled !== "boolean") return false;
  return extensionController?.setEnabled(id, enabled) ?? false;
});

ipcMain.handle("extensions:setPrivateAllowed", (event, id, allowed) => {
  if (!isTrustedSender(event) || typeof id !== "string" || !/^[a-p]{32}$/.test(id) || typeof allowed !== "boolean") return false;
  return extensionController?.setPrivateAllowed(id, allowed) ?? false;
});

ipcMain.handle("extensions:uninstall", (event, id) => {
  if (!isTrustedSender(event) || typeof id !== "string" || !/^[a-p]{32}$/.test(id)) return false;
  return extensionController?.uninstall(id) ?? false;
});

/**
 * Registers an account IPC handler that only answers the UI and turns failures into stable codes.
 * @param {string} channel IPC channel.
 * @param {(...args: unknown[]) => Promise<unknown> | unknown} handler Account operation.
 */
function handleAccount(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event) || !account) return { ok: false, code: "unavailable" };
    try {
      return { ok: true, value: await handler(...args) };
    } catch (error) {
      if (error instanceof AccountError) return { ok: false, code: error.code };
      console.error(channel, error);
      return { ok: false, code: "internal" };
    }
  });
}

/**
 * Runs an account change, then tells every window (the one that syncs may not be the one used).
 * @template T
 * @param {() => Promise<T>} change Sign-in, sign-out…
 * @returns {Promise<T>} Its result.
 */
async function changeAccount(change) {
  try {
    return await change();
  } finally {
    sendToAllUis("account:changed");
  }
}

handleAccount("account:status", () => account.status());
handleAccount("account:signUp", (serverUrl, email, password) => changeAccount(() => account.signUp(serverUrl, email, password)));
handleAccount("account:signIn", (serverUrl, email, password) => changeAccount(() => account.signIn(serverUrl, email, password)));
handleAccount("account:signOut", () => changeAccount(() => account.signOut()));
handleAccount("account:delete", () => changeAccount(() => account.deleteAccount()));
handleAccount("sync:push", (records) => account.push(records));
handleAccount("sync:pull", (since) => account.pull(since));

ipcMain.handle("tab:command", (event, tabId, command, arg) =>
  contextOf(event)?.views.command(tabId, command, arg) ?? null,
);

/**
 * Waits for the Widevine CDM (castLabs Electron for Content Security): installed on first launch,
 * updated in the background afterwards. Stock Electron has no `components` API; then this is a no-op.
 */
async function prepareWidevine() {
  const { components } = electron;
  if (!components) return;
  try {
    await Promise.race([components.whenReady(), new Promise((resolve) => setTimeout(resolve, WIDEVINE_TIMEOUT_MS))]);
  } catch (error) {
    console.error("Widevine CDM unavailable:", error);
  }
}

// Updates (electron/updater.cjs): every window shows where the download is and offers to restart.
// A private instance never updates (the normal one does).
const updater = createUpdater({
  onChange: (state) => sendToAllUis("updates:state", state),
  profile: PRIVATE ? mainProfilePath() : app.getPath("userData"),
  readOnly: PRIVATE,
});
ipcMain.handle("updates:state", (event) => (isTrustedSender(event) ? updater.state() : null));
ipcMain.handle("updates:check", (event) => (isTrustedSender(event) && !PRIVATE ? updater.check() : null));
ipcMain.handle("updates:download", (event) => (isTrustedSender(event) && !PRIVATE ? updater.download() : null));
ipcMain.handle("updates:install", (event) => isTrustedSender(event) && !PRIVATE && updater.install());
ipcMain.handle("updates:setAutoDownload", (event, enabled) =>
  isTrustedSender(event) && !PRIVATE && typeof enabled === "boolean" ? updater.setAutoDownload(enabled) : null,
);
ipcMain.handle("app:version", (event) => (isTrustedSender(event) ? app.getVersion() : ""));

// Site menu: shield state and blocked count, connection security, certificate, clearing site data.
ipcMain.handle("site:info", (event, webContentsId, url) => {
  if (!isTrustedSender(event) || typeof url !== "string" || !Number.isInteger(webContentsId)) return null;
  let host = "";
  let https = false;
  try {
    ({ hostname: host } = new URL(url));
    https = new URL(url).protocol === "https:";
  } catch {
    return null;
  }
  return {
    shield: shield?.status(webContentsId, url) ?? { enabled: false, blocked: 0 },
    secure: https,
    certificate: https && Boolean(siteInfo?.hasCertificate(host)),
  };
});

// "Continue anyway" on the warning page: the site loads until Yzo quits.
ipcMain.handle("safeBrowsing:allow", (event, url) => (isTrustedSender(event) && typeof url === "string" ? (safeBrowsing?.allow(url) ?? false) : false));

ipcMain.handle("site:setShield", (event, url, enabled) =>
  isTrustedSender(event) && typeof url === "string" && typeof enabled === "boolean" ? (shield?.setEnabled(url, enabled) ?? false) : false,
);

ipcMain.handle("site:certificate", (event, host) =>
  typeof host === "string" && contextOf(event) ? (siteInfo?.showCertificate(contextOf(event).win, host) ?? false) : false,
);

ipcMain.handle("site:clear", (event, url, kind) =>
  isTrustedSender(event) && typeof url === "string" && (kind === "cache" || kind === "cookies") ? (siteInfo?.clear(url, kind) ?? false) : false,
);

// Downloads panel, yzo://downloads and yzo://settings/downloads (electron/downloads.cjs).
ipcMain.handle("downloads:list", (event) => (isTrustedSender(event) ? (downloads?.list() ?? []) : []));
ipcMain.handle("downloads:act", (event, id, action) =>
  isTrustedSender(event) && typeof id === "string" && typeof action === "string" ? (downloads?.act(id, action) ?? false) : false,
);
ipcMain.handle("downloads:clear", (event) => {
  if (isTrustedSender(event)) downloads?.clear();
});
ipcMain.handle("downloads:getSettings", (event) => (isTrustedSender(event) ? (downloads?.getSettings() ?? null) : null));
ipcMain.handle("downloads:updateSettings", (event, change) =>
  isTrustedSender(event) && change && typeof change === "object" ? (downloads?.updateSettings(change) ?? null) : null,
);

ipcMain.on("app:openPrivate", (event) => {
  if (!isTrustedSender(event)) return;
  try {
    launchPrivateInstance();
  } catch (error) {
    console.error("Private browsing unavailable:", error);
  }
});

/**
 * Answers the permission checks pages make without asking (navigator.permissions.query, clipboard and
 * media checks) the same way as the requests: Electron grants every check when no handler is set.
 * Extension pages keep the default answer, their APIs check their own manifest permissions.
 * Device APIs (WebHID, WebUSB, Web Serial, Web Bluetooth) are refused outright: Yzo has no picker
 * to let the user choose a device, so no page gets one.
 * @param {Electron.Session} target Session of the tabs.
 */
function lockDownDevices(target) {
  target.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    if (requestingOrigin.startsWith("chrome-extension://")) return true;
    return ALLOWED_PERMISSIONS.has(permission);
  });
  target.setDevicePermissionHandler(() => false);
  const cancel = (event, _details, callback) => {
    event.preventDefault();
    callback("");
  };
  target.on("select-hid-device", cancel);
  target.on("select-serial-port", cancel);
  target.on("select-usb-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  await prepareWidevine();
  const tabsSession = session.fromPartition(PARTITION);
  tabsSession.setUserAgent(USER_AGENT);
  tabsSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  lockDownDevices(tabsSession);
  siteInfo = createSiteInfo(tabsSession);
  downloads = setupDownloads({
    session: tabsSession,
    profile: PRIVATE ? mainProfilePath() : app.getPath("userData"),
    privateMode: PRIVATE,
    getUi: currentUi,
    broadcast: sendToAllUis,
    getWindow: () => currentContext()?.win ?? null,
    checkUrl: threatOf,
  });
  // Malware and phishing lists: a private instance reads the normal profile's copy.
  safeBrowsing = setupSafeBrowsing({ dataPath: PRIVATE ? mainProfilePath() : app.getPath("userData"), readOnly: PRIVATE });
  // A private instance uses the normal profile's engine and site choices, but writes neither.
  shield = setupShield({ session: tabsSession, dataPath: PRIVATE ? mainProfilePath() : app.getPath("userData"), readOnly: PRIVATE, isThreat: (url) => Boolean(threatOf(url)) });
  // Reports real clicks in every frame to the pop-up blocker.
  tabsSession.registerPreloadScript({ id: "yzo-activation", type: "frame", filePath: path.join(__dirname, "activation.preload.cjs") });
  // Pages' alert() and confirm(): Yzo's dialogs, naming the site, that can be stopped.
  tabsSession.registerPreloadScript({ id: "yzo-dialogs", type: "frame", filePath: path.join(__dirname, "dialogs.preload.cjs") });
  if (PRIVATE) {
    // No account, sync or updates. Only the extensions the user allowed in private windows run, in the
    // in-memory session.
    claimPrivateProfile();
    try {
      extensionController = await setupExtensions({
        session: tabsSession,
        getWindow: () => currentContext()?.win ?? null,
        getUi: currentUi,
        getUiOf: (win) => contextOfWindow(win)?.ui.webContents ?? null,
      protectPopup: protectWindowContents,
        profile: mainProfilePath(),
        privateMode: true,
      });
    } catch (error) {
      console.error("Chrome extensions unavailable:", error);
    }
    createWindow();
    return;
  }
  // Profiles left by private windows that did not close normally.
  cleanUpPrivateProfiles();
  account = createAccount({ userDataPath: app.getPath("userData"), defaultServerUrl: DEFAULT_SYNC_URL });
  // Extensions load before the first tab exists so every tab is registered with them.
  try {
    extensionController = await setupExtensions({
      session: tabsSession,
      getWindow: () => currentContext()?.win ?? null,
      getUi: currentUi,
      getUiOf: (win) => contextOfWindow(win)?.ui.webContents ?? null,
      protectPopup: protectWindowContents,
      profile: app.getPath("userData"),
    });
  } catch (error) {
    console.error("Chrome extensions unavailable:", error);
  }
  createWindow();
  updater.start();
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  quitting = true;
});

// A private window with extensions browsed in an on-disk session: wipe it before quitting.
let privateSessionWiped = false;
app.on("before-quit", (event) => {
  if (!PRIVATE_EXTENSIONS || privateSessionWiped) return;
  event.preventDefault();
  const tabs = session.fromPartition(PARTITION);
  Promise.allSettled([tabs.clearStorageData(), tabs.clearCache()]).finally(() => {
    privateSessionWiped = true;
    app.quit();
  });
});
