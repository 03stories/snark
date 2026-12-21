# Snark privacy policy

_Last updated: November 10, 2026_

Snark is a Chrome extension that organizes your tabs into spaces, pinned tabs, folders and favorites
in Chrome's side panel. It is built to work entirely on your own computer.

## The short version
- **No account, no analytics, no ads, no servers.** Snark has no backend. The developer never receives your data.
- Everything Snark saves stays **in your browser** (Chrome's extension storage) or in a **folder you choose**.
- Nothing is sold or shared, and nothing is used for anything except the features described here.

## What Snark reads
To show and organize your tabs, Snark reads the **titles, URLs and icons of your open tabs** and your
**tab groups**. Page inspection is available when you start **Customize Design**. Two shortcut features place something on the page you're on, only
after you press their shortcut, and never read the page:
- the **"Copied URL" toast**, a small label that disappears after a moment;
- the **Search Snark box** (⌘K / Ctrl+Shift+K), shown over the page in a frame that belongs to the
  extension. It filters Snark's own data on your device and is removed when you close it or pick a result. The
  page can't see what you type or what it shows.

When you choose **Customize Design** and allow access to the site, Snark writes a structural page snapshot
to your Agent folder, including element selectors, layout details and selected computed styles.
The inspector omits page text, form values, embedded frames and scripts. Focused inspection results
are kept in the folder's `processed/` history. The extension stores appearance drafts and saved rules locally
and applies them at the chosen scope: the linked pin, the site's pages, or an individual page on a styled site.

If you enable **Auto-skip skippable ads**, Snark checks the player controls on YouTube watch pages and
presses the Skip ad button when it is available. The preference is stored locally with the design.
Snark does not save or send what ads you see.

## What Snark stores, and where
In Chrome's extension storage, on your computer:
- your spaces, folders, pinned tabs (title, URL and any saved appearance) and favorites
- the Archive (items you put away, and recently closed tabs)
- remembered site icons for pages you've opened
- your settings
- your most recent search picks, so search can suggest them

Chrome may sync your **settings** (not your pins) across your signed-in Chrome browsers via Chrome Sync,
if you use it.

## Optional features that involve something outside the extension
- **Web results in Search Snark.** Selecting the Google result opens a tab with your query sent to
  Google. Selecting a typed web address opens that site in a tab. Snark does not send queries as you
  type or save web actions in its recent picks.
- **Site icons.** For pages you've opened, Snark shows the site's own icon, which your browser loads from
  that site, just as the page itself does. No other data is sent.
- **Google favicon lookup (off by default).** If you turn on "Fill in icons for sites you haven't opened
  yet", Snark asks Google's public favicon service for the icon of a site you haven't opened yet. That
  request includes the site's domain name (for example `example.com`), but no full URLs or other data.
- **Agent folder (off until you set it up).** If you connect a folder, Snark writes a copy of your spaces,
  pins, favorites and the titles/URLs of open tabs to `state.json` in that folder, and reads command files
  that you, or a program you run, put there. The folder is on your computer and stays under your control.
- **Backup / Export.** Creates a JSON file in your Downloads folder when you ask. It goes nowhere else.

## Your control
- Turn features on or off in Snark's settings (⚙).
- Disconnect the agent folder at any time (⚙ → Agent folder → Disconnect).
- Removing the extension deletes everything it stored in Chrome. Files you exported, and your agent
  folder, stay where you put them.

## Contact
Questions or concerns: open an issue on the project's GitHub repository.
