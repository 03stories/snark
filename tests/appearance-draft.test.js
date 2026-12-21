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
