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

function designFixture() {
  const home = 'https://example.test/home';
  const tab = { id: 11, url: home, title: 'Inbox', windowId: 3, active: true };
  const pin = { id: 'inbox', type: 'pin', title: 'Inbox', url: home, parent: 'work' };
  const { local, session } = tabFixture({
    local: { agentFolder: { name: 'Dev' }, tree: [{ id: 'work', type: 'folder', title: 'Work', parent: null }, pin] },
    session: { pinLinks: { inbox: tab.id } }, tabs: [tab],
  });
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  const sidebar = 'chrome-extension://snark/sidepanel/sidepanel.html';
  chrome.runtime = { onMessage: event(), onInstalled: event(), getURL: () => sidebar };
  chrome.permissions = { onAdded: event(), onRemoved: event() };
  chrome.storage.onChanged = event();
  chrome.tabs.query = async (filter) => filter.windowId ? [] : [tab];
  const response = { documentId: 'first', result: { page: home, matches: [{ count: 1 }] } };
  const styles = new Set();
  const scripts = [];
  chrome.scripting = {
    async executeScript({ func, args: [arg] }) {
      if (func.name === 'configureViewer') {
        scripts.push(arg);
        return [{ result: !!arg }];
      }
      return [response];
    },
    async insertCSS({ css }) { styles.add(css); },
    async removeCSS({ css }) { styles.delete(css); },
  };
  init();
  const active = () => session[APPEARANCE_SESSION];
  const action = (fields) => new Promise((reply) => chrome.runtime.onMessage.emit({
    target: 'appearance-editor', windowId: tab.windowId, tabId: tab.id, host: 'example.test',
    sessionId: active()?.id, ...fields,
  }, { url: sidebar }, reply));
  const command = (fields) => applyAppearanceCommand({
    op: 'previewAppearance', session: active()?.id, baseRevision: active()?.revision,
    rules: [{ selector: 'body', declarations: { color: 'maroon' } }], ...fields,
  });
  const site = () => local.siteAppearances?.['example.test'];
  return { active, action, command, tab, home, pin, local, session, response, site, styles, scripts };
}

test('a single Design session can switch scopes without losing either autosaved draft', async () => {
  const { active, action, command, tab, home, site } = designFixture();
  assert.deepEqual(await action({ action: 'start', scope: 'design' }), { ok: true });
  const id = active().id;
  assert.equal(active().scope, 'site');
  await command({});
  const siteDraft = structuredClone(site().draft);
  assert.deepEqual(await action({ action: 'start', scope: 'design' }), { ok: true });
  assert.equal(active().id, id);
  assert.equal(active().revision, 1);
  const pageRules = [{ selector: '.title', declarations: { 'font-size': '24px' } }];
  const sliderBindings = [{ control: 'size', selector: '.title', property: 'font-size' }];
  const viewer = { rowSelector: 'article', linkSelector: 'a' };
  await command({ scope: 'page', rules: pageRules, sliderBindings, viewer });
  assert.deepEqual(site().draft, siteDraft);
  assert.deepEqual(site().pages['/home'].draft.viewer, viewer);
  await command({ scope: 'site' });
  assert.equal(active().revision, 3);
  assert.deepEqual(site().pages['/home'].draft.sliderBindings, sliderBindings);

  tab.url = 'https://other.test/';
  await chrome.tabs.onUpdated.emit(tab.id, { url: tab.url });
  await settle();
  assert.equal(active(), undefined);
  tab.url = home;
  await chrome.tabs.onActivated.emit({ tabId: tab.id });
  await settle();
  assert.equal(active().scope, 'page');
  assert.notEqual(active().id, id);
  assert.deepEqual(active().sliderBindings, sliderBindings);
  assert.deepEqual(await action({ action: 'discard' }), { ok: true });
  assert.equal(site().pages['/home'], undefined);
  assert.deepEqual(site().draft.rules, siteDraft.rules);
  await chrome.tabs.onActivated.emit({ tabId: tab.id });
  await settle();
  assert.equal(active().scope, 'site');
  assert.deepEqual(await action({ action: 'discard' }), { ok: true });
  assert.equal(site(), undefined);
});

test('Design rejects stale sessions, wrong scopes and missing page access before modifying a draft', async () => {
  const { active, action, command, tab, home, pin, local, session, response, site } = designFixture();
  await assert.rejects(command({}), /read state.json/);
  await assert.rejects(applyAppearanceCommand({ ops: [{ op: 'inspectPage' }, { op: 'previewAppearance' }] }), /one appearance operation/);

  const folder = local.agentFolder;
  delete local.agentFolder;
  assert.match((await action({ action: 'start', scope: 'design' })).error, /Connect the Agent folder/);
  local.agentFolder = folder;
  assert.match((await action({ action: 'start', scope: 'design', windowId: -1 })).error, /web page in this window/);
  assert.match((await action({ action: 'start', scope: 'unknown' })).error, /Unknown design scope/);
  assert.match((await action({ action: 'start', pinId: 'missing' })).error, /saved address/);
  assert.match((await action({ action: 'start', pinId: pin.id, tabId: -1 })).error, /No such ID/);
  delete session.pinLinks.inbox;
  assert.match((await action({ action: 'start', pinId: pin.id })).error, /saved address/);
  session.pinLinks.inbox = tab.id;
  pin.url = 'https://example.test/other';
  assert.match((await action({ action: 'start', pinId: pin.id })).error, /saved address/);
  pin.url = home;
  assert.deepEqual(await action({ action: 'start', pinId: pin.id }), { ok: true });
  await assert.rejects(command({ scope: 'page' }), /Choose page or site scope/);
  assert.deepEqual(await action({ action: 'discard' }), { ok: true });

  const id = response.documentId;
  delete response.documentId;
  assert.match((await action({ action: 'start', scope: 'design' })).error, /could not inspect/);
  response.documentId = id;
  response.result.page = home + '/stale';
  assert.match((await action({ action: 'start', scope: 'design' })).error, /page changed/);
  response.result.page = home;
  assert.deepEqual(await action({ action: 'start', scope: 'design' }), { ok: true });
  assert.match((await action({ action: 'save' })).error, /preview first/);
  assert.match((await action({ action: 'save', sessionId: 'stale' })).error, /read state.json/);
  assert.match((await action({ action: 'clear-site', host: 'other.test' })).error, /active tab changed/);
  assert.deepEqual(await action({ action: 'clear-site' }), { ok: true });
  assert.equal(site(), undefined);

  await assert.rejects(command({ baseRevision: -1 }), /draft changed/);
  await assert.rejects(command({ scope: 'pin' }), /Choose page or site scope/);
  await assert.rejects(command({ scope: 'page', controls: [] }), /site-scope previews/);
  await assert.rejects(command({ sliderBindings: [] }), /page preview/);
  await assert.rejects(command({ viewer: null }), /page preview/);
  response.result.page = home + '/stale';
  await assert.rejects(command({}), /page changed/);
  response.result.page = home;
  assert.equal(active().revision, 0);
  assert.equal(site(), undefined);

  assert.deepEqual(await action({ action: 'start', scope: 'page' }), { ok: true });
  await command({ viewer: null });
  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.match((await action({ action: 'set-saved-control', controlId: 'missing', value: false })).error, /control has changed/);
  assert.deepEqual(await action({ action: 'toggle-site' }), { ok: true });
  assert.match((await action({ action: 'set-saved-control', controlId: 'missing', value: false })).error, /Turn the site appearance on/);
});

test('temporary injection failures retain a validated draft and explain when it cannot resume', async () => {
  const { active, action, command, tab, home, local, session, response, site, styles } = designFixture();
  assert.deepEqual(await action({ action: 'start', scope: 'site' }), { ok: true });
  const insert = chrome.scripting.insertCSS;
  chrome.scripting.insertCSS = async () => { throw new Error('Document went away'); };
  assert.match((await command({})).summary, /autosaved.*Return to the pin/);
  assert.equal(site().draft.revision, 1);
  assert.equal(active().previewing, false);
  chrome.scripting.insertCSS = insert;
  tab.url = 'https://example.test/other';
  await chrome.tabs.onUpdated.emit(tab.id, { url: tab.url });
  await settle();
  tab.url = home;
  tab.active = false;
  chrome.scripting.insertCSS = async () => { throw new Error('Document went away'); };
  assert.match((await action({ action: 'start', scope: 'design' })).error, /Document went away/);
  chrome.scripting.insertCSS = insert;
  assert.deepEqual(await action({ action: 'start', scope: 'design' }), { ok: true });
  assert.match([...styles][0], /maroon/);
  assert.deepEqual(await action({ action: 'clear-site' }), { ok: true });
  assert.equal(active(), undefined);
  assert.equal(site(), undefined);

  local.siteAppearances = { 'example.test': { pages: { '/home': { draft: {
    page: home, revision: 1, rules: [],
  } } } } };
  delete session.pinAppearanceApplied;
  assert.match((await action({ action: 'start', scope: 'design' })).error, /resume your draft/);
  local.siteAppearances['example.test'].pages['/home'].draft.rules = [{ selector: 'body', declarations: { color: 'maroon' } }];
  assert.deepEqual(await action({ action: 'start', scope: 'design' }), { ok: true });
  assert.equal(active().scope, 'page');
  delete active().sliderBindings; // A session created before the bindings field existed.
  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.deepEqual(site().pages['/home'].sliderBindings, []);

  response.result.page = 'https://example.test/navigated';
  session.pinAppearanceApplied = {};
  chrome.permissions.onAdded.emit();
  await settle();
  assert.equal(session.pinAppearanceApplied[tab.id], undefined);
  response.result.page = home;
  chrome.permissions.onRemoved.emit();
  chrome.runtime.onInstalled.emit();
  await settle();
  assert.ok(session.pinAppearanceApplied[tab.id]);
  await chrome.tabs.onRemoved.emit(999);
  await chrome.tabs.onUpdated.emit(tab.id, { status: 'loading' });
  await settle();
  assert.ok(session.pinAppearanceApplied[tab.id]);
});

test('restored older sessions and sidebar actions continue to work with optional fields absent', async () => {
  const { active, action, command, pin, local, session } = designFixture();
  assert.deepEqual(await action({ action: 'start', pinId: pin.id }), { ok: true });
  delete active().scope;
  assert.deepEqual(await action({ action: 'start', pinId: pin.id }), { ok: true });
  delete active().scope;
  await command({});
  delete local.tree[1].appearanceDraft;
  delete active().scope;
  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.ok(local.tree[1].appearance);

  await action({ action: 'start', pinId: pin.id });
  await command({});
  delete local.tree[1].appearanceDraft;
  assert.deepEqual(await action({ action: 'discard' }), { ok: true });
  assert.equal(active(), undefined);

  await action({ action: 'start', scope: 'design' });
  await command({ scope: 'page' });
  delete active().sliderBindings;
  await assert.rejects(command({ controls: undefined, scope: 'site' }), /six site appearance controls/);
  await command({});
  await command({ scope: 'site' });
  await command({ scope: 'page' });
  delete active().sliderBindings;
  chrome.storage.onChanged.emit({ agentFolder: {} }, 'local');
  await settle();
  assert.equal(session[APPEARANCE_SESSION], undefined);
});

test('Viewer registration tolerates a disappearing peer and a failed Chrome navigation', async () => {
  const { active, action, command, tab, home, session, scripts } = designFixture();
  const peer = { id: 12, index: 1, windowId: tab.windowId, splitViewId: 4, url: 'about:blank' };
  tab.index = 0;
  tab.splitViewId = 4;
  chrome.tabs.query = async (filter) => filter.windowId ? [tab, peer] : [tab];
  await action({ action: 'start', scope: 'page' });
  const viewer = { rowSelector: 'article', linkSelector: 'a' };
  const execute = chrome.scripting.executeScript;
  chrome.scripting.executeScript = async (details) => {
    if (details.func.name === 'configureViewer') throw new Error('Page gone');
    return execute(details);
  };
  await command({ viewer });
  assert.equal(session.pinAppearanceApplied[tab.id].viewer, undefined);
  chrome.scripting.executeScript = execute;
  await command({});
  assert.deepEqual(scripts.at(-1), { ...viewer, page: home });
  assert.equal(session.pinAppearanceApplied[tab.id].viewerTabId, peer.id);
  const sender = { tab, frameId: 0, url: home, documentId: active().documentId };
  const open = (href) => new Promise((reply) =>
    chrome.runtime.onMessage.emit({ target: 'appearance-viewer', href }, sender, reply));
  chrome.tabs.update = async () => { throw new Error('Closed Viewer'); };
  assert.deepEqual(await open('https://example.test/post'), { opened: false });
  const previous = session.pinAppearanceApplied;
  delete session.pinAppearanceApplied;
  assert.deepEqual(await open('https://example.test/post'), { opened: false });
  session.pinAppearanceApplied = previous;
  assert.equal(chrome.runtime.onMessage.emit({ target: 'appearance-viewer' }, {}, () => assert.fail('Not a tab')), undefined);

  await chrome.tabs.onUpdated.emit(peer.id, { splitViewId: peer.splitViewId });
  await settle();
  assert.equal(scripts.length, 1);
  await command({ viewer: null });
  assert.equal(scripts.at(-1), null);
  assert.equal(session.pinAppearanceApplied[tab.id].viewer, undefined);
  assert.deepEqual(await action({ action: 'save-site' }), { ok: true });
  assert.equal(active(), undefined);
});

test('background reconciliation recovers from failed storage, probes and split queries', async () => {
  const { active, action, command, tab, pin, home, local, session, styles } = designFixture();
  const getSessionStorage = chrome.storage.session.get;
  const query = chrome.tabs.query;
  const execute = chrome.scripting.executeScript;

  await action({ action: 'start', pinId: pin.id });
  await command({});
  // Chrome may unload a document while a draft is being resumed.
  delete session[APPEARANCE_SESSION];
  chrome.scripting.executeScript = async () => { throw new Error('Page gone'); };
  await chrome.tabs.onActivated.emit({ tabId: tab.id });
  await settle();
  assert.equal(active(), undefined);
  chrome.scripting.executeScript = execute;

  const unavailable = async (keys) => {
    if (keys === 'pinAppearanceApplied') throw new Error('Storage temporarily unavailable');
    return getSessionStorage(keys);
  };
  await action({ action: 'start', pinId: pin.id });
  chrome.storage.session.get = unavailable;
  // Starting a different scope closes the previous session even if its preview cannot be cleared.
  assert.deepEqual(await action({ action: 'start', scope: 'page' }), { ok: true });
  chrome.storage.session.get = getSessionStorage;
  await command({ viewer: { rowSelector: 'article', linkSelector: 'a' } });
  tab.splitViewId = 4;
  chrome.tabs.query = async ({ windowId }) => {
    if (windowId) throw new Error('Split closed');
    return [tab];
  };
  assert.match((await command({})).summary, /Previewing/);
  assert.ok(styles.size > 0);
  chrome.tabs.query = query;

  assert.deepEqual(await action({ action: 'unknown' }), { ok: true });
  chrome.storage.session.get = unavailable;
  assert.deepEqual(await action({ action: 'save' }), { ok: true });
  assert.equal(active(), undefined);
  assert.ok(local.siteAppearances['example.test'].pages['/home'].rules);
  await action({ action: 'start', scope: 'page' });
  chrome.storage.onChanged.emit({ agentFolder: {} }, 'local');
  await settle();
  assert.equal(active(), undefined);
  chrome.storage.session.get = getSessionStorage;

  chrome.tabs.query = async () => { throw new Error('Tabs temporarily unavailable'); };
  chrome.runtime.onInstalled.emit();
  await settle();
  chrome.tabs.query = query;
  chrome.permissions.onAdded.emit();
  await settle();
  assert.equal(session.pinAppearanceApplied[tab.id].documentId, 'first');
  assert.equal(tab.url, home);
});
