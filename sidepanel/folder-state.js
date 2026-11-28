const keyFor = (windowId) => `expandedFolders:${windowId}`;

// Session storage keeps the sidebar's state if it closes, and clears it on restart.
export async function loadExpandedFolders(windowId) {
  const key = keyFor(windowId);
  const session = await chrome.storage.session.get(key).catch(() => ({}));
  return new Set(session[key] ?? []);
}

export function saveExpandedFolders(windowId, folders) {
  return chrome.storage.session.set({ [keyFor(windowId)]: [...folders] }).catch(() => {});
}
