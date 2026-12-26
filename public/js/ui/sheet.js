// Bottom sheet for small pickers. Drag down or tap the backdrop to close.
import { el, html } from './html.js';

const root = () => document.getElementById('overlay');

// Keyboard handling, iOS.
// 1. iOS shoves the whole page up when a field gets focus, even when the keyboard would not cover it, and that
//    jumps (then the sheet moves again). So a tap on a text field focuses it ourselves with preventScroll; a field
//    on a page that the keyboard would really cover is scrolled up once, smoothly, after the keyboard is out.
// 2. A sheet moves up only as far as the focused field needs to clear the keyboard (--lift, often 0), never
//    into the status bar, gliding like the keyboard. Its content can scroll above the keyboard (--kb padding).
const vv = window.visualViewport;
// --safe-t in px (a calc() with env(), so measured rather than read).
let probe;
function safeTopPx() {
  probe ??= document.body.appendChild(Object.assign(document.createElement('div'), { style: 'position:absolute;visibility:hidden;pointer-events:none;height:var(--safe-t);width:0' }));
  return probe.offsetHeight;
}
// The screen height without keyboard. innerHeight is no help: on iOS it shrinks with the keyboard too.
let fullH = Math.max(window.innerHeight, vv?.height ?? 0);
addEventListener('orientationchange', () => (fullH = 0));
const TEXT = 'input:not([type=checkbox]):not([type=radio]):not([type=date]):not([type=file]):not([type=range]), textarea';
let touch0 = null;
document.addEventListener('touchstart', (e) => (touch0 = e.touches.length === 1 ? e.touches[0] : null), { passive: true });
document.addEventListener('touchend', (e) => {
  const field = e.target.closest?.(TEXT);
  if (!field || field === document.activeElement || field.disabled || field.readOnly || !touch0) return;
  const t = e.changedTouches[0];
  if (Math.hypot(t.clientX - touch0.clientX, t.clientY - touch0.clientY) > 10) return; // a scroll, not a tap
  e.preventDefault(); // no native focus → no shove
  field.focus({ preventScroll: true });
}, { passive: false });

// 3. With the keyboard up iOS lets the whole page be dragged around under it, even when everything fits on the
//    screen (header slides into the notch, blank space below). Then dragging is blocked, except inside a list or
//    sheet that really scrolls; a page taller than the screen still scrolls normally.
const scrollsItself = (el) => {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return true;
  }
  return false;
};
document.addEventListener('touchmove', (e) => {
  if (!document.documentElement.classList.contains('kb-open')) return;
  if (document.documentElement.scrollHeight > fullH + 1) return; // a page taller than the screen: let it scroll
  if (!scrollsItself(e.target)) e.preventDefault();
}, { passive: false });

let revealFor = null;
let kbNow = 0;
document.addEventListener('focusin', (e) => {
  if (!e.target.matches?.(TEXT) || e.target.classList.contains('kb-proxy')) return;
  revealFor = e.target;
  if (kbNow) liftSheet(); // moving between fields with the keyboard already up
});

/** Fades the typing card in; once it is in, it glides along when the keyboard goes away or comes back. */
function showTyping(sheet) {
  if (!sheet || sheet.classList.contains('shown')) return;
  sheet.classList.add('shown');
  setTimeout(() => sheet.classList.add('settled'), 300);
}
let typingSheet = null; // the open sheet for typing (on the keyboard), also while the helper field has the focus

function liftSheet() {
  const html = document.documentElement;
  const field = document.activeElement;
  const sheet = field?.closest?.('.sheet') ?? (field?.classList.contains('kb-proxy') ? typingSheet : null);
  if (sheet?.classList.contains('typing')) return html.style.setProperty('--lift', '0px'); // at the top: keyboard never in the way
  if (!kbNow || !sheet) return html.style.setProperty('--lift', '0px');
  const current = parseFloat(html.style.getPropertyValue('--lift')) || 0;
  // Measured on screen: the overlay is shifted by the iOS pan (vv.offsetTop), see sync.
  const pan = vv.offsetTop;
  const r = { bottom: field.getBoundingClientRect().bottom - pan };
  const s = { top: sheet.getBoundingClientRect().top - pan };
  const keyboardTop = fullH - kbNow;
  const safeTop = safeTopPx();
  // Positions as if the sheet were not lifted at all.
  const need = r.bottom + current + 16 - keyboardTop;
  const room = s.top + current - safeTop - 10;
  html.style.setProperty('--lift', `${Math.round(Math.max(0, Math.min(need, room, kbNow)))}px`);
}
function reveal() {
  const field = revealFor;
  revealFor = null;
  if (!field || field !== document.activeElement || field.closest('#overlay')) return;
  const covered = field.getBoundingClientRect().bottom - (vv.height - 16);
  if (covered > 0) scrollBy({ top: covered, behavior: 'smooth' });
}
if (vv) {
  const sync = () => {
    const html = document.documentElement;
    fullH = Math.max(fullH, window.innerHeight);
    // iOS may still pan the whole view up for a field in the overlay; the overlay follows that pan back down
    // (--vv-top) so sheets stay where they are, and the keyboard height is measured on screen.
    html.style.setProperty('--vv-top', `${vv.offsetTop}px`);
    const kb = Math.max(0, Math.round(fullH - vv.height));
    const open = kb > 120;
    if (!open) fullH = Math.max(window.innerHeight, vv.height); // e.g. after rotating
    html.classList.toggle('kb-open', open);
    html.style.setProperty('--kb', `${open ? kb : 0}px`);
    // Only on a real change: iOS reports the keyboard several times while it animates in.
    if ((open ? kb : 0) !== kbNow) {
      kbNow = open ? kb : 0;
      liftSheet();
    }
    if (open) showTyping(typingSheet); // the keyboard is out: the typing card fades in on top of it
    if (open) setTimeout(reveal, 60);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
}

// While a sheet is open the page behind is frozen: no scrolling (touches on the overlay are swallowed and the
// document cannot scroll). Not via body { position: fixed }: in the installed iOS app that shifts the viewport
// and left a gap below every sheet, exactly the height of the status bar.
let locks = 0;
let lockedY = 0;
const stopTouch = (e) => {
  if (!e.target.closest('.sheet-body')) e.preventDefault();
};
function lockPage() {
  if (locks++) return;
  lockedY = scrollY;
  document.documentElement.classList.add('page-locked');
  root().addEventListener('touchmove', stopTouch, { passive: false });
}
function unlockPage() {
  if (--locks) return;
  document.documentElement.classList.remove('page-locked');
  if (scrollY !== lockedY) scrollTo(0, lockedY); // iOS may have moved it for a focused field
  root().removeEventListener('touchmove', stopTouch);
}

/**
 * iOS opens the keyboard only for a focus() inside the tap, on a visible field. The sheet's field is still
 * off-screen then, so a hidden helper field takes the focus first and hands it over as the sheet comes up.
 */
function keyboardProxy(like) {
  const p = document.createElement('input');
  // Same kind as the real field (password → password keyboard): the keyboard then does not change, and with it
  // its height, when the focus moves over (that made the sheet jump a few px).
  if (like?.type === 'password') p.type = 'password';
  p.autocomplete = 'off';
  p.setAttribute('aria-hidden', 'true');
  p.tabIndex = -1;
  p.className = 'kb-proxy';
  document.body.append(p);
  p.focus({ preventScroll: true });
  return p;
}

let held = null;
/** The same for a page: called in the tap that opens it; the page then calls `takeKeyboard(field)`. */
export function holdKeyboard() {
  held?.remove();
  const p = (held = keyboardProxy());
  setTimeout(() => p.remove(), 1500); // the page did not come
}
export function takeKeyboard(field) {
  if (!held?.isConnected) return;
  field.focus({ preventScroll: true });
  held.remove();
  held = null;
}

/**
 * @param {{title?: string, body: any, done?: string, mount?: (el: HTMLElement, close: Function) => void}} opts
 * @returns {Promise<void>} resolves when closed
 */
export function openSheet({ title = '', body, done = '', cancel = false, mount, cls = '', focus = null }) {
  return new Promise((resolve) => {
    const node = el(html`
      <div class="sheet-wrap">
        <div class="sheet-backdrop"></div>
        <section class="sheet ${cls} ${focus ? 'typing' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
          <div class="sheet-grip"></div>
          ${title || done || cancel
            ? html`<header class="sheet-head">
                <h2>${title}</h2>
                ${done ? html`<button class="link strong" data-done>${done}</button>` : ''}
                ${cancel ? html`<button class="link" type="button" data-done>Abbrechen</button>` : ''}
              </header>`
            : ''}
          <div class="sheet-body">${body}</div>
        </section>
      </div>
    `);
    const sheet = node.querySelector('.sheet');
    let closed = false;

    const close = () => {
      if (closed) return;
      closed = true;
      // Keyboard goes down together with the sheet.
      if (node.contains(document.activeElement)) document.activeElement.blur();
      node.classList.remove('open');
      sheet.style.transform = '';
      if (typingSheet === sheet) {
        typingSheet = null;
        document.documentElement.style.setProperty('--lift', '0px'); // goes down with the keyboard
      }
      setTimeout(() => {
        node.remove();
        unlockPage();
        resolve();
      }, 320);
    };

    node.querySelector('.sheet-backdrop').addEventListener('click', close);
    node.querySelector('[data-done]')?.addEventListener('click', close);
    if (!focus) dragToClose(sheet, close); // a typing sheet sits at the top: closed by tap outside or its button
    lockPage();
    root().append(node);
    const target = focus && node.querySelector(focus);
    const proxy = focus && keyboardProxy(target);
    mount?.(node, close);
    // A sheet for typing goes up together with the keyboard, right on top of it (height known from before).
    if (focus) {
      typingSheet = sheet;
      if (kbNow) showTyping(sheet); // keyboard already up
      setTimeout(() => showTyping(sheet), 700); // no keyboard coming (e.g. hardware keyboard)
    }
    requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('open')));
    if (proxy) {
      // Handed over early, while the sheet is still coming up (the keyboard is already open, so iOS keeps it):
      // the cursor is there at once instead of after the whole animation.
      let done = false;
      const handOver = () => {
        if (done) return;
        done = true;
        target?.focus({ preventScroll: true });
        proxy.remove();
      };
      setTimeout(handOver, 120);
    }
  });
}

function dragToClose(sheet, close) {
  let y0 = null;
  let dy = 0;
  let t0 = 0;
  const handle = (e) => e.target.closest('.sheet-grip, .sheet-head') || sheet.querySelector('.sheet-body').scrollTop <= 0;
  sheet.addEventListener('touchstart', (e) => {
    if (e.target.closest('input, textarea') || !handle(e)) return;
    y0 = e.touches[0].clientY;
    dy = 0;
    t0 = performance.now();
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    if (dy > 0) {
      sheet.style.transition = 'none';
      sheet.style.transform = `translateY(${dy}px)`;
    }
  }, { passive: true });
  sheet.addEventListener('touchend', () => {
    if (y0 === null) return;
    sheet.style.transition = '';
    const fast = dy / (performance.now() - t0) > 0.5;
    if (dy > 120 || (fast && dy > 30)) close();
    else sheet.style.transform = '';
    y0 = null;
  });
}
