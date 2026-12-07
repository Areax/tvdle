// Acceptance tests for the play-results server side. They run the real SQL against an
// in-process Postgres (PGlite), through the same `db` interface production uses:
//   db.query(text, params) -> Promise<row objects[]>
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { validateEvent, ensureSchema, storeEvent, summary } from '../server/plays.js';
import { handleEvent, handleSummary } from '../server/http.js';
import { TRY_WINDOW_S, TRIES_PER_CLIENT, TRIES_TOTAL } from '../server/tries.js';
import { EVENTS, EXPECTED, P1, P2, A, B, C, D1, D2, TODAY, open, finish } from './fixtures/plays-fixture.js';

const ADMIN_KEY = 'test-admin-key-0123456789';

async function freshDb() {
  const pg = new PGlite();
  const db = { query: async (text, params = []) => (await pg.query(text, params)).rows };
  await ensureSchema(db);
  return db;
}

async function seededDb() {
  const db = await freshDb();
  for (const body of EVENTS) {
    const v = validateEvent(body);
    assert.equal(v.ok, true, 'fixture event must validate: ' + JSON.stringify(body) + ' ' + v.error);
    await storeEvent(db, v.event);
  }
  return db;
}

function post(body, init = {}) {
  return new Request('http://localhost/api/play', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...init,
  });
}

function getSummary(query = '', key = ADMIN_KEY) {
  return new Request('http://localhost/api/summary' + query, { headers: key == null ? {} : { 'x-admin-key': key } });
}

/* ---------- validateEvent ---------- */

test('validateEvent accepts an open event and normalises it', () => {
  const v = validateEvent({ ...open(P1.toUpperCase(), 1, A, D1), extra: 'ignored' });
  assert.equal(v.ok, true);
  assert.deepEqual(v.event, {
    type: 'open', player: P1, puzzle: 1, mode: 'daily', show: A, day: D1,
    won: null, used: null, skips: null, guesses: null,
  });
});

test('validateEvent accepts a finish event and derives used and skips', () => {
  const v = validateEvent(finish(P2, 1, A, D1, ['lost', null, A]));
  assert.equal(v.ok, true);
  assert.deepEqual(v.event, {
    type: 'finish', player: P2, puzzle: 1, mode: 'daily', show: A, day: D1,
    won: true, used: 3, skips: 1, guesses: ['lost', null, A],
  });
  const lost = validateEvent(finish(P2, 2, B, D2, [null, null, null, null, null, null], 'practice'));
  assert.equal(lost.ok, true);
  assert.equal(lost.event.won, false);
  assert.equal(lost.event.used, 6);
  assert.equal(lost.event.skips, 6);
});

test('validateEvent rejects malformed events with a message', () => {
  const good = finish(P1, 1, A, D1, ['lost', A]);
  const bad = [
    null, 'x', [], 42,
    { ...good, v: 2 },
    { ...good, v: undefined },
    { ...good, type: 'guess' },
    { ...good, mode: 'weekly' },
    { ...good, player: 'not-a-uuid' },
    { ...good, player: 123 },
    { ...good, puzzle: 0 },
    { ...good, puzzle: 1.5 },
    { ...good, puzzle: '1' },
    { ...good, puzzle: 100001 },
    { ...good, show: 'Not A Slug' },
    { ...good, show: '' },
    { ...good, day: '2026-13-01' },
    { ...good, day: '2026-02-30' },
    { ...good, day: '12/05/2026' },
    { ...good, guesses: [] },
    { ...good, guesses: undefined },
    { ...good, guesses: 'lost' },
    { ...good, guesses: ['a', 'b', 'c', 'd', 'e', 'f', A] }, // more than six
    { ...good, guesses: ['lost', 'lost', A] }, // same show twice
    { ...good, guesses: ['Bad Slug', A] },
    { ...good, guesses: [7, A] },
    { ...good, won: 'yes' },
    { ...good, won: false }, // last guess is the answer, so it was won
    { ...good, guesses: ['lost', 'house'], won: true }, // answer never guessed
    { ...good, guesses: ['lost', 'house'], won: false }, // lost needs all six guesses
    { ...good, guesses: [A, 'lost'], won: false }, // answer guessed before the end
  ];
  for (const body of bad) {
    const v = validateEvent(body);
    assert.equal(v.ok, false, 'should reject ' + JSON.stringify(body));
    assert.equal(typeof v.error, 'string');
    assert.ok(v.error.length > 0);
  }
});

// Optional second argument: rules that tie an event to the real schedule.
const RULES = {
  maxPuzzle: 4, // newest puzzle number the server accepts (today by UTC, plus one)
  schedule: [A, B, C], // show id for puzzle n is schedule[(n - 1) % schedule.length]
  ids: new Set([A, B, C, 'lost', 'house', 'breaking-bad', 'mad-men', 'the-office', 'lucifer']),
  minDay: '2026-12-04',
  maxDay: '2026-12-09',
};

test('validateEvent with rules accepts every fixture event', () => {
  for (const body of EVENTS) {
    const v = validateEvent(body, RULES);
    assert.equal(v.ok, true, JSON.stringify(body) + ' ' + v.error);
  }
  // Puzzle 4 wraps around to the first show of the schedule.
  assert.equal(validateEvent(open(P1, 4, A, D1), RULES).ok, true);
});

test('validateEvent with rules rejects events that do not fit the schedule', () => {
  const bad = [
    open(P1, 5, B, D1), // puzzle not released yet
    open(P1, 1, B, D1), // wrong show for the puzzle
    finish(P1, 1, A, D1, ['not-a-show', A]), // guess is not in the pool
    open(P1, 1, A, '2026-12-03'), // day before the allowed window
    open(P1, 1, A, '2026-12-10'), // day after the allowed window
    finish(P1, 500, A, D1, [A], 'archive'), // also for archive and practice
  ];
  for (const body of bad) {
    const v = validateEvent(body, RULES);
    assert.equal(v.ok, false, 'should reject ' + JSON.stringify(body));
    assert.equal(typeof v.error, 'string');
  }
});

/* ---------- storage ---------- */

test('ensureSchema can run again on an existing database', async () => {
  const db = await freshDb();
  await ensureSchema(db);
  const out = await storeEvent(db, validateEvent(open(P1, 1, A, D1)).event);
  assert.deepEqual(out, { stored: true });
});

test('storeEvent keeps only the first event per player, puzzle, mode and type', async () => {
  const db = await freshDb();
  const first = validateEvent(finish(P1, 1, A, D1, [A])).event;
  const second = validateEvent(finish(P1, 1, A, D1, ['lost', A])).event;
  assert.deepEqual(await storeEvent(db, first), { stored: true });
  assert.deepEqual(await storeEvent(db, second), { stored: false });
  // A different mode or type is a different event.
  assert.deepEqual(await storeEvent(db, validateEvent(open(P1, 1, A, D1)).event), { stored: true });
  assert.deepEqual(await storeEvent(db, validateEvent(finish(P1, 1, A, D1, ['lost', A], 'practice')).event), { stored: true });
  const s = await summary(db, { days: 30, today: TODAY });
  assert.equal(s.puzzles[0].dist[0], 1, 'the first result (solved in 1) is the one kept');
});

/* ---------- summary ---------- */

test('summary matches the hand-checked fixture', async () => {
  const db = await seededDb();
  const s = await summary(db, { days: 30, today: TODAY });
  assert.deepEqual(s.range, EXPECTED.range);
  assert.deepEqual(s.totals, EXPECTED.totals);
  assert.deepEqual(s.days, EXPECTED.days);
  assert.deepEqual(s.puzzles, EXPECTED.puzzles);
  assert.deepEqual(s.streaks, EXPECTED.streaks);
  assert.deepEqual(s.retention, EXPECTED.retention);
});

test('summary limits the daily series to the requested number of days', async () => {
  const db = await seededDb();
  const s = await summary(db, { days: 2, today: TODAY });
  assert.deepEqual(s.range, { days: 2, from: D2, to: TODAY });
  assert.deepEqual(s.days, EXPECTED.days.slice(1));
  assert.deepEqual(s.totals, EXPECTED.totals, 'totals are all-time');
  assert.deepEqual(s.puzzles, EXPECTED.puzzles, 'the puzzle list is all-time');
});

test('summary of an empty database is all zeros and empty lists', async () => {
  const db = await freshDb();
  const s = await summary(db, { days: 30, today: TODAY });
  assert.deepEqual(s.totals, { players: 0, started: 0, finished: 0, won: 0, practice: 0, archive: 0 });
  assert.deepEqual(s.days, []);
  assert.deepEqual(s.puzzles, []);
  assert.deepEqual(s.streaks, { current: [], best: [] });
  assert.deepEqual(s.retention, []);
});

/* ---------- POST /api/play ---------- */

test('handleEvent stores a valid event and answers 204, also for a repeat', async () => {
  const db = await freshDb();
  const res = await handleEvent(post(finish(P1, 1, A, D1, [A])), { db });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const again = await handleEvent(post(finish(P1, 1, A, D1, [A])), { db });
  assert.equal(again.status, 204);
  const s = await summary(db, { days: 30, today: TODAY });
  assert.equal(s.totals.finished, 1);
});

test('handleEvent rejects bad requests without touching the database', async () => {
  let calls = 0;
  const db = { query: async () => { calls++; return []; } };
  const notJson = await handleEvent(post('{nope'), { db });
  assert.equal(notJson.status, 400);
  const invalid = await handleEvent(post({ ...open(P1, 1, A, D1), mode: 'weekly' }), { db });
  assert.equal(invalid.status, 400);
  assert.equal(typeof (await invalid.json()).error, 'string');
  const tooBig = await handleEvent(post({ ...open(P1, 1, A, D1), pad: 'x'.repeat(5000) }), { db });
  assert.equal(tooBig.status, 413);
  const wrongMethod = await handleEvent(new Request('http://localhost/api/play'), { db });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  // With rules, an event that does not fit the schedule is a bad request too.
  const offSchedule = await handleEvent(post(open(P1, 1, B, D1)), { db, rules: RULES });
  assert.equal(offSchedule.status, 400);
  assert.equal(calls, 0);
});

test('handleEvent answers 503 without details when the database fails', async () => {
  const db = { query: async () => { throw new Error('connection string secret'); } };
  const res = await handleEvent(post(open(P1, 1, A, D1)), { db });
  assert.equal(res.status, 503);
  assert.equal((await res.text()).includes('secret'), false);
});

/* ---------- GET /api/summary ---------- */

test('handleSummary is closed until an admin key of 16+ characters is configured', async () => {
  const db = await freshDb();
  for (const adminKey of [undefined, '', 'short']) {
    const res = await handleSummary(getSummary('', adminKey || 'short'), { db, adminKey, today: TODAY });
    assert.equal(res.status, 503);
  }
});

test('handleSummary needs the right key', async () => {
  const db = await freshDb();
  const deps = { db, adminKey: ADMIN_KEY, today: TODAY };
  assert.equal((await handleSummary(getSummary('', null), deps)).status, 401);
  assert.equal((await handleSummary(getSummary('', 'wrong-key-0123456789abc'), deps)).status, 401);
  assert.equal((await handleSummary(getSummary('', ADMIN_KEY + 'x'), deps)).status, 401);
  const wrongMethod = await handleSummary(new Request('http://localhost/api/summary', { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } }), deps);
  assert.equal(wrongMethod.status, 405);
});

test('handleSummary returns the summary as JSON', async () => {
  const db = await seededDb();
  const deps = { db, adminKey: ADMIN_KEY, today: TODAY };
  const res = await handleSummary(getSummary(), deps);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const s = await res.json();
  assert.equal(typeof s.generatedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(s.generatedAt)));
  assert.deepEqual(s.totals, EXPECTED.totals);
  assert.deepEqual(s.puzzles, EXPECTED.puzzles);
  assert.deepEqual(s.range, EXPECTED.range);

  const two = await (await handleSummary(getSummary('?days=2'), deps)).json();
  assert.deepEqual(two.days, EXPECTED.days.slice(1));
  for (const q of ['?days=0', '?days=abc', '?days=9999', '?days=-3']) {
    const d = await (await handleSummary(getSummary(q), deps)).json();
    assert.equal(d.range.days, 30, q + ' falls back to 30 days');
  }
});

/* ---------- GET /api/summary: the limit on key tries ---------- */

const WRONG = 'wrong-key-0123456789abc';
const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);
const WINDOW_MS = TRY_WINDOW_S * 1000;

// One dashboard request from `client` at `now` (milliseconds).
function tryKey(db, key, { client = '203.0.113.9', now = T0 } = {}) {
  return handleSummary(getSummary('', key), { db, adminKey: ADMIN_KEY, today: TODAY, now, client });
}

async function triesStored(db) {
  return (await db.query('select count(*)::int as n from key_tries', []))[0].n;
}

test('handleSummary locks a caller out after 5 wrong keys, for the right key too', async () => {
  const db = await freshDb();
  for (let i = 0; i < TRIES_PER_CLIENT; i++) assert.equal((await tryKey(db, WRONG)).status, 401, 'try ' + (i + 1));
  const locked = await tryKey(db, WRONG);
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('retry-after'), String(TRY_WINDOW_S));
  assert.equal(locked.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await locked.json(), { error: 'too many tries' });
  assert.equal((await tryKey(db, ADMIN_KEY)).status, 429, 'the right key is not checked while locked');
  assert.equal((await tryKey(db, ADMIN_KEY, { client: '198.51.100.7' })).status, 200, 'another caller is not locked');
});

test('the lock ends when the window has passed, and tries made while locked do not extend it', async () => {
  const db = await freshDb();
  for (let i = 0; i < TRIES_PER_CLIENT; i++) await tryKey(db, WRONG);
  const later = await tryKey(db, WRONG, { now: T0 + 600_000 });
  assert.equal(later.status, 429);
  assert.equal(later.headers.get('retry-after'), '300');
  assert.equal(await triesStored(db), TRIES_PER_CLIENT, 'a locked try is taken back');
  assert.equal((await tryKey(db, ADMIN_KEY, { now: T0 + WINDOW_MS - 1000 })).status, 429);
  assert.equal((await tryKey(db, ADMIN_KEY, { now: T0 + WINDOW_MS })).status, 200);
});

test('the right key clears the caller\'s earlier wrong tries', async () => {
  const db = await freshDb();
  for (let i = 0; i < TRIES_PER_CLIENT - 1; i++) assert.equal((await tryKey(db, WRONG)).status, 401);
  assert.equal((await tryKey(db, ADMIN_KEY)).status, 200);
  assert.equal(await triesStored(db), 0);
  for (let i = 0; i < TRIES_PER_CLIENT; i++) assert.equal((await tryKey(db, WRONG)).status, 401);
  assert.equal((await tryKey(db, WRONG)).status, 429);
});

test('requests with the right key are never counted, however many', async () => {
  const db = await seededDb();
  for (let i = 0; i < 12; i++) assert.equal((await tryKey(db, ADMIN_KEY)).status, 200);
  assert.equal(await triesStored(db), 0);
});

test('all callers together get 30 wrong keys per window', async () => {
  const db = await freshDb();
  for (let i = 0; i < TRIES_TOTAL; i++) {
    assert.equal((await tryKey(db, WRONG, { client: '10.0.0.' + i })).status, 401, 'caller ' + i);
  }
  assert.equal((await tryKey(db, WRONG, { client: '10.0.1.1' })).status, 429);
  const owner = await tryKey(db, ADMIN_KEY, { client: '10.0.1.2', now: T0 + 60_000 });
  assert.equal(owner.status, 429, 'the shared lock holds for the right key too');
  assert.equal(owner.headers.get('retry-after'), String(TRY_WINDOW_S - 60));
  assert.equal((await tryKey(db, ADMIN_KEY, { client: '10.0.1.2', now: T0 + WINDOW_MS })).status, 200);
});

test('one flooding caller locks itself out and nobody else', async () => {
  const db = await freshDb();
  for (let i = 0; i < 40; i++) await tryKey(db, WRONG, { client: '10.9.9.9' });
  assert.equal((await tryKey(db, ADMIN_KEY, { client: '10.9.9.9' })).status, 429);
  assert.equal((await tryKey(db, ADMIN_KEY, { client: '198.51.100.7' })).status, 200);
});

test('a burst of parallel wrong keys never gets more than 5 key checks', async () => {
  const db = await freshDb();
  const answers = await Promise.all(Array.from({ length: 20 }, () => tryKey(db, WRONG)));
  const checked = answers.filter((r) => r.status === 401).length;
  assert.ok(checked <= TRIES_PER_CLIENT, checked + ' keys were checked');
  assert.equal(answers.every((r) => r.status === 401 || r.status === 429), true);
});

test('requests without a key are not counted as tries', async () => {
  const db = await freshDb();
  for (let i = 0; i < 20; i++) assert.equal((await tryKey(db, null)).status, 401);
  assert.equal(await triesStored(db), 0);
  assert.equal((await tryKey(db, ADMIN_KEY)).status, 200);
});

test('a try is stored as a hash, never as the caller\'s address', async () => {
  const db = await freshDb();
  await tryKey(db, WRONG, { client: '203.0.113.9' });
  const rows = await db.query('select who from key_tries', []);
  assert.equal(rows.length, 1);
  assert.match(rows[0].who, /^[0-9a-f]{32}$/);
  assert.equal(JSON.stringify(rows).includes('203.0.113'), false);
});

test('old tries are deleted at the next request that carries a key', async () => {
  const db = await freshDb();
  await tryKey(db, WRONG, { client: '10.0.0.1' });
  await tryKey(db, WRONG, { client: '10.0.0.2', now: T0 + WINDOW_MS });
  assert.equal(await triesStored(db), 1);
});

test('without the client option the caller is read from the platform headers', async () => {
  const db = await freshDb();
  const from = (headers, key) => handleSummary(
    new Request('http://localhost/api/summary', { headers: { 'x-admin-key': key, ...headers } }),
    { db, adminKey: ADMIN_KEY, today: TODAY, now: T0 },
  );
  for (let i = 0; i < TRIES_PER_CLIENT; i++) await from({ 'x-real-ip': '192.0.2.1' }, WRONG);
  assert.equal((await from({ 'x-real-ip': '192.0.2.1' }, ADMIN_KEY)).status, 429);
  assert.equal((await from({ 'x-forwarded-for': '192.0.2.1, 10.1.1.1' }, ADMIN_KEY)).status, 429, 'the first forwarded address is the caller');
  assert.equal((await from({ 'x-real-ip': '192.0.2.2' }, ADMIN_KEY)).status, 200);
});

test('handleSummary answers 503 for right and wrong keys alike when the try limit cannot be read', async () => {
  const db = { query: async () => { throw new Error('connection string secret'); } };
  for (const key of [ADMIN_KEY, WRONG]) {
    const res = await tryKey(db, key);
    assert.equal(res.status, 503);
    assert.equal((await res.text()).includes('secret'), false);
  }
});
