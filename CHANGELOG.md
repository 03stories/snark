# Changelog

## Unreleased

- Enable **Auto-skip skippable ads** from the Design card anywhere on YouTube. Snark tries the native Skip button during playback and can focus it for Enter when automatic clicks have no effect.
- A site’s text-size slider can also resize matching text and rows in individual page designs.
- The Customize Site prompt asks for creative direction and guides agents toward live inspector choices. Draft-only choices keep the selected look when you save.
- Site looks can include switches, sliders, and dropdowns that you can tweak directly in the sidebar. The site appearance switch now shows its state visually.
- Choose **Customize Design** from a tab or the collapsed Design card. The agent handles where changes apply, and **Save design** keeps your preview.
- Choose **Customize page** on an open pin to share a structural page inspection with your Agent folder. Snark autosaves your preview as a draft and resumes it when you return to the pinned page. Choose **Save to pin** when you’re ready to keep the look.

## 1.4.5

- If a tab closes while you drag it, dropping it no longer leaves a stray pin, favorite, or Archive entry.
- Choosing **New folder inside** after the parent was deleted in another window no longer saves an inaccessible folder.
- Snark retries a failed agent snapshot write and writes the current snapshot when you switch folders.
- Agent commands now enforce the 1,000 new pin and folder limit across all operations, including folders created in a path. Split larger batches into separate command files.

## 1.4.4

- Type a web address or a Google query in Search Snark and press Enter to open it in a new tab. Press ↓ to choose a matching saved tab or other Snark result.
- Folders start collapsed when Snark starts. They stay open when you reopen the sidebar during the same Chrome session.
- Assign ⌘D to **Duplicate current tab** in Chrome’s extension shortcuts to duplicate the focused tab.
- New spaces automatically get a random unused color. When all nine colors are in use, Snark randomly reuses one.
- Removed keyboard shortcuts for copying a tab URL as Markdown, switching spaces, and pinning the current tab. You can still switch spaces and pin tabs from the sidebar.
- Search Snark keeps the page visible behind the in-page overlay when Chrome forces dark mode.

## 1.4.3

- When you browse away from a saved tab’s pinned URL, its row shows the saved pin followed by the current page. Click the saved pin to go back.

## 1.4.2

- **A simpler bottom bar:** 🗄 Archive on the left, your spaces centered, ＋ on the right.
- **🔍 Search and ⚙ Settings moved to the top right**, beside the space name (and on the Archive and Settings screens).

## 1.4.1

- **Search Snark is ⌘K** on Mac, everywhere: over the page, or as a centered window when you press it in the sidebar. Snark works out which one you meant. Windows and Linux keep Ctrl+Shift+K, because Ctrl+K is Chrome's search-the-web shortcut.
  - Existing installs may keep ⌘⇧K. Change it at `chrome://extensions/shortcuts`.
  - While it's ⌘K, websites don't receive ⌘K.
- Pressing the shortcut inside the search window closes it.

## 1.4.0 — Search, centered over the browser

- **Search Snark now opens centered over the page** you're on (⌘⇧K / Ctrl+Shift+K), with the page dimmed behind it, instead of inside the sidebar.
- **⌘K, / and 🔍 in the sidebar open it as a small window** centered over the browser window. Pages extensions can't draw on also get the window: New Tab, `chrome://` pages and the Web Store.
- **Picking a result opens the sidebar if it's closed** and shows the result there: its space, its folders expanded, scrolled to and highlighted.
- Recent picks are now kept in Snark's storage, so they're the same wherever search opens.

## 1.3.0 — ⌘K search

- **Search everything with ⌘K** (Ctrl+K) in the sidebar, **/**, or 🔍 in the bottom bar. It covers pins, folders, spaces, favorites, open tabs, the Archive and closed tabs. It matches titles, folder paths, URLs and notes, and forgives small typos.
- **↵ opens the result and shows it in the sidebar.** The sidebar jumps to its space, expands its folders, scrolls to it and highlights it. **⌘↵** only shows it.
- With nothing typed, the palette lists your recent picks and your spaces. It can also run a few actions: Open Settings, Open Archive, New space, Pin current tab.
- **New shortcut: ⌘⇧K / Ctrl+Shift+K ("Search Snark")** opens the sidebar straight into search from any page.

## 1.2.0 — The agent folder keeps working with the sidebar closed

- **Agent folder sync moved to the background.** A hidden offscreen page holds the folder and the background script applies commands. That page only exists while an agent folder is connected.
  - Commands dropped into `inbox/` are applied, and `state.json` stays current, **while the sidebar is closed**, as long as Chrome is running.
  - **Reconnect should only be needed once per Chrome restart**, not every time you open the sidebar. Chrome drops folder permission when an extension's last page closes; the hidden page keeps one open. This is experimental, so please report if it still asks.
- AGENTS.md v7 reflects this. Unedited copies upgrade automatically.

## 1.1.0

- **⌘B / Ctrl+B opens and closes the sidebar.** You can change it at `chrome://extensions/shortcuts`. While it's ⌘B, web apps don't receive ⌘B (bold).
- **Archive and Settings are their own screens**, opened from 🗄 and ⚙ in the bottom bar. Click again, press Esc, or pick a space to go back.
  - The Archive is no longer a page you swipe to.
  - Settings are no longer a popup.

## 1.0.0 — First public release

- **Spaces** you swipe between in Chrome's side panel. Each one is a Chrome tab group with its own icon, gradient theme and color. Switching brings back your last tab and folds the other spaces' groups away.
- **Pinned tabs** whose URL stays put while you browse, with Duplicate, Open in Split, and Open in Window.
- **Nested folders**, and drag and drop everywhere.
- **Favorites** shared across every space and window.
- **Today:** each space's unpinned tabs. New tabs join the space you're in.
- **Archive:** one place for put-away pins and folders, and for closed tabs. Items can be restored to where they came from, and the Archive empties on a timer you choose.
- **Auto-clear** of idle tabs (24 h by default).
- **Copy URL** (⌘⇧C / Ctrl+Shift+C), with a toast and optional tracking-parameter stripping.
- **Backup:** export to and import from JSON.
- **Agent folder:** a local folder where an AI agent or script can read `state.json` and send JSON commands. Commands are applied all or nothing, each one is logged, and it can be undone without touching your later edits.
- Privacy first: no account, no analytics, no servers. Google favicon lookups are off by default.
