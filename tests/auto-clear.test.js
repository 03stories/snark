import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../features/auto-clear.js';

const hour = 3600_000;
const data = {};
function storage(name) {
  return {
    get: async (keys) => Object.fromEntries([].concat(keys).map((key) => [key, structuredClone(data[name][key])])),
    set: async (values) => { Object.assign(data[name], structuredClone(values)); },
  };
}

let tabs;
let closed;
beforeEach(() => {
  const now = Date.now();
  data.local = { tree: [], archive: [], archiveMigrated: true };
  data.session = { sessionStart: now - 48 * hour, pinLinks: { reference: 5 } };
  data.sync = { features: { autoClear: { archiveAfter: '0' } } };
  tabs = Array.from({ length: 8 }, (_, index) => {
    const id = index + 1;
    return { id, groupId: -1, url: `https://example.test/${id}`, title: `Tab ${id}`, lastAccessed: now - 36 * hour };
  });
  Object.assign(tabs[1], { active: true });
  Object.assign(tabs[2], { pinned: true });
  Object.assign(tabs[3], { audible: true });
  Object.assign(tabs[5], { groupId: 41 });
  Object.assign(tabs[6], { lastAccessed: now - 2 * hour });
  Object.assign(tabs[7], { url: 'chrome://newtab/' });
  closed = [];
  globalThis.chrome = {
    storage: { local: storage('local'), session: storage('session'), sync: storage('sync') },
    tabs: { query: async () => tabs, remove: async (ids) => { closed.push(...ids); } },
  };
});

test('auto-clear archives idle tabs and preserves active, audible, pinned, and recently used tabs', async () => {
  await run();
  assert.deepEqual(closed, [1, 6, 8]);
  assert.deepEqual(data.local.archive.map((tab) => tab.title), ['Tab 1', 'Tab 6']);
});

test('auto-clear honors the session and enablement clocks', async () => {
  data.session.sessionStart = Date.now() - hour;
  await run();
  assert.deepEqual(closed, []);
  data.session.sessionStart = Date.now() - 48 * hour;
  data.sync.features.autoClear.enabledAt = Date.now();
  await run();
  assert.deepEqual(closed, []);
});

test('auto-clear can skip grouped tabs and can be turned off', async () => {
  data.sync.features.autoClear.includeGrouped = false;
  await run();
  assert.deepEqual(closed, [1, 8]);
  closed.length = 0;
  data.sync.features.autoClear.enabled = false;
  await run();
  assert.deepEqual(closed, []);
});
