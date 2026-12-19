// Small motion helpers. All respect prefers-reduced-motion.
import { formatMoney } from '../core/money.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const last = new Map(); // data-key → value shown
const running = new Map(); // data-key → { from, to, t0 }: a roll in progress (survives a re-render of the page)
const DUR = 900;

// A spring just short of critical damping (a long turn must not visibly overshoot), as CSS linear() where supported.
const SPRING = (() => {
  if (!globalThis.CSS?.supports?.('animation-timing-function', 'linear(0, 1)')) return 'cubic-bezier(.22, 1, .36, 1)';
  const z = 0.9;
  const w = 6.2 / z;
  const wd = w * Math.sqrt(1 - z * z);
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const x = i === 40 ? 1 : 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
    pts.push(Number(x.toFixed(4)));
  }
  return `linear(${pts.join(', ')})`;
})();

const isDigit = (c) => c >= '0' && c <= '9';

/**
 * [data-count] amounts roll from their last shown value to the new one, digit by digit like a counter wheel: the
 * digits that change turn in the direction of the change, digits that come or go slide in or out. The page renders the
 * final text; the wheel only stands in while it turns.
 */
export function countUp(root) {
  const now = performance.now();
  for (const node of root.querySelectorAll('[data-count]')) {
    const to = Number(node.dataset.count);
    const key = node.dataset.key;
    const run = running.get(key);
    if (run && run.to === to && now - run.t0 < DUR) {
      roll(node, run, now - run.t0); // the page was rendered again mid-roll: go on where it was
      continue;
    }
    running.delete(key);
    const from = last.get(key);
    last.set(key, to);
    if (from === undefined || from === to || reduced.matches || document.hidden) continue;
    const r = { from, to, t0: now, key };
    running.set(key, r);
    roll(node, r, 0);
  }
}

function roll(node, run, elapsed) {
  const cur = node.dataset.cur;
  const a = formatMoney(run.from, cur);
  const b = formatMoney(run.to, cur);
  const up = run.to > run.from;
  const n = Math.max(a.length, b.length);
  const A = a.padStart(n, '\0');
  const B = b.padStart(n, '\0');
  // Wheel of 0–9 three times: from the middle round, a turn may go on into the next or previous round.
  const wheel = (d) => `<span class="odo-col"><span class="odo-ph">${d}</span><span class="odo-wheel">${'0123456789'.repeat(3).split('').map((x) => `<span>${x}</span>`).join('')}</span></span>`;
  const cols = [];
  let markup = '';
  for (let i = 0; i < n; i++) {
    const o = A[i];
    const c = B[i];
    if (o === c) {
      markup += o;
      continue;
    }
    if (isDigit(c) || (c === '\0' && isDigit(o))) {
      const d0 = isDigit(o) ? Number(o) : 0;
      const d1 = isDigit(c) ? Number(c) : 0;
      let i1 = 10 + d1;
      if (up && d1 < d0) i1 += 10;
      if (!up && d1 > d0) i1 -= 10;
      cols.push({ wheel: [10 + d0, i1], enter: !isDigit(o), leave: c === '\0' });
      markup += wheel(isDigit(c) ? c : o);
    } else {
      // Another character (a thousands point coming or going).
      const ch = c === '\0' ? o : c;
      cols.push({ enter: o === '\0' || !isDigit(o), leave: c === '\0' });
      markup += `<span class="odo-col">${ch}</span>`;
    }
  }
  node.innerHTML = `<span class="odo" aria-hidden="true">${markup}</span><span class="odo-sr">${b}</span>`;
  const opts = { duration: DUR, easing: SPRING, fill: 'both' };
  const anims = [];
  for (const [j, el] of [...node.querySelectorAll('.odo-col')].entries()) {
    const c = cols[j];
    if (c.wheel) {
      const [i0, i1] = c.wheel;
      const y = (k) => `translateY(${(-k * 100) / 30}%)`;
      anims.push(el.lastChild.animate([{ transform: y(i0) }, { transform: y(i1) }], opts));
    }
    if (c.enter || c.leave) {
      const w = `${el.getBoundingClientRect().width}px`;
      const shown = { width: w, opacity: 1 };
      const gone = { width: '0px', opacity: 0 };
      anims.push(el.animate(c.leave ? [shown, gone] : [gone, shown], opts));
    }
  }
  for (const x of anims) x.currentTime = elapsed;
  setTimeout(() => {
    if (running.get(run.key) === run) running.delete(run.key);
    if (node.isConnected && node.querySelector('.odo')) node.textContent = b;
  }, DUR - elapsed + 30);
}

/** Grow a large amount input with its content, so currency chip and number stay centred. */
export function autosize(input) {
  const fit = () => {
    const n = (input.value || input.placeholder).length;
    input.style.width = `${Math.max(3, n) * 0.6 + 0.2}em`;
  };
  input.addEventListener('input', fit);
  fit();
}
