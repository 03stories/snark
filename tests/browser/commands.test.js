import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, reloadPanel, site, space, folder, pin, seed, row, rename, pollTree, pollChrome } from './fixture.js';

// A tab activation can put the panel host in the background. Send the same DOM
// event there, even when the target space isn't the foreground Chrome tab.
async function choose(panel, target, name) {
  await target.dispatchEvent('contextmenu');
  await panel.locator('#menu').getByRole('button', { name, exact: true }).click();
}

const action = (panel, name) => panel.locator(`[data-act="${name}"]`).first();
const bar = (panel, id) => panel.locator(`#bar [data-space="${id}"]`);
const active = (panel, id) => panel.locator(`#bar .on[data-space="${id}"]`).waitFor();
const tree = panel => panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree);

test('space menus change theme, color, icon, order and title, and removal needs a second click', async t => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('a', 'Alpha'), space('b', 'Beta'), space('c', 'Gamma'), pin('p', 'a')]);
  const head = row(panel, 'a');
  await choose(panel, head, 'Icon (emoji)…');
  await rename(panel, '🌱');
  await bar(panel, 'a').filter({ hasText: '🌱' }).waitFor();
  for (const [swatch, patch] of [['Mint', { theme: 'mint' }], ['green', { color: 'green' }]]) {
    await head.dispatchEvent('contextmenu');
    await panel.locator('#menu').getByTitle(swatch, { exact: true }).click();
    await pollTree(panel, 'a', patch);
  }
  await panel.emulateMedia({ colorScheme: 'dark' });
  await panel.waitForFunction(() => document.body.style.getPropertyValue('--g1') === '#17312a');
  await choose(panel, head, 'Rename…');
  await rename(panel, 'Garden');
  await panel.locator('#bar [title="Garden"]').waitFor();
  await choose(panel, head, 'Move space right');
  await panel.waitForFunction(() => document.querySelector('.bar-space').dataset.space === 'b');
  await choose(panel, head, 'Move space left');
  await panel.waitForFunction(() => document.querySelector('.bar-space').dataset.space === 'a');
  await choose(panel, head, 'New folder');
  await rename(panel, 'Plants');
  await panel.locator('.folder').filter({ hasText: 'Plants' }).waitFor();
  await choose(panel, head, 'Remove space…');
  assert.ok((await tree(panel)).some(n => n.id === 'p'));
  await panel.getByRole('button', { name: 'Remove “Garden” and its 1 pin? Click again' }).click();
  await head.waitFor({ state: 'detached' });
  assert.deepEqual((await tree(panel)).map(n => n.id), ['b', 'c']);
});

test('rename, edit, reset and replace a pin before moving, closing and deleting it', async t => {
  const { panel, context } = await openSnark(t);
  await seed(panel, [space('a', 'Alpha'), space('b', 'Beta'), folder('f', 'a'), { ...pin('p', 'a'), note: 'A <note>' }]);
  const p = row(panel, 'p');
  assert.equal(await p.locator('.note').textContent(), 'A <note>');
  await choose(panel, p, 'Rename…');
  await panel.locator('.rename').click();
  await panel.locator('.rename').press('Escape');
  await panel.locator('.rename').waitFor({ state: 'detached' });
  assert.equal((await tree(panel)).at(-1).title, 'p');
  await p.locator('.title').dispatchEvent('dblclick');
  await rename(panel, 'Saved');
  await p.filter({ hasText: 'Saved' }).waitFor();
  await choose(panel, p, 'Edit pinned URL…');
  await rename(panel, 'example.test/path');
  await pollTree(panel, 'p', { url: 'https://example.test/path' });
  await choose(panel, p, 'Edit pinned URL…');
  await rename(panel, site + '/Start');
  await p.locator('[data-page$="/Start"]').waitFor();
  const opened = context.waitForEvent('page');
  await p.click();
  const tab = await opened;
  await tab.waitForURL(site + '/Start');
  await tab.goto(site + '/Current');
  await p.locator('.pin-current').waitFor();
  await choose(panel, p, 'Go back to pinned URL');
  await tab.waitForURL(site + '/Start');
  await tab.goto(site + '/Replacement');
  await p.locator('.pin-current').filter({ hasText: 'Replacement' }).waitFor();
  await choose(panel, p, 'Replace pinned URL with current page');
  await pollTree(panel, 'p', { title: 'Saved', url: site + '/Replacement' });
  await choose(panel, p, 'Close tab (keep pinned)');
  await panel.locator('.pin.closed').waitFor();
  await choose(panel, p, 'Move to Beta');
  await pollTree(panel, 'p', { parent: 'b' });
  await choose(panel, row(panel, 'f'), 'Rename…');
  await rename(panel, 'Documents');
  await row(panel, 'f').filter({ hasText: 'Documents' }).waitFor();
  await choose(panel, row(panel, 'f'), 'Move to Beta');
  await pollTree(panel, 'f', { parent: 'b' });
  await bar(panel, 'b').click();
  await active(panel, 'b');
  await choose(panel, row(panel, 'b'), 'Open all pinned');
  await panel.locator('.pin.open').waitFor();
  await choose(panel, row(panel, 'b'), 'Close all pinned');
  await panel.locator('.pin.closed').waitFor();
  await choose(panel, p, 'Delete pin');
  await p.waitFor({ state: 'detached' });
});

test('a loose tab can start a space, move groups, become a favorite and unpin without closing', async t => {
  const { panel, context } = await openSnark(t);
  const page = await context.newPage();
  await page.goto(site + '/First');
  const loose = panel.locator('.loose .tab').filter({ hasText: 'First' }).first();
  const id = Number(await loose.getAttribute('data-id'));
  await choose(panel, loose, 'Pin to a new space');
  const pinned = panel.locator('.tree .pin.open');
  await pinned.waitFor();
  assert.equal((await tree(panel))[0].title, 'Pinned');
  await choose(panel, pinned, 'Unpin (keep tab open)');
  const tab = panel.locator(`.row.tab[data-id="${id}"]`).first();
  await tab.waitFor();
  await choose(panel, tab, 'Remove from space');
  await loose.waitFor();
  await choose(panel, loose, 'Move to Pinned');
  await panel.locator('.today .tab').waitFor();
  await choose(panel, tab, 'Pin to Pinned');
  await pinned.waitFor();
  await choose(panel, pinned, 'Unpin (keep tab open)');
  await choose(panel, tab, 'Add to Favorites');
  const favorite = panel.locator('.fav.open');
  await favorite.waitFor();
  await page.goto(site + '/Fresh');
  await pollChrome(panel, async id => (await chrome.tabs.get(id)).title === 'Fresh', id);
  // Wait for the panel to render the navigation, then open a fresh menu.
  await panel.waitForFunction(() => {
    document.querySelector('.fav.open')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    return [...document.querySelectorAll('#menu button')].some(b => b.textContent.startsWith('Replace favorite') && !b.disabled);
  });
  await panel.getByRole('button', { name: 'Replace favorite URL with current page' }).click();
  await pollChrome(panel, async url => (await chrome.storage.local.get('favorites')).favorites[0].url === url, site + '/Fresh');
  await choose(panel, favorite, 'Remove from Favorites');
  await favorite.waitFor({ state: 'detached' });
  await pollChrome(panel, async id => !(await chrome.tabs.get(id)).pinned, id);
  assert.equal(page.isClosed(), false);
});

test('extra Chrome pins can be activated, unpinned, added to favorites or closed', async t => {
  const { panel } = await openSnark(t);
  const ids = await panel.evaluate(async site => {
    const ids = [];
    for (const name of ['one', 'two', 'three']) {
      const tab = await chrome.tabs.create({ active: false, pinned: true, url: site + '/' + name });
      ids.push(tab.id);
    }
    return ids;
  }, site);
  const extra = i => panel.locator(`.extra[data-id="${ids[i]}"]`);
  await extra(0).click();
  await pollChrome(panel, async id => (await chrome.tabs.get(id)).active, ids[0]);
  // The sidebar renders the activation after Chrome updates the tab.
  await panel.locator(`.extra.active[data-id="${ids[0]}"]`).waitFor();
  assert.equal(await panel.locator('.extra.active').count(), 1);
  await choose(panel, extra(0), 'Unpin from Chrome');
  await extra(0).waitFor({ state: 'detached' });
  await choose(panel, extra(1), 'Add to Favorites');
  await panel.locator('.fav.open').waitFor();
  await choose(panel, extra(2), 'Close tab');
  await extra(2).waitFor({ state: 'detached' });
  await choose(panel, row(panel, ids[0]), 'Close tab');
  await row(panel, ids[0]).waitFor({ state: 'detached' });
  assert.deepEqual(await panel.evaluate(async () => (await chrome.tabs.query({ pinned: true })).map(t => t.id)), [ids[1]]);
});

test('unnamed groups can be recolored and saved, and New Tab joins the group', async t => {
  const { panel } = await openSnark(t);
  const groupId = await panel.evaluate(async site => {
    const tab = await chrome.tabs.create({ url: site + '/Group', active: false });
    return chrome.tabs.group({ tabIds: [tab.id] });
  }, site);
  const head = row(panel, 'g:' + groupId).first();
  await panel.locator('.today .tab').dispatchEvent('contextmenu');
  await panel.getByRole('button', { name: 'Pin to this space' }).waitFor();
  await panel.keyboard.press('Escape');
  await head.dispatchEvent('contextmenu');
  await panel.locator('#menu [title="purple"]').click();
  await pollChrome(panel, async id => (await chrome.tabGroups.get(id)).color === 'purple', groupId);
  await choose(panel, head, 'New folder');
  await rename(panel, 'Grouped');
  await panel.locator('.folder').filter({ hasText: 'Grouped' }).waitFor();
  assert.equal((await tree(panel))[0].title, 'Untitled');
  await action(panel, 'new-tab').click();
  await pollChrome(panel, async id => (await chrome.tabs.query({ groupId: id })).length === 2, groupId);
  await panel.locator('.today .tab.active [data-act="close-tab"]').dispatchEvent('click');
  await pollChrome(panel, async id => (await chrome.tabs.query({ groupId: id })).length === 1, groupId);
});

test('archived folders keep their hierarchy, allow opening copies, and require confirmation to delete', async t => {
  const { panel } = await openSnark(t);
  const a = { ...space('a', 'Work'), icon: '🌿' };
  await seed(panel, [a, folder('docs', 'a', 'Docs'), folder('sub', 'docs'), pin('p', 'sub')]);
  await choose(panel, row(panel, 'docs'), 'Archive folder');
  await action(panel, 'arch-restore-last').click();
  await pollTree(panel, 'docs', { parent: 'a' });
  await panel.getByText('Restored to 🌿 Work.').waitFor();
  await choose(panel, row(panel, 'docs'), 'Archive folder');
  await pollTree(panel, 'docs', { parent: '__archive__' });
  await action(panel, 'view-archive').click();
  await panel.locator('.afolder[data-id="docs"]').click();
  await row(panel, 'sub').click();
  await row(panel, 'p').click();
  await pollChrome(panel, async url => (await chrome.tabs.query({})).some(tab => tab.url === url), site + '/p');
  await choose(panel, row(panel, 'p'), 'Open (stays archived)');
  await pollChrome(panel, async url => (await chrome.tabs.query({})).filter(tab => tab.url === url).length === 2, site + '/p');
  await pollTree(panel, 'p', { parent: 'sub' });
  await choose(panel, row(panel, 'docs'), 'Delete now');
  await panel.getByRole('button', { name: 'Delete permanently? Click again' }).click();
  await row(panel, 'docs').waitFor({ state: 'detached' });
  assert.deepEqual((await tree(panel)).map(n => n.id), ['a', '__archive__']);
});

test('archive ages, missing-space recovery, and removing individual closed tabs', async t => {
  const { panel } = await openSnark(t);
  const old = space('__archive__', 'Archive');
  const archived = { ...pin('p', old.id), archivedAt: Date.now() - 3 * 86400e3 };
  await panel.evaluate(async data => chrome.storage.local.set(data), {
    tree: [old, archived],
    archive: ['one', 'two', 'three'].map(name => ({ title: name, url: site + '/' + name, closedAt: Date.now() - 2 * 3600e3 })),
  });
  await action(panel, 'view-archive').click();
  await row(panel, 'p').filter({ hasText: '3d ago' }).waitFor();
  await panel.locator('[data-kind="archived"]').first().filter({ hasText: '2h' }).waitFor();
  await action(panel, 'arch-after').locator('..').getByText('1 day').click();
  await row(panel, 'p').filter({ hasText: 'removed today' }).waitFor();
  await action(panel, 'arch-restore').dispatchEvent('click');
  await panel.locator('#notice.err').filter({ hasText: 'no space' }).waitFor();
  const closed = panel.locator('[data-kind="archived"]');
  await choose(panel, closed.filter({ hasText: 'one' }), 'Restore');
  await closed.filter({ hasText: 'one' }).waitFor({ state: 'detached' });
  await choose(panel, closed.filter({ hasText: 'two' }), 'Remove from list');
  await closed.filter({ hasText: 'two' }).waitFor({ state: 'detached' });
  await action(panel, 'forget').dispatchEvent('click');
  await closed.waitFor({ state: 'detached' });
  await seed(panel, [space('a', 'Rescue'), old, archived]);
  await bar(panel, 'a').waitFor();
  await action(panel, 'arch-restore').dispatchEvent('click');
  await pollTree(panel, 'p', { parent: 'a' });
  await action(panel, 'view-archive').click();
  await panel.locator('.tree .pin[data-id="p"]').waitFor();
});

test('split command is disabled when Chrome does not support split views', async t => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('a', 'Work'), pin('p', 'a')]);
  await panel.addInitScript(() => {
    chrome.tabs.createSplit = undefined;
  });
  await reloadPanel(panel);
  await row(panel, 'p').dispatchEvent('contextmenu');
  assert.ok(await panel.getByRole('button', { name: /needs Chrome/ }).isDisabled());
});

test('split commands handle existing splits, rejected operations and a disappearing active tab', async t => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('a', 'Work'), pin('p', 'a')]);
  await panel.addInitScript(() => {
    window.splits = [];
    chrome.tabs.createSplit = () => {};
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = params => params.active ? Promise.resolve(window.current ? [window.current] : []) : query(params);
    chrome.tabs.unsplit = async id => window.splits.push(['unsplit', id]);
    chrome.tabs.get = async id => ({ id, index: 3 });
    chrome.tabs.create = async options => {
      if (options.splitWithTabId && window.rejectSplit) throw new Error('split unavailable');
      window.splits.push(['create', options]);
    };
  });
  await reloadPanel(panel);
  await panel.evaluate(() => { window.current = { id: 5, splitViewId: 7 }; });
  await choose(panel, row(panel, 'p'), 'Open in Split');
  await panel.waitForFunction(() => window.splits.length === 2);
  await panel.evaluate(() => { window.current = { id: 5, index: 3 }; window.rejectSplit = true; });
  await choose(panel, row(panel, 'p'), 'Open in Split');
  await panel.waitForFunction(() => window.splits.length === 3);
  await panel.evaluate(() => { window.current = null; });
  await choose(panel, row(panel, 'p'), 'Open in Split');
  await choose(panel, row(panel, 'p'), 'Duplicate');
  const [unsplit, split, adjacent, fallback, copy] = await panel.evaluate(() => window.splits);
  assert.deepEqual(unsplit, ['unsplit', 7]);
  assert.deepEqual(split, ['create', { url: site + '/p', splitWithTabId: 5 }]);
  assert.equal(adjacent[1].index, 4);
  assert.equal(fallback[1].index, undefined);
  assert.equal(copy[1].url, site + '/p');
});
