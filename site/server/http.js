// HTTP handlers for the play-results API: web-standard Request in, Response out.
// The database, the rules and the admin key are passed in, so tests, the local server and
// the Vercel Functions share this code.
import { createHash, timingSafeEqual } from 'node:crypto';
import { validateEvent, storeEvent, summary, GAMES } from './plays.js';
import { validateRoom, validateResult, validCode, createRoom, readRoom, storeResult } from './rooms.js';
import { recordTry, clearTries } from './tries.js';

export const MAX_BODY = 4096;

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

const error = (status, message, headers) => json(status, { error: message }, headers);

// Reads the body as text, giving up (null) as soon as it passes `limit` bytes.
async function readLimited(request, limit) {
  const declared = Number(request.headers.get('content-length'));
  if (declared > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(bytes);
}

// Reads a JSON body. Returns { body } or { response } (the error to send).
async function readJsonBody(request) {
  let text;
  try {
    text = await readLimited(request, MAX_BODY);
  } catch {
    return { response: error(400, 'unreadable body') };
  }
  if (text === null) return { response: error(413, 'body too large') };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { response: error(400, 'body is not JSON') };
  }
}

// `rules` is one set of rules or a function (game) => rules.
export async function handleEvent(request, { db, rules } = {}) {
  if (request.method !== 'POST') return error(405, 'method not allowed', { allow: 'POST' });
  const read = await readJsonBody(request);
  if (read.response) return read.response;
  const body = read.body;
  const v = validateEvent(body, rules);
  if (!v.ok) return error(400, v.error);
  try {
    await storeEvent(db, v.event, v.game);
  } catch {
    return error(503, 'storage unavailable');
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

function sameKey(given, expected) {
  const a = createHash('sha256').update(String(given)).digest();
  const b = createHash('sha256').update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

function readDays(url) {
  const raw = url.searchParams.get('days');
  if (raw == null || !/^\d{1,3}$/.test(raw)) return 30;
  const n = Number(raw);
  return n >= 1 && n <= 365 ? n : 30;
}

// Who is asking, as a salted hash: the address itself is never stored. `client` is the
// address when the caller of this code knows it (the local server); on Vercel it comes
// from the headers the platform sets, which a visitor cannot overwrite there.
export function callerMark(request, client, adminKey) {
  const forwarded = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const address = client || request.headers.get('x-real-ip') || forwarded || 'unknown';
  return createHash('sha256').update(adminKey + '\n' + address).digest('hex').slice(0, 32);
}

// `now` (milliseconds) and `client` (the caller's address) are optional; tests and the
// local server pass them.
export async function handleSummary(request, { db, adminKey, today, now, client } = {}) {
  if (request.method !== 'GET') return error(405, 'method not allowed', { allow: 'GET' });
  if (typeof adminKey !== 'string' || adminKey.length < 16) return error(503, 'dashboard not configured');
  const given = request.headers.get('x-admin-key');
  if (!given) return error(401, 'wrong key'); // no key was tried, so nothing is counted
  // The try limit comes before the key check. While it is locked, a right key and a wrong
  // key get the same answer after the same work, so guessing learns nothing.
  const who = callerMark(request, client, adminKey);
  let gate;
  try {
    gate = await recordTry(db, who, Math.floor((now == null ? Date.now() : Number(now)) / 1000));
  } catch {
    return error(503, 'storage unavailable');
  }
  if (gate.locked) return error(429, 'too many tries', { 'retry-after': String(gate.retryAfter) });
  if (!sameKey(given, adminKey)) return error(401, 'wrong key');
  const url = new URL(request.url);
  const days = readDays(url);
  const game = GAMES.includes(url.searchParams.get('game')) ? url.searchParams.get('game') : 'tv';
  try {
    const [s] = await Promise.all([summary(db, { days, today, game }), clearTries(db, who)]);
    return json(200, { ...s, generatedAt: new Date().toISOString() });
  } catch {
    return error(503, 'storage unavailable');
  }
}

/* ---------- rooms (Make your own) ---------- */

const nowSeconds = (now) => Math.floor((now == null ? Date.now() : Number(now)) / 1000);

// GET /api/room?c=code reads a room and its results. POST /api/room creates one.
// titles: { movie: Set, tv: Set } of ids a room may be made for. salt: for the caller mark.
export async function handleRoom(request, { db, titles, salt = 'showtime', now, client } = {}) {
  if (request.method === 'GET') {
    const code = (new URL(request.url).searchParams.get('c') || '').toLowerCase();
    if (!validCode(code)) return error(400, 'bad code');
    try {
      const room = await readRoom(db, code);
      return room ? json(200, room) : error(404, 'no such room');
    } catch {
      return error(503, 'storage unavailable');
    }
  }
  if (request.method !== 'POST') return error(405, 'method not allowed', { allow: 'GET, POST' });
  const read = await readJsonBody(request);
  if (read.response) return read.response;
  const v = validateRoom(read.body, typeof titles === 'function' ? await titles() : titles);
  if (!v.ok) return error(400, v.error);
  try {
    const made = await createRoom(db, v.room, callerMark(request, client, salt), nowSeconds(now));
    if (made.limited) return error(429, 'too many rooms', { 'retry-after': '3600' });
    return json(201, { code: made.code, kind: v.room.kind });
  } catch {
    return error(503, 'storage unavailable');
  }
}

// POST /api/room-result posts one player's result and answers with the room's results.
export async function handleRoomResult(request, { db, now } = {}) {
  if (request.method !== 'POST') return error(405, 'method not allowed', { allow: 'POST' });
  const read = await readJsonBody(request);
  if (read.response) return read.response;
  const v = validateResult(read.body);
  if (!v.ok) return error(400, v.error);
  try {
    const stored = await storeResult(db, v.result, nowSeconds(now));
    if (stored.missing) return error(404, 'no such room');
    if (stored.full) return error(409, 'room is full');
    const room = await readRoom(db, v.result.code);
    return json(200, { stored: stored.stored, results: room ? room.results : [] });
  } catch {
    return error(503, 'storage unavailable');
  }
}
