import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../core/search.js';
import { ARCHIVE_ID } from '../core/tree.js';
import { gather } from '../search/data.js';
import { tabFixture } from './tab-fixture.js';

const tree = [
  { id: 'home', type: 'folder', parent: null, title: 'Home', icon: '🏠' },
  { id: 'trip', type: 'folder', parent: 'home', title: 'Travel' },
  { id: 'money', type: 'folder', parent: 'trip', title: 'Bookings & money' },
  { id: 'irs', type: 'pin', parent: 'money', title: 'LHB Travel Credit', url: 'https://www.lhb.test/credits-deductions/individuals/travel-credit', note: 'Room 8839' },
  { id: 'bills', type: 'folder', parent: 'home', title: 'Bills' },
  { id: 'power', type: 'pin', parent: 'bills', title: 'Gas & Power', url: 'https://www.gaspower.test/' },
  { id: 'work', type: 'folder', parent: null, title: 'Projects' },
  { id: 'gh', type: 'pin', parent: 'work', title: 'GitHub', url: 'https://github.com/03stories/snark' },
  { id: ARCHIVE_ID, type: 'folder', parent: null, title: 'Archive' },
  { id: 'old', type: 'pin', parent: ARCHIVE_ID, title: 'Old GitHub board', url: 'https://github.com/orgs/x/projects/1' },
];
const spaces = [
  { key: 'home', title: 'Home', root: tree[0] },
  { key: 'work', title: 'Projects', root: tree[6] },
];
const entries = S.entriesFrom({
  tree, spaces, links: { gh: 5 },
  favs: [{ id: 'f1', title: 'Gmail', url: 'https://mail.google.com/' }],
  tabs: [{ id: 99, title: 'Snark issues', url: 'https://github.com/03stories/snark/issues', spaceKey: 'work' }],
  closed: [{ title: 'Recipe', url: 'https://cooking.example/recipe', closedAt: 1 }],
  actions: [{ id: 'settings', title: 'Open Settings', keywords: 'preferences options' }],
});
const ids = (q, o) => S.search(entries, q, o).map((h) => S.keyOf(h.entry));

test('entries carry folder paths starting at the space (with its icon)', () => {
  const irs = entries.find((e) => e.id === 'irs');
  assert.deepEqual(irs.path, ['🏠 Home', 'Travel', 'Bookings & money']);
  assert.equal(irs.spaceKey, 'home');
  assert.equal(entries.find((e) => e.id === 'old').archived, true);
  assert.deepEqual(entries.find((e) => e.id === 'old').path, ['Archive']);
  assert.equal(entries.find((e) => e.id === 'gh').open, true);
  assert.equal(entries.filter((e) => e.kind === 'space').length, 2);
});

test('title prefix beats everything; pins outrank archived copies', () => {
  const r = ids('git');
  assert.equal(r[0], 'pin:gh');
  assert.ok(r.indexOf('pin:old') > r.indexOf('pin:gh'));
});

test('every word must match, across title, folder path and URL', () => {
  assert.deepEqual(ids('travel lhb').slice(0, 1), ['pin:irs']);
  assert.ok(ids('money credit').includes('pin:irs'));      // path + title
  assert.ok(ids('lhb.test').includes('pin:irs'));           // url
  assert.ok(ids('8839').includes('pin:irs'));              // note
  assert.deepEqual(ids('travel zebra'), []);
});

test('folders and spaces are findable', () => {
  assert.equal(ids('bills')[0], 'folder:bills');
  assert.equal(ids('proj')[0], 'space:work');
});

test('fuzzy subsequence as a last resort', () => {
  assert.ok(ids('gspwr').includes('pin:power'));
  assert.deepEqual(ids('zq'), []);
});

test('favorites, open tabs, closed tabs and actions are included', () => {
  assert.equal(ids('gmail')[0], 'fav:f1');
  assert.ok(ids('issues').includes('tab:99'));
  assert.ok(ids('recipe').includes('closed:0'));
  assert.equal(ids('preferences')[0], 'action:settings');
});

test('accents and case are ignored', () => {
  const e = S.entriesFrom({ tree: [{ id: 's', type: 'folder', parent: null, title: 'S' }, { id: 'c', type: 'pin', parent: 's', title: 'Café Olé', url: 'https://x.test' }] });
  assert.equal(S.search(e, 'cafe ole')[0].entry.id, 'c');
});

test('marks highlight the matched title text', () => {
  const [hit] = S.search(entries, 'credit lhb');
  assert.equal(hit.entry.id, 'irs');
  const parts = S.chunks(hit.entry.title, hit.marks).filter((c) => c.mark).map((c) => c.text);
  assert.deepEqual(parts, ['LHB', 'Credit']);
});

test('empty query returns nothing', () => {
  assert.deepEqual(S.search(entries, '   '), []);
  assert.equal(S.webResult('   '), null);
});

test('web result opens typed HTTP(S) URLs, bare domains, and local addresses', () => {
  for (const [input, url] of [
    ['  https://github.com/03stories/snark?q=one#readme  ', 'https://github.com/03stories/snark?q=one#readme'],
    ['www.example.com/docs', 'https://www.example.com/docs'],
    ['münchen.de', 'https://xn--mnchen-3ya.de/'],
    ['http://localhost:3000/', 'http://localhost:3000/'],
    ['127.0.0.1:3000', 'https://127.0.0.1:3000/'],
    ['[::1]:3000', 'https://[::1]:3000/'],
  ]) {
    assert.equal(S.webResult(input).url, url, input);
  }
});

test('web result sends plain text, malformed URLs, and non-web schemes to Google as text', () => {
  for (const input of ['local news & weather', 'releases 1.4.4', '1.4.4', 'javascript:alert(1)',
    'file:///tmp/test', 'https:///example.com', 'https://example.com:xyz', 'a@example.com']) {
    const url = new URL(S.webResult(input).url);
    assert.equal(url.origin + url.pathname, 'https://www.google.com/search', input);
    assert.equal(url.searchParams.get('q'), input);
  }
});

test('a full typed address also finds saved matches', () => {
  assert.ok(ids('https://github.com/03stories/snark').includes('pin:gh'));
  assert.ok(ids('www.lhb.test/credits-deductions').includes('pin:irs'));
});

test('missing titles and group metadata still produce usable search labels', () => {
  assert.deepEqual(S.entriesFrom({}), []);
  const url = 'https://example.test/';
  const [home, group, fav, grouped, loose, closed, action] = S.entriesFrom({
    spaces: [spaces[0], { key: 'g:10' }],
    favs: [{ id: 'f', url }],
    tabs: [{ id: 3, spaceKey: 'g:10', url }, { id: 4, url }],
    closed: [{ url }],
    actions: [{ id: 'run', title: 'Run' }],
  });
  assert.equal(home.icon, '🏠');
  assert.equal(group.title, 'Unnamed group');
  assert.deepEqual(grouped.path, ['Unnamed group', 'Today']);
  assert.deepEqual(loose.path, ['Not in a space', 'Today']);
  assert.deepEqual([fav, grouped, loose, closed].map((e) => e.title), Array(4).fill(url));
  assert.equal(action.note, '');
});

test('the current space breaks ties and a path substring can narrow the results', () => {
  const twins = ['home', 'work'].map((spaceKey) => ({ kind: 'pin', spaceKey, title: 'Schedule' }));
  const [hit] = S.search(twins, 'schedule', { currentSpace: 'work', limit: 1 });
  assert.equal(hit.entry.spaceKey, 'work');
  assert.deepEqual(ids('ookings credit'), ['pin:irs']);
});

test('search merges overlapping highlights and skips invalid offsets after Unicode folding', () => {
  const [hit] = S.search(entries, 'git github hub');
  assert.deepEqual(S.chunks(hit.entry.title, hit.marks), [{ text: 'GitHub', mark: true }]);
  const [expanded] = S.search([{ kind: 'pin', title: 'Oﬃce' }], 'office');
  assert.deepEqual(expanded.marks, []);
  assert.deepEqual(S.chunks(expanded.entry.title), [{ text: 'Oﬃce', mark: false }]);
  assert.deepEqual(S.chunks(null), []);
  assert.equal(S.search([{ title: 'a long pause before c' }], 'abc').length, 0);
});

test('titleless results remain searchable by URL without bogus highlights', () => {
  const url = 'https://example.test/';
  const [result] = S.search([{ kind: 'web', url }], 'example');
  assert.equal(result.entry.url, url);
  assert.ok(Number.isFinite(result.score));
  assert.deepEqual(result.marks, []);
});

test('search indexes only eligible tabs in the target window and discards stale pin links', async (t) => {
  const tab = (id, groupId, extra) => ({ id, groupId, windowId: 7, title: 'Tab ' + id, ...extra });
  const tabs = [tab(1, 10), tab(2, 10), tab(3, -1), tab(4, -1, { pinned: true }),
    tab(5, -1, { windowId: 8 }), tab(6, 10, { pinned: true })];
  const groupPins = { googleIcons: true, pinsAtTop: false };
  const session = { activeSpace: { 7: 'home' }, pinLinks: { irs: 1, gh: 999, deleted: 3 } };
  tabFixture({
    tabs, groups: [{ id: 10, title: 'Home', color: 'blue', windowId: 7 }],
    local: { tree }, session, sync: { features: { groupPins } },
  });
  t.after(() => { delete globalThis.chrome; });
  const data = await gather(7);
  assert.deepEqual(data.links, { irs: 1 });
  assert.deepEqual(data.entries.filter((e) => e.kind === 'tab').map((e) => [e.id, e.path]), [
    [2, ['🏠 Home', 'Today']], [3, ['Not in a space', 'Today']],
  ]);
  assert.equal(data.currentSpace, 'home');
  assert.equal(data.useGoogle, true);
  assert.equal(data.pinsAtTop, false);
  groupPins.googleIcons = groupPins.pinsAtTop = null;
  delete session.activeSpace;
  const fallback = await gather(7);
  assert.equal(fallback.currentSpace, null);
  assert.equal(fallback.useGoogle, false);
  assert.equal(fallback.pinsAtTop, true);
});
