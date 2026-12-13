## Yzo 0.15.1

Sign-in and payment buttons work again everywhere, and the pop-up blocker gets smarter about ads.

### Fixes

- **"Sign in with…" buttons inside frames work again.** When a sign-in or payment button lives in another site's frame (Google, PayPal and many others do this), clicking it could not open its window: the pop-up blocker did not see clicks there.

### Security

- **Ads can no longer piggyback on your clicks.** A click on a page only lets the part of the page you clicked open a window: an ad's frame elsewhere on the page cannot open a popup anymore.
- **Extension pages stay private.** A website can no longer open an extension's internal pages (its settings or dashboard) in a new tab, only the pages the extension makes available to websites, as in Chrome.
- **Extension popups are protected too.** Windows opened from an extension's popup get the same pop-up blocker and malware checks as other windows.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
