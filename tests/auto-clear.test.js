import { test, beforeEach } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { apply, init, onInstalled, run } from '../features/auto-clear.js';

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

test('startup protects old tabs until the session ages and only the cleanup alarm closes them', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  delete data.session.sessionStart;
  let alarm;
  chrome.alarms = { onAlarm: { addListener(fn) { alarm = fn; } } };
  init();
  await setImmediate();
  assert.equal(data.session.sessionStart, now);
  delete tabs[0].lastAccessed;
  alarm({ name: 'autoClear' });
  await setImmediate();
  assert.deepEqual(closed, []);
  now += 25 * hour;
  alarm({ name: 'other' });
  await setImmediate();
  assert.deepEqual(closed, []);
  alarm({ name: 'autoClear' });
  await setImmediate();
  assert.deepEqual(closed, [1, 6, 7, 8]);
});

test('the cleanup alarm is installed once, and toggling or updating resets the idle timer', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const alarms = [];
  chrome.alarms = {
    get: async (name) => alarms.find((a) => a.name === name),
    create: (name, options) => alarms.push({ name, ...options }),
  };
  const settings = () => data.sync.features.autoClear;
  await onInstalled({ reason: 'install' });
  assert.equal(settings().enabledAt, undefined);
  await apply({ enabled: true });
  const first = now;
  now += hour;
  await apply({ enabled: true, enabledAt: first });
  assert.equal(settings().enabledAt, first);
  await onInstalled({ reason: 'update' });
  assert.equal(settings().enabledAt, now);
  await apply({ enabled: false, enabledAt: now });
  await apply({ enabled: false });
  assert.equal(settings().enabledAt, null);
  assert.deepEqual(alarms, [{ name: 'autoClear', periodInMinutes: 30 }]);
});

test('failed archive reads are retried on the next alarm even when idle cleanup is disabled', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  chrome.alarms = { get: async () => ({ name: 'autoClear' }) };
  const cfg = { enabled: false, archiveAfter: '24' };
  data.sync.features.autoClear = cfg;
  data.local.archive = [{ url: 'https://old.test/', closedAt: 1 }];
  const read = t.mock.method(chrome.storage.local, 'get', async () => { throw new Error('Read failed'); });
  await apply(cfg);
  await run();
  assert.match(warn.mock.calls[0].arguments[1].message, /Read failed/);
  assert.equal(data.local.archive.length, 1);
  read.mock.restore();
  await run();
  assert.deepEqual(data.local.archive, []);
  assert.deepEqual(closed, []);
});

test('null archive retention preserves closed tabs', async () => {
  data.sync.features.autoClear = { enabled: false, archiveAfter: null };
  data.local.archive = [{ url: 'https://legacy.test/', closedAt: 1 }];
  await run();
  assert.equal(data.local.archive.length, 1);
});
