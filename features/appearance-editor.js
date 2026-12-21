import * as T from '../core/tree.js';
import {
  APPEARANCE_SESSION, appearanceDraftFor, checkAppearanceSelector, compileAppearance, hasCustomAppearance, pageKey,
} from '../core/pin-appearance.js';
import { describePage } from './appearance-inspect.js';

const APPLIED = 'pinAppearanceApplied';
const origin = 'USER';
// Important declarations in this layer take precedence over Snark's older unlayered preset.
const stylesheet = (rules) => `@layer snark-pin-appearance {
${compileAppearance(rules)}
}`;
const noSession = 'Start Customize page from the open Snark pin, then read state.json again.';
let queue = Promise.resolve();

function enqueue(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

async function getSession() {
  return (await chrome.storage.session.get(APPEARANCE_SESSION))[APPEARANCE_SESSION] ?? null;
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
  const [tab, tree, links] = await Promise.all([chrome.tabs.get(session.tabId), T.getTree(), T.getLinks()]);
  validatePin(tree, links, session.pinId, tab.id, session.page);
  if (pageKey(tab.url) !== session.page) throw new Error('The page changed. Start Customize page again.');
  const { snapshot } = await runOnPage(tab.id, args, session.documentId);
  if (snapshot.page !== session.page) throw new Error('The page changed. Start Customize page again.');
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

async function syncTab(tabId, session) {
  const [{ [APPLIED]: applied = {} }, tree, links, tab] = await Promise.all([
    chrome.storage.session.get(APPLIED), T.getTree(), T.getLinks(), chrome.tabs.get(tabId).catch(() => null),
  ]);
  const previous = applied[tabId];
  const pin = tree.find((item) => links[item.id] === tabId && hasCustomAppearance(item) && !T.isArchived(tree, item.id));
  const page = pageKey(tab?.url);
  const previewing = !!(page && session?.tabId === tabId && session.page === page && session.rules && session.previewing);
  let next = null;
  if (previewing) {
    next = { documentId: session.documentId, css: stylesheet(session.rules) };
  } else if (page && pin?.appearance.page === page) {
    const { documentId, snapshot } = await runOnPage(tabId, { probe: true });
    if (snapshot.page === page) next = { documentId, css: stylesheet(pin.appearance.rules) };
  }
  if (!previous && !next) return false;
  await updateStylesheet(tabId, previous, next);
  if (next) applied[tabId] = next;
  else delete applied[tabId];
  await chrome.storage.session.set({ [APPLIED]: applied });
  return previewing;
}

async function reconcile(tabId) {
  const [tree, links, { [APPLIED]: applied = {}, [APPEARANCE_SESSION]: active }, { agentFolder }] = await Promise.all([
    T.getTree(), T.getLinks(), chrome.storage.session.get([APPLIED, APPEARANCE_SESSION]), chrome.storage.local.get('agentFolder'),
  ]);
  let session = active ?? null;
  const ids = new Set();
  if (tabId != null) ids.add(tabId);
  else {
    for (const pin of tree) {
      if ((hasCustomAppearance(pin) || appearanceDraftFor(pin)) && links[pin.id] != null) ids.add(links[pin.id]);
    }
    for (const id of Object.keys(applied)) ids.add(Number(id));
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
      if (pin) {
        const tab = await chrome.tabs.get(id).catch(() => null);
        if (tab?.active && pageKey(tab.url) === pageKey(pin.url)) {
          session = await openSession(pin, tab).catch(() => null);
        }
      }
    }
    await syncTab(id, session).catch(() => {});
  }
}

async function openSession(pin, tab, existing) {
  const page = pageKey(tab.url);
  const { documentId, snapshot } = await runOnPage(tab.id, {});
  if (snapshot.page !== page) throw new Error('The page changed. Start Customize page again.');
  if (existing?.documentId === documentId && existing.pinId === pin.id && existing.page === page) {
    await chrome.storage.session.set({ [APPEARANCE_SESSION]: { ...existing, inspection: snapshot } });
    return existing;
  }
  if (existing) {
    await chrome.storage.session.remove(APPEARANCE_SESSION);
    await syncTab(existing.tabId, null).catch(() => {});
  }
  const draft = appearanceDraftFor(pin);
  const session = {
    id: crypto.randomUUID(), windowId: tab.windowId, pinId: pin.id, tabId: tab.id, documentId, page,
    title: pin.title, revision: draft?.revision ?? 0, ...(draft ? { rules: draft.rules } : {}),
    inspection: snapshot, previewing: !!draft,
    savedRules: hasCustomAppearance(pin) ? pin.appearance.rules : null,
  };
  if (draft && !await syncTab(tab.id, session)) throw new Error('The page changed. Open the saved address to resume your draft.');
  await chrome.storage.session.set({ [APPEARANCE_SESSION]: session });
  return session;
}

async function start({ pinId, tabId, windowId }) {
  const [{ agentFolder }, tree, links, tab, existing] = await Promise.all([
    chrome.storage.local.get('agentFolder'), T.getTree(), T.getLinks(), chrome.tabs.get(tabId), getSession(),
  ]);
  if (!agentFolder) throw new Error('Connect the Agent folder in Snark settings first.');
  const page = pageKey(tab.url);
  if (tab.windowId !== windowId) throw new Error('Open the pin in this window first.');
  const pin = validatePin(tree, links, pinId, tabId, page);
  return openSession(pin, tab, existing);
}

async function sidebarAction(message) {
  if (message.action === 'start') return start(message);
  const session = await getSession();
  if (!session || session.id !== message.sessionId || session.windowId !== message.windowId) throw new Error(noSession);
  if (message.action === 'discard') {
    if (session.rules) await T.mutate((tree) => {
      const pin = T.byId(tree, session.pinId);
      if (pin?.appearanceDraft?.page === session.page) delete pin.appearanceDraft;
    });
    await chrome.storage.session.remove(APPEARANCE_SESSION);
    await syncTab(session.tabId, null);
    return;
  }
  if (!session.rules) throw new Error('Ask the agent for a preview first.');
  await inspectSession(session, { probe: true });
  if (message.action === 'compare') {
    const next = { ...session, previewing: !session.previewing };
    await syncTab(session.tabId, next);
    await chrome.storage.session.set({ [APPEARANCE_SESSION]: next });
  } else if (message.action === 'save') {
    await T.mutate((tree) => {
      const pin = T.byId(tree, session.pinId);
      if (pin?.type !== 'pin' || pageKey(pin.url) !== session.page || T.isArchived(tree, pin.id)) {
        throw new Error('The pin changed. Open the saved page and start again.');
      }
      pin.appearance = { page: session.page, rules: session.rules };
      if (pin.appearanceDraft?.page === session.page) delete pin.appearanceDraft;
    });
    await chrome.storage.session.remove(APPEARANCE_SESSION);
    await syncTab(session.tabId, null).catch(() => {});
  }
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
    compileAppearance(op.rules);
    const rules = op.rules.map(({ selector, declarations }) => ({ selector: selector.trim(), declarations }));
    const { matches } = await inspectSession(session, { rules });
    const revision = session.revision + 1;
    await T.mutate(async (tree) => {
      const pin = validatePin(tree, await T.getLinks(), session.pinId, session.tabId, session.page);
      pin.appearanceDraft = { page: session.page, revision, rules };
    });
    const next = { ...session, rules, revision, previewing: true };
    next.previewing = await syncTab(session.tabId, next).catch(() => false);
    await chrome.storage.session.set({ [APPEARANCE_SESSION]: next });
    const summary = next.previewing ? `Previewing autosaved draft ${revision}` : `Draft ${revision} autosaved. Return to the pin to preview it.`;
    return { status: 'ok', summary, revision, matches, quiet: true };
  });
}

export function init() {
  const schedule = (id) => enqueue(() => reconcile(id)).catch(() => {});
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.target !== 'appearance-editor' || sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return;
    enqueue(() => sidebarAction(message)).then(
      () => reply({ ok: true }), (error) => reply({ error: error.message }),
    );
    return true;
  });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (change.url || change.status === 'complete') schedule(id);
  });
  chrome.tabs.onRemoved.addListener(schedule);
  chrome.tabs.onActivated.addListener(({ tabId }) => schedule(tabId));
  chrome.storage.onChanged.addListener((changes, area) => {
    if ((area === 'local' && changes.tree) || (area === 'session' && changes.pinLinks)) schedule();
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
