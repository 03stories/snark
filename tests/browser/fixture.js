import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeFiles } from '../../tools/runtime-files.mjs';

const extension = process.env.SNARK_EXTENSION || fileURLToPath(new URL('../../', import.meta.url));
export const site = 'http://127.0.0.1:8173';

export async function openSnark(t, { siteAccess = false } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'snark-browser-'));
  let context;
  t.after(async () => {
    try {
      if (context && process.env.SNARK_COVERAGE) await collectCoverage(context);
    } finally {
      try { await context?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
    }
  });
  let source = extension;
  if (siteAccess) {
    source = join(profile, 'extension');
    for (const file of runtimeFiles(extension)) {
      const dest = join(source, file);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(extension, file), dest);
    }
    const manifestPath = join(source, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.host_permissions = ['http://127.0.0.1/*', 'https://127.0.0.1/*'];
    await writeFile(manifestPath, JSON.stringify(manifest));
  }
  context = await chromium.launchPersistentContext(join(profile, 'chrome'), {
    channel: 'chromium',
    args: [`--disable-extensions-except=${source}`, `--load-extension=${source}`],
    viewport: { width: 420, height: 800 },
  });
  context.setDefaultTimeout(8000);
  await context.route(`${site}/**`, (route) => {
    const title = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>${title}</title><h1>Local test page</h1>` });
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  const panel = context.pages()[0] ?? await context.newPage();
  await panel.goto(`${origin}/sidepanel/sidepanel.html`);
  await panel.locator('#bar [data-act="new-space"]').waitFor();
  return { context, panel, origin, worker };
}

async function saveCoverage(target) {
  const value = await target.evaluate(() => JSON.stringify(globalThis.__coverage__));
  if (value) await writeFile(join(process.env.SNARK_COVERAGE, randomUUID() + '.json'), value);
}

export async function saveIsolatedCoverage(worker, tabId) {
  if (!process.env.SNARK_COVERAGE) return;
  const value = await worker.evaluate(async (tabId) => {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId }, func: () => JSON.stringify(globalThis.__coverage__),
    });
    return result;
  }, tabId);
  if (value) await writeFile(join(process.env.SNARK_COVERAGE, randomUUID() + '.json'), value);
}

// A reload destroys the current document. Wait for its counters before navigating.
export async function reloadPanel(panel) {
  if (process.env.SNARK_COVERAGE) await saveCoverage(panel);
  await panel.reload();
}

async function collectCoverage(context) {
  const targets = [...context.serviceWorkers(), ...context.pages().flatMap(p => p.frames())];
  for (const target of targets) {
    if (!target.url().startsWith('chrome-extension://')) continue;
    try {
      await saveCoverage(target);
    } catch (error) {
      // Search can dismiss its own frame between enumerating and reading it.
      if (!target.isDetached?.() && !target.page?.().isClosed()) throw error;
    }
  }
}

export const space = (id, title, color = 'blue') => ({ id, title, type: 'folder', parent: null, color });
export const folder = (id, parent, title = id) => ({ id, title, type: 'folder', parent });
export const pin = (id, parent, title = id, path = id) => ({ id, title, type: 'pin', parent, url: `${site}/${path}` });
export const row = (panel, id) => panel.locator(`.row[data-id="${id}"]`);

// Use a shared DataTransfer for gestures where we need to pause between
// dragover and drop, inspect the indicator or exercise a rejected drop.
export async function startDrag(panel, source) {
  const dataTransfer = await panel.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer });
  async function dispatch(target, type, fraction) {
    const box = await target.boundingBox();
    assert.ok(box, `Drop target is hidden: ${target}`);
    await target.dispatchEvent(type, { dataTransfer, clientY: box.y + box.height * fraction });
  }
  return {
    over: (target, fraction = 0.5) => dispatch(target, 'dragover', fraction),
    async drop(target, fraction = 0.5) {
      await dispatch(target, 'drop', fraction);
      await dataTransfer.dispose();
    },
  };
}

export async function seed(panel, tree) {
  await panel.evaluate((tree) => chrome.storage.local.set({ tree }), tree);
}

// Exercise Agent Folder setup with a real directory in the disposable profile.
export async function connectAgentFolder(panel) {
  await panel.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('Snark data', { create: true });
  });
  await panel.locator('[data-act="agent-choose"]').click();
  await panel.locator('#agent-status').filter({ hasText: 'Connected to “Snark data”' }).waitFor();
  await pollChrome(panel, async () => (await chrome.storage.local.get('agentFolder')).agentFolder?.name === 'Snark data');
}

export async function menu(panel, target, label) {
  await target.click({ button: 'right' });
  await panel.locator('#menu').getByRole('button', { name: label, exact: true }).click();
}

export async function rename(panel, title) {
  const input = panel.locator('input.rename');
  await input.fill(title);
  await input.press('Enter');
}

// waitForFunction checks the immediate return value, so a Promise resolving
// to false can end the wait. Poll Chrome APIs using their resolved values.
export async function pollChrome(panel, predicate, arg) {
  const deadline = Date.now() + 8000;
  do {
    if (await panel.evaluate(predicate, arg)) return;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for Chrome: ${predicate}`);
}

export async function pollTree(panel, id, fields) {
  await pollChrome(panel, async ({ id, fields }) => {
    const { tree } = await chrome.storage.local.get('tree');
    const node = tree?.find((item) => item.id === id);
    return node && Object.entries(fields).every(([field, value]) => node[field] === value);
  }, { id, fields });
}
