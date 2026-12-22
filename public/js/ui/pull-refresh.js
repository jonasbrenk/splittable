// Pull to refresh on screens marked [data-refresh] (group list, activity, group): dragging down at the top of the
// page pulls the content down, a spinner fills up and, past the threshold, spins while the store syncs.
// The fixed bars stay put; only the content below them moves (like iOS lists). Same touch rules as swipe-close.
import { store } from '../store.js';
import { toast } from './toast.js';

const TRIGGER = 64; // px the content has moved (after the rubber band) to refresh on release
const HOLD = 56; // px the content stays down while refreshing
const MAX = 150; // rubber band limit
const MIN_SPIN = 650; // ms: a sync that answers at once still reads as "refreshed"
const app = () => document.getElementById('app');

/** Finger travel → content offset: 1:1 at first, then ever stiffer (approaches MAX). */
const band = (raw) => MAX * (1 - Math.exp(-raw / (MAX * 1.4)));

export function pullToRefresh() {
  const node = document.createElement('div');
  node.id = 'ptr';
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = '<svg viewBox="0 0 28 28"><circle class="ptr-track" cx="14" cy="14" r="11"/><circle class="ptr-arc" cx="14" cy="14" r="11" pathLength="100"/></svg>';
  document.body.append(node);

  let y0 = null;
  let x0 = 0;
  let d = 0;
  let dragging = false;
  let busy = false;
  let path = '';

  // Where the spinner sits: tab pages show it in the gap that opens below their bar; the group page (bar floats over
  // the header) shows it centred in the bar row, between the buttons.
  const place = () => {
    const screen = app().querySelector('.screen');
    const bar = screen?.querySelector(':scope > .bar');
    const gbar = screen?.querySelector(':scope > .g-bar');
    node.classList.toggle('in-bar', !bar);
    node.classList.toggle('on-photo', !!gbar?.classList.contains('on-photo'));
    const r = (bar || gbar)?.getBoundingClientRect();
    node.style.top = r ? `${bar ? r.bottom : r.top + r.height / 2 - 14}px` : 'calc(var(--safe-t) + 16px)';
  };

  const arc = node.querySelector('.ptr-arc');

  /** Content offset `px`; the spinner fills with it. `anim`: ease there instead of following the finger. */
  const set = (px, anim) => {
    const a = app();
    a.classList.add('ptr-on');
    a.classList.toggle('ptr-anim', !!anim);
    // Whole device pixels: at fractional offsets the header's edge is drawn half covered and the dark behind
    // shows through as a thin line.
    a.style.setProperty('--ptr', `${Math.round(px * devicePixelRatio) / devicePixelRatio}px`);
    node.classList.toggle('ptr-anim', !!anim);
    const p = busy ? 1 : Math.min(1, px / TRIGGER);
    node.style.setProperty('--p', String(p));
    node.style.setProperty('--d', `${px}px`);
    arc.style.strokeDasharray = `${busy ? 72 : p * 80} 100`;
  };

  const clear = () => {
    const a = app();
    a.classList.remove('ptr-on', 'ptr-anim');
    a.style.removeProperty('--ptr');
    node.className = '';
    node.style.setProperty('--p', '0');
  };

  const settle = () => {
    set(0, true);
    node.classList.remove('spin');
    setTimeout(() => !dragging && !busy && clear(), 380);
  };

  const refresh = async () => {
    busy = true;
    path = location.pathname;
    node.classList.add('spin');
    set(HOLD, true);
    navigator.vibrate?.(8);
    await Promise.all([store.sync(), new Promise((r) => setTimeout(r, MIN_SPIN))]);
    busy = false;
    if (location.pathname !== path) return clear(); // navigated meanwhile
    if (!store.online()) toast('Keine Verbindung', { error: true });
    else if (store.unsaved()) toast('Noch nicht gespeichert. Wird automatisch nachgeholt', { error: true });
    settle();
  };

  // A page change while the spinner holds the content down: the new page starts clean (a re-render of the same
  // page, e.g. after the sync itself, keeps the pulled state; it lives on #app, which stays).
  new MutationObserver(() => {
    if (busy && location.pathname !== path) clear();
  }).observe(app(), { childList: true });

  const reset = () => {
    y0 = null;
    dragging = false;
  };

  addEventListener('touchstart', (e) => {
    reset();
    if (busy || scrollY > 0 || e.touches.length > 1 || app().dataset.kind === 'sheet') return;
    if (!app().querySelector('.screen[data-refresh]')) return;
    if (document.querySelector('.sheet-wrap, .viewer, .cropper') || e.target.closest('.dock, .toast')) return;
    y0 = e.touches[0].clientY;
    x0 = e.touches[0].clientX;
  }, { passive: true });

  addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    const t = e.touches[0];
    const dy = t.clientY - y0;
    if (!dragging) {
      // Only a mainly downward drag at the top of the page; everything else scrolls as usual.
      if (dy < 8 || Math.abs(t.clientX - x0) > dy || scrollY > 0) {
        if (dy < -4 || Math.abs(t.clientX - x0) > 12) reset();
        return;
      }
      dragging = true;
      document.activeElement?.blur?.();
      place();
    }
    e.preventDefault(); // no bounce: the content itself moves
    const was = d >= TRIGGER;
    d = band(Math.max(0, dy - 8));
    if (!was && d >= TRIGGER) navigator.vibrate?.(4);
    node.classList.toggle('ready', d >= TRIGGER);
    set(d);
  }, { passive: false });

  const end = () => {
    if (!dragging) return reset();
    reset();
    if (d >= TRIGGER) refresh();
    else settle();
    d = 0;
  };
  addEventListener('touchend', end);
  addEventListener('touchcancel', end);
}
