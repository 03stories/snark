import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectAgentFolder, menu, openSnark, pin, pollChrome, row, saveIsolatedCoverage, seed, site, space } from './fixture.js';

const host = new URL(site).hostname;
const inbox = site + '/inbox';
const results = site + '/results';
const rule = (selector, declarations) => ({ selector, declarations });

async function tabInfo(panel, url) {
  return panel.evaluate(async (url) => (await chrome.tabs.query({ url }))[0], url);
}

async function launchDesign(t, { connected = true } = {}) {
  const fixture = await openSnark(t, { siteAccess: true });
  const { context, panel } = fixture;
  await context.route(inbox, (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><title>Inbox</title><header id="inbox-header">Inbox</header><main role="main"><input aria-label="Search">
    <section data-testid="shorts">Shorts</section>
    ${Array.from({ length: 30 }, (_, i) => `<article class="row" style="height: 50px">
      <a href="/post/${i + 1}">Permalink</a> <span class="title">Row ${i + 1}</span><button>Menu</button>
    </article>`).join('')}</main>`,
  }));
  await context.route(results, (route) => route.fulfill({
    contentType: 'text/html', body: '<main><h1 class="result-title">Result title</h1><section data-testid="shorts">Shorts</section></main>',
  }));
  const page = await context.newPage();
  await page.goto(inbox);
  if (connected) await panel.evaluate(() => chrome.storage.local.set({ agentFolder: { name: 'Test folder' } }));
  return { ...fixture, page };
}

async function startDesign(panel, url) {
  const { id: tabId, windowId } = await tabInfo(panel, url);
  const reply = await panel.evaluate(({ tabId, windowId }) => chrome.runtime.sendMessage({
    target: 'appearance-editor', action: 'start', scope: 'design', tabId, windowId,
  }), { tabId, windowId });
  assert.deepEqual(reply, { ok: true });
}

function sendOperation(panel, operation) {
  return panel.evaluate(async (operation) => {
    const { pinAppearanceSession: session } = await chrome.storage.session.get('pinAppearanceSession');
    return chrome.runtime.sendMessage({
      target: 'sw', type: 'agent-apply', command: {
        session: session.id, baseRevision: session.revision, ...operation,
      },
    });
  }, operation);
}

async function preview(panel, fields) {
  const reply = await sendOperation(panel, { op: 'previewAppearance', ...fields });
  assert.equal(reply.status, 'ok', reply.error);
  return reply;
}

async function waitStyle(page, selector, property, expected) {
  await page.waitForFunction(({ selector, property, expected }) =>
    getComputedStyle(document.querySelector(selector)).getPropertyValue(property) === expected,
  { selector, property, expected });
}

test('inspect and customize a site with live controls, shared text size and a draft-only density choice', async (t) => {
  const { context, page, panel, worker } = await launchDesign(t);
  const { id } = await tabInfo(panel, inbox);
  await startDesign(panel, inbox);
  const overview = await sendOperation(panel, { op: 'inspectPage' });
  assert.equal(overview.inspection.page, inbox);
  assert.ok(overview.inspection.elements.some(({ selector }) => selector === '#inbox-header'));
  assert.ok(overview.inspection.elements.some(({ selector }) => selector === '[data-testid="shorts"]'));
  const region = await sendOperation(panel, { op: 'inspectPage', selector: '.row' });
  assert.equal(region.inspection.matches, 30);
  assert.ok(region.inspection.html.includes('<span class="title">'));
  assert.doesNotMatch(region.inspection.html, /Permalink|Row [0-9]/);
  assert.match((await sendOperation(panel, { op: 'inspectPage', selector: '[' })).error, /Invalid inspection selector/);
  const bad = await sendOperation(panel, { op: 'previewAppearance', rules: [rule('body', { display: 'nonsense' })] });
  assert.match(bad.error, /Invalid value for display/);

  const rules = [rule('body', { 'font-family': 'Arial' }), rule('.result-title', {
    'font-size': '20px', 'line-height': '24px',
  })];
  const draft = await preview(panel, {
    scope: 'site', rules, controls: [
      { type: 'switch', id: 'shorts', label: 'Show Shorts', default: true, hide: ['[data-testid="shorts"]'] },
      { type: 'slider', id: 'text', label: 'Text size', default: 100, min: 80, max: 140, step: 10,
        scale: [{ selector: '.result-title', property: 'font-size' }] },
      { type: 'select', id: 'font', label: 'Typeface', default: 'sans', selector: 'body', property: 'font-family',
        options: [{ id: 'sans', label: 'Arial', value: 'Arial' }, { id: 'serif', label: 'Georgia', value: 'Georgia' }] },
      { type: 'segments', id: 'density', label: 'Density', lifetime: 'draft', default: 'comfortable', options: [
        { id: 'compact', label: 'Compact', rules: [rule('.result-title', { 'line-height': '20px' })] },
        { id: 'comfortable', label: 'Comfortable', rules: [] },
        { id: 'airy', label: 'Airy', rules: [rule('.result-title', { 'line-height': '30px' })] },
      ] },
      { type: 'segments', id: 'contrast', label: 'Contrast', default: 'original',
        options: [{ id: 'original', label: 'Original', rules: [] }, { id: 'bold', label: 'Bold', rules: [] }] },
    ],
  });
  const card = panel.getByRole('region', { name: 'Design settings' });
  const disclosure = card.getByRole('button', { name: `Design ${host}`, exact: true });
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await card.getByRole('radio', { name: 'Compact' }).evaluate((radio) => {
    radio.focus();
    if (document.activeElement !== radio) throw new Error('The density choice could not receive focus');
    radio.click();
  });
  await card.getByRole('radio', { name: 'Compact', checked: true }).waitFor();
  await card.getByRole('status').filter({ hasText: `Autosaved draft ${draft.revision + 1}` }).waitFor();
  assert.equal(await card.getByRole('radio', { name: 'Compact' }).evaluate((radio) =>
    document.activeElement === radio), true);
  await card.getByRole('switch', { name: 'Show Shorts' }).click();
  await waitStyle(page, '[data-testid="shorts"]', 'display', 'none');
  await card.getByRole('combobox', { name: 'Typeface' }).selectOption('serif');
  await waitStyle(page, '.title', 'font-family', 'Georgia');
  await card.getByRole('button', { name: 'Compare', exact: true }).click();
  await waitStyle(page, '[data-testid="shorts"]', 'display', 'block');
  await card.getByRole('button', { name: 'Show preview' }).click();
  await waitStyle(page, '[data-testid="shorts"]', 'display', 'none');
  await card.getByRole('button', { name: 'Save design', exact: true }).click();
  await card.getByRole('button', { name: 'Customize Design', exact: true }).waitFor();
  assert.equal(await card.getByRole('group', { name: 'Density' }).count(), 0);

  await startDesign(panel, inbox);
  const homeRules = [rule('.title', { 'font-size': '24px' })];
  await preview(panel, {
    scope: 'page', rules: homeRules, sliderBindings: [{ control: 'text', selector: '.title', property: 'font-size' }],
  });
  await card.getByRole('button', { name: 'Save design', exact: true }).click();
  await card.getByRole('slider', { name: 'Text size' }).press('ArrowRight');
  await waitStyle(page, '.title', 'font-size', '26.4px');
  await saveIsolatedCoverage(worker, id);
  await page.goto(results);
  await waitStyle(page, '.result-title', 'font-size', '22px');
  await waitStyle(page, '.result-title', 'line-height', '20px');
  await waitStyle(page, '.result-title', 'font-family', 'Georgia');
  await waitStyle(page, '[data-testid="shorts"]', 'display', 'none');
  await card.getByRole('switch', { name: 'Show Shorts' }).click();
  await waitStyle(page, '[data-testid="shorts"]', 'display', 'block');
  await panel.evaluate(() => {
    window.sendToWorker = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async (message) => {
      if (message.target === 'appearance-editor' && message.action === 'set-saved-control') {
        return { error: '<b>This site control has changed.</b>' };
      }
      return window.sendToWorker(message);
    };
  });
  await card.getByRole('switch', { name: 'Show Shorts' }).click();
  const notice = panel.locator('#notice');
  await notice.filter({ hasText: '<b>This site control has changed.</b>' }).waitFor();
  assert.equal(await notice.locator('b').count(), 0);
  await waitStyle(page, '[data-testid="shorts"]', 'display', 'block');
  await panel.evaluate(() => {
    chrome.runtime.sendMessage = async (message) => {
      if (message.target === 'appearance-editor' && message.action === 'toggle-site') return undefined;
      return window.sendToWorker(message);
    };
  });
  await card.getByRole('switch', { name: `Apply design for ${host}` }).click();
  await notice.filter({ hasText: 'Snark could not update the page preview.' }).waitFor();
  await panel.evaluate(() => { chrome.runtime.sendMessage = window.sendToWorker; });
  await card.getByRole('switch', { name: `Apply design for ${host}` }).click();
  await card.locator('input[type=range]:disabled').waitFor();
  await card.locator('fieldset:disabled').waitFor();
  await waitStyle(page, '.result-title', 'font-size', '32px');
  const staleControl = await card.getByRole('switch', { name: 'Show Shorts' }).elementHandle();
  await panel.evaluate(() => {
    const query = chrome.tabs.query;
    chrome.tabs.query = async (filter) => (await query(filter)).map((tab) => ({ ...tab, active: false }));
    chrome.runtime.sendMessage = async (message) => {
      if (message.action === 'set-saved-control') window.sentObsoleteControl = true;
      return window.sendToWorker(message);
    };
    return chrome.storage.sync.set({ testRefresh: true });
  });
  await card.waitFor({ state: 'hidden' });
  await staleControl.evaluate((button) => {
    const editor = document.getElementById('appearance-editor');
    button.disabled = false;
    editor.append(button);
    button.click();
    button.remove();
  });
  assert.equal(await panel.evaluate(() => window.sentObsoleteControl), undefined);
  await saveIsolatedCoverage(worker, id);
});

test('Customize Design connects the Agent folder, handles access denial, and copies the design prompt', async (t) => {
  const { panel, page, worker } = await launchDesign(t, { connected: false });
  const { id, windowId } = await tabInfo(panel, inbox);
  const work = space('work', 'Work');
  const saved = pin('saved', work.id, 'Inbox', 'inbox');
  const rules = [rule('body', { 'background-color': 'ivory' })];
  await seed(panel, [work, saved]);
  await panel.evaluate(async ({ id, host, rules }) => {
    await chrome.storage.session.set({ pinLinks: { saved: id } });
    await chrome.storage.local.set({ siteAppearances: { [host]: { rules } } });
  }, { id, host, rules });

  const card = panel.getByRole('region', { name: 'Design settings' });
  const disclosure = card.getByRole('button', { name: `Design ${host}`, exact: true });
  const customize = card.getByRole('button', { name: 'Customize Design', exact: true });
  const notice = panel.locator('#notice');
  await disclosure.click();
  await customize.click();
  await notice.filter({ hasText: 'Connect the Agent folder to customize this page.' }).waitFor();
  await connectAgentFolder(panel);
  await panel.keyboard.press('Escape');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await panel.evaluate(() => {
    window.requestPermission = chrome.permissions.request;
    chrome.permissions.request = async (access) => {
      window.requestedAccess = access;
      return false;
    };
    navigator.clipboard.writeText = async (text) => { window.promptText = text; };
  });
  await customize.click();
  await panel.waitForFunction(() => window.requestedAccess?.origins.length === 2);
  assert.deepEqual(await panel.evaluate(() => window.requestedAccess.origins), ['https://127.0.0.1/*', 'http://127.0.0.1/*']);
  assert.equal(await card.getByRole('button', { name: 'Copy agent prompt' }).count(), 0);
  await panel.evaluate(() => {
    chrome.permissions.request = async () => { throw new Error('Could not request site access'); };
  });
  await customize.click();
  await notice.filter({ hasText: 'Could not request site access' }).waitFor();
  await panel.evaluate(() => { chrome.permissions.request = window.requestPermission; });
  await page.bringToFront();
  await menu(panel, row(panel, 'saved'), 'Customize Design');
  const copy = card.getByRole('button', { name: 'Copy agent prompt' });
  await copy.click();
  await notice.filter({ hasText: 'Agent prompt copied.' }).waitFor();
  assert.match(await panel.evaluate(() => window.promptText), /appearanceSession.*inspectPage.*previewAppearance.*inspector choices/);
  await card.getByRole('button', { name: 'End session' }).click();
  await customize.waitFor();

  const response = await panel.evaluate(({ id, windowId }) => chrome.runtime.sendMessage({
    target: 'appearance-editor', action: 'start', pinId: 'saved', tabId: id, windowId,
  }), { id, windowId });
  assert.deepEqual(response, { ok: true });
  await copy.click();
  await panel.waitForFunction(() => window.promptText?.includes('Wait for my direction before the first change'));
  await panel.evaluate(async () => {
    const { pinAppearanceSession } = await chrome.storage.session.get('pinAppearanceSession');
    delete pinAppearanceSession.scope;
    await chrome.storage.session.set({ pinAppearanceSession });
  });
  await preview(panel, { rules });
  await card.getByRole('button', { name: 'Save design' }).click();
  await customize.waitFor();
  await menu(panel, row(panel, 'saved'), 'Restore default appearance');
  await pollChrome(panel, async () => {
    const { tree } = await chrome.storage.local.get('tree');
    return tree?.find(({ id }) => id === 'saved')?.appearance === null;
  });
  await disclosure.click();
  await disclosure.click();
  await row(panel, 'saved').getByRole('img', { name: 'Custom appearance' }).waitFor();
  await card.getByRole('switch', { name: `Apply design for ${host}` }).click();
  await card.getByRole('switch', { checked: false }).waitFor();
  await row(panel, 'saved').getByRole('img', { name: 'Custom appearance' }).waitFor({ state: 'detached' });
  const staleCustomize = await customize.elementHandle();
  await saveIsolatedCoverage(worker, id);
  await page.goto('chrome://version');
  await card.waitFor({ state: 'hidden' });
  await panel.evaluate(() => {
    chrome.permissions.request = async () => { window.requestedRestrictedAccess = true; return false; };
  });
  await staleCustomize.evaluate((button) => {
    document.getElementById('appearance-editor').append(button);
    button.click();
    button.remove();
  });
  assert.equal(await panel.evaluate(() => window.requestedRestrictedAccess), undefined);
});

test('inbox clicks and arrows update one Viewer, preserve the source and reopen a closed split after refresh', async (t) => {
  const { page, panel, worker } = await launchDesign(t);
  const source = await tabInfo(panel, inbox);
  await startDesign(panel, inbox);
  await preview(panel, {
    scope: 'page', rules: [rule('[data-snark-viewer-selected]', { 'background-color': 'ivory' })],
    viewer: { rowSelector: '.row', linkSelector: 'a' },
  });
  const card = panel.getByRole('region', { name: 'Design settings' });
  const disclosure = card.getByRole('button', { name: `Design ${host}`, exact: true });
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await card.getByRole('button', { name: 'Save design', exact: true }).click();

  const title = (number) => page.getByText(`Row ${number}`, { exact: true });
  const selected = page.locator('[data-snark-viewer-selected] .title');
  async function viewerAt(number) {
    const url = `${site}/post/${number}`;
    await pollChrome(panel, async ({ id, url }) => {
      const source = await chrome.tabs.get(id);
      const [peer] = await chrome.tabs.query({ url });
      return source.active && peer && !peer.active && peer.splitViewId >= 0 && peer.splitViewId === source.splitViewId;
    }, { id: source.id, url });
    assert.equal(await selected.textContent(), `Row ${number}`);
    return tabInfo(panel, url);
  }

  await page.locator('.row').nth(5).getByRole('button', { name: 'Menu' }).click();
  assert.equal(await selected.count(), 0);
  await page.getByRole('textbox', { name: 'Search' }).press('ArrowDown');
  assert.equal(await selected.count(), 0);
  await page.locator('#inbox-header').click();
  await page.keyboard.press('ArrowDown');
  const firstPeer = await viewerAt(1);
  await title(8).scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => scrollY);
  await title(8).click();
  const peer = await viewerAt(8);
  assert.equal(peer.id, firstPeer.id);
  assert.equal(await page.evaluate(() => scrollY), scroll);
  await page.keyboard.press('ArrowDown');
  assert.equal((await viewerAt(9)).id, peer.id);
  await page.keyboard.press('ArrowUp');
  assert.equal((await viewerAt(8)).id, peer.id);

  await saveIsolatedCoverage(worker, source.id);
  const before = await panel.evaluate(async (id) => (await chrome.storage.session.get('pinAppearanceApplied'))
    .pinAppearanceApplied[id].documentId, source.id);
  await panel.evaluate((id) => chrome.tabs.remove(id), peer.id);
  await page.reload();
  await pollChrome(panel, async ({ id, before }) => {
    const { pinAppearanceApplied } = await chrome.storage.session.get('pinAppearanceApplied');
    const applied = pinAppearanceApplied?.[id];
    return applied?.viewer && applied.documentId !== before;
  }, { id: source.id, before });
  await title(4).click();
  assert.notEqual((await viewerAt(4)).id, peer.id);
  assert.equal(page.url(), inbox);
  // Disabling the design should remove its selection and event handlers.
  await card.getByRole('switch', { name: `Apply design for ${host}` }).click();
  await selected.waitFor({ state: 'detached' });
  await title(5).click();
  assert.equal(await selected.count(), 0);
  await saveIsolatedCoverage(worker, source.id);
});
