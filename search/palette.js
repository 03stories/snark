// The search palette UI and keyboard. A typed query puts a web action above Snark matches.
// search.js supplies the data and the actions through `provider`.

import * as S from '../core/search.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const host = (url) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; } };
const KIND_LABEL = { folder: 'Folder', space: 'Space', fav: 'Favorite', tab: 'Tab', closed: 'Closed tab', action: '' };
export const MOD = /Mac/.test(navigator.platform ?? '') ? '⌘' : 'Ctrl+';

/**
 * provider: {
 *   entries():            search entries (core/search.js)
 *   currentSpace():       key of the space on screen, ranked slightly higher
 *   recents():            keys (S.keyOf) of recent picks, newest first
 *   icon(entry):          HTML for the row's icon
 *   pick(entry, { reveal }): open / show it (the palette stays hidden-but-alive until it resolves)
 *   remember(key):        record a pick
 *   onClose():            the palette is done
 * }
 */
export function createPalette(root, provider) {
  root.innerHTML = `
    <div class="pal-scrim" data-pal="close"></div>
    <div class="pal-box" role="dialog" aria-label="Search Snark">
      <div class="pal-field">
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        <input class="pal-input" type="text" placeholder="Search Snark or type a URL" aria-label="Search Snark or type a URL" autocomplete="off" spellcheck="false"
               role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list">
        <span class="pal-brand">Snark</span>
      </div>
      <div class="pal-list" id="pal-list" role="listbox"></div>
      <div class="pal-foot"><span><kbd>↵</kbd> open</span><span><kbd>${MOD}↵</kbd> show in sidebar</span><span><kbd>↑↓</kbd> move</span><span><kbd>esc</kbd> close</span></div>
    </div>`;
  const input = root.querySelector('.pal-input');
  const list = root.querySelector('.pal-list');
  let rows = [];   // entries in display order (selectable)
  let sel = 0;
  let lastPointer = null;
  let busy = false;

  function results(q) {
    const entries = provider.entries();
    const web = S.webResult(q);
    if (web) {
      const matches = S.search(entries, q, { currentSpace: provider.currentSpace() });
      return { groups: [{ hits: [{ entry: web, marks: [] }, ...matches] }] };
    }
    const byKey = new Map(entries.map((e) => [S.keyOf(e), e]));
    const recent = provider.recents().map((k) => byKey.get(k)).filter(Boolean).map((entry) => ({ entry, marks: [] }));
    const spaces = entries.filter((e) => e.kind === 'space').map((entry) => ({ entry, marks: [] }));
    return { groups: [{ label: 'Recent', hits: recent }, { label: 'Spaces', hits: spaces }] };
  }

  function sub(e) {
    if (e.kind === 'space') return e.count ? `${e.count} pin${e.count === 1 ? '' : 's'}` : '';
    const where = e.path?.length ? e.path.join(' › ') : '';
    const h = e.url ? host(e.url) : '';
    return [where, h].filter(Boolean).join(' · ');
  }

  function rowHtml({ entry: e, marks }, i) {
    const title = S.chunks(e.title, marks).map((c) => (c.mark ? `<mark>${esc(c.text)}</mark>` : esc(c.text))).join('');
    const label = e.archived && e.kind !== 'closed' ? 'Archived' : KIND_LABEL[e.kind] ?? '';
    const right = e.kind === 'pin' && e.open && !e.archived ? '<span class="pal-dot" title="Open"></span>' : label ? `<span class="pal-kind">${label}</span>` : '';
    const s = sub(e);
    return `<div class="pal-row${i === sel ? ' sel' : ''}" role="option" id="pal-opt-${i}" aria-selected="${i === sel}" data-i="${i}">
      <span class="pal-ico">${provider.icon(e)}</span>
      <div class="pal-text"><div class="pal-title">${title}</div>${s ? `<div class="pal-sub">${esc(s)}</div>` : ''}</div>
      ${right}
    </div>`;
  }

  function draw() {
    const { groups } = results(input.value);
    rows = [];
    let html = '';
    for (const g of groups) {
      if (!g.hits.length) continue;
      if (g.label) html += `<div class="pal-head">${g.label}</div>`;
      for (const h of g.hits) { html += rowHtml(h, rows.length); rows.push(h.entry); }
    }
    if (!rows.length) {
      html = '<div class="pal-empty">Type to search saved tabs, search Google, or open a website.</div>';
    }
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    list.innerHTML = html;
    markSel();
  }

  function markSel() {
    list.querySelectorAll('.pal-row').forEach((r) => {
      const on = +r.dataset.i === sel;
      r.classList.toggle('sel', on);
      r.setAttribute('aria-selected', on);
    });
    input.setAttribute('aria-activedescendant', rows.length ? `pal-opt-${sel}` : '');
    list.querySelector('.pal-row.sel')?.scrollIntoView({ block: 'nearest' });
  }

  function move(d) {
    if (!rows.length) return;
    sel = (sel + d + rows.length) % rows.length;
    markSel();
  }

  // Runs synchronously up to provider.pick(), so pick() can still use this keypress/click
  // (Chrome only opens the side panel during one).
  function choose(i, reveal) {
    // Keep the reveal shortcut on the best Snark match when the web action is selected.
    const e = reveal && rows[i]?.kind === 'web' ? rows[i + 1] : rows[i];
    if (!e || busy) return;
    busy = true;
    if (e.kind !== 'web') provider.remember(S.keyOf(e));
    root.classList.add('picked'); // hide right away; finish the work before going away
    Promise.resolve()
      .then(() => provider.pick(e, { reveal }))
      .catch((err) => console.warn('search pick failed', err))
      .finally(() => { busy = false; close(); });
  }

  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); move(-1); }
    else if (e.key === 'PageDown' && rows.length) { e.preventDefault(); sel = Math.min(rows.length - 1, sel + 8); markSel(); }
    else if (e.key === 'PageUp' && rows.length) { e.preventDefault(); sel = Math.max(0, sel - 8); markSel(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(sel, mod); }
    else if (mod && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); close(); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      if (input.value) { input.value = ''; sel = 0; draw(); } else close();
    }
  });
  // Hover selects, but only when the mouse really moved (not when the list scrolls under it).
  list.addEventListener('mousemove', (e) => {
    if (lastPointer && lastPointer.x === e.clientX && lastPointer.y === e.clientY) return;
    lastPointer = { x: e.clientX, y: e.clientY };
    const r = e.target.closest('.pal-row');
    if (r && +r.dataset.i !== sel) { sel = +r.dataset.i; markSel(); }
  });
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
  list.addEventListener('click', (e) => {
    const r = e.target.closest('.pal-row');
    if (r) choose(+r.dataset.i, e.metaKey || e.ctrlKey);
  });
  root.addEventListener('click', (e) => { if (e.target.closest('[data-pal="close"]')) close(); });

  function open() {
    sel = 0;
    lastPointer = null;
    draw();
    focus();
  }
  function focus() {
    window.focus();
    input.focus();
    input.select();
  }
  let closed = false;
  function close() {
    if (closed || busy) return;
    closed = true;
    root.classList.add('picked');
    provider.onClose();
  }

  return { open, close, focus, refresh: draw };
}
