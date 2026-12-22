// Push notifications on this device (iPhone: only in the installed app, iOS 16.4+). The server keeps one
// subscription per device and account (src/accounts.js); what is sent is decided there (src/notify.js).
import { api } from './api.js';
import { navigate } from './router.js';

export const pushSupported = () => 'PushManager' in window && 'serviceWorker' in navigator && 'Notification' in window;

/** The service worker's registration, or null (none yet, or not used, e.g. on localhost). */
const registration = async () => (await navigator.serviceWorker.getRegistration()) ?? null;
const subscription = async () => (await (await registration())?.pushManager.getSubscription()) ?? null;

const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
const sameKey = (a, b) => a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

const WAIT = 10_000; // bad network: give up after this, so the switch never hangs

const send = (sub) => api('/push', { method: 'POST', body: sub.toJSON(), timeout: WAIT });

/** `promise`, or a TypeError (like offline) after `ms`. */
const within = (promise, ms = WAIT) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new TypeError('timeout')), ms))]);

/** On for this device and account: allowed, and subscribed. */
export async function pushEnabled() {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  return !!(await subscription());
}

/**
 * Asks for permission (call right in a tap) and subscribes. Throws PushError ('denied' | 'unsupported'), or a TypeError
 * when offline or too slow.
 */
export async function enablePush() {
  if ((await Notification.requestPermission()) !== 'granted') throw new PushError('denied');
  const reg = await registration();
  if (!reg) throw new PushError('unsupported');
  const { key } = await api('/push/key', { timeout: WAIT });
  const old = await reg.pushManager.getSubscription();
  if (old && !sameKey(old.options.applicationServerKey, bytes(key))) await old.unsubscribe();
  const sub = (await reg.pushManager.getSubscription()) ?? (await within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) })));
  await send(sub);
}

export class PushError extends Error {}

/** Off for this device (also before signing out, so the next account does not get them). */
export async function disablePush() {
  if (!pushSupported()) return;
  const sub = await subscription().catch(() => null);
  if (!sub) return;
  await api('/push', { method: 'DELETE', body: { endpoint: sub.endpoint }, timeout: WAIT }).catch(() => {}); // the server drops it anyway once the push service says it ended
  await sub.unsubscribe().catch(() => {});
}

/** Taps on a message open the group in the running app. */
export function startPush() {
  if (!pushSupported()) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'open' && typeof e.data.path === 'string' && e.data.path.startsWith('/')) navigate(e.data.path);
  });
}

/** After start or sign-in: this device's subscription belongs to the signed-in account (the server may also have
 * dropped it). */
export async function claimPush() {
  try {
    if (await pushEnabled()) await send(await subscription());
  } catch {
    /* offline: next start */
  }
}
