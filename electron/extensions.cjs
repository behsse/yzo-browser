// Chrome extensions: Chrome Web Store installs (electron-chrome-web-store, MIT) and the chrome.*
// APIs that give extensions a UI and tab access (electron-chrome-extensions, used under GPL-3.0 like
// Yzo itself).
const { dialog, session: electronSession } = require("electron");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { ElectronChromeExtensions } = require("electron-chrome-extensions");
const { installChromeWebStore, installExtension, uninstallExtension } = require("electron-chrome-web-store");
const { t } = require("./i18n.cjs");
const { describePermissions, addedPermissions } = require("./extension-permissions.cjs");
const { tabIdOf, waitForTab, windowOf } = require("./views.cjs");
const { discoverInstalled, localize, readIcon, folderSize, readSettings, writeSettings, loadInstalled } = require("./extension-store.cjs");

const WEB_STORE_ORIGIN = "https://chromewebstore.google.com";
const WEB_STORE_DETAIL_URL = `${WEB_STORE_ORIGIN}/detail/`;

/**
 * Enables Chrome extensions for the tabs' session.
 * @param {object} options Wiring provided by the main process.
 * @param {Electron.Session} options.session Session shared by all tabs.
 * @param {() => Electron.BaseWindow | null} options.getWindow Returns the window the user used last.
 * @param {() => Electron.WebContents | null} options.getUi Returns that window's UI renderer.
 * @param {(win: Electron.BaseWindow | null) => Electron.WebContents | null} options.getUiOf Returns the UI
 *   renderer of a window.
 * @param {string} options.profile Normal profile folder (installs and choices live there).
 * @param {(contents: Electron.WebContents) => void} [options.protectPopup] Applies Yzo's rules to an
 *   extension popup's page (windows it opens, malware lists, schemes).
 * @param {boolean} [options.privateMode] Private instance: only the extensions allowed in private
 *   windows run, nothing can be installed, and the choices are read-only.
 * @returns {Promise<{
 *   extensions: ElectronChromeExtensions,
 *   addTab(contents: Electron.WebContents, win: Electron.BaseWindow): void,
 *   selectTab(contents: Electron.WebContents): void,
 *   removeTab(contents: Electron.WebContents): void,
 *   moveTab(contents: Electron.WebContents, win: Electron.BaseWindow): void,
 *   list(): Promise<object[]>,
 *   setEnabled(id: string, enabled: boolean): Promise<boolean>,
 *   setPrivateAllowed(id: string, allowed: boolean): Promise<boolean>,
 *   uninstall(id: string): Promise<boolean>,
 *   contextMenuItems(contents: Electron.WebContents, params: Electron.ContextMenuParams): Electron.MenuItem[],
 * }>} Extension controller.
 */
async function setupExtensions({ session, getWindow, getUi, getUiOf, profile, protectPopup, privateMode = false }) {
  /**
   * Asks the UI to create a tab and waits for its page to exist.
   * @param {string | undefined} url Tab URL.
   * @param {boolean} active Whether the tab becomes the selected one.
   * @returns {Promise<Electron.WebContents | null>} The new tab's contents.
   */
  const createTab = async (url, active) => {
    const ui = getUi();
    if (!ui) return null;
    const id = randomUUID();
    ui.send("tab:create", { id, url: url || "about:blank", active });
    return waitForTab(id);
  };

  /**
   * Sends a tab command to the UI of the window the page is in.
   * @param {string} channel IPC channel ("tab:activate" or "tab:close").
   * @param {Electron.WebContents} contents Tab page.
   */
  const toUiForTab = (channel, contents) => {
    const id = tabIdOf(contents);
    if (id) (getUiOf(windowOf(contents)) ?? getUi())?.send(channel, { id });
  };

  /**
   * Set while Yzo itself tells the extensions about its tabs. The library then makes the tab active
   * and calls selectTab back; only a selection asked by an extension (chrome.tabs.update) must reach
   * the UI, or every page that loads (background tab, split pane) would take the selection.
   */
  let fromYzo = false;

  /**
   * Runs a call into the extension library without echoing tab selections back to the UI.
   * @param {() => void} call Library call.
   */
  const quietly = (call) => {
    fromYzo = true;
    try {
      call();
    } finally {
      fromYzo = false;
    }
  };

  const extensions = new ElectronChromeExtensions({
    license: "GPL-3.0",
    session,
    async createTab(details) {
      const contents = await createTab(details.url, details.active !== false);
      const win = (contents && windowOf(contents)) ?? getWindow();
      if (!contents || !win) throw new Error("Yzo could not create the tab");
      return [contents, win];
    },
    selectTab(contents) {
      if (!fromYzo) toUiForTab("tab:activate", contents);
    },
    removeTab(contents) {
      if (!fromYzo) toUiForTab("tab:close", contents);
    },
    // Extension windows open as tabs in the window used last.
    async createWindow(details) {
      const urls = Array.isArray(details.url) ? details.url : [details.url];
      for (const url of urls) await createTab(url, true);
      const win = getWindow();
      if (!win) throw new Error("Yzo has no window");
      return win;
    },
  });

  // An extension's popup is its own window: the UI keeps the floating top bar and sidebar open while
  // it is shown, or they would slide away under it and its blur would close it.
  extensions.on("browser-action-popup-created", (popup) => {
    const popupWindow = popup.browserWindow;
    if (!popupWindow || popupWindow.isDestroyed()) return;
    protectPopup?.(popupWindow.webContents);
    const ui = getUiOf(popup.parent ?? null) ?? getUi();
    ui?.send("extension:popup", true);
    popupWindow.once("closed", () => {
      if (!ui?.isDestroyed()) ui?.send("extension:popup", false);
    });
  });

  // `browser` = `chrome` in extension pages and workers (see extension-browser.preload.cjs).
  const browserPreload = path.join(__dirname, "extension-browser.preload.cjs");
  session.registerPreloadScript({ id: "yzo-browser-namespace", type: "frame", filePath: browserPreload });
  session.registerPreloadScript({ id: "yzo-browser-namespace-worker", type: "service-worker", filePath: browserPreload });

  // Extension icons in the UI (<browser-action-list>) load through the crx:// protocol, served in
  // the session of the page that shows them: the UI's default session.
  ElectronChromeExtensions.handleCRXProtocol(electronSession.defaultSession);

  /**
   * Shows a message box in the window used last.
   * @param {Electron.MessageBoxOptions} options Message box.
   * @returns {Promise<Electron.MessageBoxReturnValue>} Answer.
   */
  const ask = (options) => {
    const win = getWindow();
    return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
  };

  /**
   * Name to show for an extension being installed or updated.
   * @param {string} id Extension id.
   * @param {chrome.runtime.Manifest} manifest Its manifest.
   * @returns {string} Loaded name, manifest name, or id.
   */
  const displayName = (id, manifest) => {
    const loaded = session.extensions.getExtension(id)?.name;
    if (loaded) return loaded;
    return typeof manifest?.name === "string" && !manifest.name.startsWith("__MSG_") ? manifest.name : id;
  };

  /** Updates declined in this session (id@version): not asked again until Yzo restarts. */
  const declinedUpdates = new Set();

  /**
   * Checks the manifest of a downloaded package against what the user agreed to.
   * @param {{ id: string, reason: "install" | "update", shown?: chrome.runtime.Manifest, previous?: chrome.runtime.Manifest, manifest: chrome.runtime.Manifest }} check
   *   Install (with the manifest the prompt showed) or update (with the installed version's).
   * @returns {Promise<boolean>} Whether the package may be installed.
   */
  const verifyDownloadedManifest = async ({ id, reason, shown, previous, manifest }) => {
    const granted = reason === "update" ? previous : shown;
    if (!granted) return false;
    const added = addedPermissions(manifest, granted);
    if (!added.length) return true;
    const name = displayName(id, manifest);
    if (reason === "install") {
      await ask({ type: "warning", title: t("extensionInstall.refusedTitle"), message: t("extensionInstall.refused", { name }), detail: "• " + added.join("\n• ") });
      return false;
    }
    const key = `${id}@${manifest.version}`;
    if (declinedUpdates.has(key)) return false;
    const { response } = await ask({
      type: "question",
      buttons: [t("extensionUpdate.allow"), t("extensionUpdate.keep")],
      defaultId: 1,
      cancelId: 1,
      title: t("extensionUpdate.title"),
      message: t("extensionUpdate.message", { name }),
      detail: t("extensionUpdate.detail") + "\n• " + added.join("\n• "),
    });
    if (response !== 0) declinedUpdates.add(key);
    return response === 0;
  };

  const settings = await readSettings(profile);
  const saveSettings = () => writeSettings(profile, settings).catch((error) => console.error("Extension choices not saved:", error));

  // Yzo loads the installs itself (below) so that turned-off extensions never run. A private window
  // installs nothing: the Web Store support is left out there.
  if (!privateMode) await installChromeWebStore({
    session,
    loadExtensions: false,
    async beforeInstall({ localizedName, manifest, frame }) {
      // Only the Chrome Web Store itself may ask: the name and permissions shown come from the page.
      if (frame?.origin !== WEB_STORE_ORIGIN) return { action: "deny" };
      const win = getWindow();
      const permissions = describePermissions(manifest);
      const options = {
        type: "question",
        buttons: [t("extensionInstall.add"), t("common.cancel")],
        defaultId: 1,
        cancelId: 1,
        title: t("extensionInstall.title"),
        message: t("extensionInstall.message", { name: localizedName }),
        detail: permissions.length ? t("extensionInstall.canDo") + "\n• " + permissions.join("\n• ") : t("extensionInstall.noPermissions"),
      };
      const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
      return { action: response === 0 ? "allow" : "deny" };
    },
    // The package really downloaded is checked before it can run (patched library): an install must
    // not ask for more than the prompt showed, an update asks again for what it adds.
    verifyManifest: (check) => verifyDownloadedManifest(check),
  });

  for (const [id, install] of await discoverInstalled(profile)) {
    if (settings.disabled.has(id) || (privateMode && !settings.privateAllowed.has(id)) || session.extensions.getExtension(id)) continue;
    await loadInstalled(session, install.path).catch((error) => console.error(`Extension ${id} not loaded:`, error));
  }

  return {
    extensions,
    /**
     * Exposes a new tab page to extensions as a Chrome tab of the window.
     * @param {Electron.WebContents} contents Tab page.
     * @param {Electron.BaseWindow} win Browser window.
     */
    addTab(contents, win) {
      quietly(() => extensions.addTab(contents, /** @type {Electron.BrowserWindow} */ (win)));
    },
    /**
     * Tells extensions which tab is the selected one (chrome.tabs.query({ active: true })).
     * @param {Electron.WebContents} contents Selected tab page.
     */
    selectTab(contents) {
      quietly(() => extensions.selectTab(contents));
    },
    /**
     * Tells extensions a tab's page is gone (closed, or unloaded), without closing the tab in the UI.
     * @param {Electron.WebContents} contents Tab page.
     */
    removeTab(contents) {
      quietly(() => extensions.removeTab(contents));
    },
    /**
     * Tells extensions a tab's page moved to another window.
     * @param {Electron.WebContents} contents Tab page.
     * @param {Electron.BaseWindow} win Window it is in now.
     */
    moveTab(contents, win) {
      quietly(() => {
        extensions.removeTab(contents);
        extensions.addTab(contents, /** @type {Electron.BrowserWindow} */ (win));
      });
    },
    /**
     * Every installed extension, turned on or off, with what the extensions page shows.
     * @returns {Promise<object[]>} InstalledExtension entries (src/env.d.ts).
     */
    async list() {
      const installed = await discoverInstalled(profile);
      // Extensions loaded from elsewhere (none today) are listed too.
      for (const ext of session.extensions.getAllExtensions()) {
        if (!installed.has(ext.id)) installed.set(ext.id, { path: ext.path, manifest: ext.manifest });
      }
      const entries = [];
      for (const [id, { path: dir, manifest }] of installed) {
        const loaded = session.extensions.getExtension(id);
        const optionsPage = manifest.options_ui?.page ?? manifest.options_page ?? null;
        entries.push({
          id,
          name: (await localize(dir, manifest, manifest.name)) || loaded?.name || id,
          description: await localize(dir, manifest, manifest.description),
          version: manifest.version ?? "",
          icon: await readIcon(dir, manifest),
          enabled: !settings.disabled.has(id),
          privateAllowed: settings.privateAllowed.has(id),
          optionsUrl: loaded && optionsPage ? `${loaded.url}${optionsPage.replace(/^\//, "")}` : null,
          permissions: describePermissions(manifest),
          size: await folderSize(dir),
          storeUrl: manifest.key || manifest.update_url ? WEB_STORE_DETAIL_URL + id : null,
        });
      }
      return entries.sort((a, b) => a.name.localeCompare(b.name));
    },
    /**
     * Turns an installed extension on (loads it) or off (unloads it, and it stays off on later starts).
     * @param {string} id Extension id.
     * @param {boolean} enabled New state.
     * @returns {Promise<boolean>} False when it is not installed or failed to load.
     */
    async setEnabled(id, enabled) {
      const install = (await discoverInstalled(profile)).get(id);
      if (privateMode || !install) return false;
      if (enabled) settings.disabled.delete(id);
      else settings.disabled.add(id);
      await saveSettings();
      try {
        if (!enabled && session.extensions.getExtension(id)) session.extensions.removeExtension(id);
        if (enabled && !session.extensions.getExtension(id)) await loadInstalled(session, install.path);
        return true;
      } catch (error) {
        console.error(`Extension ${id} could not be turned ${enabled ? "on" : "off"}:`, error);
        return false;
      }
    },
    /**
     * Lets an extension run in private windows, from the next one opened (like Chrome's "Allow in
     * Incognito"). Their sessions are in memory, so what it stores there is forgotten too.
     * @param {string} id Extension id.
     * @param {boolean} allowed New state.
     * @returns {Promise<boolean>} False in a private window or when it is not installed.
     */
    async setPrivateAllowed(id, allowed) {
      if (privateMode || !(await discoverInstalled(profile)).has(id)) return false;
      if (allowed) settings.privateAllowed.add(id);
      else settings.privateAllowed.delete(id);
      await saveSettings();
      return true;
    },
    /**
     * Installs an extension from the Chrome Web Store without its own prompt (used by the Arc import,
     * whose confirmation listed each extension and its permissions). The downloaded package must not
     * ask for more than the manifest the user saw.
     * @param {string} id Extension id.
     * @param {chrome.runtime.Manifest} shown Manifest shown in the confirmation.
     * @returns {Promise<void>}
     */
    async install(id, shown) {
      await installExtension(id, { session, verifyManifest: (manifest) => verifyDownloadedManifest({ id, reason: "install", shown, manifest }) });
    },
    async uninstall(id) {
      if (privateMode) return false;
      const forgotten = [settings.disabled.delete(id), settings.privateAllowed.delete(id)].some(Boolean);
      if (forgotten) await saveSettings();
      try {
        await uninstallExtension(id, { session });
        return true;
      } catch {
        // Not a Web Store install (or already gone): unload it from the session anyway.
        try {
          session.extensions.removeExtension(id);
          return true;
        } catch {
          return false;
        }
      }
    },
    contextMenuItems(contents, params) {
      return extensions.getContextMenuItems(contents, params);
    },
  };
}

module.exports = { setupExtensions, describePermissions };
