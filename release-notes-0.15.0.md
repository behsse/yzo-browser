## Yzo 0.15.0

Yzo moves to Electron 45, keeping its Chromium engine within the versions that still get security fixes.

### Highlights

- **Electron 45.** Yzo now runs on Electron 45 (castLabs build with Widevine, so streaming services keep working). Electron only patches its last three major versions, and Electron 43 was about to stop receiving security fixes.
- **Account session ready for what comes next.** Your Yzo account session is now stored with the operating system's newer keychain API. Sessions saved by earlier versions are read as before, nothing to do.

### Also

- Client certificate requests made to Yzo's own connections (updates, malware lists, site icons) never send a certificate.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
