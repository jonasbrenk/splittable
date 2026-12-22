// Hashing for accounts. Passwords: PBKDF2-SHA-256 with a per-user salt.
// E-mails: HMAC-SHA-256 with a server secret, so they can be looked up but are never stored readable.

const enc = new TextEncoder();
export const PBKDF2_ITERATIONS = 100_000; // the maximum Workers allows

export const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
// Recovery codes: 20 characters without look-alikes (Crockford's base 32), 100 bits: nothing to guess.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const recoveryCode = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => ALPHABET[b & 31]).join('').replace(/(.{5})(?=.)/g, '$1-');
/** As typed by hand: any case, with or without dashes, O for 0, I or L for 1. */
export const plainCode = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

export const randomId = () => hex(crypto.getRandomValues(new Uint8Array(10)));
export const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export async function hmac(secret, s) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(s)));
}

export async function hashPassword(password, saltHex = hex(crypto.getRandomValues(new Uint8Array(16))), iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(saltHex.match(/../g), (h) => parseInt(h, 16));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return { hash: hex(bits), salt: saltHex, iterations };
}

/** Constant-time comparison of two hex strings. */
export function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
