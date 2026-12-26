// The settings of my account, a page each: name, password, payment details. "Fertig" saves and goes back.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { store } from '../store.js';
import { back } from '../router.js';
import { toast } from '../ui/toast.js';
import { busy } from '../ui/busy.js';
import { formatIban, iban, paypalName } from '../core/pay.js';

const field = (label, name, attrs) => html`
  <li><label class="edit-field"><span class="sub">${label}</span><input class="field-plain" name="${name}" ${attrs}></label></li>`;

/**
 * A page with a few fields. `fields()`: their html; `ready(values, first)`: whether "Fertig" can be tapped; `save(values)`
 * throws an Error with `field` (what to correct) or the server's answer; `mount(form)`: more behaviour.
 */
const page = ({ title, fields, note = '', ready, save, saved = '', mount }) => ({
  render() {
    if (!store.user()) return '';
    return html`
      <form class="screen edit-page" novalidate>
        <header class="bar edit-bar">
          <a class="icon-btn" href="/profil" data-back="/profil" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">${title}</h2>
          <button class="link strong" type="submit" disabled>Fertig</button>
        </header>
        <ul class="list card">${fields()}</ul>
        <p class="edit-note bad" role="alert" hidden></p>
        ${note ? html`<p class="edit-note">${note}</p>` : ''}
      </form>`;
  },
  mount(root) {
    const form = root.querySelector('form');
    if (!form) return;
    const submit = form.querySelector('[type=submit]');
    const error = form.querySelector('.edit-note.bad');
    const values = () => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]));
    const first = values();
    let gone = false;
    const check = () => (submit.disabled = !ready(values(), first));
    form.addEventListener('input', () => {
      error.hidden = true;
      check();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(submit, async () => {
        try {
          await save(values());
        } catch (err) {
          if (gone) return;
          error.textContent = err.field || err.status ? err.message : 'Keine Verbindung';
          error.hidden = false;
          if (err.field) form.elements.namedItem(err.field).focus();
          return;
        }
        if (saved) toast(saved);
        if (!gone) back('/profil');
      });
    });
    mount?.(form);
    // With a keyboard at hand start typing right away (a phone opens its own only on a tap).
    if (matchMedia('(pointer: fine)').matches) form.querySelector('.field-plain').focus();
    return () => (gone = true);
  },
});

const wrong = (field, message) => Object.assign(new Error(message), { field });

export const namePage = page({
  title: 'Name',
  fields: () => html`<li><label class="edit-field single"><input class="field-plain" name="name" aria-label="Name" value="${store.user().name}" autocomplete="name" maxlength="40" enterkeyhint="done"></label></li>`,
  ready: (v, first) => !!v.name.trim() && v.name.trim() !== first.name,
  save: (v) => store.updateMe({ name: v.name.trim() }),
});

export const passwordPage = page({
  title: 'Passwort',
  fields: () => html`
    <input class="vh" type="email" name="username" autocomplete="username" value="${store.loginEmail()}" tabindex="-1" aria-hidden="true">
    ${field('Aktuelles Passwort', 'old', html`type="password" autocomplete="current-password" enterkeyhint="next"`)}
    ${field('Neues Passwort', 'password', html`type="password" autocomplete="new-password" enterkeyhint="next"`)}
    ${field('Neues Passwort wiederholen', 'repeat', html`type="password" autocomplete="new-password" enterkeyhint="done"`)}`,
  note: 'Mindestens 8 Zeichen',
  ready: (v) => !!v.old && v.password.length >= 8 && !!v.repeat,
  async save(v) {
    if (v.repeat !== v.password) throw wrong('repeat', 'Die neuen Passwörter sind verschieden');
    await store.changePassword(v.old, v.password);
  },
  saved: 'Passwort geändert',
});

/** Shown to the members of my groups when they owe me (ui/settle.js). */
export const payPage = page({
  title: 'Zahlungsdaten',
  fields: () => html`
    ${field('PayPal.me-Name', 'paypal', html`value="${store.user().paypal ?? ''}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"`)}
    ${field('IBAN', 'iban', html`value="${store.user().iban ? formatIban(store.user().iban) : ''}" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="done"`)}`,
  note: 'Sichtbar für deine Gruppen',
  ready: (v, first) => v.paypal.trim() !== first.paypal || v.iban.replace(/\s/g, '') !== first.iban.replace(/\s/g, ''),
  async save(v) {
    const paypal = paypalName(v.paypal);
    const account = iban(v.iban);
    if (paypal === false) throw wrong('paypal', 'PayPal.me-Name prüfen');
    if (account === false) throw wrong('iban', 'IBAN prüfen');
    await store.updateMe({ paypal, iban: account });
  },
  saved: 'Gespeichert',
  mount(form) {
    const input = form.elements.namedItem('iban');
    input.addEventListener('blur', () => {
      const ok = iban(input.value);
      if (ok) input.value = formatIban(ok);
    });
  },
});
