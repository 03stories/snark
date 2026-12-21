import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { APPEARANCE_SESSION } from '../core/pin-appearance.js';
import { applyAppearanceCommand, init } from '../features/appearance-editor.js';
import { tabFixture } from './tab-fixture.js';

test('an accepted appearance draft resumes after navigation and remains separate until saved', async () => {
  const home = 'https://x.com/home';
  const work = { id: 'work', type: 'folder', title: 'Work', parent: null };
  const pin = { id: 'x', type: 'pin', title: 'Home / X', parent: work.id, url: home };
  const savedRules = [{ selector: 'body', declarations: { 'background-color': 'white' } }];
  const draftRules = [{ selector: 'body', declarations: { 'background-color': 'ivory' } }];
  const tab = { id: 11, url: home, windowId: 3, active: true };
  const { local, session } = tabFixture({
    local: { agentFolder: { name: 'Dev' }, tree: [work, { ...pin, appearance: { page: home, rules: savedRules } }] },
    session: { pinLinks: { x: tab.id } }, tabs: [tab],
  });
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  const sidebar = 'chrome-extension://snark/sidepanel/sidepanel.html';
  chrome.runtime = { onMessage: event(), onInstalled: event(), getURL: () => sidebar };
  chrome.permissions = { onAdded: event(), onRemoved: event() };
  chrome.storage.onChanged = event();

  let documentId = 'first';
  const styles = new Set();
  chrome.scripting = {
    async executeScript({ target, args: [args] }) {
      assert.equal(target.tabId, tab.id);
      if (target.documentIds && !target.documentIds.includes(documentId)) throw new Error('Old document');
      const result = { page: tab.url };
      if (args.rules) result.matches = [{ selector: 'body', count: 1 }];
      return [{ documentId, result }];
    },
    async insertCSS({ css, target }) {
      assert.deepEqual(target, { tabId: tab.id, documentIds: [documentId] });
      styles.add(css);
    },
    async removeCSS({ css }) { styles.delete(css); },
  };
  init();

  const action = (fields) => new Promise((reply) => chrome.runtime.onMessage.emit({
    target: 'appearance-editor', windowId: tab.windowId,
    sessionId: session[APPEARANCE_SESSION]?.id, ...fields,
  }, { url: sidebar }, reply));
  const preview = (rules) => {
    const active = session[APPEARANCE_SESSION];
    return applyAppearanceCommand({ ops: [{ op: 'previewAppearance', session: active.id, baseRevision: active.revision, rules }] });
  };

  assert.deepEqual(await action({ action: 'start', pinId: pin.id, tabId: tab.id }), { ok: true });
  const firstId = session[APPEARANCE_SESSION].id;
  await preview(draftRules);
  assert.deepEqual(local.tree[1].appearanceDraft, { page: home, revision: 1, rules: draftRules });
  assert.deepEqual(local.tree[1].appearance.rules, savedRules);
  assert.match([...styles][0], /ivory/);

  tab.url = 'https://x.com/explore';
  await chrome.tabs.onUpdated.emit(tab.id, { url: tab.url }, tab);
  await settle();
  assert.equal(session[APPEARANCE_SESSION], undefined);
  assert.equal(styles.size, 0);
  assert.equal(local.tree[1].appearanceDraft.revision, 1);

  tab.url = home;
  documentId = 'second';
  await chrome.tabs.onUpdated.emit(tab.id, { status: 'complete' }, tab);
  await settle();
  assert.equal(session[APPEARANCE_SESSION].revision, 1);
  assert.notEqual(session[APPEARANCE_SESSION].id, firstId);
  assert.match([...styles][0], /ivory/);

  const reopenedId = session[APPEARANCE_SESSION].id;
  // A Chrome restart clears live links, the editing session and its injected stylesheet.
  for (const key of Object.keys(session)) delete session[key];
  styles.clear();
  session.pinLinks = { x: tab.id };
  documentId = 'reopened';
  chrome.storage.onChanged.emit({ pinLinks: {} }, 'session');
  await settle();
  assert.equal(session[APPEARANCE_SESSION].revision, 1);
  assert.notEqual(session[APPEARANCE_SESSION].id, reopenedId);
  assert.match([...styles][0], /ivory/);

  assert.deepEqual(await action({ action: 'compare' }), { ok: true });
  assert.match([...styles][0], /white/);
  assert.deepEqual(await action({ action: 'discard' }), { ok: true });
  assert.equal(local.tree[1].appearanceDraft, undefined);

  assert.deepEqual(await action({ action: 'start', pinId: pin.id, tabId: tab.id }), { ok: true });
  await preview(draftRules);
  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.equal(local.tree[1].appearanceDraft, undefined);
  assert.deepEqual(local.tree[1].appearance.rules, draftRules);
});

test('a site look reaches ordinary tabs while page drafts and saved overrides stay on their path', async () => {
  const home = 'https://x.com/home';
  const explore = 'https://x.com/explore';
  const unrelated = 'https://example.test/explore';
  const pin = { id: 'x', type: 'pin', title: 'Home / X', parent: 'work', url: home };
  const work = { id: 'work', type: 'folder', title: 'Work', parent: null };
  const tabs = [home, explore, unrelated].map((url, index) => ({ id: index + 1, url, windowId: 3, active: index === 1 }));
  const { local, session } = tabFixture({
    local: { agentFolder: { name: 'Dev' }, tree: [work, pin] }, session: { pinLinks: { x: 1 } }, tabs,
  });
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  const sidebar = 'chrome-extension://snark/sidepanel/sidepanel.html';
  chrome.runtime = { onMessage: event(), onInstalled: event(), getURL: () => sidebar };
  chrome.permissions = { onAdded: event(), onRemoved: event() };
  chrome.storage.onChanged = event();
  chrome.tabs.query = async ({ url }) => {
    assert.deepEqual(url, ['*://x.com/*']);
    return tabs.slice(0, 2);
  };
  const styles = new Map();
  chrome.scripting = {
    async executeScript({ target, args: [args] }) {
      const tab = tabs.find((entry) => entry.id === target.tabId);
      return [{ documentId: String(tab.id), result: { page: tab.url, matches: args.rules ? [{ count: 1 }] : undefined } }];
    },
    async insertCSS({ css, target }) { styles.set(target.tabId, css); },
    async removeCSS({ css, target }) {
      if (styles.get(target.tabId) === css) styles.delete(target.tabId);
    },
  };
  init();

  const action = (fields) => new Promise((reply) => chrome.runtime.onMessage.emit({
    target: 'appearance-editor', windowId: 3, sessionId: session[APPEARANCE_SESSION]?.id, ...fields,
  }, { url: sidebar }, reply));
  const preview = (property, value) => {
    const active = session[APPEARANCE_SESSION];
    return applyAppearanceCommand({ ops: [{ op: 'previewAppearance', session: active.id, baseRevision: active.revision,
      rules: [{ selector: 'body', declarations: { [property]: value } }],
    }] });
  };

  assert.deepEqual(await action({ action: 'start', pinId: 'x', tabId: 1 }), { ok: true });
  await preview('background-color', 'ivory');
  assert.equal(styles.has(2), false);
  assert.deepEqual(await action({ action: 'save-site' }), { ok: true });
  assert.equal(local.tree[1].appearanceDraft, undefined);
  chrome.storage.onChanged.emit({ siteAppearances: {} }, 'local');
  await settle();
  assert.match(styles.get(1), /ivory/);
  assert.match(styles.get(2), /ivory/);
  assert.equal(styles.has(3), false);

  assert.deepEqual(await action({ action: 'start', scope: 'page', tabId: 2 }), { ok: true });
  await preview('color', 'maroon');
  assert.match(styles.get(2), /ivory/);
  assert.match(styles.get(2), /maroon/);
  assert.doesNotMatch(styles.get(1), /maroon/);
  assert.equal(local.siteAppearances['x.com'].pages['/explore'].draft.revision, 1);

  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.equal(local.siteAppearances['x.com'].pages['/explore'].draft, undefined);
  tabs[1].url = home;
  await chrome.tabs.onUpdated.emit(2, { url: home }, tabs[1]);
  await settle();
  assert.match(styles.get(2), /ivory/);
  assert.doesNotMatch(styles.get(2), /maroon/);
  tabs[1].url = explore;
  await chrome.tabs.onUpdated.emit(2, { url: explore }, tabs[1]);
  await settle();
  assert.match(styles.get(2), /maroon/);

  assert.deepEqual(await action({ action: 'toggle-site', tabId: 2, host: 'x.com' }), { ok: true });
  assert.equal(local.siteAppearances['x.com'].enabled, false);
  chrome.storage.onChanged.emit({ siteAppearances: {} }, 'local');
  await settle();
  assert.equal(styles.has(1), false);
  assert.equal(styles.has(2), false);
  assert.ok(local.siteAppearances['x.com'].pages['/explore'].rules);

  assert.deepEqual(await action({ action: 'toggle-site', tabId: 2, host: 'x.com' }), { ok: true });
  chrome.storage.onChanged.emit({ siteAppearances: {} }, 'local');
  await settle();
  assert.match(styles.get(1), /ivory/);
  assert.match(styles.get(2), /maroon/);

  assert.deepEqual(await action({ action: 'clear-site', tabId: 2, host: 'x.com' }), { ok: true });
  assert.equal(local.siteAppearances['x.com'], undefined);
  assert.deepEqual(await action({ action: 'start', scope: 'site', tabId: 2 }), { ok: true });
  await preview('background-color', 'ivory');
  assert.equal(local.siteAppearances['x.com'].draft.revision, 1);
  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.deepEqual(local.siteAppearances['x.com'].rules[0].declarations, { 'background-color': 'ivory' });
  assert.equal(local.siteAppearances['x.com'].draft, undefined);
});
