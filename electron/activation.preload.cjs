// Runs in every frame of the tabs' session (pages, iframes, popups), in its isolated world: tells the
// main process when the user really clicks, taps or types in this frame, for the pop-up blocker
// (electron/main.cjs). Electron's own input event only sees the main frame, not a sign-in button in
// another site's iframe. Events a page creates itself (isTrusted false) do not count.
const { ipcRenderer } = require("electron");

/**
 * Reports a real user action. Synchronous: a page opens its window in the same click, and the window
 * request travels on another channel, so the report must reach the main process first. Only clicks,
 * taps, Enter and Space (keys that press buttons and follow links) are reported, so typing is not slowed.
 * @param {Event} event DOM event.
 */
function reportActivation(event) {
  if (event.isTrusted) ipcRenderer.sendSync("page:activation");
}

window.addEventListener("pointerdown", reportActivation, { capture: true, passive: true });
window.addEventListener("touchend", reportActivation, { capture: true, passive: true });
window.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Enter" || event.key === " ") reportActivation(event);
  },
  { capture: true, passive: true },
);
