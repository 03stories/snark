import { test } from 'node:test';
import assert from 'node:assert/strict';
import { init } from '../features/copy-url.js';

test('Copy URL copies the focused tab, strips tracking only when enabled, and shows feedback', async () => {
  const settings = { stripTracking: false };
  const focused = { id: 7, url: 'https://example.test/work?utm_source=mail&filter=active&fbclid=abc#notes' };
  const copied = [];
  const feedback = [];
  let onCommand;
  globalThis.chrome = {
    commands: { onCommand: { addListener: (listener) => { onCommand = listener; } } },
    storage: { sync: { get: async () => ({ features: { copyUrl: settings } }) } },
    tabs: { query: async (query) => {
      assert.deepEqual(query, { active: true, lastFocusedWindow: true });
      return [focused];
    } },
    runtime: {
      getURL: (path) => path,
      getContexts: async () => [1],
      sendMessage: async (message) => {
        assert.equal(message.type, 'copy');
        assert.equal(message.target, 'offscreen');
        copied.push(message.text);
        return { ok: true };
      },
    },
    scripting: { executeScript: async ({ target, args }) => { feedback.push([target.tabId, ...args]); } },
  };
  init();
  await onCommand('copy-url');
  settings.stripTracking = true;
  await onCommand('copy-url', focused);
  settings.enabled = false;
  await onCommand('copy-url', focused);
  assert.deepEqual(copied, [focused.url, 'https://example.test/work?filter=active#notes']);
  assert.deepEqual(feedback, [[7, 'Copied URL'], [7, 'Copied URL']]);
});
