import test from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, vapidAuth, vapidKeys, b64url, unb64url } from '../src/push.js';

test('push: encryption matches the example of RFC 8291 (appendix A)', async () => {
  const asPublic = unb64url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const privateJwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: b64url(asPublic.slice(1, 33)), y: b64url(asPublic.slice(33)) };
  const body = await encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { privateJwk, salt: 'DGv6ra1nlYgDCS1FRnbzlw' });
  assert.equal(
    b64url(body),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

test('push: VAPID header is a JWT for the push service, signed by our key', async () => {
  const keys = await vapidKeys();
  const header = await vapidAuth('https://web.push.apple.com/abc', keys, 'https://app.test');
  const [, t, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, keys.publicKey);
  const [h, p, s] = t.split('.');
  const claims = JSON.parse(new TextDecoder().decode(unb64url(p)));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, 'https://app.test');
  assert.ok(claims.exp > Date.now() / 1000);
  const raw = unb64url(k);
  const pub = await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, unb64url(s), new TextEncoder().encode(`${h}.${p}`)));
});
