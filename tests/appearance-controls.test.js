import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accessFor, appearanceDraftFor, appearanceHost, checkAppearanceSelector, compileAppearance,
  hasCustomAppearance, pageAppearanceFor, pageKey, siteAppearanceFor,
  appearanceControls, pageSliderBindings, resolveAppearanceControls, resolvePageAppearance, saveAppearanceControls,
} from '../core/pin-appearance.js';

const home = 'https://example.test/home';
const rule = (selector, declarations) => ({ selector, declarations });
const rules = [rule('body', { 'font-size': '21.5px', 'font-family': 'Arial', 'line-height': '26px' })];
const binding = { selector: 'body', property: 'font-size' };
const show = { type: 'switch', id: 'show', label: ' Show Shorts ', hide: ['.shorts'], default: true };
const size = { type: 'slider', id: 'size', label: 'Text size', min: 80, max: 140, step: 10, scale: [binding], default: 100 };
const font = { type: 'select', id: 'font', label: 'Typeface', selector: 'body', property: 'font-family', default: 'sans', options: [
  { id: 'sans', label: ' Arial ', value: ' Arial ' }, { id: 'serif', label: 'Georgia', value: 'Georgia' },
] };
const density = { type: 'segments', id: 'density', label: 'Density', default: 'airy', options: [
  { id: 'airy', label: ' Airy ', rules: [rule('body', { 'font-size': '22px', 'line-height': '30px' })] },
  { id: 'compact', label: 'Compact', rules: [rule('body', { 'line-height': '24px' })] },
] };

test('design keys keep host, path and pin data scoped even when query strings change', () => {
  const site = { pages: { '/home': { rules } } };
  const sites = { 'example.test': site };
  const appearance = { page: home, rules };
  const appearanceDraft = { ...appearance, revision: 1 };
  const pin = { url: home + '?q=abc#fragment', type: 'pin', appearance, appearanceDraft };
  assert.equal(pageKey(pin.url), home);
  assert.equal(pageKey('file:///home'), null);
  assert.equal(pageKey(null), null);
  assert.deepEqual(accessFor(home), { origins: ['https://example.test/*'] });
  assert.equal(accessFor('chrome://extensions'), null);
  assert.equal(appearanceHost(home), 'example.test');
  assert.equal(appearanceHost('about:blank'), null);
  assert.equal(siteAppearanceFor(sites, home), site);
  assert.equal(siteAppearanceFor(sites, 'https://other.test/home'), null);
  assert.equal(siteAppearanceFor(null, home), null);
  assert.equal(siteAppearanceFor(sites, null), null);
  assert.equal(pageAppearanceFor(site, pin.url), site.pages['/home']);
  assert.equal(pageAppearanceFor(null, home), undefined);
  assert.equal(pageAppearanceFor({}, home), undefined);
  assert.equal(pageAppearanceFor(site, 'about:blank'), null);
  assert.equal(hasCustomAppearance(pin), true);
  assert.deepEqual(appearanceDraftFor(pin), appearanceDraft);
  for (const change of [{ url: 'broken' }, { type: 'folder' }]) {
    assert.equal(hasCustomAppearance({ ...pin, ...change }), false);
    assert.equal(appearanceDraftFor({ ...pin, ...change }), null);
  }
  for (const change of [undefined, { page: 'https://other.test/' }, { ...appearance, rules: null }, { ...appearance, rules: [] }]) {
    assert.equal(hasCustomAppearance({ ...pin, appearance: change }), false);
    assert.equal(appearanceDraftFor({ ...pin, appearanceDraft: change }), null);
  }
  for (const revision of [0, 1.1]) assert.equal(appearanceDraftFor({ ...pin, appearanceDraft: { ...appearanceDraft, revision } }), null);
  assert.equal(hasCustomAppearance(), false);
  assert.equal(appearanceDraftFor(), null);
});

test('only bounded CSS declarations and selectors compile to a stylesheet', () => {
  assert.equal(checkAppearanceSelector(' .a '), '.a');
  for (const selector of [undefined, ' ', 'a'.repeat(421), 'a {}', 'a/* comment */']) {
    assert.throws(() => checkAppearanceSelector(selector), /CSS selector/);
  }
  assert.equal(compileAppearance([rule(' body ', { color: ' RGB(0 0 0) ' })]), 'body { color: RGB(0 0 0) !important; }');
  for (const input of [null, [], Array(41).fill(rules[0])]) assert.throws(() => compileAppearance(input), /appearance rules/);
  assert.throws(() => compileAppearance([null]), /CSS selector/);
  for (const declarations of [null, 2, ['red'], {}, Object.fromEntries(Array.from({ length: 17 }, (_, n) => [n, 'red']))]) {
    assert.throws(() => compileAppearance([rule('body', declarations)]), /declarations/);
  }
  assert.throws(() => compileAppearance([rule('body', { cursor: 'none' })]), /property: cursor/);
  for (const value of [0, ' ', 'a'.repeat(181), 'red; color: blue', 'red/*a*/', 'url(example)']) {
    assert.throws(() => compileAppearance([rule('body', { color: value })]), /Unsupported value/);
  }
});

test('site settings keep valid prior values, resolve CSS, and bake only draft choices on save', () => {
  const inputs = [show, size, font, { ...density, lifetime: 'draft' }];
  const defaultControls = appearanceControls(inputs, rules);
  assert.deepEqual(defaultControls.map(({ label, value }) => [label, value]), [
    ['Show Shorts', true], ['Text size', 100], ['Typeface', 'sans'], ['Density', 'airy'],
  ]);
  const controls = appearanceControls(inputs, rules, [
    { id: 'show', type: 'switch', value: false }, { id: 'size', type: 'slider', value: 120 },
    { id: 'font', type: 'select', value: 'serif' }, { id: 'density', type: 'segments', value: 'missing' },
  ]);
  const expected = [rule('body', { 'font-size': '26.4px', 'font-family': 'Georgia', 'line-height': '30px' })];
  assert.deepEqual(resolveAppearanceControls(rules, controls), {
    rules: expected, hidden: [rule('.shorts', { display: 'none' })],
  });
  const saved = saveAppearanceControls(rules, controls);
  assert.deepEqual(saved.controls.map(({ id, value }) => [id, value]), [['show', false], ['size', 120], ['font', 'serif']]);
  assert.deepEqual(saved.rules, [rule('body', { 'font-size': '22px', 'font-family': 'Arial', 'line-height': '30px' })]);
  assert.deepEqual(resolveAppearanceControls(saved.rules, saved.controls).rules, expected);
  assert.deepEqual(resolveAppearanceControls(rules, appearanceControls([density, show], rules)), { rules: saved.rules, hidden: [] });
  assert.deepEqual(resolveAppearanceControls(rules), { rules, hidden: [] });
  assert.deepEqual(saveAppearanceControls(rules), { rules, controls: [] });
  assert.equal(rules[0].declarations['font-size'], '21.5px');
});

test('page bindings reuse a site slider and fall back to their own base values', () => {
  const look = {
    rules: [rule('.title', { 'font-size': '23px', 'line-height': '28px' })],
    sliderBindings: [
      { control: 'size', selector: '.title', property: 'font-size' },
      { control: 'missing', selector: '.title', property: 'line-height' },
    ],
  };
  assert.equal(resolvePageAppearance(null), undefined);
  assert.equal(resolvePageAppearance({ rules }), rules);
  assert.deepEqual(resolvePageAppearance(look), look.rules);
  const controls = appearanceControls([show, size], rules, [{ id: 'size', type: 'slider', value: 130 }]);
  assert.deepEqual(resolvePageAppearance(look, controls), [rule('.title', { 'font-size': '29.9px', 'line-height': '28px' })]);
  assert.equal(look.rules[0].declarations['font-size'], '23px');

  for (const input of [null, Array(31).fill(binding)]) assert.throws(() => pageSliderBindings(input, rules), /thirty page/);
  assert.throws(() => pageSliderBindings([null], rules), /CSS selector/);
  for (const variant of [{ control: 3 }, { control: 'Size' }]) {
    assert.throws(() => pageSliderBindings([{ ...binding, ...variant }], rules), /site control ID/);
  }
  for (const variant of [{ property: 'font-family' }, { selector: '.unknown' }, { property: 'height' }]) {
    assert.throws(() => pageSliderBindings([{ ...binding, control: 'size', ...variant }], rules), /pixel font sizes/);
  }
});

test('invalid control definitions and values are rejected before they can affect saved CSS', () => {
  const rejects = (input, error) => assert.throws(() => appearanceControls(input, rules), error);
  const changes = (base, variants, error) => {
    for (const variant of variants) rejects([{ ...base, ...variant }], error);
  };
  rejects(null, /six site/);
  rejects(Array(7).fill(show), /six site/);
  rejects([null], /unique lowercase ID/);
  rejects([show, show], /unique lowercase ID/);
  changes(show, [{ id: 'SHOW' }, { label: 1 }, { label: ' ' }, { label: 'a'.repeat(49) }], /unique lowercase ID/);
  changes(show, [{ type: 'text' }], /Choose a switch/);
  changes(show, [{ hide: null }, { hide: [] }, { hide: Array(13).fill('a') }], /twelve selectors/);
  rejects(Array.from({ length: 4 }, (_, i) => ({ ...show, id: 'show-' + i, hide: Array(11).fill('a') })), /forty hide/);
  changes(size, [
    { min: '80' }, { min: 49 }, { max: 201 }, { max: 80 }, { step: 0 }, { step: 7 },
    { scale: null }, { scale: [] }, { scale: Array(31).fill(binding) },
  ], /percentage slider/);
  changes(size, [{ default: 70 }, { default: 145 }, { default: 115 }, { default: 100.5 }], /valid default/);
  changes(show, [{ default: 'true' }], /valid default/);
  changes(font, [{ default: 'missing' }], /valid default/);
  changes(font, [
    { property: null }, { selector: '.unknown' }, { property: 'height' }, { options: null },
    { options: [] }, { options: Array(9).fill(font.options[0]) },
  ], /two to eight/);
  changes(font, [null, { id: 'BAD' }, { id: 'sans' }, { label: 2 }, { label: ' ' }, { label: 'a'.repeat(49) }].map(
    (variant) => ({ options: [font.options[0], variant === null ? null : { ...font.options[1], ...variant }] }),
  ), /dropdown choice needs/);
  changes(font, [{ options: [font.options[0], { ...font.options[1], value: 'url(bad)' }] }], /Unsupported value/);
  changes(density, [
    { lifetime: 'page' }, { options: null }, { options: [] }, { options: Array(5).fill(density.options[0]) },
  ], /two to four/);
  changes(density, [
    null, { id: 'BAD' }, { id: 'airy' }, { label: 1 }, { label: ' ' }, { label: 'a'.repeat(25) },
    { rules: null }, { rules: Array(13).fill(rules[0]) },
  ].map((variant) => ({ options: [density.options[0], variant === null ? null : { ...density.options[1], ...variant }] })),
  /segmented choice needs/);
  changes(density, [rule('.unknown', { 'font-size': '24px' }), rule('body', { 'min-height': '5px' })].map(
    (change) => ({ options: [density.options[0], { ...density.options[1], rules: [change] }] }),
  ), /existing site rules/);
  const relative = { ...density, options: [{ ...density.options[0], rules: [rule('body', { 'font-size': '2rem' })] }, density.options[1]] };
  assert.throws(() => resolveAppearanceControls(rules, appearanceControls([size, relative], rules)), /keep slider-bound values in pixels/);
});
