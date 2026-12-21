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
