## Yzo 0.13.0

A security release: Yzo now warns you about dangerous sites and files, and only installs updates signed by its own key.

### Highlights

- **Malware and phishing protection.** Every address is checked on your computer against public lists of dangerous sites (URLhaus, OpenPhish, PhishTank), updated twice a day. A dangerous page shows a warning instead of loading, with "Back to safety". No address is sent anywhere.
- **Safer downloads.** Downloaded files are marked as coming from the internet, so SmartScreen, Office and Gatekeeper check them. Opening a downloaded program, script or installer asks first, and a site that starts several downloads in a row needs your permission once. Files from known malware sites are not downloaded.
- **Signed updates.** Yzo only installs an update whose signature matches its own key: a file replaced on the release page is refused.
- **Safer extensions.** An extension that asks for more permissions than the install prompt showed is refused, an update that asks for more needs your approval, and Chrome Web Store packages must carry a valid signature. Importing from Arc lists each extension with its permissions and can leave them out.

### Also

- Fullscreen shows a short notice naming the site, so a page cannot pretend to be Yzo or Windows.
- WebHID, WebUSB, Web Serial and Web Bluetooth are refused.
- Favicons are loaded by Yzo itself, never from your local network.
- The release workflow and build tools are hardened and updated.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
