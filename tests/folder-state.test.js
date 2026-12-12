import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadExpandedFolders, saveExpandedFolders } from '../sidepanel/folder-state.js';

function newSession() {
  const values = {};
  return {
    get: async (key) => ({ [key]: structuredClone(values[key]) }),
    set: async (entries) => { Object.assign(values, structuredClone(entries)); },
  };
}

test('folders start collapsed and reopening the sidebar restores expansions for its window only', async () => {
  globalThis.chrome = { storage: { session: newSession() } };
  const folders = await loadExpandedFolders(1);
  assert.equal(folders.size, 0);

  folders.add('parent');
  folders.add('nested');
  folders.add('archive:old-folder');
  await saveExpandedFolders(1, folders);

  assert.deepEqual(await loadExpandedFolders(1), folders);
  assert.equal((await loadExpandedFolders(2)).size, 0);

  // Chrome resets session storage on restart, even if the window identifier is reused.
  chrome.storage.session = newSession();
  assert.equal((await loadExpandedFolders(1)).size, 0);
});

test('an unavailable session store leaves folders collapsed without blocking changes', async () => {
  const fail = async () => { throw new Error('session ended'); };
  globalThis.chrome = { storage: { session: { get: fail, set: fail } } };
  assert.deepEqual(await loadExpandedFolders(1), new Set());
  await assert.doesNotReject(saveExpandedFolders(1, new Set(['docs'])));
});
