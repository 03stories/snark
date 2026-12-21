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
    return;
  }
  if (existing || location.origin + location.pathname !== watchPage) return;

  let attempted = null;
  let player;
  const selector = 'button.ytp-skip-ad-button, button.ytp-ad-skip-button, button.ytp-ad-skip-button-modern';

  function check() {
    if (!chrome.runtime?.id) { stop(); return; }
    if (document.visibilityState !== 'visible' || location.origin + location.pathname !== watchPage) return;
    const button = player?.classList.contains('ad-showing') ? player.querySelector(selector) : null;
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true'
        || button.closest('[hidden], [aria-hidden="true"], [inert]')
        || !button.getClientRects().length || getComputedStyle(button).visibility !== 'visible') {
      attempted = null;
      return;
    }
    if (button === attempted) return;
    attempted = button;
    button.click();
  }

  const playerObserver = new MutationObserver(check);
  function findPlayer() {
    const next = document.getElementById('movie_player');
    if (next === player) return;
    playerObserver.disconnect();
    player = next;
    attempted = null;
    if (player) playerObserver.observe(player, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-disabled', 'aria-hidden'],
    });
    check();
  }
  const documentObserver = new MutationObserver(findPlayer);
  function stop() {
    documentObserver.disconnect();
    playerObserver.disconnect();
    document.removeEventListener('visibilitychange', check);
    delete globalThis.snarkYouTubeAdSkip;
  }
  globalThis.snarkYouTubeAdSkip = { stop };
  documentObserver.observe(document.documentElement, { subtree: true, childList: true });
  document.addEventListener('visibilitychange', check);
  findPlayer();
}
