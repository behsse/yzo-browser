# Yzo

A desktop browser inspired by Arc, rebuilt "clean room" from an analysis of Arc for Windows. No Arc code, image or asset is copied: only observed behavior, data shapes and enumerations served as reference. The analysis notes stay local (`re/` folder, excluded from the repository).

Stack: Electron 45 in its [castLabs ECS](https://github.com/castlabs/electron-releases) build (Chromium + Widevine, like `ArcCore.dll`) · React 19 · TypeScript 7 · Vite 8 · Vitest 5.

## Features

| Feature | Details |
|---|---|
| Top bar | Like Arc: logo (app menu), sidebar toggle, back, forward, reload on the left; the current site in the middle (click to edit, link icon to copy, sliders for site settings); pinned extensions, the extensions panel, split view and window controls on the right. The bar moves the window. |
| Vertical sidebar | Favorites shared across spaces, pinned section, divider, "today" tabs. Resizable (180–420 px). |
| Spaces | Name, emoji, two-color gradient from Arc's palettes (pastel, muted, gray), light/dark/auto mode. Dock at the bottom of the sidebar. |
| Command bar | One input for URLs, search and switching to an open tab. Title + domain deduplication for Figma, Notion, GitHub… Remembers the result type picked for each query. |
| Scrollbars | Drawn over the pages (overlay), thin and rounded, shown while scrolling, dark on light sites and light on dark ones; sites that style their own scrollbars keep them. |
| Split view | 2 to 4 panes, side by side or stacked, draggable dividers, saved as a sidebar item. Drag a sidebar tab onto a page (or onto another tab in the sidebar) to split; each page gets an Arc-style bar in the site's color (navigation, address, a grip to drag the pane, the split controls menu, a cross to take the pane out of the split). |
| Windows | `Ctrl+N` (or New Window in the menus) opens another window. Spaces, pinned tabs and favorites are shared and synced live; each window has its own today tabs, selected tab, space and layout, and opens empty on the command bar. Closing a window while others stay open archives its today tabs; a relaunch brings back the oldest window's. A pinned tab or favorite lives in one window at a time and moves, without reloading, to the window that shows it; one already on screen elsewhere offers "Show here" and "Go to window". |
| Peek | Links that open a new window (`target=_blank`) show in a preview, with an "Open in a tab" button. |
| Archive | Closed or idle today tabs are archived and can be restored. Auto-archive delay: 1 h, 12 h (default), 24 h, 7 d, 30 d or never. |
| Folders | Create, rename, collapse, drag and drop, nesting. |
| Pinned tabs | Closing a pinned tab unloads it and brings it back to its original URL, like Arc. |
| Hidden sidebar and top bar | `Ctrl+S` hides the sidebar; it reappears when hovering the left edge. `Ctrl+Shift+S` (or the lock button) hides the top bar for a full-screen view; it slides down over the pages when the pointer reaches the top edge, and still moves the window (drag it, double-click to maximize). |
| Site panel | The sliders next to the address open a panel like Arc's: "Share URL", the tracking protection (with the number of requests it blocked on the page; click to turn it off or on for the site), and a footer with the connection ("Secure" opens the site's certificate in the system's certificate window on Windows and macOS), developer tools and "…" (clear the site's cache or cookies, all site settings). |
| Shield | Blocks ads and trackers like Brave, with Ghostery's adblocker engine (`@ghostery/adblocker-electron`, MPL-2.0) and the EasyList / EasyPrivacy family of lists: blocked requests and hidden ad slots. On for every site by default; the sites it is turned off for are kept in `userData/shield.json`. The compiled engine is cached in `userData/shield-engine.bin` and rebuilt from fresh lists once a week. |
| Browser menu | The "…" button: account, new tab, new window and private window, downloads, extensions, print, save page as, zoom (kept per site), full screen, settings, developer tools, help, quit. |
| Downloads | The download button lists this session's downloads with their progress, a folder button and a "…" menu (open, copy link, remove, Recycle Bin, pause, cancel); `yzo://downloads` keeps the history by day, with search. Files go to the folder chosen in the settings, or Yzo asks each time. |
| Settings | `yzo://settings/<section>` ("Settings" in the Yzo menu): account, search engine, tabs, downloads, about. |
| Extensions page | `yzo://extensions` ("Manage extensions" in the extensions panel): search, one card per extension with details, removal and an on/off switch; `yzo://extensions/<id>` shows, like Arc, its version, size, permission warnings, a pin to the toolbar, its options, Chrome Web Store page and source. Turned-off extensions are not loaded; "Allow in private browsing" lets one run in private windows. Choices in `userData/extension-settings.json`. |
| Yzo pages | `yzo://settings/sites/<site>` shows a site's settings in a tab (shield, connection, permissions, clearing cookies and cache). Yzo pages are drawn by the interface itself, not loaded as web pages. |
| Private browsing | The incognito button (next to reload) opens a private Yzo in its own process, like Zen: its tabs live in an in-memory session, so cookies, site storage, cache and history never reach the disk, and it starts from a fresh state that is never saved. No account, sync or Arc import there, and only the extensions allowed in private browsing (then the session is on disk in the throwaway profile and wiped when the window closes, since Electron cannot load extensions in an in-memory one). Private windows are near-black and the button stays lit there. |
| Chrome extensions | Install from the Chrome Web Store ("Add to Chrome" button, with a permission confirmation), automatic updates. The puzzle button opens the extensions panel: click an extension to open its popup, hover it and click the pin to show it in the top bar, right-click for options and removal, "+" to add more. Popups, badges, context menus and the tabs API (`chrome.tabs`) are supported. |
| Account and sync | Yzo account (sign in from the menu behind the logo): spaces, favorites, pinned tabs, folders and settings synced across computers, **end-to-end encrypted** (the server sees neither the password nor the data). Recovery key at sign-up, session kept in the system keychain. See [docs/sync.md](docs/sync.md). |
| Protected video (DRM) | Widevine through castLabs ECS: Spotify, Deezer, Prime Video, Disney+… Netflix and the strictest services also require production VMP signing (see "Distribution"). |
| Updates | Installed builds check GitHub Releases at startup and every 4 hours (`electron-updater`). An indicator next to the Yzo logo shows a new version: a ring that fills in violet while it downloads, then a full violet circle with a check that restarts Yzo on it when clicked. With "Update automatically" off (Settings > About, kept in `userData/update-settings.json`), a found version shows as the download arrow with a violet dot, and clicking it starts the download. Settings > About shows the same steps, and toasts tell when a version is found and when it is ready. Otherwise a downloaded update installs when Yzo quits. |
| Import from Arc | Yzo menu (logo) > "Import from Arc…": Arc's spaces (name, emoji), their pinned and today tabs, folders and split views, the favorites, and the extensions (installed from the Chrome Web Store) are added after a confirmation. Existing spaces are kept and Arc's files are only read. Windows (Arc from the Microsoft Store) and macOS. |
| Persistence | JSON state written atomically to the `userData` folder, with a `.bak` copy. |

## Shortcuts

They also work while a web page has focus: the main process intercepts them before the page.

| Shortcut | Action |
|---|---|
| `Ctrl+T` | New tab (command bar) |
| `Ctrl+L` | Edit the active tab's address |
| `Ctrl+W` | Close / archive (unload if pinned) |
| `Ctrl+Shift+T` | Reopen the last archived tab |
| `Ctrl+D` | Pin / unpin |
| `Ctrl+S` | Show / hide the sidebar |
| `Ctrl+Shift+S` | Lock / hide the top bar |
| `Ctrl+Shift+=` | Add a split view pane |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+1` … `Ctrl+9` | Go to space N |
| `Ctrl+R`, `F5` | Reload |
| `Alt+←` / `Alt+→` | Back / forward |
| `Ctrl+Shift+C` | Copy the URL |
| `Ctrl+Shift+K` | Archive all today tabs |
| `Ctrl+Alt+N` | New folder |
| `Ctrl+Y` | Archive and settings |
| `Ctrl+Shift+I`, `F12` | Page developer tools |
| `Ctrl+N` | New window |
| `Ctrl+Shift+N` | New private window |
| `Ctrl+J` | Downloads |
| `Ctrl+P` | Print the page |
| `Ctrl+=`, `Ctrl+-`, `Ctrl+0` | Zoom in, zoom out, actual size |
| `Ctrl+Shift+Q` | Quit |

The full table lives in [shared/shortcuts.json](shared/shortcuts.json), shared by the UI and the main process.

## Getting started

Requirements: Node.js 24 and pnpm 9.

```bash
pnpm install
```

If the Electron binary was not downloaded during install (no `node_modules/electron/dist` folder):

```bash
node node_modules/electron/install.js
```

`pnpm dev`, `pnpm build` and `pnpm start` first generate `electron/preload.generated.cjs` (UI preload + extension icon support) through `pnpm preload`.

Sync uses the official server `https://yzo-browser-backend.vercel.app` by default in packaged builds and the local server `http://127.0.0.1:3100` in development (private `yzo-cloud` repository), unless `YZO_SYNC_URL` is set. The address can also be changed in the Account panel, "Server" section.

Development mode (Vite + Electron, hot reload of the UI):

```bash
pnpm dev
```

Development runs use their own profile (`%APPDATA%\Yzo Dev` on Windows, `Yzo Dev` next to the installed Yzo's on macOS and Linux), so they never share tabs, extensions, settings or the account with an installed Yzo. Pass `--user-data-dir` to use another folder.

Production build:

```bash
pnpm build
```

```bash
pnpm start
```

Checks:

```bash
pnpm typecheck
```

```bash
pnpm test
```

## Distribution

Installers are generated in `release/` by [electron-builder](https://www.electron.build/) (configuration in `package.json`, `build` key):

```bash
pnpm dist:win
```

```bash
pnpm dist:mac
```

```bash
pnpm dist:linux
```

| System | Formats | Architectures |
|---|---|---|
| Windows | NSIS installer (`Yzo-Setup-<version>.exe` for both architectures, `Yzo-Setup-<version>-<arch>.exe` per architecture) | x64, arm64 |
| macOS | DMG + ZIP (the ZIP is used for updates), hardened runtime | x64, arm64 |
| Linux | AppImage, .deb | x64 |

macOS can only be built on a Mac. The easiest path is pushing a tag: the [.github/workflows/release.yml](.github/workflows/release.yml) workflow builds all three systems into a draft GitHub release, then publishes it once every build succeeded, with `release-notes-<version>.md` (committed before tagging) as its text. Installed builds then pick it up. If a build fails (a macOS runner unavailable, for instance), the release stays a draft: re-run the failed job. Do not publish the draft by hand before every build finished: electron-builder does not upload to a published release, so its files would be missing.

```bash
git tag v0.6.0
```

```bash
git push origin v0.6.0
```

VMP signing (castLabs EVS, required for Netflix and the strictest services): create a free account with `python -m pip install castlabs-evs` then `python -m castlabs_evs.account signup`, and build with `YZO_VMP_SIGN=1`. In CI, set the `EVS_ACCOUNT_NAME` and `EVS_PASSWD` secrets. The `scripts/after-pack.cjs` (macOS, before code signing) and `scripts/after-sign.cjs` (Windows, after) hooks take care of it. Linux has no VMP.

Code signing (optional, avoids SmartScreen and Gatekeeper warnings): `CSC_LINK` / `CSC_KEY_PASSWORD` secrets (certificate), plus `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` for macOS (notarization, Apple Developer account). Without a certificate, Windows builds are unsigned and macOS builds get an ad-hoc signature.

The `build/icon.png` icon is generated by `pnpm icon` (`scripts/make-icon.mjs`).

## Architecture

```
electron/main.cjs        Frameless window, IPC, persistence, page policy (shortcuts, popups, context menu)
electron/views.cjs       One native WebContentsView per loaded tab (and for Peek): creation, layout, stacking, commands
electron/menu-popup.cjs  Popup menus in a transparent view above the pages (menu.html/js/css), so pages keep playing
electron/arc-import.cjs  Reads Arc's StorableSidebar.json, cached icons and extension list for "Import from Arc"
electron/favicon.cjs     Finds the icon of a site without opening it (tabs never loaded)
electron/extensions.cjs  Chrome extensions: Web Store, chrome.* APIs (tabs, actions, menus)
electron/account.cjs     Yzo account: server connection, session encrypted by the system keychain
electron/crypto.cjs      End-to-end encryption (scrypt, HKDF, AES-256-GCM, recovery key)
electron/updater.cjs     Updates of installed builds (electron-updater): checks, download progress, restart
electron/i18n.cjs        Translations for native menus and dialogs
electron/preload.cjs     Narrow window.yzo bridge (state, window, shortcuts, Peek)
src/sync/                Record projection, merging, sync loop (SyncProvider)
scripts/after-*.cjs      electron-builder hooks: castLabs EVS VMP signing (vmp.cjs)
scripts/build-preload.mjs Bundles the UI preload with extension icon support
shared/shortcuts.json    Shortcut table (UI + main process)
shared/locales/          UI translations, en.json (reference) and fr.json (UI + main process)
src/state/               Model (types.ts), tree operations (tree.ts), reducer, persistence, React store
src/lib/                 URL, command bar, themes, auto-archive, shortcuts, tab commands, i18n
src/ui/                  Top bar, sidebar, item tree, web area, panels, command bar, Peek, archive, space editor
```

The model follows the one observed in Arc's `StorableSidebar.json`. Every item lives in a flat table, linked by `parentId` and `childrenIds`:

- **containers**: favorites, and for each space a pinned section and a today section;
- **tabs**;
- **folders**;
- **split views**.

Every action goes through a pure reducer working on a copy; the previous state is never mutated.

The interface is translated into English and French. The language follows the system's (`app.getLocale()` in the main process, `navigator.language` in the UI); any language other than French falls back to English. Strings live in [shared/locales/](shared/locales/): to add a language, copy `en.json`, translate every value and register the file in `src/lib/i18n.ts` and `electron/i18n.cjs`. The tests fail when a locale misses a key or changes a `{placeholder}`.

Each loaded tab is a native `WebContentsView` managed by the main process ([electron/views.cjs](electron/views.cjs)). The UI only lays out empty placeholders (`ViewHost`) and sends their rectangles to the main process, which positions the pages there. The window is a frameless `BaseWindow` holding three kinds of views, bottom to top: the UI view, the tab views, then Peek and the popup menu ([electron/menu-popup.cjs](electron/menu-popup.cjs)). The UI view is transparent and its backdrop (the space gradient) has a rounded hole over each page (`src/lib/pageMask.ts`). When an overlay opens (command bar, floating sidebar, panels, Peek) or a divider is dragged, the UI view is stacked above the tab views: overlays are drawn over the live pages, so videos keep playing and nothing jumps when the overlay closes.

## Security

- UI: `contextIsolation`, `sandbox`, no `nodeIntegration`, strict CSP (`object-src`, `base-uri` and `form-action` set to `'none'`; the dev server's origins are removed from the production build). The UI never navigates and cannot embed a `<webview>`; only tab views load pages.
- Pages: created by the main process, without preload, sandboxed. Only `http(s)` and `about:blank` are allowed, on open as well as on navigation: no `file:`, `javascript:` or custom protocols. IDs, URLs and rectangles sent by the UI are validated.
- Popups (OAuth sign-ins): real windows sharing the tabs' session, same scheme rules. Their title bar shows the site, never the page's own title, and fullscreen in a popup gets the same notice as in a tab.
- Pop-up blocker: a page opens a window or tab only within 5 seconds of a click, tap, Enter or Space, one per input, and only from the frame the user acted in or one of its parents (a click on the page does not let an ad's iframe open windows; a sign-in button in another site's iframe can). Links and windows opened with `noreferrer` do not say which frame opened them: the click alone counts for them. Clicks are reported by a small preload in every frame (`electron/activation.preload.cjs`). Otherwise a notice offers to allow the site until Yzo quits. Windows opened from extension popups follow the same rules.
- Page dialogs: `alert()` and `confirm()` show Yzo's own dialog, which names the site ("example.com says"); from a site's second dialog, a box stops its dialogs on that page, so a scam page cannot lock the window with one dialog after another. Electron's dialogs are turned off (`disableDialogs`), so a page that gets the original functions back shows nothing.
- Leaving a page: a page that asks to keep the user (`beforeunload`) gets a "Leave site?" question when the user navigates away or reloads; closing its tab never asks.
- Address bar: a long host is cut at its start, so the site's own domain stays visible (`…verify-account.example.com`), also in popups' title bars.
- Extension pages: a site can only open those its extension declares web accessible for it (`electron/web-accessible.cjs`), as in Chrome.
- Client certificates: a site that asks for one gets nothing unless the user picks a certificate (Electron would send the first one of the system store).
- Identity: a standard Chrome user agent, with no mention of Electron.
- IPC channels only accept the UI as sender. State size and JSON are validated before writing.
- Ads and trackers are blocked by the shield (Ghostery's engine) unless the user turns it off for a site. Its lists are downloaded from Ghostery's GitHub repository.
- Certificates: Chromium verifies them as usual; Yzo only records the certificate each host presented, to show it on request.
- Site permissions are denied by default, except fullscreen, clipboard write, pointer lock and key system access (DRM).
- A corrupted or unknown state file is ignored at startup: the app starts from a fresh state instead of crashing.
- Cookies are encrypted on disk with the system keychain (DPAPI on Windows, Keychain on macOS, Secret Service on Linux), like Chrome's: another program cannot read the sessions from the `Cookies` file. Packaged builds flip Electron's fuses for this (`scripts/after-pack.cjs`); development runs use the stock binary and keep plaintext cookies in `%APPDATA%\Yzo Dev`.
- Packaged builds cannot be turned into a Node.js runtime (`ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `--inspect`), only load their own `app.asar`, and refuse to start if it was modified (integrity hash embedded at build time).
- Packaged builds refuse to start with switches that hand the browser to another program or weaken it: remote debugging (it reads every cookie in clear text), `--no-sandbox`, `--disable-web-security`, `--ignore-certificate-errors` and the like.
- Malware and phishing sites (in place of Chrome's Safe Browsing, which Electron lacks): every address a tab, popup, redirect or frame goes to is checked against the [malware-filter](https://gitlab.com/malware-filter) lists (URLhaus for malware, OpenPhish, PhishTank and IPThreat for phishing), downloaded twice a day and checked on the computer, so no address leaves it ([electron/safe-browsing.cjs](electron/safe-browsing.cjs)). A listed page does not load: the tab shows a warning with "Back to safety"; "I understand the risk" opens the site until Yzo quits. A listed download is cancelled, and so is any script, image or other request a page makes to a listed address, on every site (even where the shield is off).
- Downloads: files get the Mark of the Web on Windows (SmartScreen and Office's protected view rely on it) and the quarantine flag on macOS (Gatekeeper). Opening a program, script, installer, shortcut or a file that runs in the browser from the disk (`.html`, `.svg`, `.mht`…) from the downloads asks first. A page that starts several downloads in a row has to be allowed once.
- Updates: each installer, zip and AppImage of a release is signed with an Ed25519 key kept as the `YZO_UPDATE_SIGNING_KEY` repository secret (`scripts/sign-updates.cjs`), and Yzo installs an update only if its `.sig` matches one of the public keys it ships with ([electron/update-public-key.cjs](electron/update-public-key.cjs)): a file swapped on the release page is refused. `node scripts/update-signing-key.mjs` creates the key (the private half goes straight to the secret through the GitHub CLI and is never printed); the release workflow stops when the secret is missing.
- Release workflow: the write token is given to the publishing step only, never to dependency install scripts; the signing key is a secret of the protected `release` environment (`v*` tags only, owner approval for each run); the packaged app is started on every system before the release is published (`scripts/smoke-test.mjs`); actions pinned to a commit, dependencies installed and tested in a job with a read-only token, pinned castLabs EVS version.
- Favicons are fetched by the main process (public addresses only, redirects checked one by one, never to a local or private network address) and handed to the UI as `data:` images: the UI's CSP allows no remote image.
- Devices: WebHID, WebUSB, Web Serial and Web Bluetooth requests are refused, as is any permission check the site was not granted. Fullscreen shows a notice naming the site for a few seconds, so a page cannot pass for Yzo or the system.
- Extensions: a package whose manifest asks more than the install prompt showed is refused; an update that asks more is installed only if the user agrees. Store packages must carry a valid CRX3 signature (CRX2 is refused). Importing from Arc lists each extension with its permissions and can skip them.
- Extensions: only `https://chromewebstore.google.com` itself can ask to install one (the stock library also accepted look-alike hosts such as `chromewebstore.google.com.example.net`), and an extension's messages are checked against the extension that really sent them. Both fixes are pnpm patches in [patches/](patches/).

## Known limitations

- No Boosts, Easels or Little Arc. History and archive are not synced.
- Forgotten password: email recovery (Resend) is not wired yet; the recovery key can already decrypt the vault, but its screen is still to be built.
- The interface is available in English and French only, and follows the system language (there is no in-app language setting yet).
- Extensions: `chrome.runtime.onInstalled` does not fire under Electron; extensions that only create their context menus at that moment will have none. Chrome APIs not covered by Electron or `electron-chrome-extensions` remain unavailable.
- Arc's default shortcuts could not be extracted from the binary. The ones above follow Chromium's and Arc's public conventions.
- Without an EVS account, builds keep castLabs' development VMP signature: Netflix refuses playback.
- Cookies: Chrome 127+ on Windows adds App-Bound Encryption (a SYSTEM service that only decrypts for Chrome itself). Electron does not include it, so a program already running under your Windows account can still decrypt Yzo's cookies, as it could with Chrome before 127; copying the `Cookies` file to another computer gives nothing.
- Malware and phishing protection uses public lists updated twice a day, not Google Safe Browsing: very recent sites may not be listed yet.
- Private browsing: Chromium still writes its own files (GPU caches, local settings) to a throwaway profile under `userData/Private profiles/`, deleted the next time Yzo or a private window starts. Extensions allowed in private browsing need an on-disk session there; it is wiped when the window closes.
- Builds are unsigned until a certificate is provided: SmartScreen (Windows) and Gatekeeper (macOS) warn at install.

## License

Yzo is distributed under the [GNU GPL v3.0 or later](LICENSE). It notably uses [electron-chrome-extensions](https://github.com/samuelmaddock/electron-browser-shell) under GPL-3.0 and [electron-chrome-web-store](https://github.com/samuelmaddock/electron-browser-shell) under MIT.
