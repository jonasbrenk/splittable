/** When the balances were last complete, in words: "heute, 14:32", "gestern, 18:05", "27. Dez., 18:05". */
export function standText(at, now = new Date()) {
  const d = new Date(at);
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((midnight(now) - midnight(d)) / 864e5);
  const opts = { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) };
  const day = days === 0 ? 'heute' : days === 1 ? 'gestern' : d.toLocaleDateString('de-DE', opts);
  return `${day}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
}
