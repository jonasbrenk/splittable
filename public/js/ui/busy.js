// A button that starts something slow (share sheet, update check): a spinner at once, and a second tap meanwhile
// does nothing. `work` is called right in the tap (iOS allows the share sheet only there).
export async function busy(el, work) {
  if (el.classList.contains('busy')) return;
  el.classList.add('busy');
  el.setAttribute('aria-busy', 'true');
  try {
    return await work();
  } finally {
    el.classList.remove('busy');
    el.removeAttribute('aria-busy');
  }
}
