import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBackup, exportData, importData, summarize } from '../core/backup.js';

test('backups accept legacy myArc exports and reject unrelated or malformed files', () => {
  const legacy = { app: 'myArc', local: { pins: [{ id: 'old-pin' }] } };
  assert.deepEqual(parseBackup(JSON.stringify(legacy)), legacy);
  assert.equal(summarize(legacy), '0 spaces, 1 pin, 0 favorites');
  assert.throws(() => parseBackup('{broken'), /valid JSON/);
  assert.throws(() => parseBackup('{"app":"Other","local":{}}'), /Snark backup/);
  assert.throws(() => parseBackup('{"app":"Snark"}'), /Snark backup/);
});

test('backup previews count spaces separately from folders and the reserved Archive', () => {
  const tree = [
    { id: 'work', type: 'folder', parent: null },
    { id: 'nested', type: 'folder', parent: 'work' },
    { id: 'pin', type: 'pin', parent: 'nested' },
    { id: '__archive__', type: 'folder', parent: null },
    { id: 'put-away', type: 'pin', parent: '__archive__' },
  ];
  assert.equal(summarize({ local: { tree, favorites: [{ id: 'fav' }] } }), '1 space, 2 pins, 1 favorite');
});

test('backups replace saved data and settings, exclude undo history, and reset live tab links', async () => {
  const saved = { tree: [{ id: 'space', type: 'folder', parent: null }], favorites: [{ id: 'fav' }], archive: [{ url: 'https://example.test/' }] };
  const data = {
    local: { ...saved, agentUndo: { previous: [] } },
    sync: { features: { autoClear: { enabled: false } } },
    session: { pinLinks: { pin: 1 }, favLinks: { 1: { fav: 2 } }, activeSpace: { 1: 'space' } },
  };
  function storage(name) {
    return {
      get: async () => structuredClone(data[name]),
      clear: async () => { data[name] = {}; },
      set: async (values) => { Object.assign(data[name], structuredClone(values)); },
      remove: async (keys) => { for (const key of keys) delete data[name][key]; },
    };
  }
  globalThis.chrome = {
    storage: { local: storage('local'), sync: storage('sync'), session: storage('session') },
    runtime: { getManifest: () => ({ version: '1.4.4' }) },
  };
  const backup = await exportData();
  assert.deepEqual(backup.local, saved);
  assert.deepEqual(backup.sync, data.sync);
  assert.equal('session' in backup, false);
  const replacement = { app: 'Snark', local: { tree: [] }, sync: { features: {} } };
  await importData(replacement);
  assert.deepEqual(data.local, replacement.local);
  assert.deepEqual(data.sync, replacement.sync);
  assert.deepEqual(data.session, { activeSpace: { 1: 'space' } });
  await importData({ app: 'myArc', local: { pins: [] } });
  assert.deepEqual(data.local, { pins: [] });
  assert.deepEqual(data.sync, replacement.sync, 'legacy backups without settings keep previous preferences');
});
