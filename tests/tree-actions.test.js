import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../core/tree.js';
import { tabFixture } from './tab-fixture.js';

const space = { id: 'work', type: 'folder', title: 'Work', parent: null, color: 'green' };
const folder = { id: 'docs', type: 'folder', title: 'Docs', parent: 'work' };
const pin = { id: 'spec', type: 'pin', parent: 'docs', title: 'Spec', url: 'https://spec.test/' };
const group = { id: 12, windowId: 1, title: 'Work', color: 'green' };
const tab = { id: 8, windowId: 1, groupId: 12, index: 3, url: 'https://spec.test/review' };

function workProfile() {
  return tabFixture({
    local: { tree: [space, folder, pin] },
    session: { pinLinks: { spec: tab.id } },
    groups: [{ ...group }],
    tabs: [{ ...tab }],
  });
}

test('first load migrates legacy pins exactly once, preserving IDs and defaulting missing colors', async () => {
  const { local } = tabFixture();
  assert.deepEqual(await T.getTree(), []);
  local.pins = [{ id: pin.id, title: pin.title, url: pin.url, group: 'Docs' }];
  const [root, saved] = await T.getTree();
  assert.equal(root.title, 'Docs');
  assert.equal(root.color, 'grey');
  assert.deepEqual(saved, { ...pin, parent: root.id });
  assert.equal('pins' in local, false);
  assert.deepEqual(await T.getTree(), [root, saved]);
});

test('a saved space without a color reopens its first pin in a grey group', async () => {
  const { groups } = tabFixture({ local: { tree: [{ ...space, color: undefined }, folder, pin] } });
  await T.openPin(pin.id, { windowId: 2, pinsAtTop: false });
  assert.deepEqual(groups, [{ id: 1, title: 'Work', color: 'grey', windowId: 2 }]);
});

test('queued edits keep earlier commits and skip a failed change without poisoning the queue', async () => {
  const { local } = tabFixture();
  const first = T.mutate((tree) => { tree.push(space); });
  const failed = T.mutate((tree) => {
    tree.pop();
    throw new Error('cancelled edit');
  });
  const last = T.mutate((tree) => [...tree, folder]);
  await Promise.all([first, assert.rejects(failed, /cancelled edit/), last]);
  assert.deepEqual(local.tree, [space, folder]);
});

test('opening a live pin focuses the tab in its window, returning to the saved URL only on request', async () => {
  const { tabs, local } = workProfile();
  const focus = [];
  chrome.windows.update = async (id, patch) => { focus.push([id, patch]); };
  await T.openPin(pin.id, { windowId: 2 });
  assert.equal(tabs[0].active, true);
  assert.equal(tabs[0].url, tab.url);
  assert.deepEqual(focus, [[1, { focused: true }]]);
  await T.openPin(pin.id, { usePinnedUrl: true, active: false });
  assert.equal(tabs[0].url, pin.url);
  assert.equal(focus.length, 1);
  tabs[0].url = tab.url;
  tabs[0].pendingUrl = pin.url;
  await T.openPin(pin.id, { usePinnedUrl: true, active: false });
  assert.equal(tabs[0].url, tab.url, 'a pending return must not restart navigation');
  assert.deepEqual(local.tree.at(-1), pin);
});

test('explicit URL replacement persists after navigation, reset, close, and reopen', async () => {
  const { tabs, local, session } = workProfile();
  await T.setPinUrlToCurrent(pin.id);
  assert.equal(local.tree.at(-1).url, tab.url);
  tabs[0].url = 'https://elsewhere.test/';
  await T.resetPin(pin.id);
  assert.equal(tabs[0].url, tab.url);
  await T.closePin(pin.id);
  assert.deepEqual(tabs, []);
  assert.deepEqual(session.pinLinks, {});
  await T.closePin(pin.id);
  await T.setPinUrlToCurrent(pin.id);
  await T.resetPin(pin.id);
  assert.equal(tabs.length, 0);
  const reopened = await T.openPin(pin.id, { windowId: 1 });
  assert.equal(reopened.url, tab.url);
  assert.equal(tabs[0].groupId, group.id);
  assert.equal(session.pinLinks.spec, reopened.id);
});

test('folder actions reopen stale links and nested pins in the background, leaving other tabs alone', async () => {
  const { local, session, tabs, moves } = workProfile();
  session.pinLinks.spec = 99;
  local.tree.push({ ...pin, id: 'other', url: 'https://other.test/' });
  const opts = { windowId: 1, pinsAtTop: false };
  await T.openFolder(folder.id, opts);
  await T.openFolder(pin.id, opts);
  assert.deepEqual(tabs.slice(1).map((t) => [t.url, t.active, t.groupId]), [
    [pin.url, false, group.id], ['https://other.test/', false, group.id],
  ]);
  assert.equal(session.pinLinks.spec, tabs[1].id);
  assert.deepEqual(moves, []);
  await T.closeFolder(folder.id);
  assert.deepEqual(tabs, [tab]);
  assert.deepEqual(session.pinLinks, {});
  assert.equal(T.pinsUnder(local.tree, folder.id).length, 2);
});

test('closing or ungrouping a tab that disappears still clears the session link', async (t) => {
  const { local, session } = workProfile();
  const gone = async () => { throw new Error('Already closed'); };
  t.mock.method(chrome.tabs, 'remove', gone);
  await T.closePin(pin.id);
  assert.deepEqual(session.pinLinks, {});
  assert.deepEqual(local.tree.at(-1), pin);
  await T.setLink(pin.id, tab.id);
  t.mock.method(chrome.tabs, 'ungroup', gone);
  await T.unpin(pin.id, { ungroup: true });
  assert.deepEqual(session.pinLinks, {});
  assert.deepEqual(local.tree, [space, folder]);
});

test('pinning ungrouped tabs creates one space, preserves tab titles and reuses the first saved root', async () => {
  const first = { ...tab, groupId: -1 };
  const second = { ...first, id: 9, title: 'Next', url: 'https://next.test/' };
  const { tabs, local, groups, session, moves } = tabFixture({ tabs: [first, second] });
  const a = await T.pinTab(first);
  const b = await T.pinTab(second, { pinsAtTop: false });
  const [root] = local.tree;
  assert.equal(root.title, 'Pinned');
  assert.equal(a.title, first.url);
  assert.equal(b.title, 'Next');
  assert.deepEqual(local.tree, [root, a, b]);
  assert.equal(a.parent, root.id);
  assert.equal(b.parent, root.id);
  assert.deepEqual(session.pinLinks, { [a.id]: first.id, [b.id]: second.id });
  assert.deepEqual(groups, [{ id: first.groupId, windowId: 1, title: 'Pinned', color: root.color }]);
  assert.equal(tabs[1].groupId, first.groupId);
  assert.deepEqual(moves, [{ ids: [first.id], index: 3 }]);
});

test('an unnamed group gets a single named space, and re-pinning moves the original pin', async () => {
  const { local, groups, tabs, session } = tabFixture({ groups: [{ ...group, title: '' }], tabs: [{ ...tab }] });
  const saved = await T.pinTab(tabs[0]);
  const [root] = local.tree;
  assert.equal(root.title, 'Untitled');
  assert.equal(groups[0].title, root.title);
  assert.equal(root.color, group.color);
  assert.deepEqual(await T.pinTab(tabs[0]), saved);
  const target = await T.newFolder(null, 'Other', 1);
  const moved = await T.pinTabAt(tabs[0], target);
  assert.equal(moved.id, saved.id);
  assert.equal(moved.parent, target);
  assert.equal(groups.find((g) => g.id === tabs[0].groupId).title, 'Other');
  await T.unpin(moved.id);
  assert.deepEqual(session.pinLinks, {});
  assert.equal(tabs.length, 1);
  assert.notEqual(tabs[0].groupId, -1);
  assert.equal(local.tree.length, 2);
});

test('unpin to Not in a space ungroups the live tab without closing it', async () => {
  const { tabs } = workProfile();
  assert.equal((await T.unpin(pin.id, { ungroup: true })).id, tab.id);
  assert.equal(tabs[0].groupId, -1);
});

test('ordering pins flattens nested folders and excludes unlinked tabs and other groups', async () => {
  const { local, session, tabs, moves } = workProfile();
  tabs.push({ ...tab, id: 9, index: 1 }, { ...tab, id: 10, index: 2 }, { ...tab, id: 11, groupId: 13 });
  local.tree.push({ ...pin, id: 'outside' }, { ...pin, id: 'next', parent: space.id });
  session.pinLinks = { next: 10, outside: 11, spec: 8 };
  await T.orderSpace(space.id, 1);
  assert.deepEqual(moves, [{ ids: [8, 10], index: 1 }]);
  assert.equal(tabs.at(-1).groupId, 13);
});

test('ordering skips vanished spaces, missing groups and closed pins, and tolerates Chrome refusing a move', async (t) => {
  const { session, moves } = workProfile();
  await T.orderSpace('gone', 1);
  await T.orderSpace(space.id, 2);
  session.pinLinks = {};
  await T.orderSpace(space.id, 1);
  assert.deepEqual(moves, []);
  const warn = t.mock.method(console, 'warn', () => {});
  await T.setLink(pin.id, tab.id);
  t.mock.method(chrome.tabs, 'move', async () => { throw new Error('Tabs busy'); });
  await T.orderSpace(space.id, 1);
  assert.match(warn.mock.calls[0].arguments[1].message, /Tabs busy/);
  assert.equal(session.pinLinks.spec, tab.id);
});

test('moving a folder regroups live descendants in their own window and skips stale or closed links', async () => {
  const { local, session, tabs, groups } = workProfile();
  local.tree.push({ ...pin, id: 'closed' }, { ...pin, id: 'stale' });
  session.pinLinks.stale = 999;
  const target = await T.ensureRoot('Personal', 'red', 2);
  await T.moveTo(folder.id, target, null, { windowId: 2, pinsAtTop: false });
  assert.deepEqual(groups.at(-1), { id: tabs[0].groupId, title: 'Personal', color: 'red', windowId: 1 });
  assert.equal(T.pinsUnder(local.tree, target).length, 3);
  assert.equal(tabs.length, 1);
});

test('creating a folder under a missing parent or a pin leaves the tree intact', async () => {
  const { local } = workProfile();
  assert.equal(await T.newFolder('removed'), undefined);
  assert.equal(await T.newFolder(pin.id), undefined);
  assert.deepEqual(local.tree, [space, folder, pin]);
});

test('deleting a nested folder promotes children, deleting a space releases links but keeps tabs', async () => {
  const { local, session, tabs } = workProfile();
  const subfolder = await T.newFolder(folder.id);
  assert.equal(T.byId(local.tree, subfolder).title, 'New folder');
  await T.moveTo(pin.id, subfolder, null, { windowId: 1 });
  await T.deleteFolder(subfolder);
  assert.deepEqual(local.tree, [space, folder, pin]);
  assert.deepEqual(session.pinLinks, { spec: tab.id });
  await T.deleteFolder(space.id);
  assert.deepEqual(local.tree, []);
  assert.deepEqual(session.pinLinks, {});
  assert.deepEqual(tabs, [tab]);
});

test('space edits update the matching live group only in its window', async () => {
  const { groups, local } = workProfile();
  await T.renameSpace(space.id, 'Studio', 1);
  await T.setSpaceColor(space.id, 'pink', 1);
  assert.deepEqual(groups[0], { ...group, title: 'Studio', color: 'pink' });
  await T.renameSpace(space.id, 'Office', 2);
  await T.setSpaceColor(space.id, 'yellow', 2);
  assert.deepEqual(local.tree[0], { ...space, title: 'Office', color: 'yellow' });
  assert.deepEqual(groups[0], { ...group, title: 'Studio', color: 'pink' });
  assert.equal(await T.findGroup(1, ''), undefined);
});

test('stale sidebar actions after deletion cannot disturb unrelated spaces or tabs', async () => {
  const { local, tabs, groups, session } = workProfile();
  await T.deleteFolder('missing');
  await T.renameSpace('missing', 'Wrong', 1);
  await T.setSpaceColor('missing', 'red', 1);
  await T.moveTo('missing', space.id);
  await T.openPin('missing');
  await T.resetPin('missing');
  assert.deepEqual(local.tree, [space, folder, pin]);
  assert.deepEqual(tabs, [tab]);
  assert.deepEqual(groups, [group]);
  assert.deepEqual(session.pinLinks, { spec: tab.id });
});
