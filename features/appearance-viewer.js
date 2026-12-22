import { checkAppearanceSelector, pageKey } from '../core/pin-appearance.js';

export function normalizeViewer(viewer) {
  if (viewer === null) return null;
  return {
    rowSelector: checkAppearanceSelector(viewer?.rowSelector),
    linkSelector: checkAppearanceSelector(viewer?.linkSelector),
  };
}

function isSplit(tab) {
  return Number.isInteger(tab?.splitViewId) && tab.splitViewId >= 0;
}

export function canCreateViewerTab(source) {
  return !!pageKey(source?.url) && !isSplit(source) && typeof chrome.tabs.createSplit === 'function';
}

export async function findViewerTab(source) {
  if (!pageKey(source?.url) || !isSplit(source)) return null;
  const tabs = await chrome.tabs.query({ windowId: source.windowId, splitViewId: source.splitViewId });
  const peer = tabs.find((tab) => tab.id !== source.id && tab.index > source.index);
  const peerUrl = peer?.pendingUrl || peer?.url;
  if (peer && (!peerUrl || peerUrl === 'about:blank')) return peer;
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
  if (peer) {
    await chrome.tabs.update(peer.id, { url: destination.href });
  } else if (canCreateViewerTab(source)) {
    await chrome.tabs.create({
      windowId: source.windowId, index: source.index + 1, splitWithTabId: source.id,
      active: false, url: destination.href,
    });
  } else return false;
  return true;
}

// Installed in the main frame's isolated world when Snark can route a row into a split.
export function configureViewer(viewer) {
  globalThis.snarkViewer?.();
  if (!viewer || location.origin + location.pathname !== viewer.page) return false;
  const marker = 'data-snark-viewer-selected';
  const action = 'a, button, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="link"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="tab"]';
  let selected;
  let selectedHref;
  let selection = 0;

  function linkFor(row) {
    const link = row.querySelector(viewer.linkSelector);
    if (!(link instanceof HTMLAnchorElement) || !link.hasAttribute('href') || link.hasAttribute('download')) return null;
    const destination = new URL(link.href);
    return destination.origin === location.origin && !destination.username && !destination.password ? link : null;
  }

  function select(row, href) {
    selected?.removeAttribute(marker);
    selectedHref = href;
    selected = row?.isConnected ? row : [...document.querySelectorAll(viewer.rowSelector)]
      .find((candidate) => linkFor(candidate)?.href === href);
    selected?.setAttribute(marker, '');
  }

  function open(row, link, event) {
    const previous = { row: selected, href: selectedHref };
    const request = ++selection;
    event.preventDefault();
    event.stopImmediatePropagation();
    select(row, link.href);
    if (event.type === 'keydown') row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    chrome.runtime.sendMessage({ target: 'appearance-viewer', href: link.href }).catch(() => null).then((reply) => {
      if (request === selection && !reply?.opened) select(previous.row, previous.href);
    });
  }

  function accepts(event) {
    return event.isTrusted && !event.defaultPrevented && !event.metaKey && !event.ctrlKey
      && !event.shiftKey && !event.altKey && chrome.runtime?.id && event.target instanceof Element
      && location.origin + location.pathname === viewer.page;
  }

  function clickRow(event) {
    if (!accepts(event) || event.button !== 0) return;
    const row = event.target.closest(viewer.rowSelector);
    const link = row && linkFor(row);
    if (!link) return;
    const control = event.target.closest(action);
    if (control && control !== row && row.contains(control)
        && !(control instanceof HTMLAnchorElement && control.href === link.href)) return;
    open(row, link, event);
  }

  function stepRow(event) {
    if (!accepts(event) || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
        || event.target.closest(`${action}, [role="textbox"], [role="combobox"], [role="dialog"], [role="menu"], [role="listbox"]`)) return;
    const rows = [...document.querySelectorAll(viewer.rowSelector)]
      .filter((row) => row.getClientRects().length && linkFor(row));
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const current = rows.findIndex((row) => row === selected || linkFor(row).href === selectedHref);
    const row = current >= 0 ? rows[current + step] : (step > 0 ? rows : rows.reverse()).find((candidate) => {
      const bounds = candidate.getBoundingClientRect();
      return bounds.bottom > 0 && bounds.top < innerHeight;
    });
    if (row) open(row, linkFor(row), event);
  }

  document.addEventListener('click', clickRow, true);
  document.addEventListener('keydown', stepRow, true);
  globalThis.snarkViewer = () => {
    selection++;
    document.removeEventListener('click', clickRow, true);
    document.removeEventListener('keydown', stepRow, true);
    selected?.removeAttribute(marker);
    delete globalThis.snarkViewer;
  };
  return true;
}
