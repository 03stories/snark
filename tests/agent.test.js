// Agent folder tests: the command engine and inbox processing, against an in-memory
// chrome.storage and an in-memory folder (fake File System Access handles).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDir } from './agent-fixture.js';
import { tabFixture } from './tab-fixture.js';
import { applyCommand, undo } from '../core/agent-ops.js';
import { processInbox, writeState } from '../core/agent-folder.js';
import * as T from '../core/tree.js';

let areas;
beforeEach(() => { areas = tabFixture(); });
const tree = () => areas.local.tree ?? [];
const titles = (parent) => T.childrenOf(tree(), parent).map((n) => n.title);
const root = (title) => tree().find((n) => n.parent == null && n.title === title);

const research = {
  id: 'vec-1',
  summary: 'Vector DBs',
  ops: [{
    op: 'createSpace', title: 'Vector DBs', icon: '🧠', theme: 'lilac', color: 'purple',
    items: [
      { pin: 'Overview', url: 'https://example.com/overview', note: 'Start here' },
      { folder: 'Docs', items: [{ pin: 'pgvector', url: 'https://github.com/pgvector/pgvector' }, { folder: 'Deep', items: [] }] },
    ],
  }],
};

test('createSpace builds nested folders and pins', async () => {
  const r = await applyCommand(research);
  assert.equal(r.status, 'ok');
  const s = root('Vector DBs');
  assert.deepEqual([s.icon, s.theme, s.color], ['🧠', 'lilac', 'purple']);
  assert.deepEqual(titles(s.id), ['Overview', 'Docs']);
  const docs = tree().find((n) => n.title === 'Docs');
  assert.deepEqual(titles(docs.id), ['pgvector', 'Deep']);
  assert.equal(tree().find((n) => n.title === 'Overview').note, 'Start here');
  assert.match(r.summary, /Created space “Vector DBs”/);
  assert.equal(r.stats.pins, 2);
});

test('agent-created spaces pick unused colors, including within one command', async () => {
  const groups = T.SPACE_COLORS.slice(2).map((color) => ({ title: color, color }));
  await applyCommand({ ops: [
    { op: 'createSpace', title: 'First' },
    { op: 'addItems', space: 'Second', createSpace: true, items: [] },
  ] }, { groups });

  assert.deepEqual(new Set([root('First').color, root('Second').color]), new Set(['grey', 'blue']));
});

test('a space can use a color freed by a Chrome group earlier in the same command', async () => {
  const groups = T.SPACE_COLORS.filter((color) => color !== 'orange').map((color) => ({ title: color, color }));
  await applyCommand({ ops: [
    { op: 'updateSpace', space: 'yellow', title: 'Renamed', color: 'orange' },
    { op: 'createSpace', title: 'New' },
  ] }, { groups });

  assert.equal(root('New').color, 'yellow');
});

test('re-sending with ifExists=merge skips duplicate pins', async () => {
  await applyCommand(research);
  const again = structuredClone(research);
  again.ops[0].ifExists = 'merge';
  const r = await applyCommand(again);
  assert.equal(r.stats.pins, 0);
  assert.equal(r.stats.skipped, 2);
  assert.equal(tree().filter((n) => n.type === 'pin').length, 2);
});

test('createSpace refuses an existing space by default', async () => {
  await applyCommand(research);
  await assert.rejects(applyCommand(research), /already exists/);
});

test('commands are atomic: a bad op changes nothing', async () => {
  await applyCommand(research);
  const before = JSON.stringify(tree());
  await assert.rejects(
    applyCommand({ ops: [
      { op: 'addItems', space: 'Vector DBs', items: [{ pin: 'ok', url: 'https://ok.example/' }] },
      { op: 'addItems', space: 'Vector DBs', items: [{ pin: 'bad', url: 'javascript:alert(1)' }] },
    ] }),
    /ops\[1\].*not an http\(s\) URL/
  );
  assert.equal(JSON.stringify(tree()), before);
});

test('addItems creates a folder path; position top', async () => {
  await applyCommand(research);
  await applyCommand({ ops: [{ op: 'addItems', space: 'vector dbs', path: ['Tools', 'Hosted'], items: [{ pin: 'A', url: 'https://a.example/' }] }] });
  await applyCommand({ ops: [{ op: 'addItems', space: 'Vector DBs', path: ['Tools', 'Hosted'], position: 'top', items: [{ pin: 'B', url: 'https://b.example/' }] }] });
  const hosted = tree().find((n) => n.title === 'Hosted');
  assert.deepEqual(titles(hosted.id), ['B', 'A']);
});

test('a Chrome tab group name works as a space and gets saved', async () => {
  const r = await applyCommand(
    { ops: [{ op: 'addItems', space: 'Clients', items: [{ pin: 'LinkedIn', url: 'https://linkedin.com/' }] }] },
    { groups: [{ id: 7, title: 'Clients', color: 'red' }] }
  );
  assert.equal(r.status, 'ok');
  assert.equal(root('Clients').color, 'red');
});

test('unknown spaces, ids, themes and ops give clear errors', async () => {
  await assert.rejects(applyCommand({ ops: [{ op: 'addItems', space: 'Nope', items: [] }] }), /no space called "Nope"/);
  await assert.rejects(applyCommand({ ops: [{ op: 'update', id: 'x' }] }), /no item with id "x"/);
  await assert.rejects(applyCommand({ ops: [{ op: 'createSpace', title: 'T', theme: 'neon' }] }), /unknown theme "neon"/);
  await assert.rejects(applyCommand({ ops: [{ op: 'explode' }] }), /unknown op/);
  await assert.rejects(applyCommand({ nope: 1 }), /needs an "ops" list/);
});

test('update, move and remove', async () => {
  await applyCommand(research);
  const pin = tree().find((n) => n.title === 'pgvector');
  const docs = tree().find((n) => n.title === 'Docs');
  await applyCommand({ ops: [
    { op: 'createSpace', title: 'Archive' },
    { op: 'update', id: pin.id, title: 'pgvector (Postgres)' },
    { op: 'move', id: pin.id, to: { space: 'Archive', path: ['Old'] } },
    { op: 'remove', id: docs.id },
  ] });
  const moved = tree().find((n) => n.id === pin.id);
  assert.equal(moved.title, 'pgvector (Postgres)');
  assert.equal(T.rootOf(tree(), pin.id).title, 'Archive');
  assert.equal(tree().find((n) => n.id === docs.id), undefined);
  assert.equal(tree().find((n) => n.title === 'Deep'), undefined); // removed with its folder
});

test('cannot move a folder into itself', async () => {
  await applyCommand(research);
  const docs = tree().find((n) => n.title === 'Docs');
  await assert.rejects(applyCommand({ ops: [{ op: 'move', id: docs.id, to: { space: 'Vector DBs', path: ['Docs', 'Deep'] } }] }), /into itself/);
});

test('favorites add (deduped) and remove', async () => {
  await applyCommand({ ops: [{ op: 'addFavorites', items: [{ title: 'Gmail', url: 'https://mail.google.com/' }, { title: 'Gmail again', url: 'https://mail.google.com/' }] }] });
  assert.equal(areas.local.favorites.length, 1);
  await applyCommand({ ops: [{ op: 'removeFavorite', url: 'https://mail.google.com/' }] });
  assert.equal(areas.local.favorites.length, 0);
});

test('undo restores the state before a command (by id or latest)', async () => {
  await applyCommand(research);
  await applyCommand({ id: 'more', ops: [{ op: 'addItems', space: 'Vector DBs', items: [{ pin: 'X', url: 'https://x.example/' }] }] });
  await undo('more');
  assert.equal(tree().some((n) => n.title === 'X'), false);
  const r = await applyCommand({ ops: [{ op: 'undo' }] });
  assert.match(r.summary, /Undid/);
  assert.equal(tree().length, 0);
  await assert.rejects(undo(), /nothing to undo/);
});

// ---- selective undo: your edits made after a command survive its undo
const T2 = T;
async function userEdit(fn) { await T2.mutate(fn); } // what the sidebar does

test('undo keeps edits made after the command', async () => {
  await applyCommand(research);
  // user adds their own pin to another space and renames the space
  await applyCommand({ id: 'mine', ops: [{ op: 'createSpace', title: 'Mine' }] });
  await userEdit((t) => [...t, { id: 'u1', type: 'pin', parent: root('Mine').id, title: 'My pin', url: 'https://mine.example/' }]);
  await userEdit((t) => t.map((n) => (n.title === 'Mine' ? { ...n, title: 'Mine (renamed)' } : n)));
  const r = await undo('vec-1');
  assert.equal(r.status, 'ok');
  assert.equal(root('Vector DBs'), undefined);                       // the command's space is gone
  assert.ok(tree().some((n) => n.id === 'u1'));                       // the user's later pin stayed
  assert.ok(root('Mine (renamed)'));                                  // and their rename stayed
});

test('undo reports a conflict if you changed something it added, and force undoes the rest', async () => {
  await applyCommand(research);
  const pin = tree().find((n) => n.title === 'pgvector');
  await userEdit((t) => t.map((n) => (n.id === pin.id ? { ...n, title: 'pgvector (my notes)' } : n)));
  const before = JSON.stringify(tree());
  const r = await undo('vec-1');
  assert.equal(r.status, 'conflict');
  assert.match(r.conflicts.join(), /“pgvector” has been changed since/);
  assert.equal(JSON.stringify(tree()), before);                       // nothing changed
  const f = await undo('vec-1', { force: true });
  assert.equal(f.status, 'ok');
  assert.ok(tree().some((n) => n.title === 'pgvector (my notes)'));   // your edited pin is kept...
  assert.ok(tree().some((n) => n.title === 'Docs'));                  // ...with the folders it needs
  assert.equal(tree().some((n) => n.title === 'Overview'), false);    // everything else is undone
});

test('a folder the command created is kept if you put your own items in it', async () => {
  await applyCommand(research);
  const docs = tree().find((n) => n.title === 'Docs');
  await userEdit((t) => [...t, { id: 'u2', type: 'pin', parent: docs.id, title: 'Mine', url: 'https://m.example/' }]);
  const r = await undo('vec-1');
  assert.equal(r.status, 'conflict');
  assert.match(r.conflicts.join(), /“Docs” still has 1 item in it/);
});

test('undo puts back removed and moved items, in place', async () => {
  await applyCommand(research);
  await applyCommand({ ops: [{ op: 'createSpace', title: 'Archive' }] });
  const s = root('Vector DBs');
  const overview = tree().find((n) => n.title === 'Overview');
  const docs = tree().find((n) => n.title === 'Docs');
  await applyCommand({ id: 'tidy', ops: [
    { op: 'remove', id: overview.id },
    { op: 'move', id: docs.id, to: { space: 'Archive' } },
    { op: 'updateSpace', space: 'Vector DBs', title: 'Vectors', theme: 'sky' },
  ] });
  assert.equal(titles(s.id).length, 0);
  await undo('tidy');
  assert.deepEqual(titles(s.id), ['Overview', 'Docs']);               // same order as before
  assert.equal(root('Vector DBs').theme, 'lilac');
});

test('favorites undo selectively too', async () => {
  await applyCommand({ id: 'f1', ops: [{ op: 'addFavorites', items: [{ title: 'A', url: 'https://a.example/' }] }] });
  areas.local.favorites.push({ id: 'mine', title: 'Mine', url: 'https://mine.example/' }); // added by hand
  await undo('f1');
  assert.deepEqual(areas.local.favorites.map((f) => f.title), ['Mine']);
});

test('old whole-snapshot undo entries are ignored', async () => {
  areas.local.agentUndo = [{ id: 'old', at: 1, summary: 'old', before: { tree: [], favorites: [] } }];
  await assert.rejects(undo('old'), /nothing to undo/);
});

test('processInbox applies ready files in order, writes results and a log', async () => {
  const dir = new FakeDir();
  const inbox = await dir.getDirectoryHandle('inbox', { create: true });
  inbox.put('02-more.json', JSON.stringify({ ops: [{ op: 'addItems', space: 'Vector DBs', items: [{ pin: 'X', url: 'https://x.example/' }] }] }));
  inbox.put('01-space.json', JSON.stringify(research));
  inbox.put('03-broken.json', '{ not json');
  inbox.put('_draft.json', JSON.stringify(research));
  inbox.put('04-fresh.json', JSON.stringify(research), 0); // still being written

  const seen = [];
  const results = await processInbox(dir, {}, (r) => seen.push(r.file));
  assert.deepEqual(seen, ['01-space.json', '02-more.json', '03-broken.json']);
  assert.deepEqual(results.map((r) => r.status), ['ok', 'ok', 'error']);
  assert.match(results[2].error, /Invalid JSON/);
  assert.deepEqual([...inbox.items.keys()].sort(), ['04-fresh.json', '_draft.json']);

  const processed = await dir.getDirectoryHandle('processed');
  const r1 = JSON.parse(processed.read('01-space.result.json'));
  assert.equal(r1.status, 'ok');
  assert.ok(r1.created.some((c) => c.type === 'space' && c.title === 'Vector DBs'));
  const log = dir.read('activity.log').trim().split('\n');
  assert.equal(log.length, 3);
  assert.match(log[0], /✓ 01-space\.json \(Vector DBs\) — Created space “Vector DBs”/);
  assert.match(log[2], /✗ 03-broken\.json/);
});

test('writeState only rewrites when content changes', async () => {
  const dir = new FakeDir();
  assert.equal(await writeState(dir, { a: 1 }), true);
  assert.equal(await writeState(dir, { a: 1 }), false);
  assert.equal(await writeState(dir, { a: 2 }), true);
  assert.equal(JSON.parse(dir.read('state.json')).a, 2);
});

test('a failed state write can be retried and a newly connected folder receives the same snapshot', async (t) => {
  const dir = new FakeDir();
  const snapshot = { version: 'retry' };
  const failure = t.mock.method(dir, 'getFileHandle', async () => { throw new Error('permission lost'); });
  await assert.rejects(writeState(dir, snapshot), /permission lost/);
  failure.mock.restore();
  for (const target of [dir, new FakeDir()]) {
    await writeState(target, snapshot);
    assert.equal(JSON.parse(target.read('state.json')).version, snapshot.version);
  }
});

test('AGENTS.md: created, upgraded if unedited, left alone if edited', async () => {
  const { scaffold } = await import('../core/agent-folder.js');
  const { AGENTS_MD } = await import('../core/agent-templates.js');
  const fresh = new FakeDir();
  await scaffold(fresh);
  assert.equal(fresh.read('AGENTS.md'), AGENTS_MD);
  assert.ok(fresh.items.has('inbox') && fresh.items.has('processed') && fresh.items.has('skills'));

  const edited = new FakeDir();
  edited.put('AGENTS.md', '# my own rules');
  await scaffold(edited);
  assert.equal(edited.read('AGENTS.md'), '# my own rules');
  assert.equal(edited.read('AGENTS.latest.md'), AGENTS_MD);
});

test('updateFavorite renames, re-points and reorders; update on a favorite id says to use it', async () => {
  await applyCommand({ ops: [{ op: 'addFavorites', items: [
    { title: 'Inbox (495) - james@… - Mail', url: 'https://mail.google.com/mail/u/0/#inbox' },
    { title: 'HEY', url: 'https://app.hey.com/' },
  ] }] });
  const [gmail, hey] = areas.local.favorites;
  await assert.rejects(applyCommand({ ops: [{ op: 'update', id: gmail.id, title: 'Gmail' }] }), /use updateFavorite/);
  await applyCommand({ ops: [
    { op: 'updateFavorite', id: gmail.id, title: 'Gmail' },
    { op: 'updateFavorite', id: hey.id, position: 'first' },
  ] });
  assert.deepEqual(areas.local.favorites.map((f) => f.title), ['HEY', 'Gmail']);
  assert.equal(areas.local.favorites[1].id, gmail.id); // same id, so its open tab stays attached
  const r = await undo();
  assert.equal(r.status, 'ok');
  assert.deepEqual(areas.local.favorites.map((f) => f.title), ['Inbox (495) - james@… - Mail', 'HEY']);
});

test('processInbox can hand commands to another context (the background host does this)', async () => {
  const dir = new FakeDir();
  const inbox = await dir.getDirectoryHandle('inbox', { create: true });
  inbox.put('01.json', JSON.stringify({ summary: 'hi', ops: [{ op: 'createSpace', title: 'Elsewhere' }] }));
  const seen = [];
  const results = await processInbox(dir, {}, null, async (cmd) => { seen.push(cmd.summary); return { status: 'ok', summary: 'applied remotely' }; });
  assert.deepEqual(seen, ['hi']);
  assert.equal(results[0].summary, 'applied remotely');
  assert.equal(tree().some((n) => n.title === 'Elsewhere'), false); // the default engine wasn't used
  assert.match(dir.read('activity.log'), /✓ 01\.json \(hi\) — applied remotely/);
});

test('invalid commands leave saved spaces, favorites and the undo journal intact', async () => {
  await applyCommand(research);
  const s = root('Vector DBs').id;
  const folder = tree().find((n) => n.title === 'Docs').id;
  const before = structuredClone(areas.local);
  for (const [cmd, reason] of [
    [[], /JSON object/],
    [{ ops: Array(101).fill({ op: 'addFavorites' }) }, /too many ops/],
    [{ ops: [{}] }, /unknown op/],
    [{ op: 'createSpace', title: '  ' }, /non-empty string/],
    [{ op: 'createSpace', title: 'A', color: 'indigo' }, /unknown color/],
    [{ op: 'addItems', space: '' }, /missing space/],
    [{ op: 'addItems', space: s, path: 'Absent', createPath: false }, /no folder "Absent"/],
    [{ op: 'addItems', space: s, items: {} }, /items must be a list/],
    [{ op: 'addItems', space: s, items: [{}] }, /each item needs/],
    [{ op: 'update', id: s, title: 'Renamed' }, /use updateSpace/],
    [{ op: 'update', id: folder, url: 'https://example.com/' }, /only pins/],
    [{ op: 'move', id: folder }, /missing "to"/],
    [{ op: 'restore', id: folder }, /isn’t in the Archive/],
    [{ op: 'updateFavorite', id: 'absent' }, /no favorite/],
    [{ op: 'removeFavorite', id: 'absent' }, /no favorite/],
  ]) {
    await assert.rejects(applyCommand(cmd), reason);
    assert.deepEqual(areas.local, before);
  }
});

test('the 1,000 new item limit includes path folders across operations and skips duplicates', async () => {
  const items = Array.from({ length: 999 }, (_, i) => ({ pin: String(i), url: 'https://example.com/' + i }));
  const create = { op: 'createSpace', title: 'Collection', items: [...items, items[0]] };
  const add = { op: 'addItems', space: 'Collection', path: ['Last'], items: [] };
  await assert.rejects(applyCommand({ ops: [create, { ...add, path: ['Last', 'Overflow'] }] }), /too many items/);
  assert.deepEqual(tree(), []);
  const result = await applyCommand({ ops: [create, add] });
  assert.deepEqual([result.stats.pins, result.stats.folders, result.stats.skipped], [999, 1, 1]);
});

test('agent can reference a space by id or title, place pins first, edit and clear a note', async () => {
  const { results: [{ space }] } = await applyCommand({ op: 'createSpace', title: 'Work' });
  const result = await applyCommand({ op: 'addItems', space: { id: space }, position: 'top', items: [
    { title: 'A', url: 'https://a.local/' }, { title: 'B', url: 'https://b.local/' },
  ] });
  assert.deepEqual(titles(space), ['A', 'B']);
  const id = result.created.find((n) => n.title === 'B').id;
  await applyCommand({ ops: [
    { op: 'update', id, url: 'https://new.example', note: 'new URL' },
    { op: 'move', id, to: { space: { title: 'Work' } }, position: 'top' },
  ] });
  assert.deepEqual(titles(space), ['B', 'A']);
  assert.equal(T.byId(tree(), id).url, 'https://new.example/');
  assert.equal(T.byId(tree(), id).note, 'new URL');
  await applyCommand({ ops: [
    { op: 'update', id, note: '' },
    { op: 'move', id, to: { space, path: 'Later' }, position: 'top' },
  ] });
  assert.equal(T.byId(tree(), id).note, undefined);
  assert.deepEqual(titles(T.byId(tree(), id).parent), ['B']);
  const noop = await applyCommand({ ops: [{ op: 'addItems', space }, { op: 'addFavorites' }] });
  assert.equal(noop.summary, 'No changes');
});

test('space renames and color changes follow the live group, even if another group is untitled', async (t) => {
  const group = { id: 9, title: 'Home', color: 'green', windowId: 3 };
  const ctx = { windowId: 3, groups: [{ id: 4 }, group] };
  areas.groups.push(group);
  const update = t.mock.method(chrome.tabGroups, 'update');
  await applyCommand({ op: 'updateSpace', space: 'Home', title: 'Office', color: 'blue' }, ctx);
  assert.deepEqual(update.mock.calls.map((c) => c.arguments), [[9, { title: 'Office' }], [9, { color: 'blue' }]]);
  await applyCommand({ ops: [
    { op: 'createSpace', title: 'Saved' },
    { op: 'updateSpace', space: 'Saved', title: 'Saved', color: 'orange' },
    { op: 'updateSpace', space: 'Saved', title: 'Offline', color: 'red' },
    { op: 'updateSpace', space: 'Offline', icon: '📚' },
  ] }, ctx);
  assert.equal(update.mock.callCount(), 2);
  assert.equal(root('Offline').icon, '📚');
  assert.equal(root('Offline').color, 'red');
});

test('moving a folder regroups its live tabs, skips stale links and survives Chrome errors', async (t) => {
  await applyCommand(research);
  const docs = tree().find((n) => n.title === 'Docs').id;
  const pin = tree().find((n) => n.title === 'pgvector').id;
  const overview = tree().find((n) => n.title === 'Overview').id;
  areas.session.pinLinks = { [pin]: 1, [overview]: 2 };
  areas.tabs.push({ id: 1, windowId: 2 });
  areas.groups.push({ id: 4, windowId: 2, title: 'Work' });
  const group = t.mock.method(chrome.tabs, 'group');
  await applyCommand({ ops: [
    { op: 'createSpace', title: 'Work' },
    { op: 'move', id: docs, to: { space: 'Work' } },
    { op: 'move', id: overview, to: { space: 'Work' } },
  ] });
  assert.equal(areas.tabs[0].groupId, 4);
  assert.deepEqual(group.mock.calls.map((c) => c.arguments), [[{ tabIds: [1], groupId: 4 }]]);
  const warn = t.mock.method(console, 'warn', () => {});
  group.mock.mockImplementation(async () => { throw new Error('window closed'); });
  const result = await applyCommand({ op: 'move', id: pin, to: { space: 'Vector DBs' } });
  assert.equal(result.status, 'ok');
  assert.equal(T.rootOf(tree(), pin).title, 'Vector DBs');
  assert.equal(warn.mock.calls[0].arguments[2].message, 'window closed');
});

test('archiving a folder twice unlinks just its open pins and reports a skipped duplicate', async () => {
  await applyCommand(research);
  const id = tree().find((n) => n.title === 'Docs').id;
  const pin = tree().find((n) => n.title === 'pgvector').id;
  areas.session.pinLinks = { [pin]: 23, other: 24 };
  const result = await applyCommand({ ops: [{ op: 'archive', id }, { op: 'archive', id }] });
  assert.equal(result.stats.archived, 1);
  assert.equal(result.stats.skipped, 1);
  assert.deepEqual(areas.session.pinLinks, { other: 24 });
});

test('undo reports missing parents, edited and deleted pins, and keeps manually restored items', async () => {
  areas.local.tree = [
    { type: 'folder', id: 'root', parent: null, title: 'Home' },
    { type: 'folder', id: 'folder', parent: 'root', title: 'Docs' },
    ...['removed', 'moved', 'deleted', 'edited', 'restored'].map((id) =>
      ({ id, title: id, type: 'pin', parent: 'folder', url: 'https://example.com/' + id })),
  ];
  const restored = { ...T.byId(tree(), 'restored'), parent: 'root', title: 'Manual' };
  await applyCommand({ ops: [
    { op: 'remove', id: 'removed' },
    { op: 'remove', id: 'restored' },
    { op: 'move', id: 'moved', to: { space: 'Home' } },
    { op: 'update', id: 'deleted', title: 'Deleted' },
    { op: 'update', id: 'edited', title: 'Edited' },
  ] });
  await userEdit((nodes) => [
    ...nodes.filter((n) => n.id === 'root' || n.id === 'moved'),
    { ...T.byId(nodes, 'edited'), title: 'My edit', parent: 'root' }, restored,
  ]);
  const result = await undo();
  assert.equal(result.status, 'conflict');
  assert.equal(result.conflicts.length, 4);
  assert.match(result.error, /can't restore “removed”/);
  assert.match(result.error, /can't move “moved” back/);
  assert.match(result.error, /“Deleted” has since been deleted/);
  assert.match(result.error, /“Edited” has been changed/);
  await undo(null, { force: true });
  assert.deepEqual(titles('root'), ['moved', 'My edit', 'Manual']);
});

test('forced undo preserves a populated space and undoing removal can recover it from an empty store', async () => {
  await applyCommand({ op: 'createSpace', title: 'Home' });
  const home = root('Home');
  await userEdit((nodes) => [...nodes, ...['One', 'Two'].map((title) => ({ type: 'folder', id: title, parent: home.id, title }))]);
  const result = await undo(null, { force: true });
  assert.match(result.summary, /left 1 item /);
  assert.match(result.skipped[0], /still has 2 items/);
  assert.deepEqual(titles(home.id), ['One', 'Two']);
  await applyCommand({ op: 'remove', id: home.id });
  delete areas.local.tree;
  delete areas.local.favorites;
  assert.equal((await undo()).status, 'ok');
  assert.deepEqual(titles(home.id), ['One', 'Two']);
});

test('favorite updates match the old URL and undo restores order around a later manual addition', async () => {
  const a = 'https://a.example/';
  const b = 'https://b.example/';
  await applyCommand({ op: 'addFavorites', items: [{ url: a }, { pin: 'B', url: b }] });
  const [first, second] = areas.local.favorites;
  assert.deepEqual([first.title, second.title], [a, 'B']);
  await assert.rejects(applyCommand({ op: 'updateFavorite', match: a, position: -1 }), /position must be/);
  await applyCommand({ op: 'updateFavorite', match: a, url: 'https://new.example', position: 'last' });
  assert.deepEqual(areas.local.favorites.map((f) => f.url), [b, 'https://new.example/']);
  const mine = { id: 'mine', title: 'Mine', url: 'https://mine.example/' };
  areas.local.favorites.splice(1, 0, mine);
  await undo();
  assert.deepEqual(areas.local.favorites, [first, mine, second]);
  await applyCommand({ op: 'updateFavorite', match: b, position: 1 });
  assert.deepEqual(areas.local.favorites, [first, second, mine]);
});

test('undo restores removed favorites by index without duplicating a manually re-added URL', async () => {
  const [a, b, c] = areas.local.favorites = ['A', 'B', 'C'].map((id) =>
    ({ id, title: id, url: 'https://' + id.toLowerCase() + '.example/' }));
  await applyCommand({ ops: [{ op: 'removeFavorite', id: a.id }, { op: 'removeFavorite', id: b.id }] });
  const mine = { ...b, id: 'mine' };
  areas.local.favorites.push(mine);
  await undo();
  assert.deepEqual(areas.local.favorites, [a, c, mine]);
});

test('favorite undo protects edits, deletions and reordering when reversing a batch', async () => {
  const [a, b, c] = areas.local.favorites = ['A', 'B', 'C'].map((id) =>
    ({ id, title: id, url: 'https://' + id.toLowerCase() + '.example/' }));
  await applyCommand({ ops: [
    { op: 'updateFavorite', id: a.id, title: 'First', position: 'last' },
    { op: 'updateFavorite', id: b.id, title: 'Second' },
    { op: 'addFavorites', items: [{ title: 'D', url: 'https://d.example/' }, { title: 'E', url: 'https://e.example/' }] },
  ] });
  const later = [{ ...b, title: 'My B' }, c, { ...areas.local.favorites[3], title: 'My D' }];
  areas.local.favorites = structuredClone(later);
  const result = await undo();
  assert.equal(result.status, 'conflict');
  assert.match(result.error, /“First” has since been removed/);
  assert.match(result.error, /“Second” has been changed/);
  assert.match(result.error, /favorites have been reordered/);
  assert.match(result.error, /“D” has been changed/);
  await undo(null, { force: true });
  assert.deepEqual(areas.local.favorites, later);
});

test('undo leaves an imported favorite with missing fields untouched', async () => {
  areas.local.favorites = [{ id: 'imported' }];
  await applyCommand({ op: 'createSpace', title: 'Home' });
  areas.local.favorites[0].title = 'Found later';
  assert.equal((await undo()).status, 'ok');
  assert.deepEqual(areas.local.favorites, [{ id: 'imported', title: 'Found later' }]);
});

test('known unedited guides are replaced in place, and a second scaffold preserves a custom CLAUDE.md', async (t) => {
  const { scaffold } = await import('../core/agent-folder.js');
  const { AGENTS_MD } = await import('../core/agent-templates.js');
  const dir = new FakeDir();
  dir.put('AGENTS.md', 'old guide');
  // Simulate the exact digest of the released v7 guide without copying it into the fixture.
  const v7 = '9bc8b9e11e060c3cc270044c4105b19e364b96e6e2629dd69d52db7031af8960';
  t.mock.method(crypto.subtle, 'digest', async () => Buffer.from(v7, 'hex'));
  await scaffold(dir);
  assert.equal(dir.read('AGENTS.md'), AGENTS_MD);
  assert.equal(dir.read('AGENTS.latest.md'), undefined);
  dir.put('CLAUDE.md', 'custom instructions');
  await scaffold(dir);
  assert.equal(dir.read('CLAUDE.md'), 'custom instructions');
});

test('a rejected command is logged and moved to processed even when the worker throws a string', async () => {
  const dir = new FakeDir();
  const inbox = await dir.getDirectoryHandle('inbox', { create: true });
  inbox.put('bad.json', '{"op":"bad"}');
  const [invalid] = await processInbox(dir, {});
  assert.match(invalid.error, /unknown op/);
  inbox.put('failed.json', '{}');
  const [failed] = await processInbox(dir, {}, null, async () => { throw 'write failed'; });
  assert.equal(failed.error, 'write failed');
  assert.equal(inbox.items.size, 0);
  assert.match(dir.read('activity.log'), /✗ failed.json — write failed/);
});
