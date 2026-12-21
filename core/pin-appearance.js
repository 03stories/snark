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
