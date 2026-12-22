// App updates with fixed rules:
// - check on every start, every return to the foreground and every 5 minutes;
// - the service worker downloads the new version in the background and takes over as soon as it is complete;
// - the page then reloads at once if the user has not touched anything since opening the app,
//   otherwise at the next page change (never inside an open popup or while typing);
// - afterwards a short "App aktualisiert".
import { interceptNavigation } from './router.js';
import { store } from './store.js';
import { toast } from './ui/toast.js';

const FLAG = 'sf-updated';
let pending = false;
let touchedSinceOpen = false;
let forced = false; // "Nach Updates suchen" tapped: switch as soon as the new version is there

const busy = () => !!document.querySelector('.sheet-wrap, .cropper, .viewer') || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);

async function reload() {
  if (!pending) return;
  pending = false;
  sessionStorage.setItem(FLAG, '1');
  await store.saved(); // nothing typed or queued gets lost
  location.reload();
}

export function registerUpdates() {
  if (sessionStorage.getItem(FLAG)) {
    sessionStorage.removeItem(FLAG);
    setTimeout(() => toast('App aktualisiert'), 600);
  }
  if (!('serviceWorker' in navigator) || ['localhost', '127.0.0.1'].includes(location.hostname)) return;

  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install: this page is already current
    pending = true;
    if (forced) return reload();
    if (document.visibilityState === 'hidden' || (!touchedSinceOpen && !busy())) reload();
  });

  // The next page change loads the new version (the URL is already set, so a reload lands there).
  interceptNavigation(() => {
    if (!pending || busy()) return false;
    reload();
    return true;
  });

  addEventListener('pointerdown', () => (touchedSinceOpen = true), { capture: true, passive: true });

  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        reload(); // leaving the app: switch now, the next open is current
      } else {
        touchedSinceOpen = false; // back in the app counts as a fresh open
        check();
      }
    });
    setInterval(() => document.visibilityState === 'visible' && check(), 5 * 60_000);
  });
}

/**
 * Manual check from the profile. Resolves 'current', 'offline' (also: no answer within 10 s) or 'failed' (the new
 * version could not be loaded). A new version: `onLoading()`, then the app reloads once it is loaded.
 */
export async function checkForUpdates(onLoading) {
  const reg = await navigator.serviceWorker?.getRegistration();
  if (!reg) return 'current';
  try {
    await Promise.race([reg.update(), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 10_000))]);
  } catch {
    return 'offline';
  }
  const next = reg.installing || reg.waiting;
  if (!next) return 'current';
  forced = true;
  pending = true;
  onLoading?.();
  if (next.state === 'activated') return reload();
  // Takes over by itself once complete (skipWaiting); controllerchange then reloads. Settles only if it fails.
  return new Promise((resolve) =>
    next.addEventListener('statechange', () => {
      if (next.state !== 'redundant') return;
      forced = false;
      pending = false;
      resolve('failed');
    }),
  );
}
