import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openSnark, site, space, folder, pin, seed } from './fixture.js';

// Present a fresh, real launch ticket without requiring a native shortcut. In frame mode,
// keep the document alive after dismissal so we can inspect the result and close message.
async function launch({ context, panel, origin }, mode = 'frame') {
  const token = randomUUID();
  await panel.evaluate(async ({ token, mode }) => {
    const { id: windowId } = await chrome.windows.getCurrent();
    await chrome.storage.session.set({ searchSessions: { [token]: { windowId, mode, at: Date.now() } } });
  }, { token, mode });
  const page = await context.newPage();
  await page.goto(origin + '/search/search.html?t=' + token);
  const input = page.getByRole('combobox');
  await input.waitFor();
  await page.evaluate(() => {
    // The fixture already hosts the sidebar in a tab. A second native panel would
    // take over the connection that receives reveal messages for this window.
    chrome.sidePanel.open = async () => {};
    window.dismissals = 0;
    window.addEventListener('message', (e) => {
      if (e.source === window && e.data === 'snark-search-close') window.dismissals++;
    });
  });
  return { page, input, options: page.getByRole('option') };
}

test('empty search handles composition, a missing match and two-stage Escape', async (t) => {
  const { page, input } = await launch(await openSnark(t));
  await page.getByText('Type to search', { exact: false }).waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.equal(await input.getAttribute('aria-activedescendant'), '');
  await input.fill('no match here');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.press('Control+Enter');
  await input.press('Escape');
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.isVisible(), true);
  await input.press('Escape');
  await page.waitForFunction(() => window.dismissals === 1);
  assert.equal(await input.isVisible(), false);
});

test('search preserves keyboard selection on stationary pointer events and shows safe recent titles', async (t) => {
  const app = await openSnark(t);
  const title = '<b>Notes & tasks</b>';
  const icons = { 'u:invalid': 'data:image/png;base64,broken' };
  await app.panel.evaluate((data) => chrome.storage.local.set(data), {
    tree: [
      { ...space('work', 'Work'), icon: '<&>' }, folder('docs', 'work'), pin('a', 'docs', title),
      space('home', 'Home'), pin('b', 'home'), pin('c', 'home'), space('blank', '   ', 'unknown'),
      ...Array.from({ length: 7 }, (_, i) => space('s' + i, 'Space ' + i)),
      space('__archive__', 'Archive'), folder('old', '__archive__', 'Old folder'),
    ],
    favorites: [{ id: 'bad', title: 'Bad address', url: 'invalid' }, { id: 'empty', title: 'No address' }],
    favicons: icons,
    recentPicks: ['pin:a', 'folder:docs', 'folder:old', 'fav:bad', 'deleted:missing'],
  });
  const { page, input, options } = await launch(app);
  assert.deepEqual(await page.locator('.pal-head').allTextContents(), ['Recent', 'Spaces']);
  assert.equal(await options.first().locator('.pal-title').innerText(), title);
  assert.equal(await page.locator('.pal-title b').count(), 0);
  assert.equal(await page.locator('.pal-emoji').innerText(), '<&>');
  assert.equal(await options.nth(2).locator('.pal-kind').innerText(), 'Archived');
  assert.equal(await options.nth(4).locator('.pal-sub').innerText(), '1 pin');
  assert.equal(await options.nth(5).locator('.pal-sub').innerText(), '2 pins');
  assert.equal(await options.nth(6).locator('.pal-initial').innerText(), '?');
  const broken = options.nth(3).locator('img');
  await broken.dispatchEvent('error');
  assert.match(await broken.getAttribute('src'), /_favicon\/\?pageUrl=invalid/);
  await broken.dispatchEvent('error');
  await input.evaluate((el) => {
    el.blur();
    window.dispatchEvent(new Event('focus'));
  });
  assert.equal(await input.evaluate((el) => el === document.activeElement), true);
  const selected = () => input.getAttribute('aria-activedescendant');
  await input.press('PageDown');
  assert.equal(await selected(), 'pal-opt-8');
  await input.press('PageUp');
  assert.equal(await selected(), 'pal-opt-0');
  await input.press('ArrowUp');
  assert.equal(await selected(), 'pal-opt-13');
  await input.press('ArrowDown');
  assert.equal(await selected(), 'pal-opt-0');
  await input.dispatchEvent('keydown', { key: 'n', ctrlKey: true });
  assert.equal(await selected(), 'pal-opt-1');
  await input.dispatchEvent('keydown', { key: 'p', ctrlKey: true });
  assert.equal(await selected(), 'pal-opt-0');
  const pointer = { clientX: 40, clientY: 100 };
  await options.nth(2).dispatchEvent('mousemove', pointer);
  await options.nth(3).dispatchEvent('mousemove', pointer);
  assert.equal(await selected(), 'pal-opt-2');
  await page.locator('.pal-head').first().dispatchEvent('mousemove');
  await page.locator('.pal-head').first().click();
  assert.equal(await selected(), 'pal-opt-2');
  await input.fill('No address');
  assert.equal(await options.nth(1).locator('img').getAttribute('data-page'), '');
  await page.locator('.pal-scrim').click({ position: { x: 5, y: 5 } });
  await page.waitForFunction(() => window.dismissals === 1);
});

test('search popup closes once on blur or its shortcut and uses the platform modifier', async (t) => {
  const app = await openSnark(t);
  const { page, input } = await launch(app, 'window');
  await page.evaluate(() => { window.close = () => window.dismissals++; });
  await input.dispatchEvent('keydown', { key: 'K', metaKey: true });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await page.evaluate(() => window.dismissals), 1);
  assert.equal(await input.isVisible(), false);
  const modifiers = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    const mac = await import('/search/palette.js?mac');
    Object.defineProperty(navigator, 'platform', { value: undefined, configurable: true });
    const fallback = await import('/search/palette.js?fallback');
    return [mac.MOD, fallback.MOD];
  });
  assert.deepEqual(modifiers, ['⌘', 'Ctrl+']);
});

test('Copy URL replaces a visible toast, treats text literally and removes it after the fade', async (t) => {
  const { panel } = await openSnark(t);
  // Headless Chromium cannot grant activeTab. Run the injected function against a real DOM.
  await panel.evaluate(async () => {
    const { toast } = await import('/core/toast.js');
    chrome.scripting.executeScript = async ({ func, args }) => func(...args);
    await toast(1, 'First');
    await toast(1, '<em>Copied</em>');
  });
  const visible = panel.locator('#__myarc_toast .t.in');
  await visible.waitFor();
  assert.equal(await panel.locator('#__myarc_toast').count(), 1);
  assert.equal(await visible.locator('.m').innerText(), '<em>Copied</em>');
  await panel.locator('#__myarc_toast').waitFor({ state: 'detached' });
});

async function choose(app, query, { reveal = false } = {}) {
  const { page, input, options } = await launch(app);
  await input.fill(query);
  const match = options.nth(1);
  assert.equal(await match.locator('.pal-title').innerText(), query);
  if (reveal) await input.press('Control+Enter');
  else await match.click();
  await page.waitForFunction(() => window.dismissals === 1);
}

test('search opens, reveals and reuses a saved pin, with one recent pick per item', async (t) => {
  const app = await openSnark(t);
  const saved = pin('target', 'work', 'Quarterly budget');
  const recentPicks = ['pin:target', 'action:archive', 'action:settings', 'space:work', 'action:new-space', 'action:shortcuts'];
  await seed(app.panel, [space('work', 'Work'), saved]);
  await app.panel.locator('.row.closed[data-id="target"]').waitFor();
  await app.panel.evaluate((recentPicks) => chrome.storage.local.set({ recentPicks }), recentPicks);
  await choose(app, saved.title, { reveal: true });
  await app.panel.locator('.row.found[data-id="target"]').waitFor();
  const matching = () => app.panel.evaluate(async (url) =>
    (await chrome.tabs.query({})).filter((tab) => tab.url === url), saved.url);
  assert.equal((await matching()).length, 0);
  await choose(app, saved.title);
  await app.panel.waitForFunction(async (url) => (await chrome.tabs.query({})).some((tab) => tab.url === url), saved.url);
  const { input, page, options } = await launch(app);
  await options.first().getByTitle('Open').waitFor();
  await input.press('Enter');
  await page.waitForFunction(() => window.dismissals === 1);
  assert.equal((await matching()).length, 1);
  assert.deepEqual(await app.panel.evaluate(async () => (await chrome.storage.local.get('recentPicks')).recentPicks), recentPicks);
});

test('search opens archived pins in place and restores closed tabs only on Enter', async (t) => {
  const app = await openSnark(t);
  const saved = { ...pin('old', '__archive__', 'Research log'), archivedAt: Date.now() };
  const closed = { title: 'Closed reading', url: site + '/closed', closedAt: Date.now() };
  await app.panel.evaluate((data) => chrome.storage.local.set(data), {
    tree: [space('work', 'Work'), space('__archive__', 'Archive'), saved], archive: [closed],
  });
  await choose(app, saved.title);
  await app.panel.waitForFunction(async (url) => (await chrome.tabs.query({})).some((tab) => tab.url === url), saved.url);
  await choose(app, closed.title, { reveal: true });
  await app.panel.locator('[data-kind="archived"].found').waitFor();
  const stored = () => app.panel.evaluate(() => chrome.storage.local.get(['tree', 'archive']));
  assert.deepEqual((await stored()).archive, [closed]);
  await choose(app, closed.title);
  await app.panel.waitForFunction(async (url) => (await chrome.tabs.query({})).some((tab) => tab.url === url), closed.url);
  const { tree, archive } = await stored();
  assert.deepEqual(archive, []);
  assert.deepEqual(tree.find((item) => item.id === saved.id), saved);
});

test('search opens favorites as pinned tabs and switches to existing unpinned tabs', async (t) => {
  const app = await openSnark(t);
  const favorite = { id: 'news', title: 'Local news', url: site + '/fav' };
  await app.panel.evaluate((favorites) => chrome.storage.local.set({ favorites }), [favorite]);
  await app.panel.locator('.fav[data-id="news"]').waitFor();
  await choose(app, favorite.title);
  await app.panel.locator('.fav.found[data-id="news"]').waitFor();
  await app.panel.waitForFunction(async (url) =>
    (await chrome.tabs.query({ pinned: true })).some((tab) => tab.url === url), favorite.url);
  const tab = await app.context.newPage();
  await tab.goto(site + '/Reference');
  await choose(app, 'Reference');
  assert.deepEqual(await app.panel.evaluate(async (url) =>
    (await chrome.tabs.query({})).filter((tab) => tab.url === url).map((tab) => tab.active), tab.url()), [true]);
});

test('search can open the web result or shortcut editor and keeps only six Snark actions in recents', async (t) => {
  const app = await openSnark(t);
  const recents = ['action:settings', 'action:archive', 'action:pin-current', 'action:new-space', 'space:work', 'pin:old'];
  await app.panel.evaluate((recentPicks) => chrome.storage.local.set({ recentPicks }), recents);
  const { page, input } = await launch(app);
  await input.fill(site + '/direct');
  await input.press('Enter');
  await page.waitForFunction(() => window.dismissals === 1);
  await app.panel.waitForFunction(async (url) =>
    (await chrome.tabs.query({ active: true })).some((tab) => tab.url === url), site + '/direct');
  await choose(app, 'Edit keyboard shortcuts');
  await app.panel.waitForFunction(async () => (await chrome.tabs.query({})).some((t) =>
    (t.pendingUrl || t.url).startsWith('chrome://extensions/shortcuts')));
  assert.deepEqual(await app.panel.evaluate(async () => (await chrome.storage.local.get('recentPicks')).recentPicks),
    ['action:shortcuts', ...recents.slice(0, 5)]);
});

test('search fails closed when the worker does not answer the opening handshake', async (t) => {
  const app = await openSnark(t);
  const page = await app.context.newPage();
  await page.addInitScript(() => {
    chrome.runtime.sendMessage = async () => {
      window.handshakeFailed = true;
      throw new Error('Worker unavailable');
    };
  });
  await page.goto(app.origin + '/search/search.html?t=offline');
  await page.waitForFunction(() => window.handshakeFailed);
  assert.equal(await page.getByRole('combobox').count(), 0);
  assert.equal(await page.locator('html').getAttribute('data-mode'), null);
});

test('a failed pick closes once even if recents cannot be saved or the sidebar cannot be opened', async (t) => {
  const app = await openSnark(t);
  const tab = await app.context.newPage();
  await tab.goto(site + '/Transient');
  const { page, input, options } = await launch(app);
  await input.fill('Transient');
  await options.nth(1).locator('mark').waitFor();
  await tab.close();
  await page.evaluate(() => {
    chrome.storage.local.set = async () => { throw new Error('Quota exceeded'); };
    chrome.sidePanel.open = async () => { throw new Error('No user gesture'); };
  });
  const warning = page.waitForEvent('console', { predicate: (msg) => msg.text().includes('search pick failed') });
  await input.press('ArrowDown');
  await input.evaluate((el) => {
    for (const key of ['Enter', 'Enter', 'Escape']) el.dispatchEvent(new KeyboardEvent('keydown', { key }));
  });
  await warning;
  await page.waitForFunction(() => window.dismissals === 1);
  assert.equal(await input.isVisible(), false);
});
