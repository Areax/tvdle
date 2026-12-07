// Play results, browser side: the anonymous player id, the outbox and the sender.
// No DOM access: the stored data object and fetch are passed in.
import { eventKey } from './logic.js';
import { OUTBOX_MAX } from './store.js';

const TRACKED_MAX = 300;

function randomId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

export function ensurePlayer(data, makeId = randomId) {
  if (typeof data.player !== 'string' || !data.player) data.player = String(makeId()).toLowerCase();
  return data.player;
}

// Queues an event once per type, mode and puzzle. Returns whether it was queued.
export function track(data, ev) {
  if (data.optOut) return false;
  const key = eventKey(ev);
  if (data.tracked[key]) return false;
  data.tracked[key] = true;
  const keys = Object.keys(data.tracked);
  for (let i = 0; i < keys.length - TRACKED_MAX; i++) delete data.tracked[keys[i]]; // oldest first
  data.outbox.push(ev);
  if (data.outbox.length > OUTBOX_MAX) data.outbox.splice(0, data.outbox.length - OUTBOX_MAX);
  return true;
}

const running = new WeakMap();

// Sends the outbox in order. Calls made while one is running wait for it, so no event is
// sent twice. Never rejects.
export function flush(data, opts = {}) {
  const prev = running.get(data) || Promise.resolve(0);
  const run = prev.then(() => send(data, opts), () => send(data, opts));
  running.set(data, run);
  run.then(() => { if (running.get(data) === run) running.delete(data); });
  return run;
}

async function send(data, { url, fetch, onChange }) {
  let removed = 0;
  if (!url || typeof fetch !== 'function') return 0;
  while (!data.optOut && data.outbox.length) {
    const ev = data.outbox[0];
    let status;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ev),
        keepalive: true,
      });
      status = res.status;
    } catch {
      break;
    }
    // 2xx: stored. 4xx: the server will never take it. Anything else: try again later.
    const done = (status >= 200 && status < 300) || (status >= 400 && status < 500);
    if (!done) break;
    const at = data.outbox.indexOf(ev);
    if (at >= 0) data.outbox.splice(at, 1);
    removed++;
    try { if (onChange) onChange(); } catch { /* reporting never breaks play */ }
  }
  return removed;
}
