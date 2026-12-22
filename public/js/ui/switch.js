// A switch whose position is saved over the network (push on/off, a group muted). It moves at once and shows a
// spinner in its knob while saving; it can be flipped again meanwhile and the last position is what gets saved.
// On failure it goes back to the saved position. The state lives here, keyed, so a re-render (e.g. after the store
// changed) shows it unchanged: render with switchAttrs, wire with savedSwitch.
import { raw } from './html.js';

const flights = new Map(); // key → { want, saved }

/** Attributes for the <input class="switch">: its position (the wanted one while saving) and the spinner. */
export function switchAttrs(key, saved) {
  const f = flights.get(key);
  const on = f ? f.want : saved;
  return raw(`data-switch="${key}" ${on ? 'checked' : ''} class="switch ${f ? 'saving' : ''}"`);
}

/**
 * `save(on)` resolves once saved (throws to fail); `done(on)` after the last one, `failed(err)` when it went back.
 * `saved()`: the position saved now.
 */
export function savedSwitch(root, key, { saved, save, done, failed }) {
  const input = root.querySelector(`[data-switch="${key}"]`);
  input?.addEventListener('change', () => {
    const f = flights.get(key) ?? { saved: saved(), running: false };
    f.want = input.checked;
    flights.set(key, f);
    if (!f.running) run(key, f, { save, done, failed });
    show(key);
  });
}

/** The switch as it is in the page now (a re-render may have replaced it). */
function show(key) {
  const input = document.querySelector(`[data-switch="${key}"]`);
  const f = flights.get(key);
  if (!input) return;
  input.classList.toggle('saving', !!f);
  if (f) input.checked = f.want;
}

async function run(key, f, { save, done, failed }) {
  f.running = true;
  try {
    while (f.want !== f.saved) {
      const target = f.want;
      await save(target); // the first call runs right in the tap (permission prompts need that)
      f.saved = target;
    }
    flights.delete(key);
    show(key);
    done?.(f.saved);
  } catch (err) {
    flights.delete(key);
    const input = document.querySelector(`[data-switch="${key}"]`);
    if (input) {
      input.classList.remove('saving');
      input.checked = f.saved;
    }
    failed?.(err);
  }
}
