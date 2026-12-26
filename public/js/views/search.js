// Searching the entries of a group (/g/:id/suche): the field stays in the bar, the hits are below it. What is typed is
// kept in the address, so it is still there after opening an entry and coming back.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { takeKeyboard } from '../ui/sheet.js';
import { matcher } from '../core/search.js';
import { store } from '../store.js';
import { expensesList, notFound } from './group.js';

let caret = null; // where someone was typing when the page was drawn again (live)

export default {
  live: true,
  still: true,
  render({ params, query }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    return html`
      <div class="screen search-page">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}" data-back="/g/${g.id}" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Suche</h2>
          <span class="icon-btn ghost"></span>
          <label class="search">
            ${icon('search')}
            <input type="search" placeholder="Titel, Person, Betrag …" value="${query.get('q') ?? ''}" maxlength="60" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Ausgaben durchsuchen">
            <button type="button" class="search-clear" aria-label="Suche leeren">${icon('close')}</button>
          </label>
        </header>
        ${expensesList(g, store.me(g.id))}
        <p class="empty no-hits" hidden>Nichts gefunden</p>
      </div>`;
  },
  mount(root, { params }) {
    const g = store.group(params.id);
    if (!g) return;
    const input = root.querySelector('.search input');
    const me = store.me(g.id);
    const names = Object.fromEntries(g.members.map((m) => [m.id, m.id === me ? `Du ${m.name}` : m.name]));
    const entries = new Map(g.expenses.map((e) => [e.id, e]));
    const days = [...root.querySelectorAll('.day')].map((day) => ({ day, rows: [...day.querySelectorAll('[data-id]')] }));

    // In place, so the keyboard stays open.
    const filter = () => {
      const fits = matcher(input.value, (id) => names[id] ?? '');
      for (const { day, rows } of days) {
        for (const row of rows) row.hidden = !fits(entries.get(row.dataset.id));
        day.hidden = rows.every((row) => row.hidden);
      }
      root.querySelector('.no-hits').hidden = !days.length || days.some(({ day }) => !day.hidden);
    };
    filter();

    if (caret !== null) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(caret, caret);
      caret = null;
    } else takeKeyboard(input);

    input.addEventListener('input', () => {
      const q = input.value.trim();
      history.replaceState(history.state, '', location.pathname + (q ? `?q=${encodeURIComponent(q)}` : ''));
      filter();
      scrollTo(0, 0);
    });
    input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());

    const path = location.pathname;
    return () => {
      if (location.pathname === path && document.activeElement === input) caret = input.selectionStart;
    };
  },
};
