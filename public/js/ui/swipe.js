// Swipe a list row left to reveal a delete action (iOS style). Deleting always needs the tap.
// One handler for the whole list (rows may be re-rendered). An interrupted swipe (app closed, call, system gesture)
// never leaves a row stuck half open: it snaps closed.

const WIDTH = 88;

export function swipeRows(root, onDelete) {
  if (!root) return () => {};
  let open = null; // the row shown open
  let cur = null; // the swipe in progress
  let swiped = null; // the row just swiped: its click is not a tap

  const place = (content, x, animate) => {
    content.style.transition = animate ? '' : 'none';
    content.style.transform = x ? `translateX(${x}px)` : '';
  };
  let closedByTouch = false; // the touch closed a row: its tap does nothing else (as in iOS lists)
  const closeAll = (except = null) => {
    let closed = false;
    for (const c of root.querySelectorAll('.swipe-content')) {
      if (c !== except && c.style.transform) {
        place(c, 0, true);
        closed = true;
      }
    }
    if (open !== except) open = null;
    return closed;
  };

  const offset = (content) => Number(content.style.transform.match(/-?[\d.]+/)?.[0] ?? 0);
  // Any touch closes the other rows, wherever they were left; the touched row goes on from where it is.
  const start = (e) => {
    if (!root.isConnected) return document.removeEventListener('touchstart', start, true);
    const inside = root.contains(e.target);
    const content = inside ? e.target.closest('.swipe-content') : null;
    // A tap on the delete button keeps its row open.
    const action = inside ? e.target.closest('.swipe-action')?.closest('.swipe')?.querySelector('.swipe-content') : null;
    swiped = null;
    closedByTouch = closeAll(content ?? action ?? null);
    cur = content && e.touches.length === 1
      ? { content, x0: e.touches[0].clientX, y0: e.touches[0].clientY, base: Math.max(-WIDTH, Math.min(0, offset(content))), dx: 0, mode: null }
      : null;
  };
  const move = (e) => {
    if (!cur) return;
    const mx = e.touches[0].clientX - cur.x0;
    const my = e.touches[0].clientY - cur.y0;
    if (!cur.mode && Math.hypot(mx, my) > 8) cur.mode = Math.abs(mx) > Math.abs(my) ? 'h' : 'v';
    if (cur.mode !== 'h') return;
    const raw = Math.min(0, cur.base + mx);
    cur.dx = raw < -WIDTH ? -WIDTH + (raw + WIDTH) * 0.25 : raw; // rubber band beyond the button
    place(cur.content, cur.dx, false);
  };
  const end = (cancelled) => {
    if (!cur) return;
    const { content, mode, dx } = cur;
    cur = null;
    if (mode !== 'h') return;
    swiped = content;
    const keepOpen = !cancelled && dx < -WIDTH / 2;
    place(content, keepOpen ? -WIDTH : 0, true);
    open = keepOpen ? content : null;
  };
  // Leaving the app mid-swipe: everything closed when it comes back.
  const hidden = () => {
    if (!root.isConnected) return document.removeEventListener('visibilitychange', hidden);
    if (document.visibilityState !== 'hidden') return;
    cur = null;
    swiped = null;
    open = null;
    for (const c of root.querySelectorAll('.swipe-content')) place(c, 0, false);
  };

  document.addEventListener('touchstart', start, { capture: true, passive: true });
  root.addEventListener('touchmove', move, { passive: true });
  root.addEventListener('touchend', () => end(false));
  root.addEventListener('touchcancel', () => end(true));
  document.addEventListener('visibilitychange', hidden);

  root.addEventListener('click', (e) => {
    const action = e.target.closest('.swipe-action');
    if (action) return onDelete(action.closest('.swipe').dataset.id, action.closest('.swipe'));
    // A swiped or open row does not also follow its link; the tap closes it.
    const content = e.target.closest('.swipe-content');
    if (content && (closedByTouch || content === swiped || content === open || content.style.transform)) {
      closedByTouch = false;
      e.preventDefault();
      e.stopPropagation();
      swiped = null;
      closeAll();
    }
  }, true);

  return () => {
    document.removeEventListener('visibilitychange', hidden);
    document.removeEventListener('touchstart', start, true);
  };
}
