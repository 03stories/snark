import * as T from '../core/tree.js';
import {
  APPEARANCE_SESSION, SITE_APPEARANCES, appearanceControls, appearanceDraftFor, appearanceHost, checkAppearanceSelector,
  compileAppearance, hasCustomAppearance, pageAppearanceFor, pageKey, siteAppearanceFor,
  pageSliderBindings, resolveAppearanceControls, resolvePageAppearance, saveAppearanceControls, validControlValue,
} from '../core/pin-appearance.js';
import { describePage } from './appearance-inspect.js';
import { canCreateViewerTab, configureViewer, findViewerTab, normalizeViewer, openViewerLink } from './appearance-viewer.js';

const APPLIED = 'pinAppearanceApplied';
const origin = 'USER';
// Important declarations in earlier layers take precedence.
function stylesheet({ page, pin, site, hidden }) {
  const rules = [hidden, page, pin, site];
  if (!rules.some((entry) => entry?.length)) return null;
  const layers = ['snark-site-controls', 'snark-page-appearance', 'snark-pin-appearance', 'snark-site-appearance'];
  return `@layer ${layers.join(', ')};\n${layers.map((layer, i) => rules[i]?.length
    ? `@layer ${layer} {\n${compileAppearance(rules[i])}\n}` : '').join('\n')}`;
}
const noSession = 'Choose Customize Design in Snark, then read state.json again.';
let queue = Promise.resolve();

function enqueue(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

async function getSession() {
  return (await chrome.storage.session.get(APPEARANCE_SESSION))[APPEARANCE_SESSION] ?? null;
}

async function getSites() {
  return (await chrome.storage.local.get(SITE_APPEARANCES))[SITE_APPEARANCES] ?? {};
}

async function changeSite(host, update) {
  const sites = await getSites();
  const site = { ...siteAppearanceFor(sites, `https://${host}`) };
  if (update(site) === false) {
    delete sites[host];
    await chrome.storage.local.set({ [SITE_APPEARANCES]: sites });
  } else await chrome.storage.local.set({ [SITE_APPEARANCES]: { ...sites, [host]: site } });
}

function changePage(site, url, update) {
  const path = new URL(url).pathname;
  const pages = { ...site.pages };
  const page = { ...pages[path] };
  update(page);
  if (page.rules || page.draft) pages[path] = page;
  else delete pages[path];
  site.pages = pages;
}

async function runOnPage(tabId, args, documentId) {
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
  const [response] = await chrome.scripting.executeScript({ target, func: describePage, args: [args] });
  if (!response?.result || !response.documentId) throw new Error('Chrome could not inspect this page.');
  if (response.result.error) throw new Error(response.result.error);
  return { documentId: response.documentId, snapshot: response.result };
}

function validatePin(tree, links, pinId, tabId, page) {
  const pin = T.byId(tree, pinId);
  if (!page || pin?.type !== 'pin' || T.isArchived(tree, pinId) || links[pinId] !== tabId || pageKey(pin.url) !== page) {
    throw new Error('Open the pin at its saved address to customize the page.');
  }
  return pin;
}

async function inspectSession(session, args) {
  const tab = await chrome.tabs.get(session.tabId);
  if (pageKey(tab.url) !== session.page) throw new Error('The page changed. Open Customize Design again.');
  if (session.pinId) validatePin(await T.getTree(), await T.getLinks(), session.pinId, tab.id, session.page);
  const { snapshot } = await runOnPage(tab.id, args, session.documentId);
  if (snapshot.page !== session.page) throw new Error('The page changed. Open Customize Design again.');
  return snapshot;
}

async function updateStylesheet(tabId, previous, next) {
  const target = (style) => ({ tabId, documentIds: [style.documentId] });
  if (previous?.documentId === next?.documentId && previous?.css === next?.css) return;
  if (next) await chrome.scripting.insertCSS({ target: target(next), css: next.css, origin });
  if (previous && previous.documentId === next?.documentId) {
    await chrome.scripting.removeCSS({ target: target(previous), css: previous.css, origin });
  } else if (previous) {
    // The old document might already be gone. Same-document navigation still needs removal.
    await chrome.scripting.removeCSS({ target: target(previous), css: previous.css, origin }).catch(() => {});
  }
}

async function syncViewer(tab, previous, next, config) {
  const peer = next && config ? await findViewerTab(tab) : null;
  const viewer = next && config && (peer || canCreateViewerTab(tab))
    ? { ...normalizeViewer(config), page: pageKey(tab.url) } : null;
  if (viewer && peer) next.viewerTabId = peer.id;
  if (viewer && previous?.documentId === next.documentId && previous.viewer
      && Object.entries(viewer).every(([key, value]) => previous.viewer[key] === value)) {
    next.viewer = viewer;
    return;
  }
  if (previous?.viewer && (!viewer || previous.documentId !== next.documentId)) {
    await chrome.scripting.executeScript({
      target: { tabId: tab?.id, documentIds: [previous.documentId] }, func: configureViewer, args: [null],
    }).catch(() => {});
  }
  if (viewer) {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [next.documentId] }, func: configureViewer, args: [viewer],
    }).catch(() => []);
    if (result?.result === true) next.viewer = viewer;
  }
}

async function syncTab(tabId, session) {
  const [{ [APPLIED]: applied = {} }, tree, links, tab, sites] = await Promise.all([
    chrome.storage.session.get(APPLIED), T.getTree(), T.getLinks(), chrome.tabs.get(tabId).catch(() => null), getSites(),
  ]);
  const previous = applied[tabId];
  const pin = tree.find((item) => links[item.id] === tabId && hasCustomAppearance(item) && !T.isArchived(tree, item.id));
  const url = pageKey(tab?.url);
  const previewing = !!(url && session?.tabId === tabId && session.page === url && session.rules && session.previewing);
  const site = siteAppearanceFor(sites, url);
  const siteEnabled = site?.enabled !== false;
  const sitePreview = previewing && session.scope === 'site';
  const siteLook = sitePreview ? session : siteEnabled ? site : null;
  const resolved = resolveAppearanceControls(siteLook?.rules, siteLook?.controls);
  const pagePreview = previewing && session.scope === 'page';
  const pageLook = pagePreview ? session : siteEnabled ? pageAppearanceFor(site, url) : null;
  const rules = {
    pin: pin?.appearance.page === url ? pin.appearance.rules : null,
    page: resolvePageAppearance(pageLook, siteLook?.controls),
    site: resolved.rules,
    hidden: resolved.hidden,
  };
  if (previewing && !sitePreview && !pagePreview) rules.pin = session.rules;
  const css = stylesheet(rules);
  let next = null;
  if (previewing && css) next = { documentId: session.documentId, css };
  else if (css) {
    const { documentId, snapshot } = await runOnPage(tabId, { probe: true });
    if (snapshot.page === url) next = { documentId, css };
  }
  if (!previous && !next) return false;
  await updateStylesheet(tabId, previous, next);
  if (tab && (pageLook?.viewer || previous?.viewer)) await syncViewer(tab, previous, next, pageLook?.viewer).catch(() => {});
  if (next) applied[tabId] = next;
  else delete applied[tabId];
  await chrome.storage.session.set({ [APPLIED]: applied });
  return previewing;
}

async function reconcile(tabId) {
  const [tree, links, { [APPLIED]: applied = {}, [APPEARANCE_SESSION]: active }, { agentFolder }, sites] = await Promise.all([
    T.getTree(), T.getLinks(), chrome.storage.session.get([APPLIED, APPEARANCE_SESSION]), chrome.storage.local.get('agentFolder'),
    getSites(),
  ]);
  let session = active ?? null;
  const ids = new Set();
  if (tabId != null) {
    ids.add(tabId);
    for (const [sourceId, entry] of Object.entries(applied)) {
      if (entry.viewerTabId === tabId) ids.add(Number(sourceId));
    }
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.splitViewId >= 0) {
      const peers = await chrome.tabs.query({ windowId: tab.windowId, splitViewId: tab.splitViewId });
      for (const peer of peers) ids.add(peer.id);
    }
  }
  else {
    for (const pin of tree) {
      if ((hasCustomAppearance(pin) || appearanceDraftFor(pin)) && links[pin.id] != null) ids.add(links[pin.id]);
    }
    for (const id of Object.keys(applied)) ids.add(Number(id));
    const patterns = Object.keys(sites).filter((host) => appearanceHost(`https://${host}`) === host)
      .map((host) => `*://${host}/*`);
    if (patterns.length) for (const tab of await chrome.tabs.query({ url: patterns })) ids.add(tab.id);
  }
  if (session && (tabId == null || session.tabId === tabId)) {
    ids.add(session.tabId);
    try {
      await inspectSession(session, { probe: true });
    } catch {
      await chrome.storage.session.remove(APPEARANCE_SESSION);
      session = null;
    }
  }
  for (const id of ids) {
    if (!session && agentFolder) {
      const pin = tree.find((item) => links[item.id] === id && appearanceDraftFor(item) && !T.isArchived(tree, item.id));
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (tab?.active) {
        const site = siteAppearanceFor(sites, tab.url);
        const pageDraft = pageAppearanceFor(site, tab.url)?.draft;
        const scope = pageDraft ? 'page' : site?.draft ? 'site' : null;
        if (pin && pageKey(tab.url) === pageKey(pin.url)) session = await openSession(tab, 'pin', pin).catch(() => null);
        else if (scope && site.enabled !== false) session = await openSession(tab, scope, null, site).catch(() => null);
      }
    }
    await syncTab(id, session).catch(() => {});
  }
}

async function openSession(tab, scope, pin, site, existing) {
  const page = pageKey(tab.url);
  const { documentId, snapshot } = await runOnPage(tab.id, {});
  if (snapshot.page !== page) throw new Error('The page changed. Open Customize Design again.');
  if (existing?.documentId === documentId && existing.pinId === (pin?.id ?? null)
      && (existing.scope ?? 'pin') === scope && existing.page === page) {
    await chrome.storage.session.set({ [APPEARANCE_SESSION]: { ...existing, inspection: snapshot } });
    return existing;
  }
  if (existing) {
    await chrome.storage.session.remove(APPEARANCE_SESSION);
    await syncTab(existing.tabId, null).catch(() => {});
  }
  const target = scope === 'site' ? site : pageAppearanceFor(site, page);
  const draft = pin ? appearanceDraftFor(pin) : target?.draft;
  const session = {
    id: crypto.randomUUID(), windowId: tab.windowId, pinId: pin?.id ?? null, tabId: tab.id, documentId, page, scope,
    title: pin?.title ?? tab.title ?? page, revision: draft?.revision ?? 0, ...(draft ? { rules: draft.rules } : {}),
    ...(scope === 'site' ? { controls: (draft ?? target)?.controls ?? [] } : {}),
    ...(scope === 'page' ? { sliderBindings: (draft ?? target)?.sliderBindings ?? [], viewer: (draft ?? target)?.viewer ?? null } : {}),
    inspection: snapshot, previewing: !!draft,
    savedRules: pin ? (hasCustomAppearance(pin) ? pin.appearance.rules : null) : target?.rules ?? null,
  };
  if (draft && !await syncTab(tab.id, session)) throw new Error('The page changed. Open the saved address to resume your draft.');
  await chrome.storage.session.set({ [APPEARANCE_SESSION]: session });
  return session;
}

async function start({ pinId, tabId, windowId, scope = 'pin' }) {
  const [{ agentFolder }, tree, links, tab, existing] = await Promise.all([
    chrome.storage.local.get('agentFolder'), T.getTree(), T.getLinks(), chrome.tabs.get(tabId), getSession(),
  ]);
  if (!agentFolder) throw new Error('Connect the Agent folder in Snark settings first.');
  const page = pageKey(tab.url);
  if (!page || tab.windowId !== windowId) throw new Error('Open a web page in this window first.');
  const site = siteAppearanceFor(await getSites(), page);
  if (scope === 'design') {
    if (existing?.tabId === tabId && existing.page === page && existing.scope !== 'pin') {
      return openSession(tab, existing.scope, null, site, existing);
    }
    return openSession(tab, pageAppearanceFor(site, page)?.draft ? 'page' : 'site', null, site, existing);
  }
  if (scope === 'pin') return openSession(tab, scope, validatePin(tree, links, pinId, tabId, page), site, existing);
  if (scope !== 'site' && scope !== 'page') throw new Error('Unknown design scope.');
  return openSession(tab, scope, null, site, existing);
}

async function sidebarAction(message) {
  if (message.action === 'start') return start(message);
  if (['toggle-site', 'clear-site', 'set-saved-control'].includes(message.action)) {
    const tab = await chrome.tabs.get(message.tabId);
    const host = appearanceHost(tab.url);
    if (tab.windowId !== message.windowId || !host || host !== message.host) {
      throw new Error('The active tab changed. Try again from the Design card.');
    }
    if (!siteAppearanceFor(await getSites(), tab.url)) return;
    if (message.action === 'toggle-site') await changeSite(host, (site) => { site.enabled = site.enabled === false; });
    else if (message.action === 'set-saved-control') {
      await changeSite(host, (site) => {
        if (site.enabled === false) throw new Error('Turn the site appearance on to use its controls.');
        const controls = updateControlValue(site.controls, message);
        resolveAppearanceControls(site.rules, controls);
        site.controls = controls;
      });
    }
    else if (message.action === 'clear-site') {
      const session = await getSession();
      if (session?.scope !== 'pin' && appearanceHost(session?.page) === host) {
        await chrome.storage.session.remove(APPEARANCE_SESSION);
      }
      await changeSite(host, () => false);
    }
    return;
  }
  const session = await getSession();
  if (!session || session.id !== message.sessionId || session.windowId !== message.windowId) throw new Error(noSession);
  const scope = session.scope ?? 'pin';
  if (message.action === 'discard') {
    if (session.rules) await clearDraft(session, scope);
    await chrome.storage.session.remove(APPEARANCE_SESSION);
    await syncTab(session.tabId, null);
    return;
  }
  if (!session.rules) throw new Error('Ask the agent for a preview first.');
  await inspectSession(session, { probe: true });
  if (message.action === 'set-draft-control' && scope === 'site') {
    const controls = updateControlValue(session.controls, message);
    await previewDraft(session, session.rules, controls);
  } else if (message.action === 'compare') {
    const next = { ...session, previewing: !session.previewing };
    await syncTab(session.tabId, next);
    await chrome.storage.session.set({ [APPEARANCE_SESSION]: next });
  } else if (message.action === 'save' || message.action === 'save-site') {
    if (scope === 'site' || (scope === 'pin' && message.action === 'save-site')) {
      await changeSite(appearanceHost(session.page), (site) => {
        if (scope === 'site') Object.assign(site, saveAppearanceControls(session.rules, session.controls));
        else {
          site.rules = session.rules;
          delete site.controls;
        }
        delete site.draft;
      });
      if (scope === 'pin') await clearDraft(session, scope);
    } else if (scope === 'page') await changeSite(appearanceHost(session.page), (site) => changePage(site, session.page, (page) => {
      page.rules = session.rules;
      page.sliderBindings = session.sliderBindings ?? [];
      if (session.viewer) page.viewer = session.viewer;
      else delete page.viewer;
      delete page.draft;
    }));
    else await T.mutate(async (tree) => {
      const pin = validatePin(tree, await T.getLinks(), session.pinId, session.tabId, session.page);
      pin.appearance = { page: session.page, rules: session.rules };
      if (pin.appearanceDraft?.page === session.page) delete pin.appearanceDraft;
    });
    await chrome.storage.session.remove(APPEARANCE_SESSION);
    await syncTab(session.tabId, null).catch(() => {});
  }
}

function updateControlValue(controls = [], { controlId, value }) {
  const control = controls.find((entry) => entry.id === controlId);
  if (!control || !validControlValue(control, value)) throw new Error('This site control has changed.');
  return controls.map((entry) => entry === control ? { ...entry, value } : entry);
}

async function previewDraft(session, rules, controls) {
  resolveAppearanceControls(rules, controls);
  const revision = session.revision + 1;
  const scope = session.scope ?? 'pin';
  const draft = { page: session.page, revision, rules, ...(scope === 'site' ? { controls } : {}),
    ...(scope === 'page' ? { sliderBindings: session.sliderBindings ?? [], viewer: session.viewer ?? null } : {}) };
  if (scope === 'pin') await T.mutate(async (tree) => {
    const pin = validatePin(tree, await T.getLinks(), session.pinId, session.tabId, session.page);
    pin.appearanceDraft = draft;
  });
  else if (scope === 'site') await changeSite(appearanceHost(session.page), (site) => { site.draft = draft; });
  else await changeSite(appearanceHost(session.page), (site) => changePage(site, session.page, (page) => { page.draft = draft; }));
  const next = { ...session, ...draft, previewing: true };
  next.previewing = await syncTab(session.tabId, next).catch(() => false);
  await chrome.storage.session.set({ [APPEARANCE_SESSION]: next });
  return next;
}

async function clearDraft(session, scope) {
  if (scope === 'pin') await T.mutate((tree) => {
    const pin = T.byId(tree, session.pinId);
    if (pin?.appearanceDraft?.page === session.page) delete pin.appearanceDraft;
  });
  else if (scope === 'site') await changeSite(appearanceHost(session.page), (site) => {
    delete site.draft;
    return !!site.rules;
  });
  else await changeSite(appearanceHost(session.page), (site) => changePage(site, session.page, (page) => { delete page.draft; }));
}

export function isAppearanceOp(op) {
  return ['inspectPage', 'previewAppearance'].includes(op?.op);
}

export function applyAppearanceCommand(command) {
  return enqueue(async () => {
    const ops = command.ops ?? [command];
    if (ops.length !== 1 || !isAppearanceOp(ops[0])) throw new Error('Send one appearance operation per file.');
    const op = ops[0];
    const session = await getSession();
    if (!session || op.session !== session.id) throw new Error(noSession);
    if (op.op === 'inspectPage') {
      const selector = op.selector == null ? undefined : checkAppearanceSelector(op.selector);
      const inspection = await inspectSession(session, { selector });
      return { status: 'ok', summary: 'Inspected the page', revision: session.revision, inspection, quiet: true };
    }

    if (op.baseRevision !== session.revision) throw new Error('The draft changed. Read state.json for the current revision and rules.');
    const scope = op.scope ?? session.scope ?? 'pin';
    if (Object.hasOwn(op, 'scope') && (!['page', 'site'].includes(op.scope) || session.pinId)) {
      throw new Error('Choose page or site scope in a Customize Design session.');
    }
    let destination = session;
    if (scope !== (session.scope ?? 'pin')) {
      const site = siteAppearanceFor(await getSites(), session.page);
      const look = scope === 'site' ? site : pageAppearanceFor(site, session.page);
      destination = {
        ...session, scope, revision: Math.max(session.revision, look?.draft?.revision ?? 0),
        controls: scope === 'site' ? (look?.draft ?? look)?.controls ?? [] : [],
        sliderBindings: scope === 'page' ? (look?.draft ?? look)?.sliderBindings ?? [] : [],
        viewer: scope === 'page' ? (look?.draft ?? look)?.viewer ?? null : null,
        savedRules: look?.rules ?? null,
      };
    }
    compileAppearance(op.rules);
    const rules = op.rules.map(({ selector, declarations }) => ({ selector: selector.trim(), declarations }));
    if (Object.hasOwn(op, 'controls') && scope !== 'site') throw new Error('Controls belong to site-scope previews.');
    if (Object.hasOwn(op, 'sliderBindings') && scope !== 'page') throw new Error('Use sliderBindings in a page preview.');
    if (Object.hasOwn(op, 'viewer') && scope !== 'page') throw new Error('Use viewer in a page preview.');
    if (scope === 'page') destination = {
      ...destination,
      sliderBindings: pageSliderBindings(Object.hasOwn(op, 'sliderBindings') ? op.sliderBindings : destination.sliderBindings ?? [], rules),
      viewer: Object.hasOwn(op, 'viewer') ? normalizeViewer(op.viewer) : destination.viewer ?? null,
    };
    const controls = appearanceControls(
      Object.hasOwn(op, 'controls') ? op.controls : destination.controls ?? [], rules, destination.controls,
    );
    const { matches } = await inspectSession(session, { rules, viewer: destination.viewer });
    const { revision, previewing } = await previewDraft(destination, rules, controls);
    const summary = previewing ? `Previewing autosaved draft ${revision}` : `Draft ${revision} autosaved. Return to the pin to preview it.`;
    return { status: 'ok', summary, revision, matches, quiet: true };
  });
}

export function init() {
  const schedule = (id) => enqueue(() => reconcile(id)).catch(() => {});
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.target === 'appearance-viewer' && sender.tab?.id != null) {
      enqueue(async () => {
        const { [APPLIED]: applied = {} } = await chrome.storage.session.get(APPLIED);
        return openViewerLink(sender, applied[sender.tab.id], message.href);
      }).then((opened) => reply({ opened }), () => reply({ opened: false }));
      return true;
    }
    if (message?.target !== 'appearance-editor' || sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return;
    enqueue(() => sidebarAction(message)).then(
      () => reply({ ok: true }), (error) => reply({ error: error.message }),
    );
    return true;
  });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (change.splitViewId !== undefined) schedule();
    else if (change.url || change.status === 'complete') schedule(id);
  });
  chrome.tabs.onRemoved.addListener(schedule);
  chrome.tabs.onActivated.addListener(({ tabId }) => schedule(tabId));
  chrome.storage.onChanged.addListener((changes, area) => {
    if ((area === 'local' && (changes.tree || changes[SITE_APPEARANCES])) || (area === 'session' && changes.pinLinks)) schedule();
    if (area === 'local' && changes.agentFolder) {
      enqueue(async () => {
        const session = await getSession();
        if (!session) return;
        await chrome.storage.session.remove(APPEARANCE_SESSION);
        await syncTab(session.tabId, null);
      }).catch(() => {});
    }
  });
  chrome.permissions.onAdded.addListener(() => schedule());
  chrome.permissions.onRemoved?.addListener(() => schedule());
  chrome.runtime.onInstalled.addListener(() => schedule());
}
