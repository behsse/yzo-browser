## Yzo 0.15.2

Links to other sites open again, and pages can no longer trap you with dialogs.

### Fixes

- **Links that open a new tab work again.** Since 0.15.1, many links to other sites (those marked `noreferrer`) were blocked as popups even when you clicked them.
- **Leaving a page that holds unsaved changes.** Reloading or typing a new address on such a page did nothing; Yzo now asks "Leave site?".

### Security

- **Dialogs say who is talking.** `alert()` and `confirm()` boxes name the site that shows them instead of "Yzo", and from a site's second dialog you can stop all of its dialogs: fake "your PC is infected" pages can no longer lock the window with one box after another.
- **The real domain stays visible.** A long address is cut at its start, not its end, in the address bar and popup titles, so `accounts.google.com.verify-….example.com` shows `….example.com`.

The full list is in the [CHANGELOG](https://github.com/behsse/yzo-browser/blob/main/CHANGELOG.md).
