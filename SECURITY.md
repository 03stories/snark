# Security

## Reporting a problem
Please report security issues privately using GitHub's **"Report a vulnerability"** option (the
Security tab of this repository), not a public issue. Include steps to reproduce if you can.

## Design notes
- **No remote code.** Everything Snark runs ships in the extension package. The only network
  requests it makes directly are for site icons, and Google's favicon service is only contacted when
  you turn that option on. Selecting a typed web address or Google result opens an HTTP(S) tab.
- **Site access.** The Copy URL toast and the Search Snark box use `activeTab`, which applies to
  the current tab after you press the shortcut. **Customize page** requests optional access to the selected
  site. The packaged inspector runs in the main document's isolated world. The Agent folder receives a
  bounded structural inspection, and the browser applies validated visual CSS declarations for that session.
  Saved styles apply to the selected pin, exact hostname, or page path within that hostname.
  The optional Viewer mapping uses packaged code to follow a same-origin link after a trusted click
  or arrow-key press. Snark validates the sender document and either updates a same-origin right pane
  or creates one next to the inbox.
- **Search page.** `search/search.html` is web-accessible so it can be shown over the page you're on.
  It renders nothing unless the background script opened it, using a one-time token, so other sites
  can't embed it to show your data.
- **HTML is escaped.** Titles, URLs and notes are escaped before they're put into the sidebar's HTML.
- **Agent folder trust model.** If you connect an agent folder, any program that can write to that
  folder can change your Snark data: add, move, rename or archive pins and spaces. Safeguards:
  - you pick the folder explicitly, and can disconnect it at any time
  - commands only accept `http(s)` links (no `javascript:`, `file:` or `data:` URLs)
  - commands are all or nothing, every change is logged in `activity.log`, and each one can be undone
  - commands are only processed while Chrome is running and the folder is connected. A hidden
    offscreen page holds the folder; it exists only while an agent folder is connected.

  Only connect a folder that you, and programs you trust, can write to.
