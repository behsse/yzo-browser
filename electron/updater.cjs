// Updates of installed builds (electron-updater, GitHub Releases): checks at startup and every few
// hours, and reports each step to the UI (indicator next to the Yzo logo, settings). With automatic
// updates on (the default), a new version downloads by itself; off, the UI shows that one is available
// and the user starts the download. A downloaded update installs on restart from the UI, or on quit.
// Every update is checked against Yzo's signing key before it can install (update-signature.cjs).
const { app, net } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { isSignatureValid, sha512File } = require("./update-signature.cjs");
const PUBLIC_KEYS = require("./update-public-key.cjs");

/**
 * Where the release files are downloaded from (the "publish" entry of package.json's build settings,
 * which electron-builder leaves out of the packaged package.json: it cannot be read from there).
 */
const RELEASES_URL = "https://github.com/behsse/yzo-browser/releases/download";
const SIGNATURE_TIMEOUT_MS = 30_000;

/** Time between two automatic checks. */
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const SETTINGS_FILE = "update-settings.json";

/**
 * @typedef {{
 *   status: "dev" | "idle" | "checking" | "upToDate" | "available" | "downloading" | "ready" | "error",
 *   version: string,
 *   percent: number,
 *   autoDownload: boolean,
 * }} UpdateState
 */

/**
 * Reads whether updates download by themselves (on unless the user turned it off).
 * @param {string} file Settings file.
 * @returns {boolean} The choice.
 */
function readAutoDownload(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).autoDownload !== false;
  } catch {
    return true;
  }
}

/**
 * Checks that a downloaded update was signed with Yzo's key: finds which release file it is (by its
 * SHA-512 in latest.yml), downloads that file's ".sig" and verifies it.
 * @param {import("electron-updater").UpdateDownloadedEvent} info Downloaded update.
 * @returns {Promise<boolean>} True when the signature is valid.
 */
async function isUpdateSigned(info) {
  if (PUBLIC_KEYS.length === 0 || !info.downloadedFile) return false;
  const sha512 = await sha512File(info.downloadedFile);
  const entry = info.files?.find((file) => file.sha512 === sha512);
  if (!entry) return false;
  const fileName = path.posix.basename(new URL(entry.url, "https://x/").pathname);
  // The name carries the version: an older signed installer cannot pass for this one.
  if (!decodeURIComponent(fileName).includes(info.version)) return false;
  const response = await net.fetch(`${RELEASES_URL}/v${encodeURIComponent(info.version)}/${fileName}.sig`, {
    signal: AbortSignal.timeout(SIGNATURE_TIMEOUT_MS),
  });
  if (!response.ok) return false;
  const signature = (await response.text()).slice(0, 200);
  return isSignatureValid(decodeURIComponent(fileName), sha512, signature, PUBLIC_KEYS);
}

/**
 * Lets a checked update install when Yzo quits. electron-updater only sets this up when the download
 * ends, which is before the signature check: it is done here instead.
 * @param {import("electron-updater").AppUpdater} updater Updater.
 */
function enableInstallOnQuit(updater) {
  updater.autoInstallOnAppQuit = true;
  if (process.platform === "darwin") {
    // Hands the update to Squirrel.Mac, which installs it on quit.
    require("electron").autoUpdater.checkForUpdates();
  } else {
    /** @type {any} */ (updater).addQuitHandler?.();
  }
}

/**
 * Creates the updater.
 * @param {object} options Wiring provided by the main process.
 * @param {(state: UpdateState) => void} options.onChange Tells every window's UI about a new state.
 * @param {string} options.profile Profile folder holding the choice of automatic updates.
 * @param {boolean} [options.readOnly] Private instance: the choice is shown but not saved.
 * @returns {{
 *   state(): UpdateState,
 *   start(): void,
 *   check(): Promise<UpdateState>,
 *   download(): Promise<UpdateState>,
 *   install(): boolean,
 *   setAutoDownload(enabled: boolean): UpdateState,
 * }}
 */
function createUpdater({ onChange, profile, readOnly = false }) {
  const settingsFile = path.join(profile, SETTINGS_FILE);
  /** @type {UpdateState} */
  let state = { status: app.isPackaged ? "idle" : "dev", version: app.getVersion(), percent: 0, autoDownload: readAutoDownload(settingsFile) };
  /** @type {import("electron-updater").AppUpdater | null} */
  let updater = null;

  /**
   * Moves to a new state and tells the UI.
   * @param {Partial<UpdateState>} change Fields that change.
   */
  const set = (change) => {
    state = { ...state, ...change };
    onChange(state);
  };

  /** Whether the downloaded update's signature was checked and is valid. */
  let verified = false;

  /** Whether a found update is on its way or waiting: checks then leave it alone. */
  const pending = () => state.status === "available" || state.status === "downloading" || state.status === "ready";

  /**
   * Loads electron-updater on first use (installed builds only) and follows its events.
   * @returns {import("electron-updater").AppUpdater | null} Updater, or null in development.
   */
  const load = () => {
    if (!app.isPackaged) return null;
    if (updater) return updater;
    updater = require("electron-updater").autoUpdater;
    updater.autoDownload = state.autoDownload;
    // Installing on quit is only turned on once the update's signature is checked.
    updater.autoInstallOnAppQuit = false;
    updater.on("checking-for-update", () => {
      if (!pending()) set({ status: "checking" });
    });
    updater.on("update-not-available", () => set({ status: "upToDate", version: app.getVersion(), percent: 0 }));
    updater.on("update-available", (info) => set({ status: state.autoDownload ? "downloading" : "available", version: info.version, percent: 0 }));
    updater.on("download-progress", (progress) => {
      // Many events per second: the UI only needs whole percents.
      const percent = Math.floor(progress.percent);
      if (percent !== state.percent || state.status !== "downloading") set({ status: "downloading", percent });
    });
    updater.on("update-downloaded", (info) => {
      verified = false;
      set({ status: "downloading", version: info.version, percent: 100 });
      isUpdateSigned(info)
        .catch(() => false)
        .then((valid) => {
          if (!valid) {
            console.error(`Update ${info.version} refused: its signature is missing or invalid.`);
            set({ status: "error", percent: 0 });
            return;
          }
          verified = true;
          enableInstallOnQuit(updater);
          set({ status: "ready", version: info.version, percent: 100 });
        });
    });
    updater.on("error", (error) => {
      console.error("Update failed:", error?.message ?? error);
      // A failed later check does not hide an update that is ready to install.
      if (state.status !== "ready") set({ status: "error", percent: 0 });
    });
    return updater;
  };

  /**
   * Looks for an update (a found one downloads by itself when automatic updates are on). Does nothing
   * while one is available, on its way or ready.
   * @returns {Promise<UpdateState>} State once the check is done.
   */
  const check = async () => {
    const current = load();
    if (!current || pending()) return state;
    try {
      await current.checkForUpdates();
    } catch {
      // Reported by the "error" event.
    }
    return state;
  };

  return {
    state: () => state,
    start() {
      if (!app.isPackaged) return;
      void check();
      setInterval(() => void check(), CHECK_INTERVAL_MS).unref();
    },
    check,
    /**
     * Downloads an available update (automatic updates off).
     * @returns {Promise<UpdateState>} State once the download started or failed.
     */
    async download() {
      if (!updater || state.status !== "available") return state;
      set({ status: "downloading", percent: 0 });
      updater.downloadUpdate().catch(() => {
        // Reported by the "error" event.
      });
      return state;
    },
    /**
     * Quits and installs the downloaded update, then restarts Yzo.
     * @returns {boolean} False when no update is ready.
     */
    install() {
      if (state.status !== "ready" || !updater || !verified) return false;
      // Let the IPC reply go out before the app quits.
      setImmediate(() => updater?.quitAndInstall(false, true));
      return true;
    },
    /**
     * Turns automatic updates on or off (kept across restarts). Turning them on downloads an update
     * already found.
     * @param {boolean} enabled New choice.
     * @returns {UpdateState} New state.
     */
    setAutoDownload(enabled) {
      if (!readOnly) {
        try {
          fs.writeFileSync(settingsFile, JSON.stringify({ autoDownload: enabled }));
        } catch (error) {
          console.error("Update choice not saved:", error);
        }
      }
      if (updater) updater.autoDownload = enabled;
      set({ autoDownload: enabled });
      if (enabled && state.status === "available") void this.download();
      return state;
    },
  };
}

module.exports = { createUpdater };
