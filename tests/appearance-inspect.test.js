import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describePage } from '../features/appearance-inspect.js';

const page = 'https://example.test/inbox';

function node(localName, { id = '', attrs = {}, classList = [], children = [], bounds = {} } = {}) {
  return {
    localName, id, classList, children,
    getAttribute: (key) => attrs[key] ?? null,
    getBoundingClientRect: () => ({ x: 0.4, y: 1.5, top: 1.5, width: 100.4, height: 20.6, bottom: 22, ...bounds }),
  };
}

function inspectionFixture(t, overview) {
  const regions = new Map();
  const style = {
    display: 'block', position: 'static', color: 'black', backgroundColor: 'white', fontSize: '20px', maxWidth: 'none',
  };
  const document = {
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
    querySelectorAll(selector) {
      if (selector === '[') throw new Error('Invalid CSS selector');
      if (selector.startsWith('html, body')) return overview;
      if (selector.startsWith('section, [role]')) return overview.filter((item) => item.localName === 'section');
      return regions.get(selector) ?? [];
    },
  };
  const globals = {
    location: new URL(page + '?s=ignored'), document, innerWidth: 400, innerHeight: 600,
    getComputedStyle: () => style, CSS: { escape: (token) => token, supports: (_property, value) => value !== 'bad' },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  return regions;
}

test('inspectPage summarizes only visible structural elements and uses safe selector hints', (t) => {
  const nav = node('div', { attrs: { role: 'navigation' } });
  const list = node('section', { id: 'list', classList: ['compact', 'results', 'first', 'fourth', 'ignored!'] });
  const item = node('section', { id: 'unsafe id', attrs: { 'data-testid': 'result', role: 'unsafe"' }, classList: ['active', 'bad@'] });
  const overview = [nav, node('div', { attrs: { role: 'navigation' } }), list, item,
    node('script'), node('div', { bounds: { width: 0 } }), node('div', { bounds: { height: 0 } }),
    node('div', { bounds: { bottom: -1 } }), node('div', { bounds: { top: 700 } })];
  inspectionFixture(t, overview);
  const result = describePage();
  assert.equal(result.page, page);
  assert.deepEqual(result.viewport, { width: 400, height: 600 });
  assert.deepEqual(result.elements.map(({ selector }) => selector), ['div[role="navigation"]', '#list', '[data-testid="result"]']);
  assert.deepEqual(result.elements[2].rect, { x: 0, y: 2, width: 100, height: 21 });
  assert.match(result.html, /<section id="list" class="compact results first"><\/section>/);
  assert.match(result.html, /<section data-testid="result" class="active"><\/section>/);

  overview.push(...Array.from({ length: 45 }, (_, i) => node('section', { id: 'item-' + i })));
  assert.equal(describePage().elements.length, 40);
  overview.splice(0, overview.length, ...Array.from({ length: 301 }, () => node('script')), list);
  assert.equal(describePage().elements.length, 0);
});

test('inspectPage bounds subtree matches, traversal depth and node count, and validates rules and Viewer selectors', (t) => {
  const regions = inspectionFixture(t, []);
  let nested = node('em', { id: 'too-deep' });
  for (let i = 0; i < 5; i++) nested = node('div', { children: [nested] });
  const group = node('article', { classList: ['row'], children: [nested, node('input')] });
  regions.set('.row', [group, group, group, node('section', { id: 'fourth' })]);
  let result = describePage({ selector: '.row' });
  assert.equal(result.matches, 4);
  assert.equal(result.elements.filter(({ selector }) => selector === 'article.row').length, 3);
  assert.doesNotMatch(result.html, /too-deep|fourth|<input/);

  regions.set('.row', [
    node('article', { children: Array.from({ length: 40 }, () => node('div')) }), group,
  ]);
  assert.equal(describePage({ selector: '.row' }).elements.length, 32);
  regions.set('.row', [
    node('article', { children: Array.from({ length: 110 }, () => node('script')) }), group, group,
  ]);
  assert.equal(describePage({ selector: '.row' }).elements.length, 1);
  assert.deepEqual(describePage({ probe: true }), { page });
  assert.deepEqual(describePage({ selector: '[' }), { page, error: 'Invalid inspection selector.' });

  const rules = [{ selector: '.row', declarations: { color: 'red' } }];
  assert.deepEqual(describePage({ rules }), { page, matches: [{ selector: '.row', count: 3 }] });
  assert.match(describePage({ rules, viewer: { rowSelector: '.row', linkSelector: '[' } }).error, /Invalid CSS selector/);
  assert.match(describePage({ rules: [{ selector: '.row', declarations: { color: 'bad' } }] }).error, /Invalid value for color/);
});
