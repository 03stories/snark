import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { init } from '../features/agent-host.js';

function events(...names) {
  return Object.fromEntries(names.map((name) => [name, { addListener(fn) { this.emit = fn; } }]));
}

async function start(t, { connected = true, unavailable = false } = {}) {
  const local = { agentFolder: connected };
  const sent = [];
  const timers = new Map();
  t.mock.method(globalThis, 'setTimeout', (fn) => {
    const id = Symbol();
    timers.set(id, fn);
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => timers.delete(id));
  const push = async () => {
    assert.equal(timers.size, 1);
    const [next] = timers.values();
    timers.clear();
    await next();
  };
  globalThis.chrome = {
    runtime: {
      ...events('onMessage'),
      getManifest: () => ({ version: '1.2.3' }),
      getURL: (path) => 'chrome-extension://snark/' + path,
      getContexts: async () => {
        if (unavailable) throw new Error('cannot start offscreen');
        return [{ contextType: 'OFFSCREEN_DOCUMENT' }];
      },
      sendMessage: async (msg) => { sent.push(msg); },
    },
    offscreen: { closeDocument: t.mock.fn(async () => {}) },
    storage: {
      ...events('onChanged'),
      local: { get: async () => structuredClone(local), set: async (data) => Object.assign(local, structuredClone(data)) },
      session: { get: async () => ({ activeSpace: { 8: 'g:3' } }) },
      sync: { get: async () => ({ features: { autoClear: { archiveAfter: '48' } } }) },
    },
    windows: { getLastFocused: async () => ({ id: 8 }) },
    tabGroups: {
      ...events('onCreated', 'onUpdated', 'onRemoved'),
      query: async ({ windowId }) => windowId === 8 ? [{ id: 3, title: 'Work', color: 'green' }] : [],
    },
    tabs: {
      ...events('onCreated', 'onUpdated', 'onRemoved', 'onMoved', 'onAttached', 'onDetached'),
      query: async () => [{ id: 12, windowId: 8, groupId: 3, title: 'Inbox', url: 'https://example.test/' }],
    },
  };
  t.after(() => { delete globalThis.chrome; });
  init();
  await settle();
  const send = (type, command) => new Promise((reply) => {
    assert.equal(chrome.runtime.onMessage.emit({ target: 'sw', type, command }, {}, reply), true);
  });
  return { local, sent, timers, push, send };
}

test('connected worker snapshots the focused normal window and coalesces tab and storage changes', async (t) => {
  const { sent, timers, push } = await start(t);
  await push();
  const [{ target, type, snapshot }] = sent;
  assert.deepEqual([target, type], ['offscreen', 'agent-state']);
  assert.equal(snapshot.version, '1.2.3');
  assert.equal(snapshot.currentSpace, 'Work');
  assert.equal(snapshot.spaces[0].today[0].title, 'Inbox');
  assert.equal(snapshot.archive.emptyAfterHours, 48);
  const changed = chrome.storage.onChanged.emit;
  changed({ tree: {} }, 'sync');
  changed({ unrelated: {} }, 'local');
  changed({ unrelated: {} }, 'session');
  assert.equal(timers.size, 0);
  for (const [area, key] of [
    ['local', 'tree'], ['local', 'favorites'], ['local', 'archive'], ['local', 'agentFolder'],
    ['sync', 'features'], ['session', 'pinLinks'], ['session', 'activeSpace'],
    ['local', 'siteAppearances'], ['session', 'pinAppearanceSession'],
  ]) {
    changed({ [key]: {} }, area);
    await push();
  }
  chrome.tabs.onCreated.emit();
  chrome.tabs.onUpdated.emit();
  chrome.tabGroups.onRemoved.emit();
  await push();
  assert.equal(sent.length, 11);
});

test('refresh starts and stops background work, including when a pending snapshot is cancelled', async (t) => {
  const { local, sent, timers, send, push } = await start(t, { connected: false });
  const response = t.mock.fn();
  chrome.runtime.onMessage.emit({ target: 'offscreen', type: 'agent-refresh' }, {}, response);
  chrome.runtime.onMessage.emit({ target: 'sw', type: 'other' }, {}, response);
  assert.equal(response.mock.callCount(), 0);
  assert.equal(timers.size, 0);
  assert.deepEqual(await send('agent-apply', { op: 'inspectPage' }), {
    status: 'error', error: 'Connect the Agent folder first.',
  });
  local.agentFolder = true;
  assert.deepEqual(await send('agent-refresh'), { ok: true });
  assert.deepEqual(sent, [{ target: 'offscreen', type: 'agent-refresh' }]);
  local.agentFolder = false;
  await send('agent-refresh');
  assert.equal(chrome.offscreen.closeDocument.mock.callCount(), 1);
  await push();
  assert.equal(sent.length, 1);
});

test('inbox commands adopt existing groups and return validation failures without losing state', async (t) => {
  const { local, sent, send, push } = await start(t);
  const applied = await send('agent-apply', { op: 'addItems', space: 'Work', items: [{ folder: 'Research' }] });
  assert.equal(applied.status, 'ok');
  assert.equal(local.tree[0].color, 'green');
  chrome.windows.getLastFocused = async () => { throw new Error('No open windows'); };
  const rejected = await send('agent-apply', { op: 'remove', id: 'unknown' });
  assert.equal(rejected.status, 'error');
  assert.match(rejected.error, /no item with id/);
  await push();
  const [{ snapshot }] = sent;
  assert.equal(snapshot.currentSpace, null);
  assert.equal(snapshot.spaces[0].hasTabGroup, false);
  assert.equal(snapshot.spaces[0].items[0].title, 'Research');
  chrome.storage.local.set = async () => { throw 'storage unavailable'; };
  assert.deepEqual(await send('agent-apply', { op: 'createSpace', title: 'A' }), { status: 'error', error: 'storage unavailable' });
});

test('an unavailable host at startup or delivery can recover on later changes', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { timers, sent, push, send } = await start(t, { unavailable: true });
  assert.equal(timers.size, 0);
  chrome.tabs.onMoved.emit();
  await push();
  assert.equal(warn.mock.calls[0].arguments[0], 'agent snapshot');
  chrome.runtime.getContexts = async () => [{}];
  const closed = t.mock.method(chrome.runtime, 'sendMessage', async () => { throw new Error('host closed'); });
  assert.deepEqual(await send('agent-refresh'), { ok: true });
  await push();
  assert.equal(closed.mock.callCount(), 2);
  closed.mock.restore();
  chrome.tabs.onMoved.emit();
  await push();
  assert.equal(sent[0].type, 'agent-state');
});
