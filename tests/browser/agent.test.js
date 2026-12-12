import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, reloadPanel, seed, space } from './fixture.js';

async function settings(t) {
  const app = await openSnark(t);
  await app.panel.locator('.page-head [data-act="gear"]').click();
  await app.panel.locator('#agent-status').filter({ hasText: 'Not connected.' }).waitFor();
  return app;
}

test('settings save changes, hide archive retention and let users re-enable Spaces', async (t) => {
  const { panel } = await settings(t);
  // A feature without options still gets its own toggle.
  await panel.evaluate(async () => {
    const { FEATURES } = await import('../features/registry.js');
    FEATURES.push({ id: 'basic', name: 'Basic feature', description: 'No options', default: true });
    await chrome.storage.sync.set({ features: { basic: { enabled: false } } });
  });
  const features = panel.locator('#settings-body .feature');
  await panel.locator('.feature.off').filter({ hasText: 'Basic feature' }).waitFor();
  const group = features.filter({ hasText: 'Spaces & pinned tabs' });
  assert.equal(await features.getByText('Empty the Archive after').count(), 0);
  await panel.getByLabel('Clear after').selectOption('168');
  await panel.waitForFunction(async () => (await chrome.storage.sync.get('features')).features?.autoClear.after === '168');
  await panel.getByLabel('New tabs join').uncheck();
  await panel.waitForFunction(async () => (await chrome.storage.sync.get('features')).features?.groupPins?.newTabsJoinSpace === false);
  await group.locator('.switch').click();
  await panel.locator('#bar [data-act="gear"].on').click();
  assert.equal(await panel.locator('#settings').isVisible(), false);
  await panel.locator('#bar [data-act="gear"]').click();
  await group.locator('.switch').click();
  await panel.locator('#bar [data-act="view-archive"]').waitFor();
  assert.equal(await panel.getByLabel('Clear after').inputValue(), '168');
  assert.equal(await panel.getByLabel('New tabs join').isChecked(), false);

  // Disabling Spaces in another window also closes this window's open Archive.
  await panel.locator('#bar [data-act="view-archive"]').click();
  await panel.locator('#bar [data-act="view-archive"].on').click();
  await panel.locator('#bar [data-act="view-archive"]').click();
  await panel.locator('#archive-view').waitFor();
  await panel.evaluate(() => chrome.storage.sync.set({ features: { groupPins: { enabled: false } } }));
  await panel.locator('#off').waitFor();
  await panel.locator('#bar [data-act="gear"]').click();
  await panel.locator('[data-act="shortcuts"]').click();
  await panel.waitForFunction(async () => (await chrome.tabs.query({})).some((tab) =>
    tab.url === 'chrome://extensions/shortcuts'), null, { polling: 50 });
});

test('pasted backups can be cancelled or corrected, and a failed parse cannot replace saved data', async (t) => {
  const { panel } = await settings(t);
  const saved = [space('saved', 'Saved')];
  await seed(panel, saved);
  const backup = JSON.stringify({ app: 'Snark', version: '<b>1</b>', local: { tree: [space('other', 'Other')] } });
  const paste = panel.locator('[data-act="import-paste"]');
  const input = panel.locator('#import-text');
  await paste.click();
  assert.ok(await input.evaluate((el) => document.activeElement === el));
  await input.fill('{');
  assert.equal(await panel.locator('#import-confirm').isVisible(), false);
  await paste.click();
  assert.equal(await input.isVisible(), false);
  await paste.click();
  await input.fill(backup);
  await panel.locator('#import-confirm').filter({ hasText: 'from v<b>1</b>' }).waitFor();
  await panel.locator('[data-act="import-cancel"]').click();
  assert.equal(await input.inputValue(), '');
  const choose = panel.waitForEvent('filechooser');
  await panel.locator('[data-act="import-file"]').click();
  await (await choose).setFiles([]);
  assert.equal(await panel.locator('#import-confirm').isVisible(), false);
  await paste.click();
  await input.fill(backup);
  await input.fill('{broken}');
  await panel.locator('#backup-status.err').filter({ hasText: 'valid JSON' }).waitFor();
  // Even if the earlier confirmation is still visible, it cannot apply invalid input.
  const confirm = panel.locator('[data-act="import-confirm"]');
  if (await confirm.isVisible()) await confirm.click();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), saved);
  await input.fill(backup);
  await confirm.click();
  await panel.locator('#backup-status').filter({ hasText: 'Imported 1 space' }).waitFor();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), JSON.parse(backup).local.tree);
});

test('export reports clipboard success separately from a completed download and releases the blob', async (t) => {
  const { panel } = await settings(t);
  await panel.clock.install();
  await panel.evaluate(() => {
    navigator.clipboard.writeText = async (text) => { window.copied = JSON.parse(text); };
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url) => { window.revoked = url; revoke(url); };
  });
  const download = async () => {
    const next = panel.waitForEvent('download');
    await panel.locator('[data-act="export"]').click();
    return next;
  };
  const first = await download();
  await panel.locator('#backup-status').filter({ hasText: 'and copied to the clipboard' }).waitFor();
  assert.equal(await panel.evaluate(() => window.copied.app), 'Snark');
  await panel.clock.fastForward(5001);
  assert.equal(await panel.evaluate(() => window.revoked), first.url());
  await panel.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  assert.equal(await (await download()).failure(), null);
  await panel.locator('#backup-status').filter({ hasText: 'Saved to Downloads.' }).waitFor();
});

// Stand in for the native picker with a real directory confined to the disposable profile.
async function connect(panel) {
  await panel.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('Snark data', { create: true });
  });
  await panel.locator('[data-act="agent-choose"]').click();
  await panel.locator('#agent-status').filter({ hasText: 'Connected to “Snark data”' }).waitFor();
  await panel.waitForFunction(async () => (await chrome.storage.local.get('agentFolder')).agentFolder?.name === 'Snark data');
}

test('agent picker cancellation, access errors, connection and disconnect update the panel', async (t) => {
  const { panel } = await settings(t);
  const choose = panel.locator('[data-act="agent-choose"]');
  await panel.evaluate(() => { window.showDirectoryPicker = async () => { throw new DOMException('Cancel', 'AbortError'); }; });
  await choose.click();
  assert.equal(await panel.locator('#notice').isVisible(), false);
  await panel.evaluate(() => { window.showDirectoryPicker = async () => { throw new Error('<b>read-only</b>'); }; });
  await choose.click();
  await panel.locator('#notice.err').filter({ hasText: '<b>read-only</b>' }).waitFor();
  await connect(panel);
  assert.equal(await panel.locator('#notice').isVisible(), false);
  const files = await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Snark data');
    return Array.fromAsync(dir.keys());
  });
  assert.ok(files.includes('AGENTS.md') && files.includes('inbox') && files.includes('commands.schema.json'));
  await panel.locator('[data-act="agent-disconnect"]').click();
  await panel.locator('#agent-status').filter({ hasText: 'Not connected' }).waitFor();
  await panel.waitForFunction(async () => !(await chrome.storage.local.get('agentFolder')).agentFolder);
  assert.equal(await panel.locator('[data-act="agent-disconnect"]').isVisible(), false);
});

test('a saved folder can reconnect after a denial without overlapping permission prompts', async (t) => {
  const { panel } = await settings(t);
  await connect(panel);
  await panel.addInitScript(() => {
    FileSystemHandle.prototype.queryPermission = async () => 'prompt';
    window.prompts = 0;
    FileSystemHandle.prototype.requestPermission = async () => {
      window.prompts++;
      return new Promise((resolve) => { window.answer = resolve; });
    };
    FileSystemDirectoryHandle.prototype.getDirectoryHandle = async () => { throw new Error('offline'); };
  });
  await reloadPanel(panel);
  const reconnect = panel.locator('#notice [data-act="agent-reconnect"]');
  await reconnect.waitFor();
  await reconnect.click();
  await panel.waitForFunction(() => window.prompts === 1);
  const answer = async (status) => {
    const oldButton = await reconnect.elementHandle();
    await panel.evaluate((value) => window.answer(value), status);
    if (status === 'denied') await panel.waitForFunction((button) => !button.isConnected, oldButton);
  };
  await answer('denied');
  await reconnect.press('Enter');
  await panel.waitForFunction(() => window.prompts === 2);
  await answer('denied');
  await reconnect.press('Enter');
  await panel.waitForFunction(() => window.prompts === 3);
  const warning = panel.waitForEvent('console', { predicate: (msg) => msg.text().includes('agent folder scaffold') });
  await answer('granted');
  await warning;
  await reconnect.waitFor({ state: 'hidden' });
  await panel.locator('.page-head [data-act="gear"]').click();
  await panel.locator('#agent-status').filter({ hasText: 'Connected to' }).waitFor();
  assert.equal(await panel.evaluate(() => window.prompts), 3);
});

test('a lost folder or worker during startup leaves Settings usable', async (t) => {
  const { context, panel } = await settings(t);
  await connect(panel);
  const unavailable = await context.newPage();
  await unavailable.addInitScript(() => {
    FileSystemHandle.prototype.queryPermission = async () => { throw new Error('folder lost'); };
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (msg) => {
      if (msg.type !== 'agent-refresh') return send(msg);
      window.refreshFailed = true;
      throw new Error('worker unavailable');
    };
  });
  await unavailable.goto(panel.url());
  await unavailable.waitForFunction(() => window.refreshFailed);
  await unavailable.locator('.page-head [data-act="gear"]').click();
  await unavailable.locator('#agent-status').filter({ hasText: 'Not connected' }).waitFor();
  const readOnly = await context.newPage();
  await readOnly.addInitScript(() => {
    FileSystemDirectoryHandle.prototype.getDirectoryHandle = async () => { throw new Error('read only'); };
  });
  const warning = readOnly.waitForEvent('console', { predicate: (msg) => msg.text().includes('agent folder scaffold') });
  await readOnly.goto(panel.url());
  await warning;
  await readOnly.locator('.page-head [data-act="gear"]').click();
  await readOnly.locator('[data-act="agent-disconnect"]').waitFor();
  const paused = await context.newPage();
  await paused.addInitScript(() => {
    FileSystemHandle.prototype.queryPermission = async () => 'prompt';
    FileSystemHandle.prototype.requestPermission = async () => { throw new Error('permission unavailable'); };
  });
  await paused.goto(panel.url());
  await paused.locator('#notice [data-act="agent-reconnect"]').waitFor();
  await paused.locator('.page-head [data-act="gear"]').click();
  await paused.locator('#agent-status.warn').waitFor();
  assert.equal(await paused.locator('#notice').isVisible(), true);
});

const announce = (context, result) => context.serviceWorkers()[0].evaluate(
  (result) => chrome.runtime.sendMessage({ type: 'agent-applied', result }), result);
const apply = (panel, command) => panel.evaluate((command) =>
  chrome.runtime.sendMessage({ target: 'sw', type: 'agent-apply', command }), command);

test('agent notices escape errors and stale undo actions, even before the first snapshot loads', async (t) => {
  const { context, panel } = await openSnark(t);
  const result = await apply(panel, { op: 'createSpace', title: 'From inbox' });
  const loading = await context.newPage();
  await loading.addInitScript(() => {
    const ready = new Promise((resolve) => { window.resume = resolve; });
    const query = chrome.tabGroups.query.bind(chrome.tabGroups);
    chrome.tabGroups.query = async (...args) => { await ready; return query(...args); };
  });
  await loading.goto(panel.url());
  await announce(context, result);
  const notice = loading.locator('#notice');
  await notice.getByRole('button', { name: 'Undo' }).click();
  await notice.filter({ hasText: 'Undid' }).waitFor();
  await loading.evaluate(() => window.resume());
  await loading.locator('#bar [data-act="new-space"]').waitFor();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), []);
  await announce(context, result);
  await notice.getByRole('button', { name: 'Undo' }).click();
  await notice.filter({ hasText: 'nothing to undo' }).waitFor();
  await announce(context, { status: 'error', error: '<i>invalid</i>' });
  await notice.filter({ hasText: 'Agent command failed: <i>invalid</i>' }).waitFor();
  assert.equal(await notice.locator('i').count(), 0);
  await announce(context, { status: 'ok', summary: 'Nothing changed' });
  await notice.filter({ hasText: 'Nothing changed' }).waitFor();
  assert.equal(await notice.locator('.undo').count(), 0);
  await notice.getByTitle('Dismiss').click();
  assert.equal(await notice.isVisible(), false);
});

test('Undo the rest preserves user edits and truncates long conflict lists', async (t) => {
  const { context, panel } = await openSnark(t);
  for (const conflicts of [1, 4]) {
    const result = await apply(panel, {
      ops: Array.from({ length: conflicts + 1 }, (_, i) => ({ op: 'createSpace', title: 'Inbox ' + i })),
    });
    const tree = await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree);
    for (const node of tree.slice(0, conflicts)) node.title += ' edited';
    await seed(panel, tree);
    await announce(context, result);
    const notice = panel.locator('#notice');
    await notice.getByRole('button', { name: 'Undo', exact: true }).click();
    const partial = notice.getByRole('button', { name: 'Undo the rest' });
    await partial.waitFor();
    assert.equal((await notice.innerText()).includes('+1 more'), conflicts === 4);
    assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), tree);
    await partial.click();
    await notice.filter({ hasText: 'Undid' }).waitFor();
    assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), tree.slice(0, conflicts));
    await seed(panel, []);
  }
});
