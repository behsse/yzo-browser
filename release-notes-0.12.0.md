## Yzo 0.12.0

A security release: your sessions on Google, Twitch and every other site are now encrypted on disk, like in Chrome.

### Highlights

- **Encrypted cookies.** Cookies are encrypted with the system keychain (DPAPI on Windows, Keychain on macOS, Secret Service on Linux). Another program on your computer can no longer copy Yzo's cookie file and reuse your sessions. Cookies saved by earlier versions keep working; new ones are encrypted.
- **No back doors into Yzo.** Installed Yzo refuses to start with remote debugging (which could read every cookie in clear text) or with switches that turn off the sandbox, web security or certificate checks. It can no longer be started as a Node.js runtime, and does not start if its files were modified.
- **Safer extensions.** Only the real Chrome Web Store can install or remove extensions, and every message from an extension is checked against the extension that really sent it.
- **Latest Chromium fixes.** Yzo now runs on castLabs Electron 43.8.13.

### Also

- The library that unpacks extensions is updated with fixes for malicious archives.
- Files left by a private window that crashed are deleted at the next start of Yzo.

To get the most out of this release, sign out and back in to the sites you care about once it is installed: their sessions are then only stored encrypted.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
