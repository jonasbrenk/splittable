// Switches that save something. Render with switchAttrs, wire with quickSwitch or savedSwitch.
// - The position the user chose is kept here (keyed) until saved, so a re-render in between (the store changed,
//   e.g. an answer from the server) shows that position, never the old one.
// - The element itself survives re-renders (data-keep, see router.js), so its animation is never cut.
import { raw } from './html.js';

const intents = new Map(); // key → position chosen, not yet saved (quick switches)
const flights = new Map(); // key → { want, saved, running } (switches saved over the network)
const timers = new Map();

/** Attributes for <input type="checkbox">: its position (the chosen one until saved) and, while saving, the spinner. */
export function switchAttrs(key, saved) {
  const f = flights.get(key);
  const on = f ? f.want : intents.has(key) ? intents.get(key) : saved;
  return raw(`data-switch="${key}" data-keep="switch-${key}" ${on ? 'checked' : ''} class="switch ${f ? 'saving' : ''}"`);
}

const input = (root, key) => root.querySelector(`[data-switch="${key}"]`);

/**
 * Saved on the device and synced in the background (store): `done(on)` right away (e.g. a toast); `save(on)` a moment
 * later, only for the last position when flipped quickly.
 */
export function quickSwitch(root, key, { save, done }) {
  const el = input(root, key);
  if (!el) return;
  // A property, not addEventListener: the element is kept across re-renders and wired again each time.
  el.onchange = () => {
    const on = el.checked;
    intents.set(key, on);
    done?.(on);
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        intents.delete(key);
        save(on);
      }, 320),
    );
  };
}

/**
 * Saved over the network (needs it, can fail): a spinner in the knob until saved; it can be flipped again meanwhile,
 * the last position is saved. `save(on)` resolves once saved (throws to fail; the first call runs right in the tap,
 * as permission prompts need); `done(on)` after the last one; `failed(err)` when it went back. `saved()`: the
 * position saved now.
 */
export function savedSwitch(root, key, { saved, save, done, failed }) {
  const el = input(root, key);
  if (!el) return;
  el.onchange = () => {
    const f = flights.get(key) ?? { saved: saved(), running: false };
    f.want = el.checked;
    flights.set(key, f);
    if (!f.running) run(key, f, { save, done, failed });
    show(key);
  };
}

/** The switch as it is in the page now. */
function show(key) {
  const el = input(document, key);
  if (!el) return;
  const f = flights.get(key);
  el.classList.toggle('saving', !!f);
  if (f) el.checked = f.want;
}

async function run(key, f, { save, done, failed }) {
  f.running = true;
  try {
    while (f.want !== f.saved) {
      const target = f.want;
      await save(target);
      f.saved = target;
    }
    flights.delete(key);
    show(key);
    done?.(f.saved);
  } catch (err) {
    flights.delete(key);
    const el = input(document, key);
    if (el) {
      el.classList.remove('saving');
      el.checked = f.saved;
    }
    failed?.(err);
  }
}
