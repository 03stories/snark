import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { tabFixture } from './tab-fixture.js';
import { getAll, setFeature } from '../core/settings.js';
import { FEATURES } from '../features/registry.js';

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    emit(...args) { for (const fn of listeners) fn(...args); },
  };
}

async function start(t, installType = 'normal') {
  const { sync } = tabFixture({ sync: { features: { autoClear: { enabledAt: 1 } } } });
  t.after(() => { delete globalThis.chrome; });
  const calls = [];
  const record = name => async args => { calls.push([name, args]); };
  Object.assign(chrome, {
    commands: { onCommand: event() },
    permissions: { onAdded: event(), contains: async () => false },
    management: { async getSelf() {
      if (!installType) throw new Error('unavailable');
      return { installType };
    } },
    action: {
      setBadgeText: record('badge'), setBadgeBackgroundColor: record('color'),
      setBadgeTextColor: record('textColor'), setTitle: record('title'),
    },
    runtime: { onConnect: event(), onInstalled: event(), onMessage: event(), getURL: path => 'chrome-extension://snark/' + path },
    sidePanel: { setPanelBehavior: record('behavior'), open: record('open') },
    contextMenus: {
      onClicked: event(), removeAll: cb => cb(), create: record('menu'),
      update(id, settings, done) { calls.push([id, settings]); done(); },
    },
    alarms: { onAlarm: event(), get: async () => null, create: record('alarm') },
  });
  chrome.storage.onChanged = event();
  Object.assign(chrome.tabs, { duplicate: record('duplicate'), onAttached: event(), onDetached: event(), onMoved: event() });
  Object.assign(chrome.tabGroups, { onCreated: event(), onRemoved: event() });
  Object.assign(chrome.windows, { onRemoved: event(), update: record('focus'), create: async opts => { calls.push(['popup', opts]); return { id: 9 }; } });
  // A worker restart evaluates the entry point again, registering fresh listeners.
  await import('../background.js?install=' + installType);
  await settle();
  const command = (name, tab = { id: 5, windowId: 7 }) => chrome.commands.onCommand.emit(name, tab);
  const connect = (name = 'snark-panel') => {
    const messages = [];
    const port = { name, onMessage: event(), onDisconnect: event(), postMessage: m => messages.push(m) };
    chrome.runtime.onConnect.emit(port);
    return { messages, send: port.onMessage.emit, disconnect: port.onDisconnect.emit };
  };
  return { calls, sync, command, connect };
}

test('worker sets the development badge only for unpacked copies and installs the pin menu', async t => {
  const { calls } = await start(t, 'development');
  assert.deepEqual(calls.find(([action]) => action === 'behavior')[1], { openPanelOnActionClick: true });
  assert.ok(calls.some(([name, opts]) => name === 'badge' && opts.text === 'DEV'));
  assert.ok(calls.some(([name, opts]) => name === 'title' && /dev copy/.test(opts.title)));
  chrome.runtime.onInstalled.emit({ reason: 'install' });
  await settle();
  assert.deepEqual(calls.find(([name]) => name === 'menu')[1].contexts, ['page', 'action']);
});

test('commands target the right window across port replacement, disconnect, and missing tabs', async t => {
  const { calls, command, connect } = await start(t);
  assert.ok(!calls.some(([name]) => name === 'badge'));
  calls.length = 0;
  command('toggle-sidebar', null);
  command('other');
  connect('other').send({ type: 'hello', windowId: 7 });
  const old = connect();
  old.send({ type: 'focus', focused: true });
  command('toggle-sidebar');
  connect().disconnect();
  old.send({ type: 'hello', windowId: 7 });
  const next = connect();
  next.send({ type: 'hello', windowId: 7 });
  next.send({ type: 'ping' });
  old.disconnect();
  command('toggle-sidebar');
  command('toggle-sidebar', { windowId: 8 });
  command('duplicate-tab');
  assert.deepEqual(old.messages, []);
  assert.deepEqual(next.messages, [{ type: 'close' }]);
  assert.deepEqual(calls, [['open', { windowId: 7 }], ['open', { windowId: 8 }], ['duplicate', 5]]);
  next.send({ type: 'focus', focused: true });
  chrome.tabs.query = t.mock.fn(async () => []);
  command('search-snark');
  await settle();
  assert.equal(chrome.tabs.query.mock.callCount(), 0);
  assert.equal(calls.at(-1)[1].type, 'popup');
  next.disconnect();
  chrome.sidePanel.open = t.mock.fn(async () => { throw new Error('window closed'); });
  command('toggle-sidebar');
  command('search-snark');
  await settle();
  assert.equal(chrome.sidePanel.open.mock.callCount(), 1);
  assert.equal(chrome.tabs.query.mock.callCount(), 1);
});

test('sync changes reapply settings, keeping other fields and isolating failed feature updates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, sync } = await start(t, null);
  assert.ok(!calls.some(([name]) => name === 'badge'));
  await setFeature('groupPins', { pinsAtTop: false });
  await setFeature('groupPins', { enabled: false });
  assert.deepEqual(sync.features.groupPins, { pinsAtTop: false, enabled: false });
  assert.equal((await getAll()).groupPins.collapseOthers, true);
  calls.length = 0;
  chrome.storage.onChanged.emit({ features: {} }, 'local');
  chrome.storage.onChanged.emit({ unrelated: {} }, 'sync');
  await settle();
  assert.deepEqual(calls, []);
  chrome.storage.onChanged.emit({ features: {} }, 'sync');
  await settle();
  assert.deepEqual(calls[0], ['pin-tab', { visible: false }]);
  const warn = t.mock.method(console, 'warn', () => {});
  chrome.contextMenus.update = () => { throw new Error('menu unavailable'); };
  calls.length = 0;
  chrome.storage.onChanged.emit({ features: {} }, 'sync');
  await settle();
  assert.match(warn.mock.calls[0].arguments[0], /groupPins/);
  assert.deepEqual(calls, [['alarm', 'autoClear']]);
});

test('a feature without options takes its enabled state from the registry before first save', async t => {
  tabFixture();
  FEATURES.push({ id: 'example', default: true });
  t.after(() => { FEATURES.pop(); delete globalThis.chrome; });
  assert.deepEqual((await getAll()).example, { enabled: true });
  await setFeature('example', { enabled: false });
  assert.deepEqual((await getAll()).example, { enabled: false });
});
