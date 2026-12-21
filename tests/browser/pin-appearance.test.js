import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSnark, pin, pollChrome, reloadPanel, row, seed, site, space } from './fixture.js';

test('the site menu replaces the preset and the card persists its switch and confirms removal', async (t) => {
  const { context, panel } = await openSnark(t);
  const home = { ...pin('x', 'work', 'Home / X'), url: 'https://x.com/home' };
  await seed(panel, [space('work', 'Work'), home]);
  await row(panel, 'x').click({ button: 'right' });
  const menu = panel.locator('#menu');
  await menu.getByRole('button', { name: 'Customize Design', exact: true }).waitFor();
  assert.equal(await menu.getByRole('button', { name: /deep blue/i }).count(), 0);
  await panel.keyboard.press('Escape');

  const page = await context.newPage();
  await page.goto(`${site}/appearance`);
  await page.bringToFront();
  const host = new URL(site).hostname;
  const rules = [{ selector: 'body', declarations: { 'background-color': 'ivory' } }];
  await panel.evaluate(({ host, rules }) => chrome.storage.local.set({
    siteAppearances: { [host]: { rules, pages: { '/appearance': { rules } } } },
  }), { host, rules });

  const card = panel.getByRole('region', { name: 'Page appearance' });
  const toggle = card.getByRole('switch', { name: `Site appearance for ${host}` });
  await card.getByRole('button', { name: 'Customize Design', exact: true }).waitFor();
  await card.getByRole('switch', { checked: true }).waitFor();
  await toggle.click();
  await card.getByRole('switch', { checked: false }).waitFor();
  await pollChrome(panel, async (host) => {
    const { siteAppearances } = await chrome.storage.local.get('siteAppearances');
    return siteAppearances?.[host]?.enabled === false && !!siteAppearances[host].pages['/appearance'];
  }, host);
  await reloadPanel(panel);
  await page.bringToFront();
  await card.getByRole('switch', { checked: false }).waitFor();
  await toggle.click();
  await card.getByRole('switch', { checked: true }).waitFor();

  const remove = card.getByRole('button', { name: 'Remove site look' });
  await remove.click();
  await card.getByText('Remove the site look and its page customizations?').waitFor();
  await card.getByRole('button', { name: 'Cancel', exact: true }).click();
  await card.getByRole('switch', { checked: true }).waitFor();
  await remove.click();
  await card.getByRole('button', { name: 'Remove', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
  await pollChrome(panel, async (host) => {
    const { siteAppearances } = await chrome.storage.local.get('siteAppearances');
    return !siteAppearances?.[host];
  }, host);
});
