// Acceptance tests for the play-results server side. They run the real SQL against an
// in-process Postgres (PGlite), through the same `db` interface production uses:
//   db.query(text, params) -> Promise<row objects[]>
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { validateEvent, ensureSchema, storeEvent, summary } from '../server/plays.js';
import { handleEvent, handleSummary } from '../server/http.js';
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
