// Add / edit an expense. Full-screen sheet.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, catTile, dayLabel, shortDate, shortName } from '../ui/bits.js';
import { formatMoney, formatAmount, parseAmount, currencySymbol } from '../core/money.js';
import { checkSplit, recentGroups, splitShares } from '../core/split.js';
import { suggestCategory, category } from '../core/categories.js';
import { getRate, latestRate } from '../core/rates.js';
import { today } from '../core/expense.js';
import { store } from '../store.js';
import { back } from '../router.js';
import { openSheet } from '../ui/sheet.js';
import { confirmDanger } from '../ui/confirm.js';
import { pickMember, pickCategory, pickCurrency, promptText } from '../ui/pickers.js';
import { pickPhoto } from '../ui/photo.js';
import { openPhoto } from '../ui/viewer.js';
import { notFound } from './group.js';
import { autosize } from '../ui/motion.js';

const MODES = [
  ['equal', '='],
  ['exact', '1,23'],
  ['percent', '%'],
  ['shares', '×'],
];
const MODE_TITLE = { equal: 'Gleich', exact: 'Beträge', percent: 'Prozent', shares: 'Anteile' };
const MODE_CHIP = { exact: 'nach Beträgen', percent: 'nach Prozent', shares: 'nach Anteilen' };

const draftKey = (gid, eid) => `sf-draft-${gid}-${eid ?? 'new'}`;

function initialDraft(g, e) {
  const me = store.me(g.id);
  const active = g.members.filter((m) => !m.archived);
  const all = Object.fromEntries(active.map((m) => [m.id, 1]));
  const values = { equal: { ...all }, exact: {}, percent: {}, shares: { ...all } };
  if (!e) {
    // New expenses start in the group's default currency for expenses (e.g. the local one on a trip).
    const currency = g.payCurrency || g.currency;
    return {
      title: '', category: null, categoryTouched: false, amountText: '', currency, rate: latestRate(currency, g.currency),
      date: today(), paidBy: me ?? active[0].id, mode: 'equal', values, note: '', photo: null,
    };
  }
  values[e.split.mode] = { ...e.split.values };
  return {
    title: e.title, category: e.category, categoryTouched: true, amountText: formatAmount(e.amount),
    currency: e.currency, rate: e.rate, date: e.date, paidBy: e.paidBy, mode: e.split.mode, values,
    note: e.note ?? '', photo: e.photo ?? null,
  };
}

function splitLabel(g, d) {
  if (d.mode !== 'equal') return MODE_CHIP[d.mode];
  const ids = Object.keys(d.values.equal).filter((id) => d.values.equal[id] > 0);
  const active = g.members.filter((m) => !m.archived);
  if (ids.length === active.length) return 'gleich auf alle';
  if (ids.length === 1) return `nur auf ${ids[0] === store.me(g.id) ? 'dich' : shortName(g, ids[0])}`;
  return `gleich auf ${ids.length}`;
}

function validity(d) {
  const amount = parseAmount(d.amountText);
  const split = { mode: d.mode, values: d.values[d.mode] };
  const s = amount ? checkSplit(amount, split) : { ok: false };
  return {
    amount,
    split,
    splitOk: s.ok,
    ok: !!amount && d.title.trim() !== '' && s.ok,
  };
}

/* ---------- split sheet ---------- */

function splitSheet(g, d, onChange) {
  const me = store.me(g.id);
  const members = g.members.filter((m) => !m.archived || Object.keys(d.values[d.mode]).includes(m.id));
  const amount = parseAmount(d.amountText) ?? 0;
  const cur = d.currency;
  const nm = (m) => (m.id === me ? 'Du' : shortName(g, m.id));
  const recent = recentGroups(g.expenses, me, g.members.filter((m) => !m.archived).map((m) => m.id));
  const chosen = () => Object.keys(d.values.equal).filter((id) => d.values.equal[id] > 0);
  const same = (ids) => ids.length === chosen().length && ids.every((id) => d.values.equal[id] > 0);
  const label = (ids) => {
    const names = [...ids].sort((a, b) => (b === me) - (a === me)).map((id) => (id === me ? 'Du' : shortName(g, id)));
    return names.length > 3 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
  };

  const rowsFor = (mode) => {
    const v = d.values[mode];
    return members.map((m) => {
      let end;
      if (mode === 'equal') end = html`<span class="split-share" data-share="${m.id}"></span><span class="tick ${v[m.id] ? 'on' : ''}">${icon('check')}</span>`;
      if (mode === 'exact') end = html`<span class="field-inline"><input inputmode="decimal" placeholder="0,00" data-id="${m.id}" value="${v[m.id] ? formatAmount(v[m.id]) : ''}"><span class="unit">${currencySymbol(cur)}</span></span>`;
      if (mode === 'percent') end = html`<span class="field-inline"><input inputmode="decimal" placeholder="0" data-id="${m.id}" value="${v[m.id] ? String(v[m.id]).replace('.', ',') : ''}"><span class="unit">%</span></span>`;
      if (mode === 'shares') end = html`<span class="split-share" data-share="${m.id}"></span><span class="stepper"><button data-step="-1" data-id="${m.id}" aria-label="weniger">−</button><span data-count-of="${m.id}">${v[m.id] ?? 0}</span><button data-step="1" data-id="${m.id}" aria-label="mehr">+</button></span>`;
      const tag = mode === 'equal' ? 'button' : 'div';
      return html`<li><${tag} class="row split-row" data-toggle="${mode === 'equal' ? m.id : ''}">${avatar(m)}<span class="row-main row-title">${nm(m)}</span>${end}</${tag}></li>`;
    });
  };

  const body = html`
    <div class="segmented split-modes" style="--i:${MODES.findIndex(([m]) => m === d.mode)}">
      <span class="segmented-thumb"></span>
      ${MODES.map(([m, label]) => html`<button data-mode="${m}" aria-selected="${m === d.mode}" aria-label="${MODE_TITLE[m]}">${label}</button>`)}
    </div>
    ${recent.length ? html`<div class="split-recent">${recent.map((ids, i) => html`<button class="chip soft" data-recent="${i}">${label(ids)}</button>`)}</div>` : ''}
    <ul class="list split-list"></ul>
    <div class="split-foot"></div>`;

  return openSheet({
    title: 'Aufteilung',
    done: 'Fertig',
    cls: 'tall',
    body,
    mount(node) {
      const list = node.querySelector('.split-list');
      const foot = node.querySelector('.split-foot');
      const seg = node.querySelector('.split-modes');

      const update = () => {
        node.querySelectorAll('[data-recent]').forEach((b) => b.classList.toggle('on', same(recent[b.dataset.recent])));
        const v = d.values[d.mode];
        const check = checkSplit(amount, { mode: d.mode, values: v });
        let text;
        let ok = check.ok;
        if (d.mode === 'exact') text = check.left === 0 ? `${formatMoney(amount, cur)} verteilt` : check.left > 0 ? `Noch ${formatMoney(check.left, cur)} offen` : `${formatMoney(-check.left, cur)} zu viel`;
        else if (d.mode === 'percent') text = check.left === 0 ? '100 % verteilt' : check.left > 0 ? `Noch ${String(check.left).replace('.', ',')} % offen` : `${String(-check.left).replace('.', ',')} % zu viel`;
        else {
          const n = Object.values(v).filter((x) => x > 0).length;
          text = n ? (d.mode === 'equal' ? `${formatMoney(Math.floor(amount / n), cur)} pro Person` : `${Object.values(v).reduce((a, b) => a + b, 0)} Anteile`) : 'Niemand ausgewählt';
          ok = n > 0;
        }
        foot.textContent = amount ? text : 'Betrag fehlt';
        foot.classList.toggle('bad', !!amount && !ok);
        foot.classList.toggle('good', !!amount && ok);
        if ((d.mode === 'equal' || d.mode === 'shares') && amount) {
          const shares = ok ? splitShares(amount, { mode: d.mode, values: v }) : {};
          node.querySelectorAll('[data-share]').forEach((s) => {
            s.textContent = shares[s.dataset.share] ? formatMoney(shares[s.dataset.share], cur) : '';
          });
        }
        onChange();
      };

      const renderList = () => {
        node.querySelector('.split-recent')?.toggleAttribute('hidden', d.mode !== 'equal');
        list.innerHTML = html`${rowsFor(d.mode)}`;
        seg.style.setProperty('--i', MODES.findIndex(([m]) => m === d.mode));
        seg.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === d.mode));
        update();
      };

      seg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mode]');
        if (!b) return;
        d.mode = b.dataset.mode;
        renderList();
      });

      // Who it was lately split among: a tap picks them, another one everybody again.
      node.querySelector('.split-recent')?.addEventListener('click', (e) => {
        const ids = recent[e.target.closest('[data-recent]')?.dataset.recent];
        if (!ids) return;
        const all = same(ids);
        d.values.equal = Object.fromEntries(members.map((m) => [m.id, !m.archived && (all || ids.includes(m.id)) ? 1 : 0]));
        renderList();
      });

      list.addEventListener('click', (e) => {
        const t = e.target.closest('[data-toggle]');
        if (t?.dataset.toggle) {
          const v = d.values.equal;
          v[t.dataset.toggle] = v[t.dataset.toggle] ? 0 : 1;
          t.querySelector('.tick').classList.toggle('on', !!v[t.dataset.toggle]);
          update();
        }
        const s = e.target.closest('[data-step]');
        if (s) {
          const v = d.values.shares;
          v[s.dataset.id] = Math.max(0, (v[s.dataset.id] ?? 0) + Number(s.dataset.step));
          list.querySelector(`[data-count-of="${s.dataset.id}"]`).textContent = v[s.dataset.id];
          update();
        }
      });

      list.addEventListener('input', (e) => {
        const id = e.target.dataset.id;
        if (!id) return;
        if (d.mode === 'exact') d.values.exact[id] = parseAmount(e.target.value) ?? 0;
        if (d.mode === 'percent') d.values.percent[id] = Number(e.target.value.replace(',', '.')) || 0;
        update();
      });

      renderList();
    },
  });
}

/* ---------- view ---------- */

export default {
  kind: 'sheet',
  render({ params }) {
    const g = store.group(params.id);
    const e = params.eid ? store.expense(g ?? { expenses: [] }, params.eid) : null;
    if (!g || (params.eid && !e)) return notFound;
    return html`
      <div class="screen sheet-screen expense-form">
        <header class="bar sheet-bar">
          <button class="icon-btn" data-back="/g/${g.id}" aria-label="Abbrechen">${icon('close')}</button>
          <h2 class="bar-title">${e ? 'Bearbeiten' : 'Neue Ausgabe'}</h2>
          <button class="icon-btn filled save" data-save aria-label="Speichern" disabled>${icon('check')}</button>
        </header>
        <div class="form"></div>
      </div>`;
  },

  mount(root, { params }) {
    const g = store.group(params.id);
    if (!g) return;
    const existing = params.eid ? store.expense(g, params.eid) : null;
    if (params.eid && !existing) return;
    const key = draftKey(g.id, params.eid);
    const d = JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? initialDraft(g, existing);
    const me = store.me(g.id);
    const form = root.querySelector('.form');
    const save = root.querySelector('[data-save]');

    const persist = () => sessionStorage.setItem(key, JSON.stringify(d));

    const refreshState = () => {
      const v = validity(d);
      save.disabled = !v.ok;
      const chip = form.querySelector('[data-split]');
      if (chip) {
        chip.textContent = splitLabel(g, d);
        chip.classList.toggle('bad', !!v.amount && !v.splitOk);
      }
      const fx = form.querySelector('.fx-line');
      if (fx) {
        // Only to show: the server books it at the rate of its day (offline it is noted until then).
        fx.hidden = d.currency === g.currency || !d.rate;
        if (!fx.hidden) fx.querySelector('span').textContent = `≈ ${v.amount ? formatMoney(Math.round(v.amount * d.rate), g.currency) : '–'}`;
      }
      persist();
    };

    const renderForm = () => {
      const payer = d.paidBy === me ? 'dir' : shortName(g, d.paidBy);
      form.innerHTML = html`
        <div class="amount-hero">
          <button class="cur-chip" data-cur>${d.currency}</button>
          <input class="amount-input" inputmode="decimal" placeholder="0,00" value="${d.amountText}" aria-label="Betrag" autocomplete="off">
        </div>
        <p class="fx-line" hidden><span></span></p>
        <div class="title-row">
          <button class="cat-btn" data-cat aria-label="Kategorie: ${category(d.category ?? 'other').name}">${catTile(d.category ?? 'other')}</button>
          <input class="title-input" placeholder="Wofür?" value="${d.title}" enterkeyhint="done" autocomplete="off" aria-label="Beschreibung">
        </div>
        <p class="sentence">
          Von <button class="chip" data-payer>${payer}</button> bezahlt,
          <button class="chip" data-split></button> geteilt
        </p>
        <div class="meta-row">
          <label class="chip soft date-chip">${icon('calendar')}<span>${d.date === today() ? 'Heute' : dayLabel(d.date) === 'Gestern' ? 'Gestern' : shortDate(d.date)}</span>
            <input type="date" value="${d.date}" max="${today()}" aria-label="Datum">
          </label>
          ${d.note ? '' : html`<button class="chip soft" data-note>${icon('note')}<span>Notiz</span></button>`}
          ${d.photo ? '' : html`<button class="chip soft" data-photo>${icon('camera')}<span>Beleg</span></button>`}
        </div>
        ${d.note || d.photo
          ? html`<div class="attach ${d.note && d.photo ? 'both' : ''}">
              ${d.note
                ? html`<button type="button" class="attach-note" data-note>
                    <span class="attach-label">${icon('note')}Notiz</span>
                    <span class="attach-text">${d.note}</span>
                  </button>`
                : ''}
              ${d.photo
                ? html`<button type="button" class="attach-photo" data-photo-view aria-label="Beleg ansehen">
                    <img src="${d.photo}" alt="">
                    <span class="attach-badge">${icon('camera')}Beleg</span>
                  </button>`
                : ''}
            </div>`
          : ''}`;
      wire();
      refreshState();
    };

    const wire = () => {
      const amountInput = form.querySelector('.amount-input');
      autosize(amountInput);
      const titleInput = form.querySelector('.title-input');
      amountInput.addEventListener('input', () => {
        d.amountText = amountInput.value;
        refreshState();
      });
      titleInput.addEventListener('input', () => {
        d.title = titleInput.value;
        if (!d.categoryTouched) {
          const s = suggestCategory(d.title);
          if (s !== d.category) {
            d.category = s;
            const btn = form.querySelector('[data-cat]');
            btn.innerHTML = catTile(s ?? 'other');
            btn.classList.remove('pop');
            void btn.offsetWidth;
            btn.classList.add('pop');
          }
        }
        refreshState();
      });
      titleInput.addEventListener('keydown', (e) => e.key === 'Enter' && titleInput.blur());

      form.querySelector('[data-cat]').addEventListener('click', async () => {
        const c = await pickCategory(d.category);
        if (c) {
          d.category = c;
          d.categoryTouched = true;
          renderForm();
        }
      });
      form.querySelector('[data-cur]').addEventListener('click', async () => {
        const c = await pickCurrency(d.currency, g.currency);
        if (c && c !== d.currency) {
          d.currency = c;
          d.rate = await getRate(c, g.currency, d.date);
          renderForm();
        }
      });
      form.querySelector('[data-payer]').addEventListener('click', async () => {
        const id = await pickMember(g.members.filter((m) => !m.archived), d.paidBy, 'Bezahlt von', (m) => (m.id === me ? 'Du' : m.name));
        if (id) {
          d.paidBy = id;
          renderForm();
        }
      });
      form.querySelector('[data-split]').addEventListener('click', async () => {
        await splitSheet(g, d, refreshState);
        refreshState();
      });
      form.querySelectorAll('[data-note]').forEach((b) =>
        b.addEventListener('click', async () => {
          const t = await promptText({ title: 'Notiz', value: d.note, placeholder: 'Notiz' });
          if (t !== undefined) {
            d.note = t;
            renderForm();
          }
        }),
      );
      form.querySelector('[data-photo]')?.addEventListener('click', async () => {
        const p = await pickPhoto({ max: 1400, quality: 0.7 });
        if (p) {
          d.photo = p;
          renderForm();
        }
      });
      form.querySelector('[data-photo-view]')?.addEventListener('click', async () => {
        if ((await openPhoto(d.photo, { remove: true })) === 'remove' && (await confirmDanger({ title: 'Beleg entfernen?', ok: 'Entfernen' }))) {
          d.photo = null;
          renderForm();
        }
      });
      form.querySelector('input[type=date]').addEventListener('change', async (e) => {
        if (e.target.value) {
          d.date = e.target.value;
          // Each expense uses the rate of its day (the server puts in the exact one when it gets the entry).
          if (d.currency !== g.currency) d.rate = (await getRate(d.currency, g.currency, d.date)) ?? d.rate;
          renderForm();
        }
      });
    };

    save.addEventListener('click', () => {
      const v = validity(d);
      if (!v.ok) return;
      const e = store.saveExpense(g.id, {
        id: existing?.id,
        title: d.title,
        category: d.category ?? 'other',
        amount: v.amount,
        currency: d.currency,
        // In another currency: the rate it was booked with when currency and date stay, else a new one (store.js).
        ...(d.currency === g.currency
          ? { rate: 1 }
          : existing && existing.currency === d.currency && existing.date === d.date && !existing.pending
            ? { rate: existing.rate, ...(existing.rateDate ? { rateDate: existing.rateDate } : {}) }
            : { rate: null }),
        date: d.date,
        paidBy: d.paidBy,
        split: v.split,
        note: d.note,
        photo: d.photo,
      });
      sessionStorage.removeItem(key);
      sessionStorage.setItem('sf-flash', e.id);
      back(`/g/${g.id}`);
    });

    root.querySelector('[data-back]').addEventListener('click', () => sessionStorage.removeItem(key), { capture: true });

    renderForm();
    // The rate of the day for the "≈" line (only to show).
    if (d.currency !== g.currency) {
      getRate(d.currency, g.currency, d.date)
        .catch(() => null)
        .then((r) => {
          if (r && d.currency !== g.currency) {
            d.rate = r;
            refreshState();
          }
        });
    }
  },
};
