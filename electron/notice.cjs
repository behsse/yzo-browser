// Short notices drawn by Yzo above a window's pages ("example.com is in full screen", "Popup
// blocked"): a small view without JavaScript, on top of everything, that a page cannot cover or
// imitate from inside its own area. A notice can carry one link-like action; its click is caught by
// the main process (the view navigates to a placeholder address that never loads).
const { WebContentsView } = require("electron");

const DEFAULT_MS = 4000;
const WIDTH = 520;
const HEIGHT = 44;
/** Address the action link points to; never loaded. */
const ACTION_URL = "https://yzo-notice.invalid/action";

/**
 * Escapes text for the notice's HTML.
 * @param {string} text Raw text (site names come from pages).
 * @returns {string} Safe HTML text.
 */
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Builds the notice page.
 * @param {string} text Message.
 * @param {string} [actionLabel] Label of the action link, if any.
 * @returns {string} data: URL.
 */
function noticePage(text, actionLabel) {
  const action = actionLabel ? `<a href="${ACTION_URL}">${escapeHtml(actionLabel)}</a>` : "";
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}
div{box-sizing:border-box;height:100%;display:flex;align-items:center;justify-content:center;gap:14px;padding:0 18px;border-radius:12px;
background:rgba(24,24,28,.92);color:#fff;font:500 14px system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap}
span{overflow:hidden;text-overflow:ellipsis}a{color:#8ab4f8;flex:none}</style>
<div><span>${escapeHtml(text)}</span>${action}</div>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

/**
 * Creates the notice of one window.
 * @param {() => Electron.BaseWindow | null} getWindow Window the notice belongs to.
 * @returns {{
 *   show(text: string, options?: { actionLabel?: string, onAction?: () => void, ms?: number }): void,
 *   hide(): void,
 *   place(): void,
 * }} Notice controller.
 */
function createNotice(getWindow) {
  /** @type {Electron.WebContentsView | null} */
  let view = null;
  let timer = null;

  const hide = () => {
    clearTimeout(timer);
    timer = null;
    if (!view) return;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    view = null;
  };

  const place = () => {
    const win = getWindow();
    if (!view || !win || win.isDestroyed()) return;
    const { width } = win.getContentBounds();
    const noticeWidth = Math.min(WIDTH, Math.max(0, width - 32));
    view.setBounds({ x: Math.round((width - noticeWidth) / 2), y: 24, width: noticeWidth, height: HEIGHT });
    win.contentView.addChildView(view);
  };

  return {
    show(text, { actionLabel, onAction, ms = DEFAULT_MS } = {}) {
      hide();
      const win = getWindow();
      if (!win || win.isDestroyed()) return;
      view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
      view.setBackgroundColor("#00000000");
      // Nothing loads from the notice: its only link runs the action.
      view.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === ACTION_URL && onAction) {
          hide();
          onAction();
        }
      });
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.loadURL(noticePage(text, onAction ? actionLabel : undefined)).catch(() => {});
      place();
      timer = setTimeout(hide, ms);
    },
    hide,
    place,
  };
}

module.exports = { createNotice, noticePage };
