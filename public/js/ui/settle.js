// Settling a debt: record it as paid; my own ones also by PayPal or bank transfer, or remind who owes me.
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { toast } from './toast.js';
import { shareLink } from './share.js';
import { busy } from './busy.js';
import { shortName } from './bits.js';
import { stand } from './offline.js';
import { formatMoney } from '../core/money.js';
import { formatIban, paypalLink } from '../core/pay.js';
import { today } from '../core/expense.js';
import { store } from '../store.js';
import { navigate } from '../router.js';

/** Attributes for a transfer row or line: tapping it opens the sheet (see wireSettle). */
export const settleAttrs = (t) => raw(`data-settle="${t.from}" data-to="${t.to}" data-amount="${t.amount}"`);

/** Opens the sheet for rows with settleAttrs inside `root`. */
export function wireSettle(root, gid) {
  root.querySelectorAll('[data-settle]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.preventDefault();
      const g = store.group(gid);
      if (g) settle(g, { from: b.dataset.settle, to: b.dataset.to, amount: Number(b.dataset.amount) });
    }),
  );
}

function settle(g, t) {
  const me = store.me(g.id);
  const amount = formatMoney(t.amount, g.currency);
  const iOwe = t.from === me;
  const owedMe = t.to === me;
  const other = shortName(g, iOwe ? t.to : t.from);
  const pay = (iOwe && store.member(g, t.to)?.pay) || {};
  let next = null;

  const options = owedMe || Boolean(pay.paypal || pay.iban); // between others: only recording it
  const rows = iOwe
    ? html`
        ${pay.paypal ? html`<li><a class="row" href="${paypalLink(pay.paypal, t.amount, g.currency)}" target="_blank" rel="noopener">${icon('wallet')}<span class="row-main row-title">Mit PayPal zahlen</span>${icon('chevron', 'row-chevron')}</a></li>` : ''}
        ${pay.iban ? html`<li><button class="row" data-iban>${icon('clipboard')}<span class="row-main"><span class="row-title">IBAN kopieren</span><span class="sub mono">${formatIban(pay.iban)}</span></span></button></li>` : ''}`
    : html`<li><button class="row" data-remind>${icon('share')}<span class="row-main row-title">Erinnern</span></button></li>`;

  return openSheet({
    title: iOwe ? `${amount} an ${other}` : owedMe ? `${amount} von ${other}` : `${amount} von ${other} an ${shortName(g, t.to)}`,
    cls: 'settle',
    body: html`
      ${stand(g.id, { alone: true, count: false })}
      ${options ? html`<ul class="list card">${rows}</ul>` : ''}
      <div class="settle-actions">
        <button class="btn primary" data-paid>Als bezahlt eintragen</button>
        <button class="link" data-other>Anderer Betrag</button>
      </div>`,
    mount(node, close) {
      const on = (sel, fn) => node.querySelector(sel)?.addEventListener('click', fn);
      on('[data-iban]', async () => {
        try {
          await navigator.clipboard.writeText(pay.iban);
          toast('IBAN kopiert');
        } catch {
          toast('Kopieren nicht möglich', { error: true });
        }
      });
      on('[data-remind]', (e) => busy(e.currentTarget, () => remind(g, t, other, amount)));
      on('[data-paid]', () => {
        next = 'paid';
        close();
      });
      on('[data-other]', () => {
        next = 'other';
        close();
      });
    },
  }).then(() => {
    if (next === 'paid') {
      // The whole open amount, in the group currency: settled for good (also after a currency change).
      const e = store.addPayment(g.id, { from: t.from, to: t.to, amount: t.amount, date: today(), full: true });
      sessionStorage.setItem('sf-flash', e.id);
      toast(`${amount} erfasst`, { action: 'Rückgängig', onAction: () => store.setDeleted(g.id, e.id, true) });
    } else if (next === 'other') navigate(`/g/${g.id}/zahlung?von=${t.from}&an=${t.to}&betrag=${t.amount}`);
  });
}

/** A short message to whoever owes me, with my PayPal link (or IBAN) when I have one, else the group. */
function remind(g, t, other, amount) {
  const own = store.member(g, t.to)?.pay ?? {};
  const text = `Hi ${other}, kurze Erinnerung: ${amount} für „${g.name}“.${!own.paypal && own.iban ? ` IBAN: ${formatIban(own.iban)}` : ''}`;
  const url = own.paypal ? paypalLink(own.paypal, t.amount, g.currency) : `${location.origin}/g/${g.id}`;
  return shareLink({ text, url, copy: `${text} ${url}`, copied: 'Nachricht kopiert' });
}
