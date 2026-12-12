import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../core/favorites.js';
import { tabFixture } from './tab-fixture.js';

const work = { title: 'Work', url: 'https://work.test/inbox' };
const docs = { url: 'https://docs.test/' };

test('first run imports one Chrome pin per site across windows and respects an emptied list', async () => {
  const { local } = tabFixture({ tabs: [
    { pinned: true, windowId: 1, ...work },
    { pinned: true, windowId: 2, url: 'https://work.test/calendar' },
    { pinned: true, windowId: 2, ...docs },
    { pinned: true, windowId: 1 },
    { pinned: false, url: 'https://other.test/' },
  ] });
  await F.seedFavorites();
  assert.deepEqual(local.favorites.map(({ title, url }) => [title, url]), [[work.title, work.url], [docs.url, docs.url]]);
  for (const fav of local.favorites) await F.removeFav(fav.id);
  await F.seedFavorites();
  assert.deepEqual(local.favorites, []);
});

test('favorites support insertion, reordering, updating and duplicate or stale drops', async () => {
  const { local } = tabFixture();
  const a = await F.addFav(work);
  const b = await F.addFav(docs, a.id);
  assert.deepEqual(await F.addFav(work), a);
  assert.deepEqual(local.favorites, [b, a]);
  await F.moveFav(a.id, b.id);
  assert.deepEqual(local.favorites, [a, b]);
  await F.moveFav(a.id);
  await F.moveFav(b.id, b.id);
  await F.moveFav('missing', a.id);
  const patch = { url: 'https://work.test/updated' };
  await F.updateFav(a.id, patch);
  assert.deepEqual(local.favorites, [b, { ...a, ...patch }]);
  await F.removeFav(a.id);
  assert.deepEqual(local.favorites, [b]);
});

test('favorites reserve linked tabs, then exact matches, before assigning remaining tabs by origin', () => {
  const favs = ['other', 'inbox', 'docs', 'extra'].map((id) => ({ id, url: 'https://work.test/' + id }));
  const tabs = [
    { id: 1, url: favs[1].url },
    { id: 2, url: 'https://work.test/elsewhere' },
    { id: 3, url: favs[0].url },
  ];
  const matches = F.matchFavTabs(favs, { docs: 3, other: 999 }, tabs);
  assert.deepEqual(matches, new Map([['docs', tabs[2]], ['inbox', tabs[0]], ['other', tabs[1]]]));
  assert.equal(F.origin('invalid address'), 'invalid address');
});

test('adding a tab pins it, and opening the favorite in another window creates a separate live link', async () => {
  const { session, tabs } = tabFixture({ tabs: [{ id: 1, windowId: 1, ...work }] });
  const fav = await F.addTabAsFav(tabs[0]);
  assert.equal(tabs[0].pinned, true);
  tabs[0].url = docs.url;
  const created = await F.openFav(fav, 2);
  assert.deepEqual(created, { id: 2, windowId: 2, active: true, pinned: true, url: work.url });
  assert.equal((await F.openFav(fav, 1)).id, 1);
  assert.equal(tabs[0].active, true);
  assert.equal(tabs[0].url, docs.url);
  assert.equal(tabs.length, 2);
  assert.deepEqual(session.favLinks, { 1: { [fav.id]: 1 }, 2: { [fav.id]: created.id } });
});

test('after a restart a matching Chrome pin is re-linked in its own window', async () => {
  const { session, tabs } = tabFixture({ tabs: [{ id: 5, windowId: 3, pinned: true, ...work }] });
  const fav = await F.addFav(work);
  await F.openFav(fav, 3);
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].active, true);
  assert.deepEqual(session.favLinks, { 3: { [fav.id]: 5 } });
});

test('a Chrome tab returned without an ID clears a stale favorite link until the next match', async (t) => {
  const { session } = tabFixture();
  const fav = await F.addFav(work);
  session.favLinks = { 1: { [fav.id]: 99 }, 2: { [fav.id]: 2 } };
  t.mock.method(chrome.tabs, 'create', async (fields) => fields);
  await F.openFav(fav, 1);
  assert.deepEqual(session.favLinks, { 1: {}, 2: { [fav.id]: 2 } });
});
