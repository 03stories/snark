import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openSearch } from '../features/search-launcher.js';

const extension = 'chrome-extension://snark/';
let session;
let tab;
let scriptBlocked;
let injections;
let popups;
let switchedWindows;

beforeEach(() => {
  session = {};
  tab = { id: 7, windowId: 4, url: 'https://example.test/work' };
  scriptBlocked = false;
  injections = [];
  popups = [];
  switchedWindows = [];
  globalThis.chrome = {
    storage: { session: {
      get: async (key) => ({ [key]: structuredClone(session[key]) }),
      set: async (entries) => { Object.assign(session, structuredClone(entries)); },
    } },
    tabs: { query: async () => [tab] },
    runtime: { getURL: (path) => extension + path },
    scripting: { executeScript: async (request) => {
      injections.push(request);
      if (scriptBlocked) throw new Error('Chrome denied injection');
      return [{ result: 'opened' }];
    } },
    windows: {
      get: async () => ({ top: 0, left: 0, width: 1440, height: 900 }),
      create: async (props) => { popups.push(props); return { id: 99 }; },
      update: async (id, props) => { switchedWindows.push([id, props]); },
      remove: async (id) => { switchedWindows.push([id, 'closed']); },
    },
  };
});

test('search opens an in-page overlay and leaves it there after the handshake', async (t) => {
  const timeout = t.mock.method(globalThis, 'setTimeout', () => {});
  await openSearch(4);
  const [[ticket, claim]] = Object.entries(session.searchSessions);
  assert.equal(claim.mode, 'frame');
  assert.deepEqual(injections[0].target, { tabId: tab.id });
  assert.equal(injections[0].args[0], extension + 'search/search.html?t=' + ticket);
  claim.ready = true;
  const [onTimeout, delay] = timeout.mock.calls[0].arguments;
  assert.equal(delay, 1500);
  await onTimeout();
  assert.equal(injections.length, 1);
  assert.equal(popups.length, 0);
});

test('search falls back to a popup when injection fails', async () => {
  scriptBlocked = true;
  await openSearch(4);
  assert.equal(injections.length, 1);
  assert.equal(popups.length, 1);
  assert.equal(popups[0].type, 'popup');
  assert.equal(Object.values(session.searchSessions)[0].mode, 'window');
});

test('search skips injection on privileged pages and reuses its popup', async () => {
  tab.url = 'chrome://newtab/';
  await openSearch(4);
  await openSearch(4);
  await openSearch(99);
  assert.equal(injections.length, 0);
  assert.equal(popups.length, 1);
  assert.deepEqual(switchedWindows, [[99, { focused: true }], [99, 'closed']]);
});

test('search removes an overlay that never loads before opening its fallback', async (t) => {
  const timeout = t.mock.method(globalThis, 'setTimeout', () => {});
  await openSearch(4);
  await timeout.mock.calls[0].arguments[0]();
  await new Promise(setImmediate);
  assert.equal(injections.length, 2);
  assert.equal(injections[1].func.name, 'unmountOverlay');
  assert.equal(popups.length, 1);
  assert.equal(Object.values(session.searchSessions)[0].mode, 'window');
});
