import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { init, apply, onInstalled } from '../features/group-pins.js';
import { tabFixture } from './tab-fixture.js';

const space = { id: 'w', title: 'Work', color: 'green', type: 'folder', parent: null };
const pin = { id: 'p', title: 'Saved', url: 'https://saved.test/', parent: 'w', type: 'pin' };
const group = { id: 5, title: 'Work', color: 'green', windowId: 1 };
const tab = { id: 1, windowId: 1, url: 'https://current.test/', groupId: 5, index: 0 };

function setup() {
  const state = tabFixture({
    sync: { features: { groupPins: {} } },
    local: { tree: [space, pin] },
    session: { pinLinks: { p: 1 } },
    tabs: [{ ...tab }, { ...tab, id: 2, groupId: -1 }],
    groups: [{ ...group }, { ...group, id: 6, title: 'Books', color: 'yellow' }],
  });
  const menu = {};
  const messages = [];
  chrome.runtime = {};
  chrome.contextMenus = {
    create(item) { Object.assign(menu, item); },
    update(id, changes, callback) { assert.equal(id, menu.id); Object.assign(menu, changes); callback(); },
    onClicked: { addListener(fn) { this.click = (id, tab) => fn({ menuItemId: id }, tab); } },
  };
  chrome.scripting = { executeScript: async ({ target, args }) => messages.push([target.tabId, ...args]) };
  init();
  return { ...state, menu, messages, config: state.sync.features.groupPins };
}

test('the pin menu follows preferences and only eligible tabs receive pin feedback', async () => {
  const { menu, config, messages, tabs, local } = setup();
  onInstalled();
  assert.deepEqual(menu, { id: 'pin-tab', title: 'Pin tab to sidebar', contexts: ['page', 'action'] });
  const { click } = chrome.contextMenus.onClicked;
  config.enabled = false;
  await apply(config);
  assert.equal(menu.visible, false);
  click(menu.id, tabs[1]);
  await setImmediate();
  config.enabled = true;
  await apply(config);
  assert.equal(menu.visible, true);
  click('different-action', tabs[1]);
  click(menu.id, {});
  await setImmediate();
  assert.deepEqual(messages, []);
  assert.equal(local.tree.length, 2);
  click(menu.id, tabs[1]);
  await setImmediate();
  assert.equal(local.tree.at(-1).url, tabs[1].url);
  assert.deepEqual(messages, [[2, 'Pinned to “Work”']]);
});

test('pin feedback stays generic if another window removes the space before Chrome finishes grouping', async (t) => {
  const { tabs, local, messages, config } = setup();
  config.pinsAtTop = false;
  t.mock.method(chrome.tabs, 'group', async () => { local.tree = []; });
  chrome.contextMenus.onClicked.click('pin-tab', tabs[1]);
  await setImmediate();
  assert.deepEqual(messages, [[2, 'Pinned to “sidebar”']]);
});

test('Chrome tab updates remember the live site and saved pin icon, and close releases only matching links', async () => {
  const { tabs, local, session } = setup();
  const favIconUrl = 'https://current.test/icon.png';
  await chrome.tabs.onUpdated.emit(1, { favIconUrl }, { ...tab, favIconUrl });
  await chrome.tabs.onUpdated.emit(2, { favIconUrl }, { ...tabs[1], url: 'https://other.test/', favIconUrl });
  assert.deepEqual(local.favicons, {
    'o:https://current.test': favIconUrl, 'u:https://saved.test/': favIconUrl, 'o:https://other.test': favIconUrl,
  });
  session.pinLinks.unrelated = 3;
  await chrome.tabs.onRemoved.emit(2);
  assert.deepEqual(session.pinLinks, { p: 1, unrelated: 3 });
  await chrome.tabs.onRemoved.emit(1);
  assert.deepEqual(session.pinLinks, { unrelated: 3 });
  assert.deepEqual(local.tree, [space, pin]);
});

test('an icon cache write failure leaves the saved pin intact', async (t) => {
  const { local } = setup();
  t.mock.method(chrome.storage.local, 'set', async () => { throw new Error('Quota exceeded'); });
  const favIconUrl = 'https://current.test/icon.png';
  await chrome.tabs.onUpdated.emit(1, { favIconUrl }, { ...tab, favIconUrl });
  assert.deepEqual(local, { tree: [space, pin] });
});

test('only moving a linked tab to a different named group creates a space and moves its pin', async () => {
  const { local, groups } = setup();
  groups.push({ ...group, id: 7, title: '' });
  for (const groupId of [-1, 5, 7]) await chrome.tabs.onUpdated.emit(1, { groupId });
  await chrome.tabs.onUpdated.emit(2, { groupId: 6 });
  assert.deepEqual(local.tree, [space, pin]);
  await chrome.tabs.onUpdated.emit(1, { groupId: 6 });
  const books = local.tree.find((item) => item.title === 'Books');
  assert.equal(books.color, 'yellow');
  assert.deepEqual(local.tree.find((n) => n.id === pin.id), { ...pin, parent: books.id });
});

test('group renames require one matching saved root, recoloring follows the group title', async () => {
  const { local, tabs, session } = setup();
  const update = (title, color) => chrome.tabGroups.onUpdated.emit({ ...group, title, color });
  await update('', 'pink');
  await update('Work', 'green');
  assert.deepEqual(local.tree[0], space);
  await update('Office', 'blue');
  assert.deepEqual(local.tree[0], { ...space, title: 'Office', color: 'blue' });
  await update('Office', 'pink');
  assert.equal(local.tree[0].color, 'pink');
  local.tree.push({ ...space, id: 'h', title: 'Home' }, { ...pin, id: 'q', parent: 'h' });
  session.pinLinks.q = 2;
  tabs[1].groupId = 5;
  await update('Mixed', 'red');
  assert.deepEqual(local.tree.filter((n) => n.type === 'folder').map((n) => n.title), ['Office', 'Home']);
});

// Chrome's native grouping can finish during the grace period. Supply each
// post-delay tab state directly and advance the timer without sleeping.
function newTabEvents(t) {
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.equal(delay, 300);
    queueMicrotask(callback);
  });
  return (fields = {}) => chrome.tabs.onCreated.emit({ id: 2, windowId: 1, ...fields });
}

test('activation selects the window’s saved or Chrome-only space for future new tabs', async (t) => {
  const { session, tabs } = setup();
  const created = newTabEvents(t);
  const activate = (tabId) => chrome.tabs.onActivated.emit({ tabId, windowId: 1 });
  await created();
  assert.equal(tabs[1].groupId, -1);
  await activate(1);
  await activate(1);
  await activate(2);
  await activate(999);
  assert.deepEqual(session.activeSpace, { 1: 'w' });
  await created();
  assert.equal(tabs[1].groupId, 5);
  tabs[0].groupId = 6;
  tabs[1].groupId = -1;
  await activate(1);
  assert.deepEqual(session.activeSpace, { 1: 'g:6' });
  await created();
  assert.equal(tabs[1].groupId, 6);
});

test('automatic joining respects preferences, native grouping, pinned tabs, split views and popup windows', async (t) => {
  const { config, session, tabs } = setup();
  const created = newTabEvents(t);
  session.activeSpace = { 1: 'w' };
  const groupTab = t.mock.method(chrome.tabs, 'group');
  config.enabled = false;
  await created();
  config.enabled = true;
  config.newTabsJoinSpace = false;
  await created();
  config.newTabsJoinSpace = true;
  await created({ pinned: true });
  await created({ id: 999 });
  await created({ id: 1 });
  tabs[1].pinned = true;
  await created();
  tabs[1].pinned = false;
  tabs[1].splitViewId = 0;
  await created();
  tabs[1].splitViewId = -1;
  chrome.windows.get = async () => ({ type: 'popup' });
  await created();
  chrome.windows.get = async () => { throw new Error('Window closed'); };
  await created();
  assert.equal(groupTab.mock.callCount(), 0);
});

test('a removed space or group leaves the new tab open and ungrouped', async (t) => {
  const { session, tabs } = setup();
  const created = newTabEvents(t);
  const warn = t.mock.method(console, 'warn', () => {});
  session.activeSpace = { 1: 'deleted' };
  await created();
  session.activeSpace[1] = 'g:999';
  await created();
  assert.equal(tabs[1].groupId, -1);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[1].message, /999/);
});
