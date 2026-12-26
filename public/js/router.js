// History router with View Transitions.
// Views: { kind?: 'page'|'sheet', live?: bool, typing?: bool (left with the keyboard open: fades, see render), render(ctx) → html, mount?(root, ctx) → cleanup, theme?(ctx) → css colour }
// Directions: forward/back slide horizontally, up/down for full-screen sheets, none for tab switches.

const routes = [];
const scrolls = new Map();
const app = () => document.getElementById('app');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

let current = null;
let index = history.state?.i ?? 0;
history.scrollRestoration = 'manual';
if (!history.state) history.replaceState({ i: 0 }, '');

export function route(pattern, view) {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}/?$`);
  routes.push({ re, keys, view });
}

function match(path) {
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) return { view: r.view, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
  }
  return match('/');
}

let interceptor = null;
/** `fn()` runs after the URL changed and before rendering; returning true skips rendering (e.g. full reload). */
export function interceptNavigation(fn) {
  interceptor = fn;
}

export function navigate(to, { replace = false, dir, top = false } = {}) {
  scrolls.set(index, scrollY);
  if (replace) history.replaceState({ i: index }, '', to);
  else history.pushState({ i: ++index }, '', to);
  if (interceptor?.()) return;
  render(dir ?? (replace ? 'none' : 'forward'), replace && !top ? scrollY : undefined);
}

/** Go back in history, or replace with `fallback` when the page was opened directly. */
let ownBack = false;
export function back(fallback = '/') {
  if (index > 0) {
    ownBack = true; // animated by us (unlike a back swipe or the browser's back button, see popstate)
    history.back();
  } else navigate(fallback, { replace: true, dir: 'back' });
}

/** Re-render the current view in place (after a store change). */
export function refresh() {
  if (current?.view.live) render('none', scrollY);
}

/** Static HTML of the page at `path` (render only, no mount), e.g. to show it behind a sheet being dragged away. */
export function preview(path) {
  try {
    const { view, params } = match(path);
    return String(view.render({ params, query: new URLSearchParams() }));
  } catch {
    return '';
  }
}

let skipNext = false;
/** The next render switches without a page transition (the caller has already animated the page away). */
export function skipTransition() {
  skipNext = true;
}

let afterRender = null;
/** `fn(path, { swiped })` runs after every render (e.g. to update the persistent tab bar); `swiped`: after a system
 * back swipe, which already showed the page (so nothing should animate into place any more). */
export function onRender(fn) {
  afterRender = fn;
}

let guardFn = null;
/** `fn(path)` may return another path to show instead (e.g. the login when signed out). */
export function guard(fn) {
  guardFn = fn;
}

function render(dir, keepY, swiped = false) {
  const to = guardFn?.(location.pathname + location.search);
  if (to && to !== location.pathname + location.search) history.replaceState(history.state, '', to);
  const { view, params } = match(location.pathname);
  const ctx = { params, query: new URLSearchParams(location.search) };
  const kind = view.kind ?? 'page';
  const prevKind = current?.view.kind ?? 'page';
  let d = dir;
  if (d === 'forward' && kind === 'sheet' && prevKind !== 'sheet') d = 'up';
  if (d === 'back' && prevKind === 'sheet' && kind !== 'sheet') d = 'down';
  // The keyboard closes with the page: iOS resizes the view meanwhile, which breaks a running slide.
  const fade = d !== 'none' && !!current?.view.typing && document.documentElement.classList.contains('kb-open') && !reduced.matches;
  if (fade) d = 'none';
  const y = keepY ?? (dir === 'back' ? (scrolls.get(index) ?? 0) : 0);

  const update = () => {
    current?.cleanup?.();
    const root = app();
    // Keep already-loaded images (e.g. the group photo) so a refresh never makes them flash, and elements marked
    // data-keep (switches: a running animation goes on).
    const loaded = new Map([...root.querySelectorAll('img')].filter((i) => i.complete).map((i) => [i.getAttribute('src'), i]));
    const kept = new Map([...root.querySelectorAll('[data-keep]')].map((e) => [e.dataset.keep, e]));
    root.innerHTML = view.render(ctx);
    for (const el of root.querySelectorAll('[data-keep]')) {
      const old = kept.get(el.dataset.keep);
      if (!old) continue;
      old.className = el.className;
      if ('checked' in el) old.checked = el.checked;
      el.replaceWith(old);
    }
    for (const img of root.querySelectorAll('img')) {
      const old = loaded.get(img.getAttribute('src'));
      if (old) {
        old.className = img.className;
        img.replaceWith(old);
        loaded.delete(img.getAttribute('src'));
      }
    }
    root.dataset.kind = kind;
    scrollTo(0, y);
    current = { view, ctx, cleanup: view.mount?.(root, ctx) };
    setTheme(view.theme?.(ctx));
    afterRender?.(location.pathname, { swiped });
    if (fade) root.firstElementChild?.animate({ opacity: [0, 1] }, { duration: 160, easing: 'ease-out' });
  };

  if (skipNext) {
    skipNext = false;
    return update();
  }
  if (!document.startViewTransition || d === 'none' || !current || reduced.matches) return update();
  const doc = document.documentElement;
  doc.dataset.dir = d;
  const t = document.startViewTransition(update);
  t.finished.finally(() => {
    if (doc.dataset.dir === d) delete doc.dataset.dir;
  });
}

function setTheme(color) {
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.content = color ?? meta.dataset.default;
  }
}

export function start() {
  addEventListener('popstate', (e) => {
    const i = e.state?.i ?? 0;
    scrolls.set(index, scrollY);
    // Only our own back is animated here. A system back swipe has already animated the page, and iOS does not say so
    // (no hasUAVisualTransition): a second animation on top of it left a long grey screen.
    const mine = ownBack;
    ownBack = false;
    const dir = mine && !e.hasUAVisualTransition ? (i < index ? 'back' : 'forward') : 'none';
    index = i;
    if (interceptor?.()) return;
    render(dir, dir === 'back' || dir === 'none' ? (scrolls.get(i) ?? 0) : 0, !mine);
  });

  document.addEventListener('click', (e) => {
    const backBtn = e.target.closest('[data-back]');
    if (backBtn) {
      e.preventDefault();
      back(backBtn.dataset.back || '/');
      return;
    }
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.origin !== location.origin || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    navigate(a.pathname + a.search, { replace: a.hasAttribute('data-replace'), dir: a.dataset.dir, top: a.hasAttribute('data-top') });
  });

  render('none');
}
