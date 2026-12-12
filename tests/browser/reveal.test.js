import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, reloadPanel, site, space, folder, pin, seed, row, rename } from './fixture.js';

// Send the same message that the search window sends after a pick. This also lets
// us exercise races where an item disappears before the result reaches the panel.
async function reveal(panel, kind, id, { open = false, ...entry } = {}) {
  const reply = await panel.evaluate(async ({ entry, open }) => chrome.runtime.sendMessage({
    target: 'sw', type: 'search-reveal', windowId: (await chrome.windows.getCurrent()).id, entry, open,
  }), { entry: { kind, id, ...entry }, open });
  assert.deepEqual(reply, { ok: true });
}

test('revealing nested and archived folders expands their contents and scrolls to the result', async (t) => {
  const { panel } = await openSnark(t);
  const pages = Array.from({ length: 40 }, (_, i) => pin('page' + i, 'home'));
  await seed(panel, [
    space('work', 'Work'), space('home', 'Home'), ...pages,
    folder('docs', 'home'), folder('inner', 'docs'), pin('file', 'inner'),
    space('__archive__', 'Archive'), { ...folder('old', '__archive__'), archivedAt: Date.now() }, pin('prior', 'old'),
  ]);
  await row(panel, 'docs').waitFor();
  await reveal(panel, 'folder', 'inner');
  await panel.locator('.folder.found[data-id="inner"]').waitFor();
  await row(panel, 'file').waitFor();
  await panel.locator('#bar .on[data-space="home"]').waitFor();
  await panel.waitForFunction(() => document.querySelector('.page[data-space="home"]').scrollTop > 0);
  await reveal(panel, 'folder', 'old', { archived: true });
  await panel.locator('.afolder.found[data-id="old"]').waitFor();
  await row(panel, 'prior').waitFor();
  await reveal(panel, 'pin', 'prior', { archived: true, open: true });
  await panel.locator('.apin.found[data-id="prior"]').waitFor();
  await reveal(panel, 'pin', 'deleted');
  await reveal(panel, 'space', 'missing');
  await reveal(panel, 'closed', 0, { open: true });
  await reveal(panel, 'pin', 'file');
  await panel.locator('.pin.found[data-id="file"]').waitFor();
  await panel.clock.setFixedTime(new Date(Date.now() + 3000));
  await seed(panel, [space('home', 'Home'), pin('file', 'home', 'Updated')]);
  await row(panel, 'file').getByText('Updated').waitFor();
  assert.equal(await panel.locator('.pin.found[data-id="file"]').count(), 0);
});

test('search actions switch views, return to a space and create a named space', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), space('home', 'Home')]);
  await panel.locator('#bar .on[data-space="work"]').waitFor();
  await reveal(panel, 'action', 'settings');
  await panel.locator('#settings').waitFor();
  await reveal(panel, 'space', 'work', { open: true });
  await panel.locator('.page-head.found[data-id="work"]').waitFor();
  await reveal(panel, 'space', 'home');
  await panel.locator('#bar .on[data-space="home"]').waitFor();
  await reveal(panel, 'space', 'work', { open: true });
  await panel.locator('#bar .on[data-space="work"]').waitFor();
  await reveal(panel, 'action', 'archive');
  await panel.locator('#archive-view').waitFor();
  await reveal(panel, 'action', 'new-space');
  await rename(panel, 'Trips');
  await panel.locator('#bar .on[title="Trips"]').waitFor();
});

test('revealing grouped tabs follows the result space without changing focus', async (t) => {
  const { panel } = await openSnark(t);
  const ids = await panel.evaluate(async (site) => {
    const ids = {};
    for (const title of ['Work', 'Home']) {
      const tab = await chrome.tabs.create({ url: site + '/' + title, active: false });
      const group = await chrome.tabs.group({ tabIds: [tab.id] });
      await chrome.tabGroups.update(group, { title, color: 'blue' });
      ids[title] = tab.id;
    }
    return ids;
  }, site);
  await seed(panel, [space('work', 'Work'), space('home', 'Home')]);
  await panel.locator('#bar .on[data-space="work"]').waitFor();
  await reveal(panel, 'tab', ids.Home, { spaceKey: 'home' });
  await panel.locator('#bar .on[data-space="home"]').waitFor();
  await panel.locator('.tab.found[data-id="' + ids.Home + '"]').waitFor();
  assert.equal(await panel.evaluate(async () => (await chrome.tabs.getCurrent()).active), true);
  await reveal(panel, 'tab', ids.Work, { spaceKey: 'work', open: true });
  await panel.locator('#bar .on[data-space="work"]').waitFor();
  await reveal(panel, 'tab', 999999);
  await panel.locator('.tab.found').waitFor({ state: 'detached' });
});

test('Pin current tab ignores extension pages and pins both loose and grouped tabs', async (t) => {
  const { panel, context } = await openSnark(t);
  await panel.evaluate(() => chrome.storage.sync.set({ features: { groupPins: { newTabsJoinSpace: false } } }));
  await seed(panel, [space('work', 'Work')]);
  await panel.locator('#bar .on[data-space="work"]').waitFor();
  await reveal(panel, 'action', 'pin-current');
  for (const name of ['Loose', 'Grouped']) {
    const page = await context.newPage();
    await page.goto(site + '/' + name);
    if (name === 'Grouped') {
      await panel.evaluate(async (url) => {
        const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
        const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
        await chrome.tabGroups.update(groupId, { title: 'Work', color: 'blue' });
      }, page.url());
    }
    await reveal(panel, 'action', 'pin-current');
    await panel.locator('.pin.found').filter({ hasText: name }).waitFor();
  }
  const saved = await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree.filter((n) => n.type === 'pin'));
  assert.deepEqual(saved.map((p) => [p.parent, p.url]), [['work', site + '/Loose'], ['work', site + '/Grouped']]);
});

test('Pin current tab recovers from query failure and keeps a closed pin if the tab disappears', async (t) => {
  const { panel, context } = await openSnark(t);
  await panel.evaluate(async () => {
    await chrome.storage.sync.set({ features: { groupPins: { newTabsJoinSpace: false, pinsAtTop: false } } });
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async (args) => {
      if (!args.active) return query(args);
      chrome.tabs.query = query;
      throw new Error('Window unavailable');
    };
  });
  const warning = panel.waitForEvent('console', { predicate: (msg) => msg.text().includes('reveal failed') });
  await reveal(panel, 'action', 'pin-current');
  await warning;
  const page = await context.newPage();
  await page.goto(site + '/Transient');
  await seed(panel, [space('work', 'Work')]);
  await panel.locator('#bar .on[data-space="work"]').waitFor();
  await panel.evaluate(async () => {
    // Force a close between Chrome accepting the grouping and Search looking
    // up the live tab for highlighting. Wait for the worker to unlink the tab.
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const update = chrome.tabGroups.update.bind(chrome.tabGroups);
    chrome.tabGroups.update = async (id, fields) => {
      const group = await update(id, fields);
      const unlinked = new Promise((resolve) => {
        chrome.storage.onChanged.addListener(({ pinLinks }) => {
          if (pinLinks && !Object.values(pinLinks.newValue).includes(tab.id)) resolve();
        });
      });
      await chrome.tabs.remove(tab.id);
      await unlinked;
      return group;
    };
  });
  await reveal(panel, 'action', 'pin-current');
  await panel.locator('.pin.closed').filter({ hasText: 'Transient' }).waitFor();
  assert.equal(await panel.locator('.pin.found').count(), 0);
});

test('search keys respect text editing and Escape dismisses menus before leaving a view', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), pin('ref', 'work')]);
  const ref = row(panel, 'ref');
  await ref.waitFor();
  await panel.evaluate(() => {
    window.launches = [];
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (msg) => {
      if (msg.type !== 'open-search') return send(msg);
      window.launches.push(msg);
      throw new Error('Worker restarting');
    };
  });
  await ref.click({ button: 'right' });
  await panel.keyboard.press('Escape');
  await panel.locator('#menu').waitFor({ state: 'detached' });
  await ref.locator('.title').dispatchEvent('dblclick');
  const editing = panel.locator('input.rename');
  await editing.press('/');
  await editing.dispatchEvent('keydown', { key: 'K', metaKey: true, bubbles: true });
  await panel.locator('body').dispatchEvent('keydown', { key: 'Escape', bubbles: true });
  assert.equal(await editing.inputValue(), '/');
  await editing.press('Escape');
  await panel.locator('.page-head [data-act="gear"]').click();
  await panel.locator('[data-act="import-paste"]').click();
  await panel.locator('#import-text').press('/');
  assert.equal(await panel.locator('#import-text').inputValue(), '/');
  await panel.keyboard.press('Escape');
  await panel.locator('#pages').waitFor();
  assert.deepEqual(await panel.evaluate(() => window.launches), []);
  await panel.locator('body').dispatchEvent('keydown', { key: '/', bubbles: true });
  await panel.locator('body').dispatchEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true });
  const launches = await panel.evaluate(() => window.launches);
  assert.equal(launches.length, 2);
  assert.ok(launches.every((request) => request.target === 'sw' && request.inPage === false));
  const icon = ref.locator('img');
  await icon.dispatchEvent('error');
  await icon.dispatchEvent('error');
  assert.equal(await icon.getAttribute('data-fallback'), '1');
  assert.match(await icon.getAttribute('src'), /\/_favicon\//);
});

test('a disconnected panel reconnects to the worker and can still reveal results and close', async (t) => {
  const { panel } = await openSnark(t);
  await panel.clock.install();
  await panel.addInitScript(() => {
    // Simulate worker termination with an observable port. A stale connection must
    // stop receiving pings and focus updates as soon as it disconnects.
    window.ports = [];
    chrome.runtime.connect = () => {
      const event = () => {
        const listeners = [];
        return { addListener(fn) { listeners.push(fn); }, emit(msg) { listeners.forEach((fn) => fn(msg)); } };
      };
      const port = { sent: [], postMessage(msg) { this.sent.push(msg); }, onMessage: event(), onDisconnect: event() };
      window.ports.push(port);
      return port;
    };
    window.close = () => { window.closeRequested = true; };
    const get = chrome.windows.getCurrent.bind(chrome.windows);
    chrome.windows.getCurrent = (...args) => {
      // Resizing during startup should be harmless, before the saved space exists.
      window.dispatchEvent(new Event('resize'));
      return get(...args);
    };
  });
  await reloadPanel(panel);
  await panel.locator('#bar [data-act="new-space"]').waitFor();
  await panel.clock.fastForward(20_000);
  const before = await panel.evaluate(() => {
    const first = window.ports[0];
    first.onDisconnect.emit();
    return first.sent;
  });
  assert.equal(before[0].type, 'hello');
  assert.equal(before.at(-1).type, 'ping');
  await panel.clock.fastForward(200);
  await panel.setViewportSize({ width: 380, height: 720 });
  await panel.evaluate(() => {
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    const port = window.ports[1];
    port.onMessage.emit({ type: 'reveal' });
    port.onMessage.emit({ type: 'reveal', entry: { kind: 'action', id: 'settings' } });
  });
  await panel.locator('#settings').waitFor();
  await panel.clock.fastForward(20_000);
  const [old, current] = await panel.evaluate(() => window.ports.map((port) => port.sent));
  assert.deepEqual(old, before);
  assert.deepEqual(current[0], before[0]);
  assert.deepEqual(current.slice(-3), [{ type: 'focus', focused: false }, { type: 'focus', focused: true }, { type: 'ping' }]);
  await panel.evaluate(() => window.ports[1].onMessage.emit({ type: 'close' }));
  await panel.waitForFunction(() => window.closeRequested);
});
