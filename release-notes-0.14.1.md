## Yzo 0.14.1

A security update that widens Yzo's malware protection and hardens how releases are built.

### Highlights

- **Malware protection covers what pages load.** A script, image or any other request to a known malware or phishing address is now cancelled, on every site, even where the shield is off.
- **More risky files ask before opening.** App Installer and Windows troubleshooter packages, cabinet files, Explorer command files, certificates, and pages or SVG images that would open from your disk now ask first when opened from the downloads.

### Also

- The interface's Content-Security-Policy is stricter and no longer mentions the development server in installed builds.
- The key that signs updates is now only available to release builds, after the owner approves each one.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
