// Create a group. Full-screen sheet.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, groupTile } from '../ui/bits.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
import { pickEmoji, pickCurrency, pickMember } from '../ui/pickers.js';
import { readSplitwise, toEntries } from '../core/csv.js';
import { getRate } from '../core/rates.js';
import { toast } from '../ui/toast.js';
import { pickPhoto } from '../ui/photo.js';
import { swatches } from './settings.js';

const COLORS = ['terracotta', 'ocean', 'forest', 'plum', 'sun', 'rose', 'teal'];

export default {
  kind: 'sheet',
  render() {
    return html`
      <div class="screen sheet-screen new-group">
        <header class="bar sheet-bar">
          <button class="icon-btn" data-back="/" aria-label="Abbrechen">${icon('close')}</button>
          <h2 class="bar-title">Neue Gruppe</h2>
          <button class="icon-btn filled save" data-save aria-label="Erstellen" disabled>${icon('check')}</button>
        </header>
        <div class="form"></div>
      </div>`;
  },

  mount(root) {
    const d = {
      name: '',
      emoji: '🏖️',
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      photo: null,
      currency: 'EUR',
      others: [],
      imported: null, // { rows, members (names), meName } from a Splitwise CSV
    };
    const form = root.querySelector('.form');
    const save = root.querySelector('[data-save]');
    const valid = () => d.name.trim();

    const render = () => {
      form.innerHTML = html`
        <div class="look">
          <button class="look-tile" data-emoji aria-label="Symbol">${groupTile({ ...d, id: 'new' }, 'xl')}</button>
          <button class="link" data-photo>${icon('camera', 'inline')} Foto</button>
        </div>
        <input class="title-input center" data-name placeholder="Name der Gruppe" value="${d.name}" autocomplete="off" enterkeyhint="next">
        ${swatches(d.color)}
        <ul class="list card">
          ${d.imported
            ? html`<li class="row">${icon('fileIn')}<span class="row-main"><span class="row-title">Aus Splitwise</span><span class="sub">${d.imported.rows.length} Einträge werden übernommen</span></span><button class="icon-btn small" data-import-remove aria-label="Import entfernen">${icon('close')}</button></li>`
            : html`<li><button class="row" data-import>${icon('fileIn')}<span class="row-main"><span class="row-title">Aus Splitwise importieren</span><span class="sub">CSV-Export einer Gruppe</span></span>${icon('chevron', 'row-chevron')}</button></li>`}
          <li><button class="row" data-currency><span class="row-main row-title">Währung</span><span class="row-end sub">${d.currency}</span>${icon('chevron', 'row-chevron')}</button></li>
        </ul>
        <h3 class="section-head">Personen</h3>
        <ul class="list card people">
          <li class="row">${avatar(store.user(), 'sm')}<span class="row-main row-title">${store.user().name}</span><span class="tag">Du</span></li>
          ${d.others.map(
            (n, i) => html`<li class="row">${avatar({ name: n }, 'sm')}<span class="row-main row-title">${n}</span><button class="icon-btn small" data-remove="${i}" aria-label="Entfernen">${icon('close')}</button></li>`,
          )}
          <li class="row"><span class="av sm add">${icon('plus')}</span><form class="grow" data-add-form><input class="field-plain" data-other placeholder="Name hinzufügen" autocomplete="off" enterkeyhint="done"></form></li>
        </ul>`;
      save.disabled = !valid();
      wire();
    };

    const wire = () => {
      const q = (s) => form.querySelector(s);
      q('[data-name]').addEventListener('input', (e) => {
        d.name = e.target.value;
        save.disabled = !valid();
      });
      q('[data-add-form]').addEventListener('submit', (e) => {
        e.preventDefault();
        const v = q('[data-other]').value.trim();
        if (!v) return;
        d.others.push(v);
        render();
        form.querySelector('[data-other]').focus({ preventScroll: true });
      });
      form.querySelectorAll('[data-remove]').forEach((b) =>
        b.addEventListener('click', () => {
          d.others.splice(Number(b.dataset.remove), 1);
          render();
        }),
      );
      form.querySelectorAll('[data-color]').forEach((b) =>
        b.addEventListener('click', () => {
          d.color = b.dataset.color;
          render();
        }),
      );
      q('[data-emoji]').addEventListener('click', async () => {
        const emoji = await pickEmoji(d.emoji);
        if (emoji) {
          d.emoji = emoji;
          d.photo = null;
          render();
        }
      });
      q('[data-photo]').addEventListener('click', async () => {
        const photo = await pickPhoto({ aspect: 4 / 3 });
        if (photo) {
          d.photo = photo;
          render();
        }
      });
      q('[data-import]')?.addEventListener('click', importCsv);
      q('[data-import-remove]')?.addEventListener('click', () => {
        d.imported = null;
        render();
      });
      q('[data-currency]').addEventListener('click', async () => {
        const c = await pickCurrency(d.currency, d.currency);
        if (c) {
          d.currency = c;
          render();
        }
      });
    };

    // Splitwise CSV: people and currency come from the file; the entries are added once the group exists.
    async function importCsv() {
      const file = await new Promise((resolve) => {
        const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.csv,text/csv,text/comma-separated-values' });
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
        input.click();
      });
      if (!file) return;
      let data;
      try {
        data = readSplitwise(await file.text());
      } catch (err) {
        return toast(err.message || 'Datei nicht lesbar', { error: true });
      }
      const me = await pickMember(data.members.map((n) => ({ id: n, name: n })), null, 'Wer bist du davon?');
      if (!me) return;
      d.imported = { ...data, meName: me };
      d.others = data.members.filter((n) => n !== me);
      d.currency = data.currency;
      render();
    }

    async function addImported(g) {
      const im = d.imported;
      // Names from the file → the new group's members (me first, the others by name).
      const ids = { [im.meName]: g.members[0].id };
      for (const m of g.members.slice(1)) if (!(m.name in ids)) ids[m.name] = m.id;
      const { entries, skipped } = toEntries(im.rows, ids);
      const out = [];
      for (const e of entries) {
        if (e.kind === 'expense') {
          if (e.input.currency !== g.currency) e.input.rate = await getRate(e.input.currency, g.currency, e.input.date);
          out.push(e);
        } else {
          // In its own currency, like expenses: the server puts in the rate of its day.
          const rate = e.currency === g.currency ? 1 : await getRate(e.currency, g.currency, e.date);
          out.push({ kind: 'payment', input: { from: e.from, to: e.to, amount: e.amount, currency: e.currency, rate, date: e.date } });
        }
      }
      store.importEntries(g.id, out, 'Splitwise');
      return `${entries.length} Einträge importiert${skipped ? `, ${skipped} ohne Wirkung übersprungen` : ''}`;
    }

    save.addEventListener('click', async () => {
      if (!valid()) return;
      const pending = form.querySelector('[data-other]').value.trim();
      if (pending) d.others.push(pending);
      if (d.imported) {
        // Everyone in the file must be in the group, even if removed from the list meanwhile.
        for (const n of d.imported.members) if (n !== d.imported.meName && !d.others.includes(n)) d.others.push(n);
        // Rates for other currencies are needed before anything is created.
        const foreign = [...new Set(d.imported.rows.filter((r) => r.currency !== d.currency).map((r) => `${r.currency}|${r.date}`))];
        save.disabled = true;
        const rates = await Promise.all(foreign.map((k) => getRate(k.split('|')[0], d.currency, k.split('|')[1]).catch(() => null)));
        save.disabled = false;
        if (rates.some((r) => !r)) return toast('Kurse nicht verfügbar – Verbindung prüfen', { error: true });
      }
      const g = store.createGroup({
        name: d.name.trim(),
        emoji: d.emoji,
        color: d.color,
        photo: d.photo,
        currency: d.currency,
        others: d.others,
      });
      const done = d.imported && (await addImported(g));
      navigate(`/g/${g.id}`, { replace: true, dir: 'down' });
      if (done) toast(done);
    });

    render();
  },
};
