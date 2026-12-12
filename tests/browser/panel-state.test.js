import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, reloadPanel, site, space, pin, folder, row, seed, pollTree, rename, pollChrome } from './fixture.js';

test('startup follows the active group, reattaches pins by URL and discards stale links', async t => {
  const { panel } = await openSnark(t);
  const saved = pin('saved', 'work');
  const live = await panel.evaluate(async url => {
    await chrome.storage.sync.set({ features: { groupPins: { newTabsJoinSpace: false } } });
    const tab = await chrome.tabs.create({ url, active: true });
    const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
    await chrome.tabGroups.update(groupId, { title: 'Work', color: 'green' });
    await chrome.storage.session.set({ pinLinks: { deleted: tab.id, saved: 9999999 } });
    return tab.id;
  }, saved.url);
  await seed(panel, [space('home', 'Home'), space('work', 'Work'), saved]);
  await reloadPanel(panel);
  await panel.locator('#bar .on[title="Work"]').waitFor();
  await panel.locator('.pin.open[data-id="saved"]').waitFor();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.session.get('pinLinks')).pinLinks), { saved: live });
  await panel.bringToFront();
  await reloadPanel(panel);
  await panel.locator('#bar .on[title="Work"]').waitFor();
  await panel.setViewportSize({ width: 360, height: 620 });
  await panel.waitForFunction(() => document.querySelector('#pages').scrollLeft === 360);
});

test('during startup the panel can resize and change theme before Chrome supplies a window', async t => {
  const { panel } = await openSnark(t);
  await panel.emulateMedia({ colorScheme: 'light' });
  await panel.addInitScript(() => {
    // Storage events can independently schedule a render while startup is
    // waiting for getCurrent. Pause both paths until the color changes finish.
    const ready = new Promise(resolve => { window.resumeStartup = resolve; });
    const current = chrome.windows.getCurrent.bind(chrome.windows);
    const query = chrome.tabGroups.query.bind(chrome.tabGroups);
    chrome.windows.getCurrent = async () => { await ready; return current(); };
    chrome.tabGroups.query = async filter => { await ready; return query(filter); };
    Object.defineProperty(navigator, 'platform', { value: undefined });
  });
  await reloadPanel(panel);
  await panel.waitForFunction(() => !!window.resumeStartup);
  await panel.keyboard.press('Escape');
  await panel.evaluate(() => {
    window.dispatchEvent(new Event('resize'));
    document.querySelector('#pages').dispatchEvent(new Event('scrollend'));
  });
  for (const [scheme, color] of [['dark', '#25282f'], ['light', '#e6e9ef']]) {
    await panel.emulateMedia({ colorScheme: scheme });
    await panel.waitForFunction(c => document.body.style.getPropertyValue('--g1') === c, color);
  }
  await panel.evaluate(() => window.resumeStartup());
  await panel.locator('.page-head [title="Search (Ctrl+K)"]').waitFor();
});

test('older space data and missing titles render safely even if the icon cache cannot be written', async t => {
  const { panel } = await openSnark(t);
  await panel.evaluate(async () => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async opts => (await query(opts)).map(t => ({
      ...t, title: '', url: 'https://example.test/', favIconUrl: 'data:image/png;base64,broken',
    }));
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async data => {
      if (data.favicons) { window.writeFailed = true; throw new Error('quota'); }
      return set(data);
    };
    await chrome.storage.sync.set({ features: {
      groupPins: { googleIcons: null, pinsAtTop: null }, autoClear: { archiveAfter: null },
    } });
  });
  await seed(panel, [
    { ...space('a', '   '), color: 'unknown' }, { ...space('b', 'Other'), color: undefined },
    folder('legacy', 'a', 'Archive'), { ...pin('old', 'a'), title: null, url: null },
    space('__archive__', 'Archive'), pin('archived', '__archive__'),
  ]);
  await panel.waitForFunction(() => window.writeFailed);
  assert.equal(await panel.locator('#bar [data-space="a"]').innerText(), '?');
  assert.equal(await row(panel, 'old').locator('.sub').textContent(), '');
  const img = panel.locator('[data-space="a"] .tab img');
  await img.dispatchEvent('error');
  await img.dispatchEvent('error');
  assert.match(await img.getAttribute('src'), /_favicon/);
  await panel.locator('.folder').click();
  await panel.locator('.folder:not(.collapsed)').click();
  await panel.locator('.folder.collapsed').waitFor();
  await panel.locator('[data-act="view-archive"]').click();
  await panel.locator('.arch-settings .on').filter({ hasText: '1 month' }).waitFor();
  await panel.locator('[data-kind="apin"]').filter({ hasText: '0m ago' }).waitFor();
});

test('re-rendering preserves a scrolled page and defers storage updates during inline editing', async t => {
  const { panel } = await openSnark(t);
  const items = [space('a', 'Work'), ...Array.from({ length: 55 }, (_, i) => pin('p' + i, 'a'))];
  await seed(panel, items);
  await row(panel, 'p54').scrollIntoViewIfNeeded();
  const offset = await panel.locator('.page').evaluate(el => el.scrollTop);
  assert.ok(offset > 0);
  await seed(panel, [...items, folder('last', 'a')]);
  await row(panel, 'last').waitFor();
  assert.equal(await panel.locator('.page').evaluate(el => el.scrollTop), offset);
  await row(panel, 'last').dispatchEvent('contextmenu', { clientY: 780 });
  await panel.locator('#menu .item').first().dispatchEvent('click');
  await row(panel, 'last').locator('.title').dispatchEvent('dblclick');
  await panel.locator('input.rename').fill('Updated');
  await seed(panel, [...items, folder('last', 'a'), folder('added', 'a')]);
  await panel.locator('input.rename').blur();
  await pollTree(panel, 'last', { title: 'Updated' });
  await row(panel, 'added').waitFor();
});

test('a menu open across a refresh follows the live row and dismisses safely if it was removed', async t => {
  const { panel } = await openSnark(t);
  const a = space('a', 'Alpha');
  const saved = pin('p', 'a');
  const item = name => panel.locator('#menu').getByRole('button', { name, exact: true });
  await seed(panel, [a, saved]);
  await row(panel, 'p').dispatchEvent('contextmenu');
  await seed(panel, [a, { ...saved, title: 'Another edit' }]);
  await row(panel, 'p').filter({ hasText: 'Another edit' }).waitFor();
  await item('Rename…').click();
  await rename(panel, 'Latest');
  await pollTree(panel, 'p', { title: 'Latest' });
  for (const label of ['Rename…', 'Edit pinned URL…', 'Icon (emoji)…']) {
    await seed(panel, [a, saved]);
    const target = row(panel, label.startsWith('Icon') ? 'a' : 'p');
    await target.dispatchEvent('contextmenu');
    await seed(panel, []);
    await target.waitFor({ state: 'detached' });
    await item(label).click();
    assert.equal(await panel.locator('.rename').count(), 0);
  }
});

test('space switching tolerates tabs closing during activation and respects the collapse preference', async t => {
  const { panel } = await openSnark(t);
  // Supply consistent tab snapshots around chrome.tabs.onActivated. Chrome can
  // remove the tab/group between the query and a follow-up update.
  await panel.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    const listen = chrome.tabs.onActivated.addListener.bind(chrome.tabs.onActivated);
    chrome.tabs.onActivated.addListener = fn => { window.activate = fn; listen(fn); };
    window.events = [];
    chrome.tabGroups.query = async ({ windowId }) => [
      { id: 1, title: 'A', color: 'green', collapsed: false, windowId },
      { id: 3, title: 'C', color: 'blue', collapsed: false, windowId },
      { id: 2, title: 'B', color: 'red', collapsed: false, windowId },
    ];
    chrome.tabs.query = async params => {
      const { id: windowId } = await chrome.windows.getCurrent();
      return window.tabs.filter(tab => (!params.active || tab.active) && !params.pinned).map(tab => ({ ...tab, windowId }));
    };
    chrome.tabs.update = async id => { events.push('activate ' + id); throw new Error('tab closed'); };
    chrome.tabGroups.update = async id => { events.push('collapse ' + id); throw new Error('group closed'); };
    chrome.tabs.get = async id => {
      const tab = window.tabs.find(tab => tab.id === id);
      if (!tab) throw new Error('closed');
      return tab;
    };
    window.tabs = [{ id: 40, title: 'One', url: 'https://example.test/', groupId: 1 }];
  });
  await seed(panel, [space('a', 'A'), space('b', 'B')]);
  await reloadPanel(panel);
  const a = panel.locator('#bar [data-space="a"]');
  const b = panel.locator('#bar [data-space="b"]');
  await a.waitFor();
  // Activation of tab 40 will fail. Chrome keeps C active, so only B may collapse.
  await panel.evaluate(() => window.tabs.push({ id: 42, title: 'Three', groupId: 3, active: true }));
  await a.click();
  await panel.locator('.page-head [title="Search (⌘K)"]').first().waitFor();
  await panel.waitForFunction(() => events.includes('collapse 2'));
  assert.deepEqual(await panel.evaluate(() => events), ['activate 40', 'collapse 2']);
  await panel.evaluate(async () => {
    const { id: windowId } = await chrome.windows.getCurrent();
    await window.activate({ windowId, tabId: 9999 });
    await window.activate({ windowId: windowId + 1, tabId: 40 });
    window.tabs.pop();
    window.tabs.push({ id: 41, title: 'Two', groupId: 2, active: true });
    await window.activate({ windowId, tabId: 41 });
  });
  await panel.locator('#bar .on[data-space="b"]').waitFor();
  await panel.waitForFunction(() => events.includes('collapse 3'));
  assert.equal(await panel.evaluate(() => events.includes('collapse 1')), true);
  assert.equal(await panel.evaluate(() => events.includes('activate 41')), false);
  // Reselecting the current group must not reactivate its already active tab.
  await panel.evaluate(async () => {
    window.events = [];
    const { id: windowId } = await chrome.windows.getCurrent();
    await window.activate({ windowId, tabId: 41 });
  });
  await b.click();
  await panel.waitForFunction(() => events.includes('collapse 3'));
  assert.deepEqual(await panel.evaluate(() => events), ['collapse 1', 'collapse 3']);
  await panel.evaluate(async () => {
    window.tabs = [];
    await chrome.storage.sync.set({ features: { groupPins: { collapseOthers: false } } });
  });
  await panel.locator('.today .tab').first().waitFor({ state: 'detached' });
  await panel.evaluate(() => { window.events = []; });
  await b.click();
  await panel.locator('[data-act="view-archive"]').click();
  await b.click();
  await panel.locator('#pages').waitFor();
  assert.deepEqual(await panel.evaluate(() => events), []);
});

test('a slow tab query cannot replace an active name edit, even across multiple refreshes', async t => {
  const { panel } = await openSnark(t);
  const a = space('a', 'Work');
  await seed(panel, [a, folder('f', 'a')]);
  await row(panel, 'f').waitFor();
  await panel.evaluate(() => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async params => {
      chrome.tabs.query = query;
      await new Promise(resolve => { window.finishQuery = resolve; });
      return query(params);
    };
  });
  await seed(panel, [a, folder('f', 'a'), pin('new', 'a')]);
  await panel.waitForFunction(() => !!window.finishQuery);
  await row(panel, 'f').locator('.title').dispatchEvent('dblclick');
  await panel.locator('input.rename').fill('Working');
  await panel.evaluate(() => window.finishQuery());
  await panel.locator('input.rename').press('Enter');
  await pollTree(panel, 'f', { title: 'Working' });
  await row(panel, 'new').waitFor();
});

test('a new tab survives a failed group join or removal of the target space', async t => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('a', 'Work')]);
  const button = panel.locator('[data-act="new-tab"]');
  await button.waitFor();
  await panel.evaluate(() => {
    chrome.tabs.create = async () => {
      await new Promise(resolve => { window.created = resolve; });
      return { id: 123 };
    };
    chrome.tabGroups.query = async () => [{ id: 1, title: 'Work' }];
    chrome.tabs.group = async () => { window.groupFailed = true; throw new Error('tab moved'); };
  });
  await button.click();
  await panel.evaluate(() => window.created());
  await panel.waitForFunction(() => window.groupFailed);
  await panel.evaluate(() => { window.created = null; chrome.tabGroups.query = async () => []; });
  await button.click();
  await seed(panel, []);
  await button.waitFor({ state: 'detached' });
  await panel.evaluate(() => window.created());
  assert.equal(await panel.locator('.empty').filter({ hasText: 'No spaces yet' }).isVisible(), true);
});

test('restoring data reclaims a matching tab once, drops stale links and falls back to the current URL', async t => {
  const { panel } = await openSnark(t);
  const url = site + '/Existing';
  await panel.evaluate(async url => {
    const { id: windowId } = await chrome.windows.getCurrent();
    window.live = { id: 543, windowId, groupId: -1, title: 'Existing', url };
    chrome.tabs.query = async () => [window.live];
    await chrome.storage.session.set({ pinLinks: { old: 777 } });
    await chrome.storage.sync.set({ features: { groupPins: { pinsAtTop: null } } });
  }, url);
  const first = pin('first', 'a', 'Reference', 'Existing');
  await seed(panel, [space('a', 'Work'), first, { ...first, id: 'second' }]);
  await panel.locator('.pin.open[data-id="first"]').waitFor();
  await panel.locator('.pin.closed[data-id="second"]').waitFor();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.session.get('pinLinks')).pinLinks), { first: 543 });
  assert.equal(await panel.locator('.loose').count(), 0);
  await panel.evaluate(async () => {
    window.live.title = '';
    window.live.url += '/Next';
    await chrome.storage.local.set({ favorites: [{ id: 'fav', title: 'Saved', url: 'https://example.test/' }] });
  });
  const current = row(panel, 'first').locator('.pin-current');
  await current.filter({ hasText: '/Existing/Next' }).waitFor();
  await row(panel, 'second').locator('.title').dispatchEvent('dblclick');
  await row(panel, 'first').locator('.pin-saved').dispatchEvent('click');
  assert.equal(await panel.locator('input.rename').count(), 1);
  await panel.locator('input.rename').press('Escape');
  await panel.locator('input.rename').waitFor({ state: 'detached' });
  await panel.evaluate(async () => {
    window.live = { ...window.live, pinned: true };
    const { id } = await chrome.windows.getCurrent();
    await chrome.storage.session.set({ favLinks: { [id]: { fav: 543 } } });
  });
  await panel.locator('.fav.open').dispatchEvent('contextmenu');
  await panel.getByRole('button', { name: 'Replace favorite URL with current page' }).click();
  await pollChrome(panel, async url => (await chrome.storage.local.get('favorites')).favorites[0].url === url, url + '/Next');
  assert.equal(await panel.locator('.fav.open').getAttribute('title'), 'Saved');
});

test('empty names, unnamed groups, and menus near the bottom of the panel', async t => {
  const { panel } = await openSnark(t);
  await panel.evaluate(async () => {
    chrome.tabGroups.query = async () => [{ id: 45, title: 'Adopt', color: 'grey' }, { id: 46, title: '', color: 'green' }];
    await chrome.storage.sync.set({ features: { groupPins: { pinsAtTop: null } } });
  });
  await seed(panel, [space('work', 'Work'), pin('p', 'work')]);
  await panel.locator('#bar [title="Unnamed group"]').waitFor();
  await row(panel, 'p').waitFor();
  const loose = panel.locator('.loose .tab').first();
  await loose.locator('.title').dispatchEvent('dblclick');
  await loose.dispatchEvent('contextmenu');
  await panel.getByRole('button', { name: 'Move to Unnamed group' }).waitFor();
  await panel.keyboard.press('Escape');
  await row(panel, 'p').evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientY: innerHeight - 2 })));
  await panel.getByRole('button', { name: 'Move to Unnamed group' }).waitFor();
  assert.ok(await panel.locator('#menu').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  await panel.locator('#menu .label, #menu hr').first().dispatchEvent('click');
  await panel.getByRole('button', { name: 'Move to Adopt' }).click();
  await pollChrome(panel, async () => {
    const tree = (await chrome.storage.local.get('tree')).tree;
    return tree.find(n => n.id === 'p').parent === tree.find(n => n.title === 'Adopt')?.id;
  });
  const head = panel.locator('.page-head[data-id="work"]');
  await head.dispatchEvent('contextmenu');
  await panel.getByRole('button', { name: 'Icon (emoji)…' }).click();
  await rename(panel, '🌱');
  await pollTree(panel, 'work', { icon: '🌱' });
  await panel.locator('#bar [data-space="work"]').filter({ hasText: '🌱' }).waitFor();
  await head.dispatchEvent('contextmenu');
  await panel.getByRole('button', { name: 'Icon (emoji)…' }).click();
  await rename(panel, '');
  await pollTree(panel, 'work', { icon: '' });
  await head.dispatchEvent('contextmenu');
  await panel.getByRole('button', { name: 'Move space right' }).click();
  await panel.waitForFunction(() => document.querySelector('.bar-space').title === 'Adopt');
  await panel.locator('#bar').dispatchEvent('dblclick');
  await panel.locator('#bar').dispatchEvent('contextmenu');
  await panel.locator('#import-input').dispatchEvent('contextmenu');
  assert.equal(await panel.locator('#menu').count(), 0);
});

test('stale actions during a backup replacement cannot open tabs or change the new tree', async t => {
  const { panel } = await openSnark(t);
  const a = space('a', 'Work');
  const old = space('__archive__', 'Archive');
  await panel.evaluate(async data => {
    await chrome.storage.sync.set({ features: { groupPins: { newTabsJoinSpace: false } } });
    await chrome.storage.local.set(data);
  }, { tree: [a, folder('f', 'a'), old, pin('past', old.id)], favorites: [{ id: 'saved', title: 'Fav', url: site + '/fav' }] });
  await row(panel, 'f').waitFor();
  await panel.locator('[data-act="view-archive"]').click();
  await panel.locator('.apin').waitFor();
  await panel.locator('#bar [data-space="a"]').click();
  // A menu keeps its original callbacks even after its row has been removed.
  await row(panel, 'f').dispatchEvent('contextmenu');
  await seed(panel, [a]);
  await row(panel, 'f').waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'Archive folder' }).click();
  await panel.locator('#notice').filter({ hasText: 'Archived “item”' }).waitFor();
  await panel.locator('[data-act="notice-close"]').click();
  await panel.locator('.loose .tab').click();
  // Spaces are disabled in another window, leaving hidden rows in the DOM.
  await panel.evaluate(() => chrome.storage.sync.set({ features: { groupPins: { enabled: false } } }));
  await panel.locator('#off').waitFor();
  await panel.evaluate(async () => {
    chrome.tabs.query = async () => [];
    chrome.tabs.update = chrome.tabs.create = async () => { window.unexpectedOpen = true; };
    await chrome.storage.local.set({ tree: [], favorites: [] });
    await chrome.storage.sync.set({ features: { groupPins: { enabled: false }, copyUrl: { enabled: false } } });
  });
  await panel.locator('#settings-body .feature.off').filter({ hasText: 'Copy URL' }).waitFor({ state: 'attached' });
  for (const sel of ['.fav', '.loose .tab', '.apin']) await panel.locator(sel).dispatchEvent('click');
  assert.equal(await panel.evaluate(() => !!window.unexpectedOpen), false);
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), []);
});

test('a stale folder creation cannot start a rename after its parent was removed', async t => {
  const { panel } = await openSnark(t);
  const a = space('a', 'Work');
  await seed(panel, [a, folder('old', 'a')]);
  await row(panel, 'old').dispatchEvent('contextmenu');
  await seed(panel, [a]);
  await row(panel, 'old').waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'New folder inside' }).click();
  const after = await panel.evaluate(async () => {
    const { serialize, getTree } = await import('/core/tree.js');
    return serialize(getTree);
  });
  assert.deepEqual(after, [a]);
  assert.equal(await panel.locator('input.rename').count(), 0);
  assert.equal(await panel.locator('.folder').count(), 0);
});

test('missing or untitled spaces do not break reveal, archive restoration or new tabs', async t => {
  const { panel } = await openSnark(t);
  const untitled = { ...space('a', 'Work'), title: null };
  const orphan = pin('lost', 'gone');
  const old = space('__archive__', 'Archive');
  await seed(panel, [untitled, orphan, old, pin('p', old.id)]);
  await panel.locator('#bar [title="Unnamed group"]').waitFor();
  await panel.evaluate(async () => {
    const { id: windowId } = await chrome.windows.getCurrent();
    await chrome.runtime.sendMessage({ target: 'sw', type: 'search-reveal', windowId, entry: { kind: 'pin', id: 'lost' } });
  });
  await panel.emulateMedia({ colorScheme: 'dark' });
  await panel.locator('[data-act="view-archive"]').click();
  await panel.waitForFunction(() => document.body.style.getPropertyValue('--g1') === '#25282f');
  await panel.locator('.apin [data-act="arch-restore"]').dispatchEvent('click');
  await panel.locator('#notice').filter({ hasText: 'Restored to its space.' }).waitFor();
  await pollTree(panel, 'p', { parent: 'a' });
  await panel.keyboard.press('Escape');
  await seed(panel, [space('', 'No key')]);
  await panel.locator('#bar [title="No key"]').waitFor();
  await panel.evaluate(() => {
    chrome.tabs.create = async () => { window.opened = true; return { id: 7 }; };
    chrome.tabs.group = async () => { window.grouped = true; };
  });
  await panel.locator('[data-act="new-tab"]').click();
  assert.deepEqual(await panel.evaluate(() => [window.opened, !!window.grouped]), [true, false]);
  await seed(panel, []);
  await panel.locator('.page .empty').waitFor();
  await panel.locator('#pages').dispatchEvent('scrollend');
  assert.equal(await panel.locator('#bar .bar-space').count(), 0);
});

test('deleting a space while its selection is being saved cancels tab activation', async t => {
  const { panel } = await openSnark(t);
  const keep = space('a', 'Work');
  await seed(panel, [keep, space('b', 'Removed')]);
  await panel.locator('#bar [data-space="b"]').waitFor();
  await panel.evaluate(() => {
    const set = chrome.storage.session.set.bind(chrome.storage.session);
    chrome.storage.session.set = async data => {
      if (Object.values(data.activeSpace ?? {}).includes('b')) {
        await new Promise(resolve => { window.finishSelection = resolve; });
        return;
      }
      return set(data);
    };
  });
  await panel.locator('#bar [data-space="b"]').click();
  await panel.waitForFunction(() => !!window.finishSelection);
  await seed(panel, [keep]);
  await panel.locator('#bar .on[title="Work"]').waitFor();
  await panel.evaluate(() => window.finishSelection());
  assert.equal(await panel.locator('.page').count(), 1);
});
