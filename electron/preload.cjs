// Preload for the browser UI. Exposes a narrow, typed bridge; web pages never get this preload.
const { contextBridge, ipcRenderer } = require("electron");

/**
 * Subscribes to a main-process channel and returns an unsubscribe function.
 * @param {string} channel IPC channel.
 * @param {(payload: unknown) => void} callback Listener receiving the payload only.
 * @returns {() => void} Unsubscribe function.
 */
function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("yzo", {
  loadState: () => ipcRenderer.invoke("state:load"),
  saveState: (json) => ipcRenderer.invoke("state:save", json),
  // Windows share the sidebar: the state another window saved, to take in.
  onSharedState: (callback) => subscribe("state:shared", callback),
  newWindow: () => ipcRenderer.send("app:newWindow"),
  isSyncLeader: () => ipcRenderer.invoke("sync:isLeader"),
  onSyncLeader: (callback) => subscribe("sync:leader", callback),
  windowControl: (action) => ipcRenderer.send("window:control", action),
  onWindowClosing: (callback) => subscribe("window:closing", callback),
  closeReady: () => ipcRenderer.send("window:closeReady"),
  windowDrag: () => ipcRenderer.send("window:drag"),
  onWindowMoved: (callback) => subscribe("window:moved", callback),
  isMaximized: () => ipcRenderer.invoke("window:isMaximized"),
  isFullScreen: () => ipcRenderer.invoke("window:isFullScreen"),
  cursorPosition: () => ipcRenderer.invoke("window:cursor"),
  updates: {
    state: () => ipcRenderer.invoke("updates:state"),
    check: () => ipcRenderer.invoke("updates:check"),
    download: () => ipcRenderer.invoke("updates:download"),
    install: () => ipcRenderer.invoke("updates:install"),
    setAutoDownload: (enabled) => ipcRenderer.invoke("updates:setAutoDownload", enabled),
    onState: (callback) => subscribe("updates:state", callback),
  },
  appVersion: () => ipcRenderer.invoke("app:version"),
  openPrivateWindow: () => ipcRenderer.send("app:openPrivate"),
  downloads: {
    list: () => ipcRenderer.invoke("downloads:list"),
    act: (id, action) => ipcRenderer.invoke("downloads:act", id, action),
    clear: () => ipcRenderer.invoke("downloads:clear"),
    getSettings: () => ipcRenderer.invoke("downloads:getSettings"),
    updateSettings: (change) => ipcRenderer.invoke("downloads:updateSettings", change),
    onChanged: (callback) => subscribe("downloads:changed", callback),
    onStarted: (callback) => subscribe("downloads:started", callback),
    onRemoved: (callback) => subscribe("downloads:removed", callback),
    onCleared: (callback) => subscribe("downloads:cleared", callback),
  },
  site: {
    info: (webContentsId, url) => ipcRenderer.invoke("site:info", webContentsId, url),
    setShield: (url, enabled) => ipcRenderer.invoke("site:setShield", url, enabled),
    showCertificate: (host) => ipcRenderer.invoke("site:certificate", host),
    clear: (url, kind) => ipcRenderer.invoke("site:clear", url, kind),
  },
  importArc: () => ipcRenderer.invoke("arc:import"),
  resolveFavicon: (url) => ipcRenderer.invoke("favicon:resolve", url),
  faviconImage: (url) => ipcRenderer.invoke("favicon:image", url),
  allowUnsafeSite: (url) => ipcRenderer.invoke("safeBrowsing:allow", url),
  showMenu: (entries, x, y) => ipcRenderer.invoke("menu:popup", entries, x, y),
  syncViews: (payload) => ipcRenderer.send("views:sync", payload),
  // Tabs shown here whose page another window has on screen; bring it here or go to that window.
  onViewsElsewhere: (callback) => subscribe("views:elsewhere", callback),
  claimView: (tabId) => ipcRenderer.send("views:claim", tabId),
  showViewOwner: (tabId) => ipcRenderer.send("views:showOwner", tabId),
  tabCommand: (tabId, command, arg) => ipcRenderer.invoke("tab:command", tabId, command, arg),
  onTabEvent: (callback) => subscribe("tab:event", callback),
  // Tab requests coming from extensions (chrome.tabs.create / update / remove).
  onTabCreate: (callback) => subscribe("tab:create", callback),
  onTabActivate: (callback) => subscribe("tab:activate", callback),
  onTabClose: (callback) => subscribe("tab:close", callback),
  // An extension popup (its own window) opened or closed.
  onExtensionPopup: (callback) => subscribe("extension:popup", callback),
  listExtensions: () => ipcRenderer.invoke("extensions:list"),
  // Yzo account and sync. Keys and the session token stay in the main process.
  account: {
    status: () => ipcRenderer.invoke("account:status"),
    onChanged: (callback) => subscribe("account:changed", callback),
    signUp: (serverUrl, email, password) => ipcRenderer.invoke("account:signUp", serverUrl, email, password),
    signIn: (serverUrl, email, password) => ipcRenderer.invoke("account:signIn", serverUrl, email, password),
    signOut: () => ipcRenderer.invoke("account:signOut"),
    deleteAccount: () => ipcRenderer.invoke("account:delete"),
    push: (records) => ipcRenderer.invoke("sync:push", records),
    pull: (since) => ipcRenderer.invoke("sync:pull", since),
  },
  uninstallExtension: (id) => ipcRenderer.invoke("extensions:uninstall", id),
  setExtensionEnabled: (id, enabled) => ipcRenderer.invoke("extensions:setEnabled", id, enabled),
  setExtensionPrivateAllowed: (id, allowed) => ipcRenderer.invoke("extensions:setPrivateAllowed", id, allowed),
  onMaximized: (callback) => subscribe("window:maximized", callback),
  onMenuAction: (callback) => subscribe("menu:action", callback),
  updateMenuZoom: (index, value) => ipcRenderer.send("menu:updateZoom", index, value),
  onFullScreen: (callback) => subscribe("window:fullscreen", callback),
  onShortcut: (callback) => subscribe("shortcut", callback),
  onPeek: (callback) => subscribe("peek:open", callback),
  onOpenTab: (callback) => subscribe("tab:open", callback),
});
