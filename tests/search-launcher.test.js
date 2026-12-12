import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { init, mountOverlay, onPanelHello, openSearch } from '../features/search-launcher.js';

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
      remove: async (key) => { delete session[key]; },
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
  const remove = t.mock.fn();
  globalThis.document = { getElementById: (id) => id === '__snark_search__' && { remove } };
  t.after(() => { delete globalThis.document; });
  injections[1].func();
  assert.equal(remove.mock.callCount(), 1);
  assert.equal(popups.length, 1);
  assert.equal(Object.values(session.searchSessions)[0].mode, 'window');
});

function startLauncher(panels = new Map()) {
  let message, removed;
  chrome.runtime.id = 'snark';
  chrome.runtime.onMessage = { addListener(fn) { message = fn; } };
  chrome.windows.onRemoved = { addListener(fn) { removed = fn; } };
  init({ panels });
  const send = (request, sender = {}) => new Promise((resolve) => {
    if (message({ target: 'sw', ...request }, sender, resolve) !== true) resolve(undefined);
  });
  return { send, removed };
}

test('only the extension search page can claim a fresh launch ticket, once', async (t) => {
  t.mock.method(Date, 'now', () => 100_000);
  session.searchSessions = {
    old: { windowId: 2, at: 39_999 },
    fresh: { windowId: 4, at: 99_999, mode: 'frame' },
  };
  const { send } = startLauncher();
  const sender = { id: 'snark', url: extension + 'search/search.html?t=fresh' };
  const request = { type: 'search-hello', token: 'fresh' };
  assert.equal(await send({ ...request, target: 'offscreen' }, sender), undefined);
  assert.equal(await send(request, { ...sender, id: 'other' }), undefined);
  assert.equal(await send(request, { id: 'snark' }), undefined);
  assert.equal(await send(request, { ...sender, url: extension + 'sidepanel/sidepanel.html' }), undefined);
  assert.deepEqual(await send({ ...request, token: 'old' }, sender), { ok: false });
  assert.deepEqual(await send(request, sender), { ok: true, windowId: 4, mode: 'frame' });
  assert.deepEqual(await send(request, sender), { ok: false });
  assert.equal(session.searchSessions.old, undefined);
});

test('reveals go to the matching panel once and stale pending requests expire', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const delivered = [];
  const port = { postMessage: (msg) => delivered.push(msg) };
  const { send } = startLauncher(new Map([[4, port]]));
  const entry = { kind: 'pin', id: 'docs' };
  const show = { type: 'search-reveal', entry };
  assert.equal(await send({ type: 'other' }), undefined);
  assert.deepEqual(await send({ ...show, windowId: 4, open: true }), { ok: true });
  await send({ ...show, windowId: 5 });
  await send({ ...show, windowId: 6 });
  assert.deepEqual(delivered, [{ type: 'reveal', entry, open: true }]);
  onPanelHello(5, port);
  onPanelHello(5, port);
  now += 10_000;
  onPanelHello(6, port);
  assert.deepEqual(delivered.slice(1), [{ type: 'reveal', entry, open: false }]);
});

test('concurrent sidebar requests share a popup and only its removal clears the saved id', async () => {
  const { send, removed } = startLauncher();
  const request = { type: 'open-search', windowId: 4, inPage: false };
  assert.deepEqual(await Promise.all([send(request), send(request)]), [{ ok: true }, { ok: true }]);
  assert.equal(injections.length, 0);
  assert.equal(popups.length, 1);
  assert.deepEqual([popups[0].left, popups[0].top], [390, 100]);
  await removed(7);
  assert.equal(session.searchWindow, 99);
  await removed(99);
  assert.equal(session.searchWindow, undefined);
  chrome.windows.create = async () => { throw new Error('Popup blocked'); };
  assert.deepEqual(await send(request), { ok: false });
});

test('search tolerates windows disappearing during popup creation and closure', async () => {
  session.searchWindow = 50;
  tab.url = undefined;
  const get = chrome.windows.get;
  chrome.windows.get = async () => { throw new Error('Window gone'); };
  await openSearch(4);
  assert.equal(injections.length, 0);
  assert.equal(popups.length, 1);
  assert.equal(popups[0].left, undefined);
  chrome.windows.get = get;
  chrome.windows.remove = async () => { throw new Error('Already closed'); };
  await openSearch(99);
  assert.equal(popups.length, 1);
});

test('a second shortcut closes the overlay and releases the unused ticket', async () => {
  chrome.scripting.executeScript = async () => [{ result: 'closed' }];
  await openSearch(4);
  assert.deepEqual(session.searchSessions, {});
  assert.equal(popups.length, 0);
});

test('a tab closing before overlay cleanup still allows popup fallback', async (t) => {
  const timeout = t.mock.method(globalThis, 'setTimeout', () => {});
  await openSearch(4);
  scriptBlocked = true;
  await timeout.mock.calls[0].arguments[0]();
  await new Promise(setImmediate);
  assert.equal(popups.length, 1);
  assert.equal(injections.length, 2);
});

test('overlay ignores unrelated messages, restores focus and suppresses immediate reopens', (t) => {
  const events = new EventTarget();
  let frame;
  const body = { append(el) { frame = el; } };
  const activeElement = { isConnected: true, focus: t.mock.fn() };
  globalThis.addEventListener = events.addEventListener.bind(events);
  globalThis.removeEventListener = events.removeEventListener.bind(events);
  globalThis.document = {
    body, documentElement: body, activeElement,
    getElementById: (id) => frame?.id === id ? frame : null,
    createElement: (tag) => {
      assert.equal(tag, 'iframe');
      return Object.assign(new EventTarget(), {
        style: {}, contentWindow: {}, focus: t.mock.fn(), setAttribute() {}, remove() { frame = null; },
      });
    },
  };
  t.after(() => {
    for (const key of ['addEventListener', 'removeEventListener', 'document', '__snarkClosedAt']) delete globalThis[key];
  });
  const message = (source, data) => events.dispatchEvent(Object.assign(new Event('message'), { source, data }));
  const url = extension + 'search/search.html?t=launch';
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  assert.equal(mountOverlay(url), 'opened');
  frame.dispatchEvent(new Event('load'));
  assert.equal(frame.focus.mock.callCount(), 2);
  message({}, 'snark-search-close');
  message(frame.contentWindow, 'unrelated');
  assert.equal(frame.src, url);
  message(frame.contentWindow, 'snark-search-close');
  assert.equal(frame, null);
  assert.deepEqual(activeElement.focus.mock.calls[0].arguments, [{ preventScroll: true }]);
  assert.equal(mountOverlay(url), 'closed');
  now += 400;
  document.body = null;
  activeElement.isConnected = false;
  assert.equal(mountOverlay(url), 'opened');
  message(frame.contentWindow, 'snark-search-close');
  assert.equal(activeElement.focus.mock.callCount(), 1);
  now += 400;
  assert.equal(mountOverlay(url), 'opened');
  assert.equal(mountOverlay(url), 'closed');
  assert.equal(frame, null);
});
