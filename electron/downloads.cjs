// Downloads of the tabs' session: where they are saved (a chosen folder, or asked each time), their
// progress sent to the UI, actions on them (open, show in folder, pause, cancel, move to the Recycle
// Bin) and a history kept in userData/downloads.json. A private window keeps its downloads in memory
// and only reads the download settings.

const { app, clipboard, dialog, shell } = require("electron");
const { execFile } = require("node:child_process");
const { t } = require("./i18n.cjs");
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");

const HISTORY_FILE = "downloads.json";
const SETTINGS_FILE = "download-settings.json";
/** Oldest entries are dropped past this many. */
const HISTORY_LIMIT = 500;
/** Progress updates sent to the UI at most this often per download. */
const PROGRESS_INTERVAL_MS = 250;
const SAVE_DELAY_MS = 1000;
const ACTIONS = new Set(["open", "show", "pause", "resume", "cancel", "remove", "trash", "copyLink"]);
/**
 * File types that run code when opened (programs, scripts, shortcuts, installers, Office macros):
 * opening one from the downloads asks first, like Chrome's dangerous-file warning.
 */
const DANGEROUS_EXTENSIONS = new Set([
  "exe", "msi", "msix", "msixbundle", "appx", "appxbundle", "bat", "cmd", "com", "scr", "pif", "cpl", "ps1", "psm1", "psd1", "vbs", "vbe", "js",
  "jse", "wsf", "wsh", "hta", "jar", "lnk", "url", "reg", "inf", "dll", "sys", "iso", "img", "vhd", "vhdx", "chm", "application", "appref-ms",
  "gadget", "msc", "msp", "mst", "xll", "docm", "xlsm", "pptm", "dotm", "xltm", "potm", "ppam", "xlam", "sldm", "library-ms", "settingcontent-ms",
  "app", "command", "pkg", "dmg", "workflow", "action", "terminal", "tool", "osascript", "scpt",
  "sh", "run", "bin", "appimage", "deb", "rpm", "desktop", "py", "pl", "rb",
  // Windows: App Installer and troubleshooter packages, cabinets, Explorer commands, scripts and WMI.
  "appinstaller", "diagcab", "diagcfg", "diagpkg", "cab", "msh", "msh1", "msh2", "mshxml", "msh1xml", "msh2xml", "ws", "scf",
  "mof", "xbap", "website", "search-ms", "searchconnector-ms", "cer", "crt", "der", "ade", "adp", "mde", "accde", "ins", "isp",
  "jnlp", "vb", "ps1xml", "ps2", "ps2xml", "psc1", "psc2", "pyw", "pyz", "rdp", "xnk", "theme", "themepack",
  // Opened by the default browser from the disk (file://), where they read local files: pages, SVG with script.
  "htm", "html", "xhtml", "shtml", "mht", "mhtml", "svg", "xht", "xml", "xsl",
]);
/** A page that starts another download within this delay of its previous one asks first. */
const BURST_MS = 30_000;

/**
 * Tells whether opening a file runs code.
 * @param {string} file File path or name.
 * @returns {boolean} True for programs, scripts, installers and the like.
 */
function isDangerousFile(file) {
  return DANGEROUS_EXTENSIONS.has(path.extname(file).slice(1).toLowerCase());
}

/**
 * Address without user name or password, as recorded with a downloaded file.
 * @param {string} url Download or page address.
 * @returns {string} Address safe to store, or "".
 */
function cleanUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    parsed.username = "";
    parsed.password = "";
    return parsed.href;
  } catch {
    return "";
  }
}

/**
 * Marks a downloaded file as coming from the internet, as Chrome does: the Mark of the Web on Windows
 * (SmartScreen, Office protected view and the "Unblock" checkbox rely on it) and the quarantine flag
 * on macOS (Gatekeeper checks the file before it first runs). Linux records the origin like Chrome.
 * @param {string} file Downloaded file.
 * @param {string} url Download address.
 * @param {string} referrer Page that started it.
 */
function markFromInternet(file, url, referrer) {
  const host = cleanUrl(url);
  const from = cleanUrl(referrer);
  if (process.platform === "win32") {
    const lines = ["[ZoneTransfer]", "ZoneId=3", ...(from ? [`ReferrerUrl=${from}`] : []), ...(host ? [`HostUrl=${host}`] : [])];
    fs.promises.writeFile(`${file}:Zone.Identifier`, lines.join("\r\n") + "\r\n").catch((error) => console.error("Mark of the Web not set:", error));
  } else if (process.platform === "darwin") {
    const value = `0083;${Math.floor(Date.now() / 1000).toString(16)};Yzo;`;
    execFile("xattr", ["-w", "com.apple.quarantine", value, file], (error) => {
      if (error) console.error("Quarantine flag not set:", error);
    });
  } else if (host) {
    execFile("setfattr", ["-n", "user.xdg.origin.url", "-v", host, file], () => {});
    if (from) execFile("setfattr", ["-n", "user.xdg.referrer.url", "-v", from, file], () => {});
  }
}

/**
 * @typedef {{
 *   id: string, url: string, filename: string, path: string, mime: string,
 *   totalBytes: number, receivedBytes: number,
 *   state: "progressing" | "completed" | "cancelled" | "interrupted", paused: boolean,
 *   startTime: number, endTime: number | null, icon: string | null,
 * }} DownloadRecord
 */

/**
 * Reads a JSON file, or null when it is missing or broken.
 * @param {string} file Path.
 * @returns {any} Parsed value.
 */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Picks a free path in a folder for a file name: "name.ext", then "name (1).ext", "name (2).ext"…
 * @param {string} dir Folder.
 * @param {string} filename Suggested name.
 * @param {Set<string>} taken Paths already used by downloads in progress.
 * @returns {string} Free path.
 */
function uniquePath(dir, filename, taken) {
  const safe = path.basename(filename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") || "download";
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  for (let n = 0; ; n++) {
    const candidate = path.join(dir, n ? `${stem} (${n})${ext}` : safe);
    if (!taken.has(candidate) && !fs.existsSync(candidate)) return candidate;
  }
}

/**
 * Handles the downloads of a session.
 * @param {object} options
 * @param {Electron.Session} options.session Tabs' session.
 * @param {string} options.profile Normal profile folder (history and settings live there).
 * @param {boolean} options.privateMode Private instance: history in memory, settings read-only.
 * @param {() => Electron.WebContents | null} options.getUi UI of the window used last (a started download opens its panel).
 * @param {(channel: string, ...args: unknown[]) => void} options.broadcast Tells every window's UI about a change.
 * @param {() => Electron.BaseWindow | null} options.getWindow Parent of the folder picker.
 * @param {(url: string) => string | null} [options.checkUrl] Malware check: a listed download is cancelled.
 */
function setupDownloads({ session, profile, privateMode, getUi, broadcast, getWindow, checkUrl = () => null }) {
  const historyPath = path.join(profile, HISTORY_FILE);
  const settingsPath = path.join(profile, SETTINGS_FILE);
  const stored = readJson(settingsPath);
  const settings = {
    directory: typeof stored?.directory === "string" && stored.directory ? stored.directory : app.getPath("downloads"),
    ask: stored?.ask === true,
  };

  /** @type {DownloadRecord[]} Newest first. */
  let records = [];
  if (!privateMode) {
    const saved = readJson(historyPath);
    records = (Array.isArray(saved) ? saved : [])
      .filter((r) => r && typeof r.id === "string" && typeof r.path === "string")
      // Downloads cut short by the app closing cannot be resumed.
      .map((r) => (r.state === "progressing" ? { ...r, state: "interrupted", paused: false } : r));
  }
  /** Ids of the downloads started since the app opened (the panel's list). */
  const sessionIds = new Set();
  /** @type {Map<string, Electron.DownloadItem>} */
  const items = new Map();
  const lastSent = new Map();
  let saveTimer = null;

  const save = () => {
    if (privateMode) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fs.promises.writeFile(historyPath, JSON.stringify(records.slice(0, HISTORY_LIMIT))).catch((error) => console.error("Downloads not saved:", error));
    }, SAVE_DELAY_MS);
  };

  /**
   * What the UI shows for a record.
   * @param {DownloadRecord} record Download.
   * @returns {object} DownloadEntry (src/env.d.ts).
   */
  const toEntry = (record) => ({
    ...record,
    thisSession: sessionIds.has(record.id),
    exists: record.state !== "completed" || fs.existsSync(record.path),
  });

  const send = (record) => broadcast("downloads:changed", toEntry(record));

  /**
   * Fills in a finished download's file icon (shown in the panel and the downloads page).
   * @param {DownloadRecord} record Download.
   */
  const loadIcon = async (record) => {
    try {
      record.icon = (await app.getFileIcon(record.path, { size: "normal" })).toDataURL();
      send(record);
      save();
    } catch {
      // No icon: the UI draws a generic one.
    }
  };

  /** Last download time per page, and each site's answer (pending, then given) for several downloads. */
  const lastDownloadAt = new Map();
  /** @type {Map<string, Promise<boolean>>} */
  const burstChoice = new Map();
  /** @type {Map<string, boolean>} */
  const burstAnswer = new Map();

  /**
   * Shows a message box over the window used last.
   * @param {Electron.MessageBoxOptions} options Message box.
   * @returns {Promise<Electron.MessageBoxReturnValue>} Answer.
   */
  const ask = (options) => {
    const win = getWindow();
    return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
  };

  /**
   * Site of the page that started a download, for the "several downloads" question.
   * @param {Electron.WebContents | undefined} contents Page.
   * @returns {string} Its host, or "" when unknown.
   */
  const siteOf = (contents) => {
    try {
      return contents && !contents.isDestroyed() ? new URL(contents.getURL()).host : "";
    } catch {
      return "";
    }
  };

  /**
   * Asks once per site whether it may download several files (Chrome asks the same); the answer holds
   * until Yzo quits.
   * @param {string} site Host.
   * @returns {Promise<boolean>} Whether it may.
   */
  const askBurst = (site) => {
    if (!burstChoice.has(site)) {
      const answer = ask({
        type: "question",
        buttons: [t("downloads.allow"), t("downloads.block")],
        defaultId: 1,
        cancelId: 1,
        title: t("downloads.multipleTitle"),
        message: t("downloads.multipleMessage", { host: site }),
      }).then(({ response }) => {
        burstAnswer.set(site, response === 0);
        return response === 0;
      });
      burstChoice.set(site, answer);
    }
    return burstChoice.get(site);
  };

  session.on("will-download", (event, item, contents) => {
    // A file from the malware lists never downloads.
    if (checkUrl(item.getURL()) || item.getURLChain().some((url) => checkUrl(url))) {
      event.preventDefault();
      return;
    }
    // A page starting another download right after its previous one: the download waits for the
    // user's answer (small files would be done before a pause takes effect), then starts again.
    const site = siteOf(contents);
    if (contents && site) {
      const now = Date.now();
      const burst = now - (lastDownloadAt.get(contents.id) ?? 0) <= BURST_MS;
      lastDownloadAt.set(contents.id, now);
      if (burst && burstAnswer.get(site) !== true) {
        event.preventDefault();
        if (burstAnswer.get(site) === false) return;
        const url = item.getURL();
        void askBurst(site).then((allowed) => {
          if (allowed && !contents.isDestroyed()) contents.downloadURL(url);
        });
        return;
      }
    }
    const record = {
      id: randomUUID(),
      url: item.getURL(),
      filename: item.getFilename(),
      path: "",
      mime: item.getMimeType(),
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: /** @type {const} */ ("progressing"),
      paused: false,
      startTime: Date.now(),
      endTime: null,
      icon: null,
    };
    const taken = new Set(records.filter((r) => r.state === "progressing").map((r) => r.path));
    fs.mkdirSync(settings.directory, { recursive: true });
    const target = uniquePath(settings.directory, record.filename, taken);
    // Asked: Electron shows the save dialog, starting in the chosen folder.
    if (settings.ask) item.setSaveDialogOptions({ defaultPath: target });
    else item.setSavePath(target);
    record.path = settings.ask ? "" : target;
    records.unshift(record);
    sessionIds.add(record.id);
    items.set(record.id, item);
    getUi()?.send("downloads:started", record.id);
    send(record);
    // Page the download came from, recorded with the file (Mark of the Web).
    const referrer = contents && !contents.isDestroyed() ? contents.getURL() : "";

    item.on("updated", (_e, state) => {
      record.path = item.getSavePath() || record.path;
      record.filename = record.path ? path.basename(record.path) : record.filename;
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.paused = item.isPaused();
      record.state = state === "interrupted" ? "interrupted" : "progressing";
      const now = Date.now();
      if (now - (lastSent.get(record.id) ?? 0) < PROGRESS_INTERVAL_MS) return;
      lastSent.set(record.id, now);
      send(record);
    });
    item.once("done", (_e, state) => {
      record.path = item.getSavePath() || record.path;
      record.filename = record.path ? path.basename(record.path) : record.filename;
      record.receivedBytes = item.getReceivedBytes();
      record.state = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted";
      record.paused = false;
      record.endTime = Date.now();
      items.delete(record.id);
      lastSent.delete(record.id);
      send(record);
      save();
      if (record.state === "completed") {
        markFromInternet(record.path, record.url, referrer);
        void loadIcon(record);
      }
    });
    save();
  });

  return {
    /**
     * Every download, newest first.
     * @returns {object[]} DownloadEntry list.
     */
    list() {
      return records.map(toEntry);
    },

    /**
     * Runs an action on a download.
     * @param {string} id Download id.
     * @param {string} action open | show | pause | resume | cancel | remove | trash | copyLink.
     * @returns {Promise<boolean>} False when the download or its file is gone.
     */
    async act(id, action) {
      const record = records.find((r) => r.id === id);
      if (!record || !ACTIONS.has(action)) return false;
      const item = items.get(id);
      switch (action) {
        case "open": {
          if (record.state !== "completed" || !fs.existsSync(record.path)) return false;
          if (isDangerousFile(record.path)) {
            let host = "";
            try {
              host = new URL(record.url).host;
            } catch {
              host = record.url;
            }
            const { response } = await ask({
              type: "warning",
              buttons: [t("downloads.open"), t("common.cancel")],
              defaultId: 1,
              cancelId: 1,
              title: t("downloads.dangerousTitle"),
              message: t("downloads.dangerousMessage", { name: path.basename(record.path) }),
              detail: t("downloads.dangerousDetail", { host }),
            });
            if (response !== 0) return false;
          }
          return (await shell.openPath(record.path)) === "";
        }
        case "show":
          if (!record.path || !fs.existsSync(record.path)) return false;
          shell.showItemInFolder(record.path);
          return true;
        case "copyLink":
          void Promise.resolve(clipboard.writeText(record.url)).catch(() => {});
          return true;
        case "pause":
          item?.pause();
          break;
        case "resume":
          if (item?.canResume()) item.resume();
          break;
        case "cancel":
          item?.cancel();
          break;
        case "trash":
          if (record.state !== "completed" || !fs.existsSync(record.path)) return false;
          await shell.trashItem(record.path);
          send(record);
          return true;
        case "remove":
          if (item) return false;
          records = records.filter((r) => r.id !== id);
          sessionIds.delete(id);
          broadcast("downloads:removed", id);
          save();
          return true;
      }
      if (item) {
        record.paused = item.isPaused();
        send(record);
      }
      return true;
    },

    /**
     * Forgets every finished download (files stay where they are).
     */
    clear() {
      records = records.filter((r) => items.has(r.id));
      for (const id of [...sessionIds]) if (!items.has(id)) sessionIds.delete(id);
      broadcast("downloads:cleared");
      save();
    },

    /**
     * Download settings.
     * @returns {{ directory: string, ask: boolean, readOnly: boolean }} Folder, whether to ask each time.
     */
    getSettings() {
      return { ...settings, readOnly: privateMode };
    },

    /**
     * Changes the download settings (not from a private window). With `chooseDirectory`, asks for the
     * folder first.
     * @param {{ ask?: boolean, chooseDirectory?: boolean }} change What to change.
     * @returns {Promise<{ directory: string, ask: boolean, readOnly: boolean }>} New settings.
     */
    async updateSettings(change) {
      if (privateMode) return this.getSettings();
      if (typeof change?.ask === "boolean") settings.ask = change.ask;
      if (change?.chooseDirectory) {
        const win = getWindow();
        const options = { defaultPath: settings.directory, properties: /** @type {const} */ (["openDirectory", "createDirectory"]) };
        const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
        if (!result.canceled && result.filePaths[0]) settings.directory = result.filePaths[0];
      }
      await fs.promises.writeFile(settingsPath, JSON.stringify(settings)).catch((error) => console.error("Download settings not saved:", error));
      return this.getSettings();
    },
  };
}

module.exports = { setupDownloads, uniquePath, isDangerousFile, cleanUrl };
