import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canCreateViewerTab, findViewerTab, normalizeViewer, openViewerLink } from '../features/appearance-viewer.js';

const page = 'https://example.test/inbox';
const href = 'https://example.test/post/1';
const source = { id: 1, windowId: 2, index: 3, url: page };
const sender = { tab: source, url: page, documentId: 'document', frameId: 0 };
const config = { rowSelector: 'article', linkSelector: 'a' };
const applied = { documentId: 'document', viewer: { ...config, page } };

test('Viewer config uses the same selector grammar as the appearance stylesheet', () => {
  assert.equal(normalizeViewer(null), null);
  assert.deepEqual(normalizeViewer({ rowSelector: ' article ', linkSelector: ' a ' }), config);
  assert.throws(() => normalizeViewer(undefined), /CSS selector/);
  assert.throws(() => normalizeViewer({ rowSelector: '.row', linkSelector: '{}' }), /CSS selector/);
});

test('a native right-hand peer must follow the source and be blank or navigate within the same origin', async () => {
  let peers = [];
  globalThis.chrome = { tabs: { query: async (query) => {
    assert.deepEqual(query, { windowId: 2, splitViewId: 4 });
    return peers;
  } } };
  const split = { ...source, splitViewId: 4 };
  assert.equal(await findViewerTab(), null);
  assert.equal(await findViewerTab(source), null);
  assert.equal(await findViewerTab({ ...split, splitViewId: -1 }), null);
  assert.equal(await findViewerTab({ ...split, splitViewId: 4.5 }), null);
  assert.equal(await findViewerTab(split), null);
  peers = [split, { id: 2, index: 2, url: href }];
  assert.equal(await findViewerTab(split), null);
  for (const fields of [{}, { url: 'about:blank' }, { url: href }, { url: 'https://other.test/', pendingUrl: href }]) {
    const right = { id: 3, index: 4, ...fields };
    peers.push(right);
    assert.equal(await findViewerTab(split), right);
    peers.pop();
  }
  for (const fields of [{ url: 'https://other.test/' }, { url: href, pendingUrl: 'https://other.test/' }, { url: 'file:///post/1' }]) {
    peers.push({ id: 3, index: 4, ...fields });
    assert.equal(await findViewerTab(split), null);
    peers.pop();
  }
});

test('Viewer routing accepts only the applied document and a same-origin web URL', async () => {
  let live = source;
  let peers = [];
  const calls = [];
  globalThis.chrome = { tabs: {
    async get(id) {
      assert.equal(id, source.id);
      if (!live) throw new Error('Tab closed');
      return live;
    },
    query: async () => peers,
    async createSplit() { assert.fail('Existing source should open with splitWithTabId'); },
    async create(options) { calls.push(['create', options]); },
    async update(id, options) { calls.push(['update', id, options]); },
  } };
  assert.equal(canCreateViewerTab(undefined), false);
  assert.equal(canCreateViewerTab(source), true);
  assert.equal(canCreateViewerTab({ ...source, splitViewId: 4 }), false);
  for (const [from, look, link] of [
    [sender, null, href], [sender, {}, href], [{ ...sender, frameId: 1 }, applied, href],
    [{ ...sender, documentId: 'old' }, applied, href], [{ ...sender, url: href }, applied, href],
    [sender, applied, 2], [sender, applied, 'javascript:alert(1)'], [sender, applied, 'https://other.test/post/1'],
    [sender, applied, 'https://user@example.test/post/1'], [sender, applied, 'https://:password@example.test/post/1'],
  ]) assert.equal(await openViewerLink(from, look, link), false);
  live = null;
  assert.equal(await openViewerLink(sender, applied, href), false);
  live = { ...source, url: href };
  assert.equal(await openViewerLink(sender, applied, href), false);
  live = { ...source, splitViewId: 4 };
  peers = [{ id: 3, index: 4, url: 'https://other.test/' }];
  assert.equal(await openViewerLink(sender, applied, href), false);
  assert.deepEqual(calls, []);
  peers[0].url = 'about:blank';
  assert.equal(await openViewerLink(sender, applied, href), true);
  assert.deepEqual(calls.pop(), ['update', 3, { url: href }]);
  live = source;
  assert.equal(await openViewerLink(sender, applied, href), true);
  assert.deepEqual(calls.pop(), ['create', { windowId: 2, index: 4, splitWithTabId: 1, active: false, url: href }]);
  delete chrome.tabs.createSplit;
  assert.equal(canCreateViewerTab(source), false);
  assert.equal(await openViewerLink(sender, applied, href), false);
  assert.deepEqual(calls, []);
});

function inboxDocument(t, rows, reply) {
  const events = new Map();
  class Element {
    constructor(row, control) { Object.assign(this, { row, control }); }
    closest(selector) { return selector === config.rowSelector ? this.row : this.control; }
  }
  class Anchor extends Element {
    constructor(href, attrs = ['href']) { super(); Object.assign(this, { href, attrs }); }
    hasAttribute(name) { return this.attrs.includes(name); }
  }
  class Row extends Element {
    constructor(link, top = 0, visible = true) {
      super();
      Object.assign(this, { link, top, visible, row: this, isConnected: true, selected: false, scrolls: 0 });
    }
    querySelector() { return this.link; }
    contains(control) { return control !== this.outside; }
    setAttribute(name) { assert.equal(name, 'data-snark-viewer-selected'); this.selected = true; }
    removeAttribute(name) { assert.equal(name, 'data-snark-viewer-selected'); this.selected = false; }
    getClientRects() { return this.visible ? [{}] : []; }
    getBoundingClientRect() { return { top: this.top, bottom: this.top + 20 }; }
    scrollIntoView(options) { assert.deepEqual(options, { block: 'nearest', inline: 'nearest' }); this.scrolls++; }
  }
  const document = {
    querySelectorAll: (selector) => { assert.equal(selector, config.rowSelector); return rows; },
    addEventListener: (type, handler, capture) => { assert.equal(capture, true); events.set(type, handler); },
    removeEventListener: (type, handler, capture) => {
      assert.equal(capture, true);
      assert.equal(events.get(type), handler);
      events.delete(type);
    },
  };
  const location = new URL(page);
  const chrome = { runtime: { id: 'snark', sendMessage: reply } };
  for (const [key, value] of Object.entries({ document, location, chrome, Element, HTMLAnchorElement: Anchor, innerHeight: 100 })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  t.after(() => { delete globalThis.snarkViewer; });
  function dispatch(type, target, extra = {}) {
    const event = {
      target, type, isTrusted: true, button: 0,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.stopped = true; },
      ...extra,
    };
    events.get(type)?.(event);
    if (!extra.defaultPrevented) assert.equal(!!event.stopped, !!event.defaultPrevented);
    return event.stopped === true;
  }
  return { Anchor, Row, Element, location, chrome, dispatch };
}

test('the inbox handler preserves nested gestures, skips non-posts and steps only through visible candidates', async (t) => {
  const { configureViewer } = await import('../features/appearance-viewer.js');
  const calls = [];
  const rows = [];
  const { Anchor, Row, Element, location, chrome, dispatch } = inboxDocument(t, rows, async (message) => {
    assert.equal(message.target, 'appearance-viewer');
    calls.push(message.href);
    return { opened: true };
  });
  const first = new Row(new Anchor(href), 10);
  const last = new Row(new Anchor(href + '2'), 30);
  const control = new Element();
  first.outside = new Element();
  rows.push(new Row(new Anchor(href + '-above'), -40), first, new Row(new Anchor(href + '-hidden'), 20, false), last,
    new Row(new Anchor(href + '-below'), 150));
  assert.equal(configureViewer(null), false);
  assert.equal(configureViewer({ ...config, page: href }), false);
  assert.equal(configureViewer({ ...config, page }), true);
  for (const extra of [{ isTrusted: false }, { defaultPrevented: true }, { metaKey: true }, { ctrlKey: true },
    { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(dispatch('click', first, extra), false);
  }
  assert.equal(dispatch('click', {}), false);
  assert.equal(dispatch('click', new Element()), false);
  assert.equal(dispatch('click', new Element(first, control)), false);
  assert.equal(dispatch('click', new Element(first, new Anchor(href + '-author'))), false);
  for (const invalid of [new Element(), new Anchor(href, []), new Anchor(href, ['href', 'download']),
    new Anchor('https://else.test/'), new Anchor('https://u@example.test/'), new Anchor('https://:pass@example.test/')]) {
    assert.equal(dispatch('click', new Row(invalid)), false);
  }
  const runtime = chrome.runtime;
  delete chrome.runtime;
  assert.equal(dispatch('click', first), false);
  chrome.runtime = runtime;
  location.pathname = '/other';
  assert.equal(dispatch('click', first), false);
  location.pathname = '/inbox';
  assert.equal(dispatch('keydown', first, { key: 'Enter' }), false);
  assert.equal(dispatch('keydown', first, { key: 'ArrowLeft' }), false);
  assert.equal(dispatch('keydown', new Element(first, control), { key: 'ArrowDown' }), false);

  assert.equal(dispatch('keydown', first, { key: 'ArrowUp' }), true);
  assert.equal(last.selected, true);
  assert.equal(dispatch('keydown', first, { key: 'ArrowUp' }), true);
  assert.equal(first.scrolls, 1);
  assert.equal(last.selected, false);
  assert.equal(dispatch('click', new Element(first, first.link)), true);
  assert.equal(dispatch('click', new Element(first, first.outside)), true);
  assert.equal(dispatch('click', new Element(first, first)), true);
  assert.equal(first.scrolls, 1);
  assert.deepEqual(calls, [href + '2', href, href, href, href]);
  rows.splice(0, rows.length, first);
  assert.equal(dispatch('keydown', first, { key: 'ArrowUp' }), false);
  assert.equal(configureViewer(null), false);
  assert.equal(first.selected, false);
  assert.equal(dispatch('click', first), false);
});

test('a rejected Viewer request restores selection after a rerender and ignores older replies', async (t) => {
  const { configureViewer } = await import('../features/appearance-viewer.js');
  const pending = [];
  const rows = [];
  const { Anchor, Row, dispatch } = inboxDocument(t, rows, () =>
    new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const first = new Row(new Anchor(href));
  const second = new Row(new Anchor(href + '2'));
  const replacement = new Row(new Anchor(href));
  rows.push(first, second);
  configureViewer({ ...config, page });
  dispatch('click', first);
  pending[0].resolve({ opened: true });
  await new Promise(setImmediate);
  first.isConnected = false;
  rows[0] = replacement;
  dispatch('click', second);
  pending[1].reject(new Error('Split closed'));
  await new Promise(setImmediate);
  assert.equal(second.selected, false);
  assert.equal(replacement.selected, true);
  dispatch('click', second);
  dispatch('click', replacement);
  pending[2].resolve({ opened: false });
  pending[3].resolve({ opened: true });
  await new Promise(setImmediate);
  assert.equal(replacement.selected, true);
  configureViewer(null);
  assert.equal(replacement.selected, false);
});
