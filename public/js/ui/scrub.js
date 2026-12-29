// Choosing a point of a plot with the finger, the mouse or the arrow keys. The point stays after letting go; a touch
// that becomes a scroll changes nothing.

/** `nearest(px)`: index of the point at that x (0 … 1 of the plot's width); `show(i)` draws it, returns the index. */
export function scrub(box, { start, nearest, show }) {
  let index = show(start);
  let before = null; // the point chosen before this touch
  const move = (e) => {
    const r = box.querySelector('svg').getBoundingClientRect();
    index = show(nearest((e.clientX - r.left) / r.width));
  };
  box.addEventListener('pointerdown', (e) => {
    if (e.button || !e.isPrimary) return;
    before = index;
    box.setPointerCapture(e.pointerId);
    move(e);
  });
  box.addEventListener('pointermove', (e) => before !== null && e.isPrimary && move(e));
  box.addEventListener('pointerup', () => (before = null));
  box.addEventListener('pointercancel', () => {
    if (before !== null) index = show(before);
    before = null;
  });
  box.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (by) index = show(index + by);
  });
}
