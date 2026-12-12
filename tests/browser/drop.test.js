import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, site, space, pin, folder, row, seed, pollTree } from './fixture.js';

const work = space('work', 'Work');
const home = space('home', 'Home');
const archived = '__archive__';
const archiveButton = (panel) => panel.locator('#bar [data-drop="archive"]');
const spaceButton = (panel, id) => panel.locator(`#bar [data-space="${id}"]`);
const page = (panel, id) => panel.locator(`.page[data-space="${id}"]`);
const readTree = (panel) => panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree);

// Moving and clearing the archive metadata are separate storage updates.
async function expectRestored(panel, expected) {
  await panel.waitForFunction(async ({ id, parent }) => {
    const node = (await chrome.storage.local.get('tree')).tree.find((item) => item.id === id);
    return node?.parent === parent && !('from' in node) && !('archivedAt' in node);
  }, expected);
  assert.deepEqual((await readTree(panel)).find((item) => item.id === expected.id), expected);
}

// Use a shared DataTransfer for gestures where we need to pause between
// dragover and drop, inspect the indicator or exercise a rejected drop.
async function startDrag(panel, source) {
  const dataTransfer = await panel.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer });
  async function dispatch(target, type, fraction) {
    const box = await target.boundingBox();
    assert.ok(box, `Drop target is hidden: ${target}`);
    await target.dispatchEvent(type, { dataTransfer, clientY: box.y + box.height * fraction });
  }
  return {
    over: (target, fraction = 0.5) => dispatch(target, 'dragover', fraction),
    async drop(target, fraction = 0.5) {
      await dispatch(target, 'drop', fraction);
      await dataTransfer.dispose();
    },
  };
}

async function looseTab(panel, name) {
  const url = `${site}/${name}`;
  const id = await panel.evaluate(async (url) => {
    await chrome.storage.sync.set({ features: { groupPins: { newTabsJoinSpace: false } } });
    return (await chrome.tabs.create({ url, active: false })).id;
  }, url);
  await panel.waitForFunction(async ({ id, url }) => {
    const tab = await chrome.tabs.get(id);
    return tab.url === url && tab.status === 'complete';
  }, { id, url });
  return id;
}

test('drop position controls pin and collapsed-folder sibling order', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [work, pin('a', work.id), folder('docs', work.id), pin('b', work.id)]);
  const move = async (from, onto, fraction, expected) => {
    const target = row(panel, onto);
    const drag = await startDrag(panel, row(panel, from));
    await drag.over(target, fraction);
    assert.match(await target.getAttribute('class'), fraction < 0.5 ? /drop-before/ : /drop-after/);
    await drag.drop(target, fraction);
    await panel.waitForFunction((order) =>
      Array.from(document.querySelectorAll('.tree .row'), (el) => el.dataset.id).join() === order, expected.join());
    assert.deepEqual((await readTree(panel)).filter((n) => n.parent === work.id).map((n) => n.id), expected);
  };
  await move('b', 'a', 0.1, ['b', 'a', 'docs']);
  await move('b', 'a', 0.9, ['a', 'b', 'docs']);
  await move('a', 'docs', 0.9, ['b', 'docs', 'a']);
  await move('a', 'docs', 0.1, ['b', 'a', 'docs']);
});

test('only valid drag targets show indicators and rejected drops leave the tree alone', async (t) => {
  const { panel } = await openSnark(t);
  const tree = [work, folder('docs', work.id), pin('a', 'docs')];
  await panel.evaluate(() => chrome.storage.local.set({ favorites: [{ id: 'fav', url: 'https://example.test/', title: 'Fav' }] }));
  await seed(panel, tree);
  await row(panel, 'docs').click();
  const child = row(panel, 'a');
  await child.waitFor();
  const fav = panel.locator('#favorites .fav');
  const target = panel.locator('.today-head');
  for (const [source, rejected] of [
    [row(panel, 'docs'), [child, fav, target]],
    [fav, [archiveButton(panel), child]],
    [child, [child]],
    [panel.locator('.page-head'), [target]], // text drag from outside a draggable row
  ]) {
    const drag = await startDrag(panel, source);
    for (const item of rejected) {
      await drag.over(item);
      assert.equal(await panel.locator('.drop-before,.drop-after,.drop-into').count(), 0);
    }
    await drag.drop(rejected.at(-1));
    assert.equal(await panel.locator('body.dragging-any').count(), 0);
    assert.deepEqual(await readTree(panel), tree);
  }
});

test('hovering opens the target space without moving a pin until the drop', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [work, home, pin('a', work.id)]);
  const drag = await startDrag(panel, row(panel, 'a'));
  await drag.over(spaceButton(panel, work.id));
  await drag.over(spaceButton(panel, home.id));
  await panel.locator('#bar .bar-space.on[data-space="home"]').waitFor();
  await pollTree(panel, 'a', { parent: work.id });
  const hint = page(panel, home.id).locator('[data-kind="space-empty"]');
  await drag.over(hint);
  assert.equal(await panel.locator('.hint.drop-into').count(), 1);
  await drag.drop(hint);
  await pollTree(panel, 'a', { parent: home.id });
  await page(panel, home.id).locator('[data-id="a"]').waitFor();
});

test('dragging tabs between Today, a space icon and Not in a space preserves them without extra pins', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [work, home, pin('closed', work.id)]);
  const id = await looseTab(panel, 'Loose');
  const workPage = page(panel, work.id);
  const loose = workPage.locator(`.loose [data-id="${id}"]`);
  const today = workPage.locator(`.today [data-id="${id}"]`);
  await row(panel, 'closed').dragTo(workPage.locator('.today-head'));
  await row(panel, 'closed').waitFor({ state: 'detached' });
  await loose.dragTo(workPage.locator('.today-head'));
  await today.waitFor();
  await today.dragTo(workPage.locator('.loose-head'));
  await loose.waitFor();
  await loose.dragTo(spaceButton(panel, home.id));
  await page(panel, home.id).locator(`.today [data-id="${id}"]`).waitFor();
  const group = await panel.evaluate(async (id) => chrome.tabGroups.get((await chrome.tabs.get(id)).groupId), id);
  assert.equal(group.title, 'Home');
  assert.deepEqual(await readTree(panel), [work, home]);
});

test('dropping a tab on the space header pins it and dropping that pin outside the space ungroups it', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [work]);
  const id = await looseTab(panel, 'Reading');
  const loose = panel.locator(`.loose [data-id="${id}"]`);
  await loose.dragTo(panel.locator('.page-head'));
  const saved = panel.locator('.tree .pin.open');
  await saved.waitFor();
  assert.equal((await readTree(panel))[1].url, site + '/Reading');
  await saved.dragTo(panel.locator('.loose-head'));
  await loose.waitFor();
  assert.equal(await panel.evaluate(async (id) => (await chrome.tabs.get(id)).groupId, id), -1);
  assert.deepEqual(await readTree(panel), [work]);
});

test('dragging closed pins, live pins and loose tabs into Favorites preserves URLs, order and live links', async (t) => {
  const { panel } = await openSnark(t);
  const saved = pin('saved', work.id, 'Saved');
  const closed = pin('closed', work.id, 'Closed');
  const live = await looseTab(panel, 'Current');
  const loose = await looseTab(panel, 'Loose');
  await panel.evaluate(async ({ live, tree }) => {
    await chrome.storage.local.set({ tree, favorites: [{ id: 'first', title: 'First', url: 'https://first.test/' }] });
    await chrome.storage.session.set({ pinLinks: { saved: live } });
  }, { live, tree: [work, saved, closed] });
  const favorites = panel.locator('#favorites');
  await row(panel, 'closed').dragTo(favorites);
  await favorites.getByTitle('Closed').waitFor();
  await panel.locator('.drifted[data-id="saved"]').dragTo(favorites.getByTitle('Closed'));
  await favorites.locator('.open[title="Saved"]').waitFor();
  await row(panel, loose).dragTo(favorites, { targetPosition: { x: 5, y: 5 } });
  await panel.waitForFunction(async (id) => {
    const { favLinks } = await chrome.storage.session.get('favLinks');
    return Object.values(favLinks[(await chrome.windows.getCurrent()).id]).includes(id);
  }, loose);
  const { favs, linked } = await panel.evaluate(async () => {
    const { favorites } = await chrome.storage.local.get('favorites');
    const { favLinks } = await chrome.storage.session.get('favLinks');
    const links = favLinks[(await chrome.windows.getCurrent()).id];
    return { favs: favorites.map((f) => f.url), linked: favorites.map((f) => links[f.id] ?? null) };
  });
  assert.deepEqual(favs, ['https://first.test/', saved.url, closed.url, site + '/Loose']);
  assert.deepEqual(linked, [null, live, null, loose]);
  assert.deepEqual(await readTree(panel), [work]);
});

test('a tab closed mid-drag leaves no stray pin, favorite, archived tab or group', async (t) => {
  const { panel } = await openSnark(t);
  const favorites = [{ id: 'first', title: 'First', url: 'https://first.test/' }];
  const initial = { tree: [work], favorites, archive: [] };
  await panel.evaluate((data) => chrome.storage.local.set(data), initial);
  const targets = [
    panel.locator('.page-head'), panel.locator('#favorites'), archiveButton(panel),
    panel.locator('.loose-head'), spaceButton(panel, work.id),
  ];
  for (const target of targets) {
    const id = await looseTab(panel, 'Transient');
    const source = row(panel, id);
    const drag = await startDrag(panel, source);
    await drag.over(target);
    assert.equal(await panel.locator('.drop-into').count(), 1, `Not accepted by ${target}`);
    await panel.evaluate((id) => chrome.tabs.remove(id), id);
    await drag.drop(target);
    await source.waitFor({ state: 'detached' });
    assert.equal(await panel.locator('.drop-into').count(), 0);
    assert.deepEqual(await panel.evaluate(() => chrome.tabGroups.query({})), []);
    const saved = await panel.evaluate(() => chrome.storage.local.get(['tree', 'favorites', 'archive']));
    assert.deepEqual(saved, initial, `Saved a closed tab on ${target}`);
  }
});

test('hovering over Archive separates put-away folders from closed tabs, and folders drag back to a space', async (t) => {
  const { panel } = await openSnark(t);
  const docs = folder('docs', work.id);
  await seed(panel, [work, home, docs, pin('child', docs.id)]);
  const id = await looseTab(panel, 'ReadLater');
  await page(panel, work.id).locator(`.loose [data-id="${id}"]`).dragTo(archiveButton(panel));
  await panel.waitForFunction(async () => (await chrome.storage.local.get('archive')).archive?.length === 1);
  const drag = await startDrag(panel, row(panel, 'docs'));
  await drag.over(archiveButton(panel));
  const putAway = panel.locator('#archive-view [data-zone="archive"]');
  await putAway.waitFor();
  const closed = panel.locator('#archive-view [data-kind="archived"]');
  assert.match(await closed.textContent(), /ReadLater/);
  await drag.over(closed);
  assert.equal(await panel.locator('.drop-into').count(), 0);
  await drag.over(putAway);
  await drag.drop(putAway);
  await pollTree(panel, 'docs', { parent: archived });
  const stored = panel.locator('#archive-view .afolder[data-id="docs"]');
  const out = await startDrag(panel, stored);
  await out.over(putAway);
  assert.equal(await panel.locator('.drop-into').count(), 0);
  await out.over(archiveButton(panel));
  await out.over(spaceButton(panel, home.id));
  await out.drop(spaceButton(panel, home.id));
  await expectRestored(panel, { ...docs, parent: home.id });
  await pollTree(panel, 'child', { parent: docs.id });
});

test('a pin dragged from Archive can be copied to Favorites or moved into a folder, never into Today', async (t) => {
  const { panel } = await openSnark(t);
  const saved = pin('saved', work.id, 'Saved');
  await panel.evaluate(() => chrome.storage.local.set({ favorites: [{ id: 'first', title: 'First', url: 'https://first.test/' }] }));
  await seed(panel, [
    work, folder('docs', work.id), space(archived, 'Archive'),
    { ...saved, parent: archived, archivedAt: Date.now(), from: { parent: work.id } },
  ]);
  await row(panel, 'docs').waitFor();
  const dragBack = async () => {
    await archiveButton(panel).click();
    const drag = await startDrag(panel, panel.locator('#archive-view .apin'));
    await drag.over(spaceButton(panel, work.id));
    await panel.locator('#pages').waitFor();
    return drag;
  };
  const copy = await dragBack();
  await copy.over(panel.locator('.today-head'));
  assert.equal(await panel.locator('.drop-into').count(), 0);
  await copy.drop(panel.locator('#favorites'));
  await panel.locator('#favorites').getByTitle('Saved').waitFor();
  await pollTree(panel, saved.id, { parent: archived });
  const move = await dragBack();
  await move.drop(row(panel, 'docs'));
  await expectRestored(panel, { ...saved, parent: 'docs' });
});
