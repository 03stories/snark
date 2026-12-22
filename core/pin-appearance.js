export const X_ORIGIN = 'https://x.com';
export const X_ACCESS = { origins: [`${X_ORIGIN}/*`] };
export const DEEP_BLUE = 'deep-blue';

export function isXHome(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === X_ORIGIN && url.pathname === '/home';
}

export function hasDeepBlue(pin) {
  return pin?.type === 'pin' && pin.background === DEEP_BLUE && isXHome(pin.url);
}

export const APPEARANCE_SESSION = 'pinAppearanceSession';
export const SITE_APPEARANCES = 'siteAppearances';

export function pageKey(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return ['https:', 'http:'].includes(url.protocol) ? url.origin + url.pathname : null;
}

export function accessFor(value) {
  if (!pageKey(value)) return null;
  const { protocol, hostname } = new URL(value);
  return { origins: [`${protocol}//${hostname}/*`] };
}

export function appearanceHost(value) {
  return pageKey(value) ? new URL(value).hostname : null;
}

export function siteAppearanceFor(sites, value) {
  const host = appearanceHost(value);
  return host && sites && Object.hasOwn(sites, host) ? sites[host] : null;
}

export function pageAppearanceFor(site, value) {
  return pageKey(value) ? site?.pages?.[new URL(value).pathname] : null;
}

export function hasCustomAppearance(pin) {
  const page = pageKey(pin?.url);
  return !!page && pin.type === 'pin' && pin.appearance?.page === page
    && Array.isArray(pin.appearance.rules) && pin.appearance.rules.length > 0;
}

export function appearanceDraftFor(pin) {
  const page = pageKey(pin?.url);
  const draft = pin?.appearanceDraft;
  return page && pin.type === 'pin' && draft?.page === page && Array.isArray(draft.rules)
    && draft.rules.length > 0 && Number.isInteger(draft.revision) && draft.revision > 0 ? draft : null;
}

const properties = new Set(`
  accent-color align-content align-items align-self background-color
  border border-color border-radius border-style border-width box-shadow box-sizing
  color color-scheme column-gap display filter flex flex-basis flex-direction flex-grow flex-shrink
  flex-wrap font-family font-size font-style font-weight gap grid-auto-columns grid-auto-flow
  grid-auto-rows grid-template-columns grid-template-rows height inset justify-content justify-items
  justify-self left letter-spacing line-height margin margin-block margin-bottom margin-inline
  margin-left margin-right margin-top max-height max-width min-height min-width opacity order
  overflow overflow-x overflow-y padding padding-block padding-bottom padding-inline padding-left
  padding-right padding-top position right row-gap text-align text-decoration text-transform top
  transform visibility white-space width word-break z-index
`.trim().split(/\s+/));

const functions = new Set(`
  calc clamp color color-mix fit-content hsl hsla hwb lab lch max min minmax
  oklab oklch repeat rgb rgba blur brightness contrast grayscale saturate
  translate translatex translatey scale rotate
`.trim().split(/\s+/));

export function checkAppearanceSelector(selector) {
  if (typeof selector !== 'string' || !selector.trim() || selector.length > 420 || /[{};@\\\r\n]/.test(selector) || selector.includes('/*')) {
    throw new Error('Use a CSS selector of up to 420 characters.');
  }
  return selector.trim();
}

// Accept declarations as data. Limit the grammar before serializing, including when loading a backup.
export function compileAppearance(rules) {
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 40) {
    throw new Error('Send between 1 and 40 appearance rules.');
  }
  return rules.map((rule) => {
    const selector = checkAppearanceSelector(rule?.selector);
    const declarations = rule.declarations;
    const entries = Object.entries(declarations ?? {});
    if (!declarations || typeof declarations !== 'object' || Array.isArray(declarations) || !entries.length || entries.length > 16) {
      throw new Error(`Send between 1 and 16 declarations for ${selector}.`);
    }
    const styles = entries.map(([property, value]) => {
      if (!properties.has(property)) throw new Error(`Unsupported appearance property: ${property}.`);
      if (typeof value !== 'string' || !value.trim() || value.length > 180 || !/^[a-z0-9 #.,%+*/()'"_-]+$/i.test(value)
          || value.includes('/*') || [...value.matchAll(/([a-z][a-z0-9-]*)\(/gi)].some(([, name]) => !functions.has(name.toLowerCase()))) {
        throw new Error(`Unsupported value for ${property} on ${selector}.`);
      }
      return `${property}: ${value.trim()} !important;`;
    });
    return `${selector} { ${styles.join(' ')} }`;
  }).join('\n');
}

const scalable = new Set(['font-size', 'line-height', 'height', 'min-height', 'max-height']);
const pixelValue = /^\d+(?:\.\d+)?px$/;
const controlId = /^[a-z][a-z0-9-]{0,31}$/;

function sliderTarget(binding, rules) {
  const selector = checkAppearanceSelector(binding?.selector);
  const { property } = binding;
  const rule = rules.find((entry) => entry.selector === selector);
  if (!scalable.has(property) || !pixelValue.test(rule?.declarations[property])) {
    throw new Error('Slider bindings must refer to pixel font sizes, line heights or heights in the look.');
  }
  return { selector, property };
}

function scaledPixels(base, percent) {
  return `${Math.round(parseFloat(base) * percent) / 100}px`;
}

export function pageSliderBindings(input, rules) {
  if (!Array.isArray(input) || input.length > 30) throw new Error('Use up to thirty page slider bindings.');
  return input.map((binding) => {
    const target = sliderTarget(binding, rules);
    if (typeof binding.control !== 'string' || !controlId.test(binding.control)) {
      throw new Error('Each page slider binding needs a site control ID.');
    }
    return { ...target, control: binding.control };
  });
}

export function resolvePageAppearance(look, controls = []) {
  if (!look?.sliderBindings?.length) return look?.rules;
  const rules = look.rules.map((rule) => ({ ...rule, declarations: { ...rule.declarations } }));
  for (const { control, selector, property } of pageSliderBindings(look.sliderBindings, look.rules)) {
    const slider = controls.find((entry) => entry.id === control && entry.type === 'slider');
    if (!slider) continue;
    const base = look.rules.find((rule) => rule.selector === selector);
    const rule = rules.find((entry) => entry.selector === selector);
    rule.declarations[property] = scaledPixels(base.declarations[property], slider.value);
  }
  return rules;
}

export function validControlValue(control, value) {
  if (control.type === 'switch') return typeof value === 'boolean';
  if (control.type === 'select' || control.type === 'segments') return control.options.some((option) => option.id === value);
  return Number.isInteger(value) && value >= control.min && value <= control.max
    && (value - control.min) % control.step === 0;
}

function selectOptions(control, rules) {
  const { property, options } = control;
  const selector = checkAppearanceSelector(control.selector);
  const rule = rules.find((entry) => entry.selector === selector);
  if (typeof property !== 'string' || !rule || !Object.hasOwn(rule.declarations, property)
      || !Array.isArray(options) || options.length < 2 || options.length > 8) {
    throw new Error('A dropdown needs two to eight choices and a property in an existing site rule.');
  }
  const ids = new Set();
  const choices = options.map((option) => {
    const { id, label, value } = option ?? {};
    if (typeof id !== 'string' || !controlId.test(id) || ids.has(id)
        || typeof label !== 'string' || !label.trim() || label.length > 48) {
      throw new Error('Each dropdown choice needs a unique lowercase ID and a short label.');
    }
    compileAppearance([{ selector, declarations: { [property]: value } }]);
    ids.add(id);
    return { id, label: label.trim(), value: value.trim() };
  });
  return { selector, property, options: choices };
}

function segmentOptions(control, rules) {
  const { options, lifetime = 'site' } = control;
  if (!['site', 'draft'].includes(lifetime) || !Array.isArray(options) || options.length < 2 || options.length > 4) {
    throw new Error('Use two to four segmented choices and a site or draft lifetime.');
  }
  const ids = new Set();
  const choices = options.map((option) => {
    const { id, label, rules: changes } = option ?? {};
    if (typeof id !== 'string' || !controlId.test(id) || ids.has(id)
        || typeof label !== 'string' || !label.trim() || label.length > 24
        || !Array.isArray(changes) || changes.length > 12) {
      throw new Error('Each segmented choice needs a unique lowercase ID, a short label and up to twelve changes.');
    }
    ids.add(id);
    return { id, label: label.trim(), rules: changes.map((change) => {
      const selector = checkAppearanceSelector(change?.selector);
      const base = rules.find((rule) => rule.selector === selector);
      compileAppearance([change]);
      if (!base || Object.keys(change.declarations).some((property) => !Object.hasOwn(base.declarations, property))) {
        throw new Error('Segmented choices must change declarations in existing site rules.');
      }
      return { selector, declarations: change.declarations };
    }) };
  });
  return { options: choices, lifetime };
}

export function appearanceControls(input, rules, previous = []) {
  if (!Array.isArray(input) || input.length > 6) throw new Error('Use up to six site appearance controls.');
  const ids = new Set();
  let hideCount = 0;
  return input.map((control) => {
    const { id, label, type } = control ?? {};
    if (typeof id !== 'string' || !controlId.test(id) || ids.has(id)
        || typeof label !== 'string' || !label.trim() || label.length > 48) {
      throw new Error('Each control needs a unique lowercase ID and a short label.');
    }
    ids.add(id);
    const common = { id, label: label.trim(), type, default: control.default };
    let definition;
    if (type === 'switch') {
      if (!Array.isArray(control.hide) || !control.hide.length || control.hide.length > 12) {
        throw new Error('A switch needs one to twelve selectors to hide when off.');
      }
      hideCount += control.hide.length;
      if (hideCount > 40) throw new Error('Use up to forty hide selectors across the site controls.');
      definition = { ...common, hide: control.hide.map(checkAppearanceSelector) };
    } else if (type === 'slider') {
      const { min, max, step, scale } = control;
      if (![min, max, step].every(Number.isInteger) || min < 50 || max > 200 || max <= min
          || step < 1 || (max - min) % step || !Array.isArray(scale) || !scale.length || scale.length > 30) {
        throw new Error('Use a percentage slider between 50 and 200 with up to thirty bindings.');
      }
      definition = { ...common, min, max, step, scale: scale.map((binding) => sliderTarget(binding, rules)) };
    } else if (type === 'select') {
      definition = { ...common, ...selectOptions(control, rules) };
    } else if (type === 'segments') {
      definition = { ...common, ...segmentOptions(control, rules) };
    } else throw new Error('Choose a switch, slider, dropdown, or segmented control.');

    if (!validControlValue(definition, definition.default)) throw new Error('Use a valid default for each control.');
    const value = previous.find((entry) => entry.id === id && entry.type === type)?.value;
    return { ...definition, value: validControlValue(definition, value) ? value : definition.default };
  });
}

function applySegments(rules, controls) {
  for (const control of controls) {
    if (control.type !== 'segments') continue;
    const option = control.options.find((entry) => entry.id === control.value);
    for (const { selector, declarations } of option.rules) {
      Object.assign(rules.find((rule) => rule.selector === selector).declarations, declarations);
    }
  }
}

export function saveAppearanceControls(rules, controls = []) {
  const validated = appearanceControls(controls, rules, controls);
  const saved = rules.map((rule) => ({ ...rule, declarations: { ...rule.declarations } }));
  applySegments(saved, validated.filter((control) => control.lifetime === 'draft'));
  return { rules: saved, controls: validated.filter((control) => control.lifetime !== 'draft') };
}

export function resolveAppearanceControls(rules, controls = []) {
  if (!controls.length) return { rules, hidden: [] };
  const { rules: baseRules, controls: validated } = saveAppearanceControls(rules, controls);
  applySegments(baseRules, validated);
  const resolved = baseRules.map((rule) => ({ ...rule, declarations: { ...rule.declarations } }));
  const hidden = [];
  for (const control of validated) {
    if (control.type === 'segments') continue;
    if (control.type === 'switch') {
      if (!control.value) hidden.push(...control.hide.map((selector) => ({ selector, declarations: { display: 'none' } })));
      continue;
    }
    if (control.type === 'select') {
      const rule = resolved.find((entry) => entry.selector === control.selector);
      rule.declarations[control.property] = control.options.find((option) => option.id === control.value).value;
      continue;
    }
    for (const { selector, property } of control.scale) {
      const base = baseRules.find((rule) => rule.selector === selector);
      const rule = resolved.find((entry) => entry.selector === selector);
      if (!pixelValue.test(base.declarations[property])) throw new Error('A segmented choice must keep slider-bound values in pixels.');
      rule.declarations[property] = scaledPixels(base.declarations[property], control.value);
    }
  }
  return { rules: resolved, hidden };
}
