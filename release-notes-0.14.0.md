## Yzo 0.14.0

Popups are under control: sites can no longer open windows behind your back, and a popup always shows which site it really is.

### Highlights

- **Pop-up blocker.** A site can only open a window or a tab right after you click or press a key, one per click. A blocked popup shows a notice with "Always allow on this site".
- **Popups show their real site.** The title bar of a popup (such as a "Sign in with…" window) shows its site, never a title chosen by the page, so a fake sign-in window cannot pass for Google's or your bank's.
- **Fullscreen notice in popups too.** A popup that goes full screen shows the same "<site> is full screen" notice as a tab.
- **Client certificates stay private.** A site asking for a client certificate no longer gets one silently: Yzo asks, with "Don't send" as the default.

### Also

- Every release now starts Yzo on Windows, macOS and Linux before it is published, so a build that does not open never reaches you.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
