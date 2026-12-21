const YOUTUBE_ORIGIN = 'https://www.youtube.com';
export const YOUTUBE_WATCH_PAGE = `${YOUTUBE_ORIGIN}/watch`;

export function isYouTubePage(url) {
  return URL.canParse(url) && new URL(url).origin === YOUTUBE_ORIGIN;
}

// Runs in Snark's isolated world. Only click the player's enabled, visible Skip ad button.
export function configureYouTubeAdSkip(enabled, watchPage) {
  const existing = globalThis.snarkYouTubeAdSkip;
  if (!enabled) {
    existing?.stop();
    return false;
  }
  if (location.origin + location.pathname !== watchPage) return false;
  if (existing?.check) {
    existing.check();
    return true;
  }
  existing?.stop();

  let currentButton = null;
  let attempts = 0;
  let offeredFocus = false;
  let nextAttempt = 0;
  let retryTimer;
  let player;
  const selector = '.ytp-ad-module :is(button.ytp-skip-ad-button, button.ytp-ad-skip-button, button.ytp-ad-skip-button-modern)';

  function retry(delay) {
    if (retryTimer !== undefined) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      check();
    }, delay);
  }

  function check() {
    if (!chrome.runtime?.id) { stop(); return; }
    if (document.visibilityState !== 'visible' || location.origin + location.pathname !== watchPage) return;
    const button = player?.querySelector(selector) ?? null;
    if (button !== currentButton) {
      currentButton = button;
      attempts = 0;
      offeredFocus = false;
      nextAttempt = 0;
    }
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true'
        || button.closest('[hidden], [aria-hidden="true"], [inert]')
        || !button.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        || getComputedStyle(button).pointerEvents === 'none') {
      attempts = 0;
      offeredFocus = false;
      nextAttempt = 0;
      return;
    }
    const remaining = nextAttempt - performance.now();
    if (remaining > 0) { retry(Math.ceil(remaining)); return; }
    if (attempts >= 3) {
      const focused = document.activeElement;
      if (!offeredFocus && document.hasFocus() && (focused === document.body || focused === player)) {
        offeredFocus = true;
        button.focus({ preventScroll: true });
      }
      return;
    }
    attempts++;
    nextAttempt = performance.now() + 450;
    button.click();
    retry(450);
  }

  const playerObserver = new MutationObserver(check);
  function findPlayer() {
    const next = document.getElementById('movie_player');
    if (next === player) return;
    playerObserver.disconnect();
    player?.removeEventListener('transitionend', check);
    player = next;
    if (player) {
      playerObserver.observe(player, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-disabled', 'aria-hidden', 'inert'],
      });
      player.addEventListener('transitionend', check);
    }
    check();
  }
  const documentObserver = new MutationObserver(findPlayer);
  function stop() {
    documentObserver.disconnect();
    playerObserver.disconnect();
    player?.removeEventListener('transitionend', check);
    clearTimeout(retryTimer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('focus', check);
    delete globalThis.snarkYouTubeAdSkip;
  }
  globalThis.snarkYouTubeAdSkip = { check, stop };
  documentObserver.observe(document.documentElement, { subtree: true, childList: true });
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  findPlayer();
  return true;
}
