import { test } from 'node:test';
import assert from 'node:assert/strict';
import { init } from '../features/copy-url.js';
import { closeOffscreen, copyText, ensureOffscreen } from '../core/clipboard.js';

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
  await onCommand('other-command', focused);
  await onCommand('copy-url', { id: 9 });
  await onCommand('copy-url');
  settings.stripTracking = true;
  await onCommand('copy-url', focused);
  settings.enabled = false;
  await onCommand('copy-url', focused);
  assert.deepEqual(copied, [focused.url, 'https://example.test/work?filter=active#notes']);
  assert.deepEqual(feedback, [[7, 'Copied URL'], [7, 'Copied URL']]);
});

test('concurrent copies share one offscreen document and a failed launch can be retried', async (t) => {
  const create = t.mock.fn(async () => {});
  const send = t.mock.fn(async () => ({ ok: true }));
  globalThis.chrome = {
    runtime: { getURL: (path) => path, getContexts: async () => [], sendMessage: send },
    offscreen: { createDocument: create },
  };
  t.after(() => { delete globalThis.chrome; });
  create.mock.mockImplementationOnce(async () => { throw new Error('Document unavailable'); });
  await assert.rejects(ensureOffscreen(), /Document unavailable/);
  await Promise.all([copyText('first'), copyText('second')]);
  assert.equal(create.mock.callCount(), 2);
  assert.equal(create.mock.calls[1].arguments[0].url, 'offscreen/offscreen.html');
  assert.deepEqual(send.mock.calls.map((call) => call.arguments[0].text), ['first', 'second']);
  chrome.runtime.getContexts = async () => [{}];
  send.mock.mockImplementation(async () => undefined);
  await assert.rejects(copyText('third'), /Clipboard write failed/);
  assert.equal(create.mock.callCount(), 2);
});

test('closing an offscreen document is safe if it disappears during cleanup', async (t) => {
  const close = t.mock.fn(async () => { throw new Error('Already closed'); });
  globalThis.chrome = {
    runtime: { getURL: (path) => path, getContexts: async () => [] },
    offscreen: { closeDocument: close },
  };
  t.after(() => { delete globalThis.chrome; });
  await closeOffscreen();
  assert.equal(close.mock.callCount(), 0);
  chrome.runtime.getContexts = async () => [{}];
  await closeOffscreen();
  assert.equal(close.mock.callCount(), 1);
});

test('restricted pages and disabled toasts both use a temporary badge', async (t) => {
  const cfg = { stripTracking: true };
  const send = t.mock.fn(async () => ({ ok: true }));
  const inject = t.mock.fn(async () => { throw new Error('Access denied'); });
  const badges = [];
  let copy;
  globalThis.chrome = {
    runtime: { getURL: (path) => path, getContexts: async () => [{}], sendMessage: send },
    commands: { onCommand: { addListener: (fn) => { copy = fn; } } },
    storage: { sync: { get: async () => ({ features: { copyUrl: cfg } }) } },
    scripting: { executeScript: inject },
    action: {
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async (badge) => { badges.push(badge); },
    },
  };
  t.after(() => { delete globalThis.chrome; });
  const timer = t.mock.method(globalThis, 'setTimeout', () => {});
  init();
  await copy('copy-url', { id: 7, url: 'chrome://extensions/' });
  cfg.showToast = false;
  await copy('copy-url', { id: 8, url: 'invalid' });
  assert.deepEqual(send.mock.calls.map((call) => call.arguments[0].text), ['chrome://extensions/', 'invalid']);
  assert.equal(inject.mock.callCount(), 1);
  assert.deepEqual(badges, [{ tabId: 7, text: '✓' }, { tabId: 8, text: '✓' }]);
  for (const call of timer.mock.calls) {
    const [clear, delay] = call.arguments;
    assert.equal(delay, 1500);
    await clear();
  }
  assert.deepEqual(badges.slice(2), [{ tabId: 7, text: '' }, { tabId: 8, text: '' }]);
});
