import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, reloadPanel, site, space, folder, pin, row, seed, menu, rename, pollTree, pollChrome, startDrag } from './fixture.js';

test('spaces adopt Chrome groups, assign unused colors, and drive tab activation', async (t) => {
  const { panel } = await openSnark(t);
  const group = await panel.evaluate(async ({ site }) => {
    const tab = await chrome.tabs.create({ url: site + '/Existing', active: false });
    const group = await chrome.tabs.group({ tabIds: [tab.id] });
    await chrome.tabGroups.update(group, { title: 'Chrome group', color: 'cyan' });
    return { group, tab: tab.id };
  }, { site });
  await panel.locator('#bar').getByTitle('Chrome group', { exact: true }).waitFor();
  await panel.locator('#bar').getByTitle('New space', { exact: true }).click();
  await rename(panel, 'Writing');
  await panel.locator('#bar').getByTitle('Writing', { exact: true }).waitFor();
  const writing = await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree.find((node) => node.title === 'Writing'));
  assert.notEqual(writing.color, 'cyan');

  await panel.locator('#bar').getByTitle('Chrome group', { exact: true }).click();
  await pollChrome(panel, async (id) => (await chrome.tabs.get(id)).active, group.tab);
  // The fixture hosts the sidebar in a regular tab. Bring it forward after checking activation.
  await panel.bringToFront();
  const groupHeader = panel.locator('.page-head').filter({ hasText: 'Chrome group' });
  await groupHeader.locator('[data-act="menu"]').dispatchEvent('click');
  await panel.locator('#menu').getByRole('button', { name: 'Rename…', exact: true }).click();
  await rename(panel, 'Renamed group');
  await pollChrome(panel, async (id) => (await chrome.tabGroups.get(id)).title === 'Renamed group', group.group);
});

test('nested folders start collapsed, keep expansion on reload, and keep contents on delete', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), folder('outer', 'work', 'Outer folder'), pin('pin', 'outer', 'Reference')]);
  await panel.locator('.folder.collapsed[data-id="outer"]').waitFor();
  assert.equal(await row(panel, 'pin').count(), 0);
  await menu(panel, row(panel, 'outer'), 'New folder inside');
  await rename(panel, 'Nested folder');
  await panel.locator('.folder.collapsed').filter({ hasText: 'Nested folder' }).waitFor();
  await reloadPanel(panel);
  await row(panel, 'pin').waitFor();
  await menu(panel, row(panel, 'outer'), 'Delete folder (keeps its contents)');
  await pollTree(panel, 'pin', { parent: 'work' });
  await row(panel, 'outer').waitFor({ state: 'detached' });
});

test('pin navigation keeps the saved URL and closing and reopening returns to it', async (t) => {
  const { context, panel } = await openSnark(t);
  const saved = pin('pin', 'work', 'Reference', 'Saved');
  await seed(panel, [space('work', 'Work'), saved]);
  const opening = context.waitForEvent('page');
  await row(panel, 'pin').click();
  const tab = await opening;
  await tab.waitForURL(saved.url);
  await tab.goto(site + '/Current');
  const pinRow = row(panel, 'pin');
  await pinRow.getByRole('button', { name: 'Current', exact: true }).waitFor();
  await pollTree(panel, 'pin', { url: saved.url, title: saved.title });
  await pinRow.getByRole('button', { name: 'Go to pinned URL for Reference' }).click();
  await tab.waitForURL(saved.url);
  await tab.goto(site + '/Another');
  await pinRow.getByTitle('Close tab, keep pinned').click({ force: true });
  await panel.locator('.pin.closed[data-id="pin"]').waitFor();
  const reopening = context.waitForEvent('page');
  await pinRow.click();
  await (await reopening).waitForURL(saved.url);
});

test('a pin can be archived and restored to its original folder and position', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), folder('docs', 'work'), pin('first', 'docs'), pin('second', 'docs')]);
  await row(panel, 'docs').click();
  await menu(panel, row(panel, 'first'), 'Archive');
  await pollTree(panel, 'first', { parent: '__archive__' });
  await panel.locator('#bar').getByRole('button', { name: 'Archive', exact: true }).click();
  await menu(panel, row(panel, 'first'), 'Restore (put back where it was)');
  await pollTree(panel, 'first', { parent: 'docs' });
  const siblings = await panel.evaluate(async () =>
    (await chrome.storage.local.get('tree')).tree.filter((item) => item.parent === 'docs').map((item) => item.id));
  assert.deepEqual(siblings, ['first', 'second']);
});

test('favorites open a Chrome-pinned tab and keep the saved favorite when that tab closes', async (t) => {
  const { context, panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), pin('ref', 'work', 'Reference')]);
  await menu(panel, row(panel, 'ref'), 'Add to Favorites');
  const favorite = panel.locator('#favorites [data-kind="fav"]');
  await favorite.waitFor();
  const opening = context.waitForEvent('page');
  await favorite.click();
  const tab = await opening;
  await tab.waitForURL(site + '/ref');
  await pollChrome(panel, async (url) => (await chrome.tabs.query({ pinned: true })).some((tab) => tab.url === url), site + '/ref');
  await menu(panel, favorite, 'Close tab (keep favorite)');
  await pollChrome(panel, async (url) => !(await chrome.tabs.query({ pinned: true })).some((tab) => tab.url === url), site + '/ref');
  await panel.locator('#favorites .fav.closed').waitFor();
  await menu(panel, favorite, 'Remove from Favorites');
  await favorite.waitFor({ state: 'detached' });
});

test('dragging a saved pin into a folder and onto another space updates the tree', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), space('home', 'Home'), folder('docs', 'work'), pin('ref', 'work')]);
  const reference = row(panel, 'ref');
  await reference.dragTo(row(panel, 'docs'));
  await pollTree(panel, 'ref', { parent: 'docs' });
  await reference.waitFor({ state: 'detached' });
  assert.equal(await row(panel, 'docs').locator('.count').textContent(), '1');
  await row(panel, 'docs').click();
  const home = panel.locator('#bar').getByTitle('Home', { exact: true });
  const drag = await startDrag(panel, reference);
  await drag.over(home);
  assert.match(await home.getAttribute('class'), /drop-into/);
  await drag.drop(home);
  await pollTree(panel, 'ref', { parent: 'home' });
  await panel.locator('.page[data-space="home"] .pin[data-id="ref"]').waitFor();
});

test('moving a live pinned tab in Chrome updates its saved space', async (t) => {
  const { context, panel } = await openSnark(t);
  const work = space('work', 'Work');
  const home = space('home', 'Home');
  const saved = pin('ref', 'work', 'Reference');
  await seed(panel, [work, home, saved]);
  const homePage = await context.newPage();
  await homePage.goto(site + '/Home');
  const homeGroup = await panel.evaluate(async (url) => {
    const [tab] = (await chrome.tabs.query({})).filter((tab) => tab.url === url);
    const group = await chrome.tabs.group({ tabIds: [tab.id] });
    await chrome.tabGroups.update(group, { title: 'Home', color: 'blue' });
    return group;
  }, site + '/Home');
  await panel.locator('#bar').getByTitle('Work', { exact: true }).click();
  const newPage = context.waitForEvent('page');
  await row(panel, 'ref').click();
  await (await newPage).waitForURL(saved.url);
  await pollChrome(panel, async () => !!(await chrome.storage.session.get('pinLinks')).pinLinks?.ref);
  await panel.evaluate(async (groupId) => {
    const { pinLinks } = await chrome.storage.session.get('pinLinks');
    await chrome.tabs.group({ tabIds: [pinLinks.ref], groupId });
  }, homeGroup);
  await pollTree(panel, 'ref', { parent: 'home' });
});

test('opening pin copies in a tab and a window leaves the original pin intact', async (t) => {
  const { context, panel } = await openSnark(t);
  const reference = pin('ref', 'work', 'Reference');
  await seed(panel, [space('work', 'Work'), reference]);
  const original = context.waitForEvent('page');
  await row(panel, 'ref').click();
  await (await original).waitForURL(reference.url);

  const duplicate = context.waitForEvent('page');
  await menu(panel, row(panel, 'ref'), 'Duplicate');
  await (await duplicate).waitForURL(reference.url);
  const windowPage = context.waitForEvent('page');
  await menu(panel, row(panel, 'ref'), 'Open in Window');
  await (await windowPage).waitForURL(reference.url);
  const [matchingTabs, saved] = await panel.evaluate(async (url) => [
    (await chrome.tabs.query({})).filter((tab) => tab.url === url),
    (await chrome.storage.local.get('tree')).tree.filter((node) => node.type === 'pin'),
  ], reference.url);
  assert.equal(matchingTabs.length, 3);
  assert.equal(new Set(matchingTabs.map((tab) => tab.windowId)).size, 2);
  assert.deepEqual(saved, [reference]);
});

test('favorites remain in the same order across spaces', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), space('home', 'Home'), pin('a', 'work', 'First'), pin('b', 'work', 'Second')]);
  await menu(panel, row(panel, 'a'), 'Add to Favorites');
  await menu(panel, row(panel, 'b'), 'Add to Favorites');
  const favorites = panel.locator('#favorites [data-kind="fav"]');
  const first = favorites.nth(0);
  const second = favorites.nth(1);
  await second.waitFor();
  const firstButton = await first.getAttribute('data-id');
  const secondButton = await second.getAttribute('data-id');
  await second.dragTo(first);
  await pollChrome(panel, async (id) => (await chrome.storage.local.get('favorites')).favorites[0]?.id === id, secondButton);
  await panel.locator('#bar').getByTitle('Home', { exact: true }).click();
  assert.deepEqual(await favorites.evaluateAll((items) => items.map((item) => item.dataset.id)), [secondButton, firstButton]);
});

test('opening and closing all pins respects saved group order', async (t) => {
  const { panel } = await openSnark(t);
  const first = pin('first', 'docs', 'First');
  const second = pin('second', 'docs', 'Second');
  await seed(panel, [space('work', 'Work'), folder('docs', 'work'), first, second]);
  await menu(panel, row(panel, 'docs'), 'Open all');
  await pollChrome(panel, async ({ first, second }) => {
    const tabs = await chrome.tabs.query({});
    const before = tabs.find((tab) => tab.url === first);
    const after = tabs.find((tab) => tab.url === second);
    return before && after && before.groupId !== -1 && before.groupId === after.groupId && before.index < after.index;
  }, { first: first.url, second: second.url });

  await menu(panel, row(panel, 'docs'), 'Close all');
  await pollChrome(panel, async (urls) => !(await chrome.tabs.query({})).some((tab) => urls.includes(tab.url)), [first.url, second.url]);
  await pollTree(panel, 'first', { parent: 'docs' });
  await pollTree(panel, 'second', { parent: 'docs' });
});

test('dragging a Today tab into and back out of the tree preserves the live tab', async (t) => {
  const { context, panel } = await openSnark(t);
  const page = await context.newPage();
  const url = site + '/Today';
  await page.goto(url);
  const original = await panel.evaluate(async (url) => {
    const [tab] = (await chrome.tabs.query({})).filter((tab) => tab.url === url);
    const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
    await chrome.tabGroups.update(groupId, { title: 'Work', color: 'blue' });
    return { id: tab.id, groupId };
  }, url);
  await seed(panel, [space('work', 'Work'), folder('docs', 'work')]);
  await panel.locator('#bar').getByTitle('Work', { exact: true }).click();
  await panel.locator(`.today [data-id="${original.id}"]`).dragTo(row(panel, 'docs'));
  await row(panel, 'docs').click();
  const saved = panel.locator('.tree [data-kind="pin"]').filter({ hasText: 'Today' });
  await saved.waitFor();
  await saved.dragTo(panel.locator('.page[data-space="work"] .today-head'));
  await saved.waitFor({ state: 'detached' });
  await panel.locator(`.today [data-id="${original.id}"]`).waitFor();
  assert.equal(await panel.evaluate(async (id) => (await chrome.tabs.get(id)).groupId, original.id), original.groupId);
});
