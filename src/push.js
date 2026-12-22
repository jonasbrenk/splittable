// Web Push without libraries: VAPID (RFC 8292) and message encryption (RFC 8291, aes128gcm per RFC 8188).
// The VAPID key pair is made once and kept by the Accounts object, so nothing has to be set up.

const enc = new TextEncoder();

/** Only the browsers' push services (Apple, Google, Mozilla, Microsoft): we never send to any other address. */
export function pushService(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}

export const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};

/** A P-256 public key as raw bytes (0x04 ‖ x ‖ y) from its JWK, and back. */
const rawOf = (jwk) => concat([4], unb64url(jwk.x), unb64url(jwk.y));
const jwkOf = (raw, d) => ({ kty: 'EC', crv: 'P-256', x: b64url(raw.slice(1, 33)), y: b64url(raw.slice(33, 65)), ...(d ? { d } : {}), ext: true });

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** A new VAPID key pair: { publicKey: base64url raw (for the app), privateJwk }. */
export async function vapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: b64url(rawOf(jwk)), privateJwk: jwk };
}

/** The Authorization header for a push service (VAPID): a JWT signed with the private key, valid 12 hours. */
export async function vapidAuth(endpoint, { publicKey, privateJwk }, subject) {
  const key = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64url(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)); // raw r ‖ s, as JWS wants
  return `vapid t=${unsigned}.${b64url(sig)}, k=${publicKey}`;
}

/**
 * Encrypts `text` for a subscription ({ p256dh, auth }, base64url) as one aes128gcm record (RFC 8291).
 * `fixed` ({ privateJwk, salt }) only for the test vector; otherwise a new key pair and salt each time.
 */
export async function encrypt(text, { p256dh, auth }, fixed = null) {
  const uaPublic = unb64url(p256dh);
  const ua = await crypto.subtle.importKey('jwk', jwkOf(uaPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  let asPrivate;
  let asPublic;
  if (fixed) {
    asPublic = rawOf(fixed.privateJwk);
    asPrivate = await crypto.subtle.importKey('jwk', fixed.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  } else {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  }
  const salt = fixed ? unb64url(fixed.salt) : crypto.getRandomValues(new Uint8Array(16));
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, asPrivate, 256));
  const ikm = await hkdf(unb64url(auth), secret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), [2])));
  const rs = [0, 0, 16, 0]; // record size 4096
  return concat(salt, rs, [asPublic.length], asPublic, sealed);
}

/**
 * Sends `message` (JSON: title, body, url) to one subscription, with the VAPID header for its push service
 * (vapidAuth). Resolves to 'ok', 'gone' (subscription ended: drop it) or 'failed'.
 */
export async function send(sub, message, authorization) {
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        authorization,
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(24 * 3600),
        urgency: 'normal',
      },
      body: await encrypt(JSON.stringify(message), sub),
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.ok ? 'ok' : 'failed';
  } catch {
    return 'failed';
  }
}
