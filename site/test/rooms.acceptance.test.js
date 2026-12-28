// Make your own: rooms and their results, against an in-process Postgres (PGlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { ensureSchema, validateEvent, storeEvent, summary, makeMovieRules } from '../server/plays.js';
import { handleRoom, handleRoomResult, handleEvent } from '../server/http.js';
import {
  cleanName, newCode, validCode, validateRoom, validateResult, createRoom, readRoom, storeResult,
  ROOMS_PER_HOUR, RESULTS_PER_ROOM, NAME_MAX,
} from '../server/rooms.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const FILM = 'tt0468569';
const SHOW = 'tt0903747';
const TITLES = { movie: new Set([FILM]), tv: new Set([SHOW]) };

async function freshDb() {
  const pg = new PGlite();
  const db = { query: async (text, params = []) => (await pg.query(text, params)).rows };
  await ensureSchema(db);
  return db;
}

const req = (url, body, headers = {}) => new Request('http://localhost' + url, body === undefined ? { headers } : {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('cleanName trims, collapses spaces, drops control characters and caps the length', () => {
  assert.equal(cleanName('  Sam   the\tGreat \n'), 'Sam the Great');
  assert.equal(cleanName('a\u0000b\u202ec'), 'a b c');
  assert.equal([...cleanName('x'.repeat(50))].length, NAME_MAX);
  assert.equal(cleanName(42), '');
  assert.equal(cleanName('   '), '');
});

test('newCode makes codes without look-alike characters', () => {
  for (let i = 0; i < 200; i++) {
    const c = newCode();
    assert.match(c, /^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/);
    assert.equal(validCode(c), true);
  }
  assert.equal(validCode('ABC234'), false);
  assert.equal(validCode('ab'), false);
  assert.equal(validCode(null), false);
});

test('validateRoom', () => {
  const ok = validateRoom({ v: 1, kind: 'movie', title: FILM, host: '  Sam ', player: P1 }, TITLES);
  assert.deepEqual(ok, { ok: true, room: { kind: 'movie', title: FILM, host: 'Sam' } });
  assert.equal(validateRoom({ v: 1, kind: 'tv', title: SHOW, player: P1 }, TITLES).room.host, '');
  assert.equal(validateRoom({ v: 2, kind: 'movie', title: FILM, player: P1 }, TITLES).ok, false);
  assert.equal(validateRoom({ v: 1, kind: 'book', title: FILM, player: P1 }, TITLES).error, 'bad kind');
  assert.equal(validateRoom({ v: 1, kind: 'movie', title: 'the-wire', player: P1 }, TITLES).error, 'bad title');
  assert.equal(validateRoom({ v: 1, kind: 'movie', title: FILM, player: 'me' }, TITLES).error, 'bad player');
  assert.equal(validateRoom({ v: 1, kind: 'tv', title: FILM, player: P1 }, TITLES).error, 'unknown title');
  assert.equal(validateRoom([], TITLES).ok, false);
});

test('validateResult checks the marks against the outcome', () => {
  const base = { v: 1, code: 'abc234', player: P1, name: 'Sam' };
  assert.deepEqual(validateResult({ ...base, won: true, used: 3, marks: 'smh' }),
    { ok: true, result: { code: 'abc234', player: P1, name: 'Sam', won: true, used: 3, marks: 'smh' } });
  assert.equal(validateResult({ ...base, won: false, used: 6, marks: 'smcmms' }).ok, true);
  assert.equal(validateResult({ ...base, won: true, used: 3, marks: 'smm' }).ok, false); // a win ends on a hit
  assert.equal(validateResult({ ...base, won: true, used: 3, marks: 'hmh' }).ok, false); // one hit only
  assert.equal(validateResult({ ...base, won: false, used: 4, marks: 'smcm' }).ok, false); // a loss uses all six
  assert.equal(validateResult({ ...base, won: false, used: 6, marks: 'smcmmh' }).ok, false);
  assert.equal(validateResult({ ...base, won: true, used: 2, marks: 'smh' }).error, 'bad marks');
  assert.equal(validateResult({ ...base, won: true, used: 1, marks: 'x' }).error, 'bad marks');
  assert.equal(validateResult({ ...base, name: '  ', won: true, used: 1, marks: 'h' }).error, 'bad name');
  assert.equal(validateResult({ ...base, code: 'NOPE!', won: true, used: 1, marks: 'h' }).error, 'bad code');
  assert.equal(validateResult({ ...base, won: 'yes', used: 1, marks: 'h' }).error, 'bad won');
});

test('a room is created, read and collects one result per player', async () => {
  const db = await freshDb();
  const made = await createRoom(db, { kind: 'movie', title: FILM, host: 'Sam' }, 'caller-a', 1000);
  assert.equal(validCode(made.code), true);
  let room = await readRoom(db, made.code);
  assert.deepEqual(room, { code: made.code, kind: 'movie', title: FILM, host: 'Sam', at: 1000, results: [] });
  assert.equal(await readRoom(db, 'zzzzzz'), null);

  const r1 = { code: made.code, player: P1, name: 'Ana', won: true, used: 2, marks: 'mh' };
  assert.deepEqual(await storeResult(db, r1, 1010), { stored: true });
  assert.deepEqual(await storeResult(db, { ...r1, name: 'Ana again', used: 1, marks: 'h' }, 1020), { stored: false });
  assert.deepEqual(await storeResult(db, { ...r1, player: P2, name: 'Bo', won: false, used: 6, marks: 'mmmmmm' }, 1030), { stored: true });
  assert.deepEqual(await storeResult(db, { ...r1, code: 'zzzzzz' }, 1040), { missing: true });
  room = await readRoom(db, made.code);
  assert.deepEqual(room.results, [
    { name: 'Ana', won: true, used: 2, marks: 'mh', at: 1010 },
    { name: 'Bo', won: false, used: 6, marks: 'mmmmmm', at: 1030 },
  ]);
});

test('one caller can make only so many rooms an hour', async () => {
  const db = await freshDb();
  for (let i = 0; i < ROOMS_PER_HOUR; i++) assert.ok((await createRoom(db, { kind: 'tv', title: SHOW, host: '' }, 'caller-a', 5000 + i)).code);
  assert.deepEqual(await createRoom(db, { kind: 'tv', title: SHOW, host: '' }, 'caller-a', 5100), { limited: true });
  assert.ok((await createRoom(db, { kind: 'tv', title: SHOW, host: '' }, 'caller-b', 5100)).code); // another caller is fine
  assert.ok((await createRoom(db, { kind: 'tv', title: SHOW, host: '' }, 'caller-a', 5000 + 3601)).code); // an hour later too
});

test('a room stops taking results when it is full', async () => {
  const db = await freshDb();
  const { code } = await createRoom(db, { kind: 'movie', title: FILM, host: '' }, 'caller-a', 1);
  await db.query(
    `insert into room_results (code, player, name, won, used, marks, at)
     select $1, gen_random_uuid(), 'p' || g, true, 1, 'h', g from generate_series(1, ${RESULTS_PER_ROOM}) g`, [code]);
  assert.deepEqual(await storeResult(db, { code, player: P1, name: 'Late', won: true, used: 1, marks: 'h' }, 999), { full: true });
});

test('HTTP: create, read, post a result', async () => {
  const db = await freshDb();
  const opts = { db, titles: TITLES, salt: 's', client: '10.0.0.1', now: 2_000_000 };
  let res = await handleRoom(req('/api/room', { v: 1, kind: 'movie', title: FILM, host: 'Sam', player: P1 }), opts);
  assert.equal(res.status, 201);
  const { code, kind } = await res.json();
  assert.equal(kind, 'movie');

  res = await handleRoom(req('/api/room?c=' + code), opts);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { code, kind: 'movie', title: FILM, host: 'Sam', at: 2000, results: [] });
  assert.equal((await handleRoom(req('/api/room?c=' + code.toUpperCase()), opts)).status, 200); // codes are case-blind
  assert.equal((await handleRoom(req('/api/room?c=zzzzzz'), opts)).status, 404);
  assert.equal((await handleRoom(req('/api/room?c=!'), opts)).status, 400);
  assert.equal((await handleRoom(req('/api/room', { v: 1, kind: 'movie', title: 'tt0000001', player: P1 }), opts)).status, 400);
  assert.equal((await handleRoom(req('/api/room', '{nope'), opts)).status, 400);
  assert.equal((await handleRoom(new Request('http://localhost/api/room', { method: 'DELETE' }), opts)).status, 405);

  const result = { v: 1, code, player: P2, name: 'Bo', won: true, used: 3, marks: 'sch' };
  res = await handleRoomResult(req('/api/room-result', result), { db, now: 2_050_000 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { stored: true, results: [{ name: 'Bo', won: true, used: 3, marks: 'sch', at: 2050 }] });
  res = await handleRoomResult(req('/api/room-result', { ...result, name: 'Bo 2' }), { db, now: 2_060_000 });
  assert.equal((await res.json()).stored, false);
  assert.equal((await handleRoomResult(req('/api/room-result', { ...result, code: 'zzzzzz' }), { db })).status, 404);
  assert.equal((await handleRoomResult(req('/api/room-result', { ...result, marks: 'hhh' }), { db })).status, 400);
  assert.equal((await handleRoomResult(req('/api/room-result'), { db })).status, 405);
});

test('HTTP: the hourly limit answers 429, and a broken database answers 503', async () => {
  const db = await freshDb();
  const opts = { db, titles: TITLES, salt: 's', client: '10.0.0.9', now: 1_000_000 };
  const body = { v: 1, kind: 'tv', title: SHOW, player: P1 };
  for (let i = 0; i < ROOMS_PER_HOUR; i++) assert.equal((await handleRoom(req('/api/room', body), opts)).status, 201);
  const res = await handleRoom(req('/api/room', body), opts);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '3600');
  assert.equal((await handleRoom(req('/api/room', body), { ...opts, client: '10.0.0.10' })).status, 201);
  const broken = { query: async () => { throw new Error('down'); } };
  assert.equal((await handleRoom(req('/api/room', body), { ...opts, db: broken })).status, 503);
  assert.equal((await handleRoom(req('/api/room?c=abc234'), { ...opts, db: broken })).status, 503);
});

/* ---------- movie play results ---------- */

const MOVIES = {
  meta: { epoch: '2026-12-27' },
  schedule: [FILM, 'tt1375666'],
  movies: [[FILM], ['tt1375666'], ['tt0111161']],
};

test('movie results go to their own table and their own summary', async () => {
  const db = await freshDb();
  const rules = (game) => (game === 'movies' ? makeMovieRules(MOVIES, new Date('2026-12-28T12:00:00Z')) : null);
  const ev = { v: 1, game: 'movies', type: 'finish', player: P1, puzzle: 1, mode: 'daily', show: FILM, day: '2026-12-27', won: true, guesses: ['tt0111161', FILM] };
  const v = validateEvent(ev, rules);
  assert.equal(v.ok, true, v.error);
  assert.equal(v.game, 'movies');
  assert.equal('game' in v.event, false);
  assert.equal((await storeEvent(db, v.event, v.game)).stored, true);
  assert.equal((await db.query('select count(*)::int as n from movie_plays'))[0].n, 1);
  assert.equal((await db.query('select count(*)::int as n from plays'))[0].n, 0);

  assert.equal(validateEvent({ ...ev, show: 'tt1375666' }, rules).ok, false); // not puzzle 1's film
  assert.equal(validateEvent({ ...ev, guesses: ['tt7777777', FILM] }, rules).ok, false); // not a film in the list
  assert.equal(validateEvent({ ...ev, game: 'books' }, rules).error, 'bad game');
  assert.equal(validateEvent({ ...ev, game: undefined, show: 'the-wire', guesses: ['the-wire'] }).game, 'tv');

  const s = await summary(db, { days: 30, today: '2026-12-28', game: 'movies' });
  assert.equal(s.game, 'movies');
  assert.equal(s.puzzles.length, 1);
  const tv = await summary(db, { days: 30, today: '2026-12-28' });
  assert.equal(tv.game, 'tv');
  assert.equal(tv.puzzles.length, 0);
});

test('HTTP: /api/play picks the rules by game', async () => {
  const db = await freshDb();
  const rules = (game) => (game === 'movies' ? makeMovieRules(MOVIES, new Date('2026-12-28T12:00:00Z')) : { maxPuzzle: 0, schedule: [], ids: new Set() });
  const ev = { v: 1, game: 'movies', type: 'open', player: P1, puzzle: 1, mode: 'daily', show: FILM, day: '2026-12-27' };
  const res = await handleEvent(req('/api/play', ev), { db, rules });
  assert.equal(res.status < 300, true);
  assert.equal((await db.query('select count(*)::int as n from movie_plays'))[0].n, 1);
});
