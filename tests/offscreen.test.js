import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { chooseAgentDir, disconnectAgentDir, getAgentDir } from '../core/agent-folder.js';
import { directoryStore } from './agent-fixture.js';

test('folder permission is requested only on demand, and disconnect forgets the handle', async (t) => {
  const { db, dir } = directoryStore(t);
  assert.deepEqual(await getAgentDir(), { status: 'none' });
  db.writeError = new Error('storage full');
  await assert.rejects(chooseAgentDir(), /storage full/);
  assert.deepEqual(await getAgentDir(), { status: 'none' });
  db.writeError = null;
  assert.equal((await chooseAgentDir()).name, dir.name);
  assert.ok(dir.read('commands.schema.json'));
  db.openError = new Error('storage unavailable');
  assert.deepEqual(await getAgentDir(), { status: 'none' });
  db.openError = null;
  dir.queryPermission = async () => 'prompt';
  dir.requestPermission = t.mock.fn(async () => 'granted');
  assert.equal((await getAgentDir()).status, 'needs-permission');
  assert.equal(dir.requestPermission.mock.callCount(), 0);
  assert.equal((await getAgentDir({ ask: true })).status, 'ok');
  assert.deepEqual(dir.requestPermission.mock.calls[0].arguments, [{ mode: 'readwrite' }]);
  await disconnectAgentDir();
  assert.deepEqual(await getAgentDir(), { status: 'none' });
});

async function openHost(t) {
  const { dir } = directoryStore(t);
  let receive, tick;
  const sent = [];
  globalThis.chrome = { runtime: {
    onMessage: { addListener: (fn) => { receive = fn; } },
    sendMessage: async (msg) => { sent.push(msg); },
  } };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(globalThis, 'setInterval', (fn) => { tick = fn; });
  await import('../offscreen/offscreen.js?' + t.name);
  await settle(); // initial folder lookup and inbox poll
  const send = (msg) => new Promise((reply) => receive({ target: 'offscreen', ...msg }, {}, reply));
  return { dir, tick, receive, send, sent };
}

test('copy selects the supplied text and reports clipboard failure to the caller', async (t) => {
  const { receive, send } = await openHost(t);
  const input = { select: t.mock.fn() };
  globalThis.document = { getElementById: () => input, execCommand: t.mock.fn(() => false) };
  t.after(() => { delete globalThis.document; });
  const reply = t.mock.fn();
  receive({ target: 'sw', type: 'copy' }, {}, reply);
  receive({ target: 'offscreen', type: 'unknown' }, {}, reply);
  assert.equal(reply.mock.callCount(), 0);
  assert.equal(input.select.mock.callCount(), 0);
  const text = 'https://work.example/';
  assert.deepEqual(await send({ type: 'copy', text }), { ok: false });
  assert.equal(input.value, text);
  assert.equal(input.select.mock.callCount(), 1);
  assert.deepEqual(document.execCommand.mock.calls[0].arguments, ['copy']);
});

test('offscreen keeps the latest snapshot while disconnected and processes each command once', async (t) => {
  const { dir, send, tick, sent } = await openHost(t);
  await send({ type: 'agent-state', snapshot: { version: 'old' } });
  await send({ type: 'agent-state', snapshot: { version: 'new' } });
  assert.equal(dir.read('state.json'), undefined);
  await chooseAgentDir();
  assert.deepEqual(await send({ type: 'agent-refresh' }), { status: 'ok' });
  await settle();
  assert.equal(JSON.parse(dir.read('state.json')).version, 'new');
  const inbox = await dir.getDirectoryHandle('inbox');
  const processed = await dir.getDirectoryHandle('processed');
  const command = { op: 'createSpace', title: 'Work' };
  inbox.put('01.json', JSON.stringify(command));
  chrome.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.target === 'sw') return { status: 'ok', summary: 'Created Work' };
    throw new Error('Sidebar closed');
  };
  await Promise.all([tick(), tick()]);
  assert.equal(inbox.items.size, 0);
  const result = JSON.parse(processed.read('01.result.json'));
  assert.equal(result.summary, 'Created Work');
  assert.deepEqual(sent, [
    { target: 'sw', type: 'agent-apply', command },
    { type: 'agent-applied', result },
  ]);
  const inspection = { op: 'inspectPage', session: 'active-design' };
  inbox.put('02.json', JSON.stringify(inspection));
  chrome.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    return { status: 'ok', quiet: true, inspection: { elements: [] } };
  };
  await tick();
  assert.equal(JSON.parse(processed.read('02.result.json')).quiet, true);
  assert.deepEqual(sent.slice(2), [{ target: 'sw', type: 'agent-apply', command: inspection }]);
});

test('missing and rejected worker replies become individual errors in processed/', async (t) => {
  const { dir, tick } = await openHost(t);
  await chooseAgentDir();
  const inbox = await dir.getDirectoryHandle('inbox');
  for (const id of ['missing', 'error', 'disconnected']) inbox.put(id + '.json', JSON.stringify({ id }));
  chrome.runtime.sendMessage = async ({ command }) => {
    if (command?.id === 'error') throw new Error('bad command');
    if (command?.id === 'disconnected') throw 'disconnected';
  };
  await tick();
  const processed = await dir.getDirectoryHandle('processed');
  const result = (id) => JSON.parse(processed.read(id + '.result.json'));
  assert.equal(result('missing').status, 'error');
  assert.match(result('missing').error, /didn’t answer/);
  assert.equal(result('error').error, 'bad command');
  assert.equal(result('disconnected').error, 'disconnected');
});

test('the host retries unavailable folders and suspends writes after permission loss', async (t) => {
  const { dir, send, tick } = await openHost(t);
  const warnings = t.mock.method(console, 'warn', () => {});
  await chooseAgentDir();
  const permission = t.mock.method(dir, 'queryPermission', async () => { throw new Error('handle unavailable'); });
  assert.deepEqual(await send({ type: 'agent-refresh' }), { status: 'none' });
  await settle();
  permission.mock.restore();
  const offline = t.mock.method(dir, 'getDirectoryHandle', async () => { throw new Error('offline'); });
  await tick();
  assert.deepEqual(warnings.mock.calls.map((call) => call.arguments[0]), ['agent scaffold', 'agent folder']);
  offline.mock.restore();
  const denied = t.mock.method(dir, 'getFileHandle', async () => { throw new DOMException('denied', 'NotAllowedError'); });
  await send({ type: 'agent-state', snapshot: { version: '1' } });
  await settle();
  denied.mock.restore();
  await send({ type: 'agent-state', snapshot: { version: '2' } });
  await settle();
  assert.equal(dir.read('state.json'), undefined);
  await tick();
  assert.equal(JSON.parse(dir.read('state.json')).version, '2');
});
