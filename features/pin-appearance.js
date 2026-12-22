// Reconcile styles even when the sidebar is closed, including after Agent folder edits.
import * as T from '../core/tree.js';
import { SITE_APPEARANCES, X_ACCESS, X_ORIGIN, hasDeepBlue, isXHome, siteAppearanceFor } from '../core/pin-appearance.js';

const css = `
  body, #react-root, main, [data-testid="primaryColumn"], [data-testid="sidebarColumn"] {
    background-color: #071d3a !important;
  }
  :is(div, span, a):is([style^="color: rgb(15, 20, 25)"], [style*="; color: rgb(15, 20, 25)"]) {
    color: #edf4ff !important;
  }
  :is(div, span, a):is([style^="color: rgb(83, 100, 113)"], [style*="; color: rgb(83, 100, 113)"]) {
    color: #a6b8cf !important;
  }
`;

async function reconcile(tabId) {
  if (!(await chrome.permissions.contains(X_ACCESS))) return;
  // Query all open X tabs only when a stored pin or link changes.
  const [tree, links, tabs, stored] = await Promise.all([
    T.getTree(), T.getLinks(),
    tabId == null ? chrome.tabs.query({ url: X_ACCESS.origins }) : [await chrome.tabs.get(tabId)],
    chrome.storage.local.get(SITE_APPEARANCES),
  ]);
  const site = siteAppearanceFor(stored[SITE_APPEARANCES], X_ORIGIN);
  const styled = new Set(tree.filter((pin) => !site?.rules && hasDeepBlue(pin) && !T.isArchived(tree, pin.id))
    .map((pin) => links[pin.id]));
  await Promise.all(tabs.map(async (tab) => {
    const injection = { target: { tabId: tab.id }, css, origin: 'USER' };
    // Styles survive same-document navigation. Remove the previous copy before applying again.
    try {
      await chrome.scripting.removeCSS(injection);
      if (styled.has(tab.id) && isXHome(tab.url)) await chrome.scripting.insertCSS(injection);
    } catch {
      // The tab may close or navigate away between querying and scripting.
    }
  }));
}

export function init() {
  let queue = Promise.resolve();
  const schedule = (tabId) => {
    queue = queue.then(() => reconcile(tabId)).catch(() => {});
  };
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if ((change.url || change.status === 'complete') && tab.url?.startsWith('https://x.com/')) schedule(id);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if ((area === 'local' && (changes.tree || changes[SITE_APPEARANCES])) || (area === 'session' && changes.pinLinks)) schedule();
  });
  chrome.permissions.onAdded.addListener((permissions) => {
    if (permissions.origins?.includes(X_ACCESS.origins[0])) schedule();
  });
  chrome.runtime.onInstalled.addListener(() => schedule());
}
