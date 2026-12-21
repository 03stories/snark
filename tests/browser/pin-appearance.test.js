import { test } from 'node:test';
import assert from 'node:assert/strict';
import { menu, openSnark, pin, pollTree, reloadPanel, row, seed, space } from './fixture.js';

test('X Home pin offers a background and retains the sparkle across sidebar reloads', async (t) => {
  const { panel } = await openSnark(t);
  const home = { ...pin('x', 'work', 'Home / X'), url: 'https://x.com/home' };
  await seed(panel, [space('work', 'Work'), home, pin('other', 'work')]);
  const target = row(panel, 'x');
  const sparkle = target.getByRole('img', { name: 'Custom appearance' });
  assert.equal(await sparkle.count(), 0);

  // Exercise permission outcomes without opening the browser’s native prompt.
  await panel.evaluate(() => { chrome.permissions.request = async () => false; });
  await menu(panel, target, 'Use deep blue background');
  assert.equal(await sparkle.count(), 0);

  await panel.evaluate(() => { chrome.permissions.request = async () => { throw new Error('Unavailable'); }; });
  await menu(panel, target, 'Use deep blue background');
  await panel.getByText('Could not apply the deep blue background.').waitFor();

  await panel.evaluate(() => { chrome.permissions.request = async () => true; });
  await menu(panel, target, 'Use deep blue background');
  await pollTree(panel, 'x', { background: 'deep-blue' });
  await sparkle.waitFor();

  await reloadPanel(panel);
  await sparkle.waitFor();
  await row(panel, 'other').click({ button: 'right' });
  assert.equal(await panel.getByRole('button', { name: 'Use deep blue background' }).count(), 0);
  await menu(panel, target, 'Restore default background');
  await pollTree(panel, 'x', { background: null });
  await sparkle.waitFor({ state: 'detached' });

  // A URL edit in another window can land while Chrome is asking for permission.
  const changedUrl = 'https://example.test/';
  await panel.evaluate((url) => {
    chrome.permissions.request = async () => {
      const { tree } = await chrome.storage.local.get('tree');
      tree.find((item) => item.id === 'x').url = url;
      await chrome.storage.local.set({ tree });
      return true;
    };
  }, changedUrl);
  await menu(panel, target, 'Use deep blue background');
  await pollTree(panel, 'x', { url: changedUrl, background: null });
  await target.getByText('example.test').waitFor({ state: 'attached' });
  assert.equal(await sparkle.count(), 0);
});
