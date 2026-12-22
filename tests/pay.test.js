import test from 'node:test';
import assert from 'node:assert/strict';
import { formatIban, iban, paypalLink, paypalName } from '../public/js/core/pay.js';

test('pay: PayPal.me names from what people paste', () => {
  for (const s of ['LuisW', 'paypal.me/LuisW', 'https://www.paypal.me/LuisW/', '@LuisW', ' PayPal.Me/LuisW ']) assert.equal(paypalName(s), 'LuisW', s);
  assert.equal(paypalName(''), null);
  assert.equal(paypalName('luis w'), false);
  assert.equal(paypalName('paypal.me/LuisW/20EUR'), false);
});

test('pay: IBAN normalised and check digits verified', () => {
  assert.equal(iban('de89 3704 0044 0532 0130 00'), 'DE89370400440532013000');
  assert.equal(iban('GB82-WEST-1234-5698-7654-32'), 'GB82WEST12345698765432');
  assert.equal(iban('DE89370400440532013001'), false); // one digit off
  assert.equal(iban('DE89'), false);
  assert.equal(iban('   '), null);
  assert.equal(formatIban('DE89370400440532013000'), 'DE89 3704 0044 0532 0130 00');
});

test('pay: PayPal link carries the amount only in currencies PayPal takes', () => {
  assert.equal(paypalLink('LuisW', 8465, 'EUR'), 'https://paypal.me/LuisW/84.65EUR');
  assert.equal(paypalLink('LuisW', 150050, 'JPY'), 'https://paypal.me/LuisW/1501JPY');
  assert.equal(paypalLink('LuisW', 8465, 'PEN'), 'https://paypal.me/LuisW');
});
