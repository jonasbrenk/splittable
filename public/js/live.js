// Live updates: one WebSocket per group (to its Durable Object) while the app is visible. The server only says
// "version n"; the app then syncs as usual, so nothing new is trusted from the socket itself.

const MAX = 25; // groups watched at once (newest first)
const sockets = new Map(); // gid → { ws, retry, timer }
let wanted = [];
let onVersion = () => {};

const visible = () => document.visibilityState === 'visible';

function open(gid) {
  const entry = sockets.get(gid) ?? { ws: null, retry: 0, timer: 0, ping: 0 };
  sockets.set(gid, entry);
  const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/groups/${gid}/live`);
  entry.ws = ws;
  ws.onopen = () => {
    entry.retry = 0;
    entry.ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 30_000); // keeps proxies from closing it
  };
  ws.onmessage = (e) => {
    try {
      const { version } = JSON.parse(e.data);
      if (Number.isInteger(version)) onVersion(gid, version);
    } catch {
      /* 'pong' */
    }
  };
  ws.onclose = () => {
    clearInterval(entry.ping);
    if (entry.ws !== ws) return; // replaced or closed on purpose
    entry.ws = null;
    if (!wanted.includes(gid) || !visible()) return;
    // Back off: 1 s, 2 s, 4 s … up to a minute (offline, server restart, or no longer a member).
    entry.timer = setTimeout(() => wanted.includes(gid) && visible() && open(gid), Math.min(60_000, 1000 * 2 ** entry.retry++));
  };
}

function close(gid) {
  const entry = sockets.get(gid);
  if (!entry) return;
  clearTimeout(entry.timer);
  clearInterval(entry.ping);
  const ws = entry.ws;
  entry.ws = null;
  sockets.delete(gid);
  ws?.close(1000);
}

function reconcile() {
  const keep = visible() ? wanted : [];
  for (const gid of [...sockets.keys()]) if (!keep.includes(gid)) close(gid);
  for (const gid of keep) if (!sockets.has(gid)) open(gid);
}

export const live = {
  /** `fn(gid, version)` when a group has a new version. */
  start(fn) {
    onVersion = fn;
    document.addEventListener('visibilitychange', reconcile);
    addEventListener('online', () => {
      // Sockets waiting for their next try connect right away.
      for (const [gid, entry] of sockets) {
        if (entry.ws) continue;
        clearTimeout(entry.timer);
        entry.retry = 0;
        if (visible()) open(gid);
      }
    });
  },
  /** The groups to watch (signed out: none). */
  watch(ids) {
    const next = ids.slice(0, MAX);
    if (next.length === wanted.length && next.every((id, i) => id === wanted[i])) return;
    wanted = next;
    reconcile();
  },
  /** True while every watched group has an open socket (then polling can be rare). */
  connected: () => wanted.length > 0 && wanted.every((gid) => sockets.get(gid)?.ws?.readyState === 1),
};
