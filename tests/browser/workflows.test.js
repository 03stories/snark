import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { openSnark, site, space, folder, pin, row, seed } from './fixture.js';
import { mountOverlay } from '../../features/search-launcher.js';

test('Today Clear preserves the active tab and puts closed tabs in the global Archive', async (t) => {
  const { context, panel } = await openSnark(t);
  const activePage = await context.newPage();
  await activePage.goto(site + '/Active');
  const stalePage = await context.newPage();
  await stalePage.goto(site + '/Clearable');
  const tabs = await panel.evaluate(async (site) => {
    const tabs = await chrome.tabs.query({});
    const active = tabs.find((tab) => tab.url === site + '/Active');
    const stale = tabs.find((tab) => tab.url === site + '/Clearable');
    const group = await chrome.tabs.group({ tabIds: [active.id, stale.id] });
    await chrome.tabGroups.update(group, { title: 'Work', color: 'blue' });
    await chrome.tabs.update(active.id, { active: true });
    return { active: active.id, stale: stale.id };
  }, site);
  await seed(panel, [space('work', 'Work')]);
  await panel.locator(`.today [data-id="${tabs.stale}"]`).waitFor();
  await panel.locator('.today [data-act="clear"]').dispatchEvent('click');
  await panel.waitForFunction(async ({ active, stale }) =>
    !!(await chrome.tabs.get(active).catch(() => null)) && !(await chrome.tabs.get(stale).catch(() => null)), tabs);
  await panel.locator('#bar').getByRole('button', { name: 'Archive', exact: true }).click();
  const closed = panel.locator('[data-kind="archived"]').filter({ hasText: 'Clearable' });
  await closed.waitFor();
  await closed.click();
  await panel.waitForFunction(async (url) => (await chrome.tabs.query({})).some((tab) => tab.url === url), site + '/Clearable');
  await closed.waitFor({ state: 'detached' });
});

test('Archive retention changes immediately and Clear now requires confirmation', async (t) => {
  const { panel } = await openSnark(t);
  await seed(panel, [space('__archive__', 'Archive'), { ...pin('old', '__archive__'), archivedAt: Date.now() }]);
  await panel.locator('#bar').getByRole('button', { name: 'Archive', exact: true }).click();
  await panel.getByRole('button', { name: 'Never', exact: true }).click();
  await panel.locator('[data-act="arch-after"].on').filter({ hasText: 'Never' }).waitFor();
  await panel.getByRole('button', { name: 'Clear now', exact: true }).click();
  await row(panel, 'old').waitFor();
  await panel.getByRole('button', { name: 'Delete everything here?', exact: true }).click();
  await row(panel, 'old').waitFor({ state: 'detached' });
});

test('search highlights a nested pin and requires a one-time ticket', async (t) => {
  const { context, panel, origin } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), folder('docs', 'work'), pin('pin', 'docs', 'Quarterly Reference')]);
  await panel.locator('.folder.collapsed[data-id="docs"]').waitFor();
  const popupEvent = context.waitForEvent('page');
  await panel.locator('.page-head [data-act="search"]').click();
  const popup = await popupEvent;
  const search = popup.getByRole('combobox');
  await search.fill('quaterly reference');
  await popup.getByRole('option').filter({ hasText: 'Quarterly Reference' }).waitFor();
  const usedTicket = popup.url();
  await search.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter').catch((error) => {
    if (!popup.isClosed()) throw error;
  });
  await panel.locator('.row.found[data-id="pin"]').waitFor();
  assert.equal(await panel.evaluate(async (url) => (await chrome.tabs.query({})).some((tab) => tab.url === url), site + '/pin'), false);
  assert.ok(usedTicket.startsWith(origin + '/search/search.html?t='));
  const invalid = await context.newPage();
  await invalid.goto(usedTicket);
  const reply = await invalid.evaluate(() => chrome.runtime.sendMessage({
    target: 'sw', type: 'search-hello', token: new URL(location.href).searchParams.get('t'),
  }));
  assert.deepEqual(reply, { ok: false });
  assert.equal(await invalid.locator('.pal-input').count(), 0);
});

test('the search overlay dims the underlying page in Chromium forced dark mode', { timeout: 30_000 }, async (t) => {
  const { context, panel, origin } = await openSnark(t);
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setAutoDarkModeOverride', { enabled: true });
  await page.goto(site + '/Overlay');
  await page.evaluate(() => {
    document.documentElement.style.colorScheme = 'only light';
    document.body.style.backgroundColor = 'rgb(217, 45, 20)';
  });

  // Exercise the real mount function and search frame. Headless Chrome does not grant
  // activeTab for a synthetic shortcut, so supply the frame with a one-time ticket.
  const token = randomUUID();
  await panel.evaluate(async (token) => {
    const { id: windowId } = await chrome.windows.getCurrent();
    await chrome.storage.session.set({
      searchSessions: { [token]: { windowId, mode: 'frame', at: Date.now() } },
    });
  }, token);
  await page.evaluate(mountOverlay, origin + '/search/search.html?t=' + token);
  const search = page.frameLocator('#__snark_search__').getByRole('combobox');
  await search.waitFor();

  const screenshot = await page.screenshot({ clip: { x: 10, y: 10, width: 1, height: 1 } });
  const [red, green, blue] = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.drawImage(image, 0, 0);
    return [...canvas.getImageData(0, 0, 1, 1).data];
  }, screenshot.toString('base64'));
  assert.ok(red > 140 && red < 170 && green < 55 && blue < 40,
    `Expected the dimmed red page behind the overlay, got rgb(${red}, ${green}, ${blue})`);

  // Escape removes the cross-origin frame. Return control to Playwright
  // before dismissal so it never waits for a keyup on a destroyed target.
  await search.evaluate(input => {
    requestAnimationFrame(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  });
  await page.locator('#__snark_search__').waitFor({ state: 'detached' });
});

test('search opens a typed address or Google by default and arrows still open matching pins', async (t) => {
  const { context, panel, origin } = await openSnark(t);
  await seed(panel, [space('work', 'Work'), pin('ref', 'work', 'Travel & weather', 'saved')]);
  const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
  await context.route(/https:\/\/(example\.test\/docs|www\.google\.com\/search)/, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Web result</title>' }));

  async function searchFor(query) {
    await panel.bringToFront();
    const popupEvent = context.waitForEvent('page', {
      predicate: (page) => page.url().startsWith(origin + '/search/search.html?'),
    });
    await panel.locator('.page-head [data-act="search"]').click();
    const popup = await popupEvent;
    const search = popup.getByRole('combobox');
    await search.fill(query);
    return { popup, search };
  }

  async function submit({ popup, search }, url) {
    await search.press('Enter').catch((error) => {
      if (!popup.isClosed()) throw error;
    });
    await panel.waitForFunction(async ({ windowId, url }) =>
      (await chrome.tabs.query({ windowId })).some((tab) => tab.url === url), { windowId, url });
    if (!popup.isClosed()) await popup.waitForEvent('close');
  }

  let result = await searchFor('example.test/docs');
  assert.match(await result.popup.getByRole('option', { selected: true }).innerText(), /Open example\.test\/docs/);
  await submit(result, 'https://example.test/docs');

  result = await searchFor('travel & weather');
  assert.match(await result.popup.getByRole('option', { selected: true }).innerText(), /Search Google/);
  await result.popup.getByRole('option').filter({ hasText: 'Travel & weather', hasNotText: 'Search Google' }).waitFor();
  await submit(result, 'https://www.google.com/search?q=travel+%26+weather');
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('recentPicks')).recentPicks ?? []), []);

  result = await searchFor('travel & weather');
  await result.search.press('ArrowDown');
  assert.match(await result.popup.getByRole('option', { selected: true }).innerText(), /Travel & weather/);
  await submit(result, site + '/saved');
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('recentPicks')).recentPicks), ['pin:ref']);
});

test('backup export round-trips the saved tree and importing needs explicit confirmation', async (t) => {
  const { panel } = await openSnark(t);
  const before = [space('work', 'Work'), pin('ref', 'work', 'Original')];
  await seed(panel, before);
  await panel.locator('.page-head [data-act="gear"]').click();
  const downloadEvent = panel.waitForEvent('download');
  await panel.locator('[data-act="export"]').click();
  const download = await downloadEvent;
  const data = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.deepEqual(data.local.tree, before);

  const replacement = { ...data, local: { ...data.local, tree: [space('imported', 'Imported')] } };
  await panel.locator('#import-input').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(replacement)),
  });
  await panel.getByRole('button', { name: 'Replace with backup', exact: true }).waitFor();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), before);
  await panel.getByRole('button', { name: 'Replace with backup', exact: true }).click();
  await panel.getByText('Imported 1 space, 0 pins, 0 favorites.', { exact: true }).waitFor();
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get('tree')).tree), replacement.local.tree);
});
