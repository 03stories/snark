# Product tests

Use the product behavior in the [README](../README.md), the [changelog](../CHANGELOG.md), and the [agent guide template](../core/agent-templates.js) when adding or reviewing a requirement. Every new or changed behavior should have a test with an observable expected result. Update the corresponding row here so reviewers can find the test.

## Automated checks

`npm test` runs the dependency-free Node suite. For browser tests and coverage, install the locked dependencies with `npm ci` and run `npx playwright install chromium`. GitHub Actions runs the ordinary suites and the coverage check on PRs, pushes to main and release tags before building the ZIP.

| Command | When to use it |
| --- | --- |
| `npm test` | Check data rules and Chrome API interactions with controlled inputs. |
| `npm run test:browser` | Run the source extension in disposable Chromium profiles with local page fixtures. |
| `npm run coverage` | Run both suites against a fresh instrumented copy and enforce the full coverage requirement. |
| `npm run coverage -- tests/tree.test.js tests/browser/sidebar.test.js` | Investigate selected files. A partial run still fails on test errors and writes to `coverage/partial/`. Only a full run checks thresholds. |

### Reading the coverage report

Open `coverage/full/index.html` and select a file to see uncovered source locations. The same directory contains `lcov.info`, `coverage-final.json` and `coverage-summary.json`. CI uploads it as **snark-coverage**, including on a failed coverage check.

The [coverage runner](../tools/coverage.mjs) and [packager](../tools/package.mjs) share the [runtime file list](../tools/runtime-files.mjs). Istanbul starts every shipped JavaScript module at zero, including modules no test imports. It combines counters from Node, extension documents and the service worker. Each file must cover every line of executable code, statement, function and branch that Istanbul measures. The check compares counts before rounding. Tests, development tools, the feature template and static assets are outside that scope. Neither instrumentation nor reports enter the ZIP.

### Writing reliable tests

- Assert an observable result, including failure and cancellation paths when they matter. Use controlled doubles for worker shutdown, permission denials and failed API calls.
- Use the [browser fixture](../tests/browser/fixture.js) for a disposable profile. Wait for UI changes with locators. Use `pollChrome(panel, predicate, arg)` for asynchronous Chrome API checks so each result is awaited before deciding whether to retry.
- Browser collection reads live documents and workers at teardown. Use `reloadPanel(panel)` to save coverage before reloading. For self-closing UI, also exercise the action in a page that stays available for inspection, as in the [search tests](../tests/browser/search.test.js).
- A covered line only proves it executed. Use the native checks below for real prompts, OS shortcuts and Chrome UI.

### Product coverage

| Product area | Automated evidence | Native or manual checks |
| --- | --- | --- |
| Spaces and colors | [Sidebar flows](../tests/browser/sidebar.test.js) cover creating a space, unused colors, adopting a Chrome group, renaming it, and activating its tab. [Tree tests](../tests/tree.test.js) cover exhausting the palette and sibling order. | 1 |
| Live grouping and tab order | [Sidebar flows](../tests/browser/sidebar.test.js) verify that moving a live pin into another Chrome group moves its saved pin, and that opening a folder's pins places them in the group in saved order. | 1 |
| Saved pins and navigation | [Sidebar flows](../tests/browser/sidebar.test.js) cover the fixed saved URL, current title, returning to the saved URL, reopening a closed pin, duplicate, and open in window. | 2 |
| Folders and drag-and-drop | [Folder state](../tests/folder-state.test.js) covers session reset and window independence. [Sidebar flows](../tests/browser/sidebar.test.js) cover initial collapse, reopening, creating children, opening and closing all pins in a folder, deletion with contents, nesting a pin, moving it between spaces, and pinning and unpinning a live tab by dragging. [Tree tests](../tests/tree.test.js) cover order and cycle prevention. | 2, 3 |
| Favorites | [Sidebar flows](../tests/browser/sidebar.test.js) cover adding from a pin, opening a Chrome-pinned tab, closing and removing a favorite, reordering, and a shared row across spaces. [Agent operations](../tests/agent.test.js) cover adding without duplicates and updating saved favorites. | 3 |
| Today and auto-clear | [Workflow tests](../tests/browser/workflows.test.js) cover clearing Today while keeping the active tab, opening the single Archive, and restoring a closed tab. [Auto-clear tests](../tests/auto-clear.test.js) cover elapsed time, exclusions, and disabling grouped cleanup. | 1 |
| Archive | [Sidebar flows](../tests/browser/sidebar.test.js) verify archiving and exact-position restore. [Workflow tests](../tests/browser/workflows.test.js) cover the retention toggle and confirmation before clearing. [Archive tests](../tests/archive-folder.test.js) cover retention expiry, ordering, migration, fallback restore, and undo. | 3 |
| Search | [Search tests](../tests/search.test.js) cover ranking, highlighting, and distinguishing web addresses from Google queries. [Search launcher tests](../tests/search-launcher.test.js) cover overlay injection, timeouts, privileged pages, and popup reuse. [Workflow tests](../tests/browser/workflows.test.js) cover the backdrop in forced dark mode, web actions in the original browser window, selecting saved pins with the arrow keys, nested reveal, and refusal to reuse the launch ticket. | 4 |
| Toolbar and keyboard shortcuts | [Copy URL tests](../tests/copy-url.test.js) cover URL selection, optional tracking removal, and feedback delivery. [Sidebar flows](../tests/browser/sidebar.test.js) exercise Chrome tab duplication from the menu. | 4 |
| Backups and compatibility | [Backup tests](../tests/backup.test.js) cover malformed and older backups, settings, replacement, and resetting live links. [Workflow tests](../tests/browser/workflows.test.js) cover downloading and requiring confirmation before import. [Tree tests](../tests/tree.test.js) cover migration from legacy pins. | 5 |
| Agent folder and command engine | [Snapshot tests](../tests/agent-snapshot.test.js) cover spaces, unpinned tabs, pins, favorites, and Archive. [Agent tests](../tests/agent.test.js) cover scaffolding and preserving edits, command processing, atomicity, errors, retries, moves, archives, favorites, and undo conflicts. | 6 |
| Extension packaging | CI validates syntax and imports, verifies the changelog entry against the manifest, runs tests, and builds the store ZIP. | 5 |

### Additional regression checks

- [Background commands](../tests/background.test.js) cover startup, installation, per-window shortcut routing, stale ports and failure isolation. [Group pin tests](../tests/group-pins.test.js) and [tree actions](../tests/tree-actions.test.js) check live grouping, ordering, missing tabs and folder creation after a parent disappears.
- [Sidebar commands](../tests/browser/commands.test.js) cover appearance, order, saved URL edits, Chrome pins, split fallback, archive ages and destructive confirmations. [Panel state](../tests/browser/panel-state.test.js) covers restoration, stale actions, storage failures, concurrent edits and resizing.
- [Drag tests](../tests/browser/drop.test.js) check drop position, rejected targets, hover switching, Archive and Favorites. Closing a tab during a drag must leave no new pin, favorite or archived tab. [Favorite tests](../tests/favorites.test.js) and [closed tab tests](../tests/archive.test.js) verify storage and matching rules.
- [Search UI](../tests/browser/search.test.js) and [sidebar reveals](../tests/browser/reveal.test.js) check focus, keyboard and pointer selection, dismissed searches, failed picks, result highlighting and worker reconnection.
- [Settings and agent flows](../tests/browser/agent.test.js) check backup cancellation, permission recovery, notices and partial undo. [Host tests](../tests/agent-host.test.js) and [offscreen tests](../tests/offscreen.test.js) check command delivery, clipboard errors, polling and snapshot updates. [Agent tests](../tests/agent.test.js) check retries after failed writes, switching folders and the 1,000 item limit across operations and paths.

## Native Chrome checks

Run the applicable checks in the unpacked extension on a separate Chrome profile before releasing. Record the Chrome version, platform, and result. These checks cover native UI, platform bindings, and permission prompts outside the automated browser harness.

1. **Space appearance and live grouping.** Create two named Chrome groups with multiple tabs. Swipe between their sidebar pages and verify the theme blends. Change a space's emoji, theme, and group color, reorder it, and confirm they persist after reload. Activate a tab in each group, switch spaces, and verify Snark returns to the last tab and collapses the other group. Try Chrome New Tab, the sidebar New Tab, and a restored tab. With joining enabled each should join the current group, and with it off a Chrome New Tab should stay ungrouped. Verify that opening several pins puts them first in sidebar order, then disable pinned ordering and confirm Snark stops moving them. Remove a disposable space and verify the confirmation appears before any pins disappear.
2. **Pin and folder commands.** Rename a pin, explicitly edit its saved URL, and replace that URL with the current page. Close and reopen the pin and verify it opens the new saved URL. Use Open in Split on Chrome 155 or newer and verify the copy appears beside the original. On older Chrome verify the command is disabled. Use Open all and Close all on a nested folder and on a space, then move and rename the folder. Verify that Unpin keeps the live tab open.
3. **Remaining drop targets, favorites, and Archive.** Drag a Today tab into the tree, then back to Today, and verify its pin is removed while its group stays. Repeat with Not in a space and check the tab leaves the group. Hover over a space icon while dragging and verify Snark switches to its page without committing the move until the drop. Drag an open tab into Favorites, navigate it, replace the favorite URL, and verify it opens locally in a second window. Confirm an unrelated Chrome-pinned tab appears dimmed. Archive a folder and a loose tab by dropping them onto Archive, then verify separate Put away and Closed tabs entries and that Escape returns to spaces.
4. **Native toolbar and shortcuts.** Click the toolbar icon to open the panel, and use the registered sidebar shortcut to toggle it. After choosing Chrome's left-side setting, check that the panel opens on the left. Check Search on a normal page, a restricted Chrome page, and from the sidebar with the current platform bindings. Verify keyboard focus, arrows and Escape, opening a result with Enter, revealing with the modifier, and opening the sidebar when needed. Verify that a regular web page no longer receives the registered search key. Assign ⌘D on macOS and verify that it duplicates the focused tab. Invoke Copy URL on a web page and a restricted page and check the clipboard, toast, and fallback badge.
   From both the in-page Search overlay and the sidebar's Search window, type `example.com` and press Enter. It opens in a new tab in the original Chrome window. Enter a phrase to check the same behavior for a Google result. Type the title of a saved pin, press ↓ to select it, then Enter to open the pin and highlight it in the sidebar.
5. **Backup and store package.** In a disposable profile, import a sample backup, verify settings and saved data, and reattach a matching open tab by URL. Try pasting a backup and cancelling before confirming. Load the release ZIP's unpacked folder and verify the store name, toolbar entry, and sidebar startup. The source tree's DEV badge should appear only on the development copy.
6. **Agent permission and background processing.** Connect an empty local directory through the picker and check the generated guide, schema, inbox, and snapshot. Close the sidebar, write a valid command in the inbox, and verify a result in processed and updated state. Reopen the sidebar, undo the command from the notice, and verify the change in state. Restart Chrome, reconnect the folder through its permission prompt, and verify command processing resumes.
