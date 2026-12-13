// Runs in every frame of the tabs' session, in its isolated world: replaces the page's alert() and
// confirm() with Yzo's own dialogs (electron/main.cjs, "page:dialog"). Electron's dialogs show "Yzo"
// as their title, never the site, and offer no way to stop a page that shows one after another, which
// scam pages use to lock the browser. Electron's dialogs are turned off in tabs and popups
// (disableDialogs): a page that gets the original functions back gets no dialog at all.
const { contextBridge, ipcRenderer } = require("electron");

/**
 * Asks the main process to show a dialog for this frame and waits for the answer, as alert() and
 * confirm() block the page until the user answers.
 * @param {"alert" | "confirm"} kind Dialog asked.
 * @param {string} message Page's text.
 * @returns {boolean | null} Confirm's answer, or null for an alert.
 */
function askMainProcess(kind, message) {
  return ipcRenderer.sendSync("page:dialog", kind, message);
}

contextBridge.executeInMainWorld({
  func: (ask) => {
    const text = (value) => (value === undefined ? "" : String(value));
    // Same kind of property as the originals, so pages that wrap them keep working.
    const replace = (name, value) => Object.defineProperty(window, name, { value, writable: true, configurable: true, enumerable: true });
    replace("alert", function alert(message) {
      ask("alert", text(message));
    });
    replace("confirm", function confirm(message) {
      return ask("confirm", text(message)) === true;
    });
  },
  args: [askMainProcess],
});
