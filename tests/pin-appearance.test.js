import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { tabFixture } from './tab-fixture.js';
import { applyCommand, diffChanges, undo } from '../core/agent-ops.js';
import { buildSnapshot } from '../core/agent-snapshot.js';
import { X_ACCESS, isXHome } from '../core/pin-appearance.js';
import { init } from '../features/pin-appearance.js';

const work = { id: 'work', type: 'folder', parent: null, title: 'Work' };
const x = { id: 'x', type: 'pin', parent: 'work', title: 'Home / X', url: 'https://x.com/home' };

test('the undo journal compares saved appearance data by value', () => {
  const before = { ...x, appearance: { page: x.url, rules: [{ selector: 'body', declarations: { color: 'red' } }] } };
  const after = structuredClone(before);
  assert.deepEqual(diffChanges([before], [after], [], []).modified, []);
  after.appearance.rules[0].declarations.color = 'blue';
  assert.deepEqual(diffChanges([before], [after], [], []).modified.map(({ before, after }) => [before, after]), [[before, after]]);
});

test('Agent background updates are pin-scoped, appear in the snapshot, and can be undone', async () => {
  const { local } = tabFixture({ local: { tree: [work, x, { ...x, id: 'other', url: 'https://example.test/' }] } });
  const update = (id, background) => ({ op: 'update', id, background });
  const command = (id, background) => ({ ops: [update(id, background)] });
  await assert.rejects(applyCommand(command('other', 'deep-blue')), /x\.com\/home/);
  await assert.rejects(applyCommand(command('x', 'red')), /deep-blue/);
  const folder = { id: 'folder', type: 'folder', parent: 'work', title: 'Sources' };
  local.tree.push(folder);
  await assert.rejects(applyCommand(command('folder', 'deep-blue')), /only pins/);

  await applyCommand({ id: 'paint', ...command('x', 'deep-blue') });
  const snapshot = buildSnapshot({
    tree: local.tree, groups: [], tabs: [], links: {}, cfg: {}, windowId: 1,
  });
  assert.equal(snapshot.spaces[0].items[0].background, 'deep-blue');
  assert.equal(snapshot.spaces[0].items[1].background, undefined);
  await applyCommand({ id: 'reset', ...command('x', null) });
  assert.equal(local.tree[1].background, null);
  await undo('reset');
  assert.equal(local.tree[1].background, 'deep-blue');
  await undo('paint');
  assert.equal(local.tree[1].background, undefined);
  assert.ok(!isXHome('not a URL'));
});

test('only linked X Home tabs receive CSS, including after opening or navigating the pin', async () => {
  const tabs = [{ id: 11, url: x.url }, { id: 12, url: x.url }];
  const { local, session } = tabFixture({
    local: { tree: [work, { ...x, background: 'deep-blue' }] },
    session: { pinLinks: { x: 11 } },
    tabs,
  });
  const calls = [];
  let allowed = false;
  let failRemoval = false;
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  chrome.permissions = { contains: async () => allowed, onAdded: event() };
  chrome.runtime = { onInstalled: event() };
  chrome.storage.onChanged = event();
  chrome.tabs.query = async ({ url }) => {
    assert.deepEqual(url, X_ACCESS.origins);
    return tabs;
  };
  chrome.scripting = {
    async insertCSS({ target, css, origin }) {
      assert.match(css, /#071d3a/);
      assert.equal(origin, 'USER');
      calls.push(['apply', target.tabId]);
    },
    async removeCSS({ target }) {
      if (failRemoval) throw new Error('Tab went away');
      calls.push(['remove', target.tabId]);
    },
  };
  init();

  chrome.runtime.onInstalled.emit();
  await settle();
  assert.deepEqual(calls.splice(0), []);

  allowed = true;
  chrome.permissions.onAdded.emit({});
  chrome.permissions.onAdded.emit({ origins: ['https://other.test/*'] });
  await settle();
  assert.deepEqual(calls.splice(0), []);
  chrome.permissions.onAdded.emit(X_ACCESS);
  await settle();
  assert.deepEqual(calls.splice(0), [['remove', 11], ['remove', 12], ['apply', 11]]);

  tabs[0].url = 'https://x.com/explore';
  await chrome.tabs.onUpdated.emit(11, { url: tabs[0].url }, tabs[0]);
  await settle();
  assert.deepEqual(calls.splice(0), [['remove', 11]]);

  tabs[0].url = x.url;
  await chrome.tabs.onUpdated.emit(11, { status: 'complete' }, tabs[0]);
  await settle();
  assert.deepEqual(calls.splice(0), [['remove', 11], ['apply', 11]]);

  await chrome.tabs.onUpdated.emit(11, { status: 'loading' }, tabs[0]);
  await chrome.tabs.onUpdated.emit(30, { status: 'complete' }, { url: 'https://other.test/' });
  await chrome.tabs.onUpdated.emit(31, { status: 'complete' }, {});
  await settle();
  assert.deepEqual(calls.splice(0), []);

  session.pinLinks = { x: 12 };
  chrome.storage.onChanged.emit({ pinLinks: {} }, 'session');
  await settle();
  assert.deepEqual(calls.splice(0), [['remove', 11], ['remove', 12], ['apply', 12]]);

  local.tree[1].background = null;
  chrome.storage.onChanged.emit({ tree: {} }, 'local');
  chrome.storage.onChanged.emit({ favorites: {} }, 'local');
  chrome.storage.onChanged.emit({ features: {} }, 'sync');
  chrome.storage.onChanged.emit({ activeSpace: {} }, 'session');
  await settle();
  assert.deepEqual(calls.splice(0), [['remove', 11], ['remove', 12]]);

  failRemoval = true;
  chrome.storage.onChanged.emit({ tree: {} }, 'local');
  await chrome.tabs.onUpdated.emit(99, { status: 'complete' }, tabs[0]);
  await settle();
  assert.deepEqual(calls, []);
});
