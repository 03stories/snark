import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../core/archive.js';
import { tabFixture } from './tab-fixture.js';

test('closing archives URLs before Chrome removes tabs and ignores new or blank pages', async () => {
  const { tabs, local } = tabFixture({ tabs: [
    { id: 1, url: 'https://first.test/', title: 'First' },
    { id: 2, url: 'https://second.test/' },
    { id: 3, url: 'chrome://newtab/' },
    { id: 4 },
  ] });
  await A.archiveAndClose([]);
  await A.addToArchive([]);
  assert.equal('archive' in local, false);
  await A.archiveAndClose(tabs);
  assert.deepEqual(tabs, []);
  assert.deepEqual(local.archive.map((x) => x.title), ['First', 'https://second.test/']);
  await A.archiveAndClose([{ id: 5, title: 'Already closed', url: 'https://racing.test/' }]);
  assert.equal(local.archive[0].title, 'Already closed');
});

test('bulk archiving preserves source, skips missing URLs and retains only the newest 100 entries', async (t) => {
  const { local } = tabFixture();
  t.mock.method(Date, 'now', () => 1234);
  const entries = Array.from({ length: 100 }, (_, i) => ({ url: 'https://example.test/' + i }));
  await A.addToArchive(entries);
  const first = { url: 'https://import.test/', source: 'Import', title: 'Saved' };
  await A.addToArchive([{}, first]);
  assert.equal(local.archive.length, 100);
  assert.deepEqual(local.archive[0], { ...first, closedAt: 1234 });
  assert.deepEqual(local.archive[99], { ...entries[98], title: entries[98].url, closedAt: 1234 });
});

test('restore reopens the selected entry in the requested window, forget and clear only edit history', async () => {
  const { local, tabs } = tabFixture();
  await A.addToArchive(['a', 'b', 'c'].map((id) => ({ title: id, url: 'https://' + id + '.test/' })));
  await A.restore(3, 4);
  await A.restore(1, 4);
  assert.deepEqual(local.archive.map((x) => x.title), ['a', 'c']);
  await A.forget(0);
  assert.deepEqual(local.archive.map((x) => x.title), ['c']);
  await A.clearArchive();
  assert.deepEqual(await A.getArchive(), []);
  assert.deepEqual(tabs, [{ id: 1, windowId: 4, url: 'https://b.test/' }]);
});
