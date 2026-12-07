// Acceptance tests for the browser side of play results: the day streak, the event
// payload, the stored player id and outbox, and the sender. Nothing here touches the DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';
import { emptyData, load, save } from '../js/store.js';
import { ensurePlayer, track, flush } from '../js/plays.js';

const UUID = '3f2b1c9e-8a4d-4e2f-9b1a-0c5d6e7f8a9b';

function fakeStorage(initial) {
  const m = new Map(initial ? Object.entries(initial) : []);
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

function ev(type, puzzle, mode = 'daily') {
  return { v: 1, type, player: UUID, puzzle, mode, show: 'the-witcher', day: '2026-12-07' };
}

/* ---------- logic: day streak ---------- */

test('recordResult keeps a day streak next to the win streak', () => {
  const s0 = L.emptyStats();
  assert.equal(s0.playStreak, 0);
  assert.equal(s0.bestPlay, 0);
  const s1 = L.recordResult(s0, 5, true, 3);
  assert.deepEqual([s1.playStreak, s1.bestPlay, s1.streak], [1, 1, 1]);
  const s2 = L.recordResult(s1, 6, false, 6); // a loss keeps the day streak, ends the win streak
  assert.deepEqual([s2.playStreak, s2.bestPlay, s2.streak], [2, 2, 0]);
  const s3 = L.recordResult(s2, 8, true, 2); // a missed day restarts it
  assert.deepEqual([s3.playStreak, s3.bestPlay, s3.streak, s3.best], [1, 2, 1, 1]);
  const same = L.recordResult(s3, 8, true, 2); // the same puzzle never counts twice
  assert.deepEqual(same, s3);
});

test('currentPlayStreak is the streak still alive on a given day', () => {
  const s2 = L.recordResult(L.recordResult(L.emptyStats(), 5, true, 3), 6, false, 6);
  assert.equal(L.currentPlayStreak(s2, 6), 2);
  assert.equal(L.currentPlayStreak(s2, 7), 2, 'still alive until the next day is missed');
  assert.equal(L.currentPlayStreak(s2, 8), 0);
  assert.equal(L.currentPlayStreak(L.emptyStats(), 3), 0);
  assert.equal(L.currentPlayStreak(null, 3), 0);
});

test('sanitizeStats gives older saved stats a sensible day streak', () => {
  const lastWasWin = L.sanitizeStats({ played: 4, wins: 3, dist: [0, 1, 2, 0, 0, 0], streak: 2, best: 2, lastWon: 9, lastRecorded: 9 });
  assert.deepEqual([lastWasWin.playStreak, lastWasWin.bestPlay], [2, 2]);
  const lastWasLoss = L.sanitizeStats({ played: 3, wins: 1, dist: [0, 1, 0, 0, 0, 0], streak: 0, best: 1, lastWon: 4, lastRecorded: 9 });
  assert.deepEqual([lastWasLoss.playStreak, lastWasLoss.bestPlay], [1, 1]);
  const never = L.sanitizeStats(null);
  assert.deepEqual([never.playStreak, never.bestPlay], [0, 0]);
  const kept = L.sanitizeStats({ ...lastWasWin, playStreak: 7, bestPlay: 11 });
  assert.deepEqual([kept.playStreak, kept.bestPlay], [7, 11]);
  const junk = L.sanitizeStats({ ...lastWasWin, playStreak: -2, bestPlay: 'x' });
  assert.deepEqual([junk.playStreak, junk.bestPlay], [2, 2]);
});

/* ---------- logic: event payload ---------- */

test('localDay is the local calendar date', () => {
  assert.equal(L.localDay(new Date(2026, 11, 7, 23, 59, 59)), '2026-12-07');
  assert.equal(L.localDay(new Date(2027, 0, 3, 0, 0, 1)), '2027-01-03');
});

test('eventKey identifies an event by type, mode and puzzle', () => {
  assert.equal(L.eventKey(ev('open', 3)), 'open:daily:3');
  assert.equal(L.eventKey(ev('finish', 12, 'practice')), 'finish:practice:12');
});

test('buildEvent makes the payload the server expects', () => {
  const base = { player: UUID, puzzle: 3, show: 'the-witcher', day: '2026-12-07' };
  assert.deepEqual(
    L.buildEvent({ ...base, type: 'open', mode: 'daily', game: L.newGame('the-witcher') }),
    { v: 1, type: 'open', player: UUID, puzzle: 3, mode: 'daily', show: 'the-witcher', day: '2026-12-07' },
  );
  let g = L.newGame('the-witcher');
  g = L.applyGuess(g, 'lost');
  g = L.applySkip(g);
  g = L.applyGuess(g, 'the-witcher');
  assert.deepEqual(
    L.buildEvent({ ...base, type: 'finish', mode: 'archive', game: g }),
    {
      v: 1, type: 'finish', player: UUID, puzzle: 3, mode: 'archive', show: 'the-witcher', day: '2026-12-07',
      won: true, guesses: ['lost', null, 'the-witcher'],
    },
  );
});

/* ---------- store ---------- */

test('stored data carries a player id, an outbox, sent marks and the opt-out', () => {
  const d = emptyData();
  assert.equal(d.player, null);
  assert.deepEqual(d.outbox, []);
  assert.deepEqual(d.tracked, {});
  assert.equal(d.optOut, false);

  const storage = fakeStorage();
  d.player = UUID;
  d.outbox.push(ev('open', 3));
  d.tracked['open:daily:3'] = true;
  d.optOut = true;
  assert.equal(save(storage, d), true);
  const back = load(storage);
  assert.equal(back.player, UUID);
  assert.deepEqual(back.outbox, [ev('open', 3)]);
  assert.deepEqual(back.tracked, { 'open:daily:3': true });
  assert.equal(back.optOut, true);
});

test('load drops damaged play-result fields and keeps the rest', () => {
  const raw = JSON.stringify({
    seen: true, daily: {}, archive: {}, replay: {},
    stats: { played: 2, wins: 1, dist: [1, 0, 0, 0, 0, 0], streak: 0, best: 1, lastWon: 1, lastRecorded: 2 },
    player: 'not-a-uuid', outbox: 'nope', tracked: [1, 2], optOut: 'yes',
  });
  const d = load(fakeStorage({ 'showtime:v1': raw }));
  assert.equal(d.seen, true);
  assert.equal(d.stats.played, 2);
  assert.equal(d.player, null);
  assert.deepEqual(d.outbox, []);
  assert.deepEqual(d.tracked, {});
  assert.equal(d.optOut, false);
});

test('load keeps only well-formed sent marks', () => {
  const raw = JSON.stringify({
    tracked: { 'open:daily:3': true, 'finish:practice:12': true, junk: true, 'open:weekly:1': true, 'finish:daily:4': 'yes' },
  });
  const d = load(fakeStorage({ 'showtime:v1': raw }));
  assert.deepEqual(d.tracked, { 'open:daily:3': true, 'finish:practice:12': true });
});

/* ---------- sender ---------- */

test('ensurePlayer creates the id once', () => {
  const d = emptyData();
  let made = 0;
  const id = ensurePlayer(d, () => { made++; return UUID; });
  assert.equal(id, UUID);
  assert.equal(d.player, UUID);
  assert.equal(ensurePlayer(d, () => { made++; return 'other'; }), UUID);
  assert.equal(made, 1);
  const real = ensurePlayer(emptyData());
  assert.match(real, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test('track queues each event once and caps the outbox at 50', () => {
  const d = emptyData();
  assert.equal(track(d, ev('open', 3)), true);
  assert.equal(track(d, ev('open', 3)), false, 'same type, mode and puzzle is not queued twice');
  assert.equal(track(d, ev('finish', 3)), true);
  assert.equal(track(d, ev('open', 3, 'practice')), true);
  assert.equal(d.outbox.length, 3);
  assert.equal(d.tracked['open:daily:3'], true);

  const many = emptyData();
  for (let n = 1; n <= 55; n++) track(many, ev('open', n));
  assert.equal(many.outbox.length, 50);
  assert.equal(many.outbox[0].puzzle, 6, 'the oldest are dropped first');
});

test('track does nothing after the player opts out', () => {
  const d = emptyData();
  d.optOut = true;
  assert.equal(track(d, ev('open', 3)), false);
  assert.deepEqual(d.outbox, []);
});

test('flush sends the outbox in order and drops what the server answered', async () => {
  const d = emptyData();
  track(d, ev('open', 1));
  track(d, ev('finish', 1));
  track(d, ev('open', 2));
  track(d, ev('finish', 2));
  const calls = [];
  const statuses = [204, 400, 500, 204];
  let changes = 0;
  const fetchFake = async (url, init) => {
    calls.push({ url, init });
    const status = statuses[calls.length - 1];
    return { ok: status >= 200 && status < 300, status };
  };
  const sent = await flush(d, { url: 'api/play', fetch: fetchFake, onChange: () => { changes++; } });
  assert.equal(sent, 2, 'accepted (204) and rejected for good (400) both leave the outbox');
  assert.equal(calls.length, 3, 'it stops at the first server failure');
  assert.deepEqual(d.outbox, [ev('open', 2), ev('finish', 2)]);
  assert.equal(changes, 2);
  assert.equal(calls[0].url, 'api/play');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.keepalive, true);
  assert.equal(new Headers(calls[0].init.headers).get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), ev('open', 1));
});

test('flush keeps everything when the network is down, the url is missing or the player opted out', async () => {
  const d = emptyData();
  track(d, ev('open', 1));
  const down = await flush(d, { url: 'api/play', fetch: async () => { throw new TypeError('offline'); } });
  assert.equal(down, 0);
  assert.equal(d.outbox.length, 1);

  let called = 0;
  const off = await flush(d, { url: '', fetch: async () => { called++; return { ok: true, status: 204 }; } });
  assert.equal(off, 0);
  assert.equal(called, 0);

  d.optOut = true;
  const out = await flush(d, { url: 'api/play', fetch: async () => { called++; return { ok: true, status: 204 }; } });
  assert.equal(out, 0);
  assert.equal(called, 0);
});

test('two flushes at once do not send the same event twice', async () => {
  const d = emptyData();
  track(d, ev('open', 1));
  track(d, ev('finish', 1));
  let called = 0;
  const slow = async () => {
    called++;
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true, status: 204 };
  };
  await Promise.all([flush(d, { url: 'api/play', fetch: slow }), flush(d, { url: 'api/play', fetch: slow })]);
  assert.equal(called, 2);
  assert.deepEqual(d.outbox, []);
});
