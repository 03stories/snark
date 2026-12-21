import { checkAppearanceSelector, pageKey } from '../core/pin-appearance.js';

export function normalizeViewer(viewer) {
  if (viewer === null) return null;
  return {
    rowSelector: checkAppearanceSelector(viewer?.rowSelector),
    linkSelector: checkAppearanceSelector(viewer?.linkSelector),
  };
}

export async function findViewerTab(source) {
  if (!pageKey(source?.url) || !Number.isInteger(source.splitViewId) || source.splitViewId < 0) return null;
  const tabs = await chrome.tabs.query({ windowId: source.windowId, splitViewId: source.splitViewId });
  const peer = tabs.find((tab) => tab.id !== source.id && tab.index > source.index);
  const peerUrl = peer?.pendingUrl || peer?.url;
  return pageKey(peerUrl) && new URL(peerUrl).origin === new URL(source.url).origin ? peer : null;
}

export async function openViewerLink(sender, applied, href) {
  const viewer = applied?.viewer;
  if (!viewer || sender.frameId !== 0 || sender.documentId !== applied.documentId
      || pageKey(sender.url) !== viewer.page || typeof href !== 'string' || !pageKey(href)) return false;

  const source = await chrome.tabs.get(sender.tab.id).catch(() => null);
  if (pageKey(source?.url) !== viewer.page) return false;
  const destination = new URL(href);
  if (destination.origin !== new URL(source.url).origin || destination.username || destination.password) return false;
  const peer = await findViewerTab(source);
  if (!peer || peer.id !== viewer.tabId) return false;
  await chrome.tabs.update(peer.id, { url: destination.href });
  return true;
}

// Installed in the main frame's isolated world, only while the configured split is available.
export function configureViewer(viewer) {
  globalThis.snarkViewer?.();
  if (!viewer || location.origin + location.pathname !== viewer.page) return false;
  const marker = 'data-snark-viewer-selected';
  const action = 'a, button, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="link"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="tab"]';
  let selected;
  let selection = 0;

  function open(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.metaKey
        || event.ctrlKey || event.shiftKey || event.altKey || !chrome.runtime?.id
        || location.origin + location.pathname !== viewer.page || !(event.target instanceof Element)) return;
    const row = event.target.closest(viewer.rowSelector);
    if (!row) return;
    const link = row.querySelector(viewer.linkSelector);
    if (!(link instanceof HTMLAnchorElement) || !link.hasAttribute('href') || link.hasAttribute('download')) return;
    const control = event.target.closest(action);
    if (control && control !== row && control !== link && row.contains(control)) return;
    const destination = new URL(link.href);
    if (destination.origin !== location.origin || destination.username || destination.password) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const request = ++selection;
    chrome.runtime.sendMessage({ target: 'appearance-viewer', href: destination.href }).then((reply) => {
      if (request !== selection || !reply?.opened) return;
      selected?.removeAttribute(marker);
      selected = row.isConnected ? row : [...document.querySelectorAll(viewer.rowSelector)]
        .find((candidate) => candidate.querySelector(viewer.linkSelector)?.href === destination.href);
      selected?.setAttribute(marker, '');
    }).catch(() => {});
  }

  document.addEventListener('click', open, true);
  globalThis.snarkViewer = () => {
    selection++;
    document.removeEventListener('click', open, true);
    selected?.removeAttribute(marker);
    delete globalThis.snarkViewer;
  };
  return true;
}
