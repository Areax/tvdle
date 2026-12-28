// Play results: the table, event validation, storage and the owner's summary.
// Everything talks to Postgres through `db.query(text, params) -> Promise<rows>`, so the
// same code runs on Neon in production and on PGlite in tests and on the local server.
// The SQL avoids driver differences: one statement per call, counts cast to int, no date,
// timestamp or numeric columns in results.

import { ROOM_SCHEMA } from './rooms.js';

export const SCHEMA = [
  `create table if not exists plays (
    id bigserial primary key,
    player uuid not null,
    puzzle integer not null check (puzzle between 1 and 100000),
    mode text not null check (mode in ('daily', 'archive', 'practice')),
    type text not null check (type in ('open', 'finish')),
    show_id text not null,
    day text not null,
    won boolean,
    used smallint,
    skips smallint,
    guesses jsonb,
    created_at timestamptz not null default now(),
    constraint plays_once unique (player, puzzle, mode, type)
  )`,
  'create index if not exists plays_puzzle on plays (puzzle)',
  'create index if not exists plays_day on plays (day)',
  // The movie game's results: the same shape, in a table of their own.
  `create table if not exists movie_plays (
    id bigserial primary key,
    player uuid not null,
    puzzle integer not null check (puzzle between 1 and 100000),
    mode text not null check (mode in ('daily', 'archive', 'practice')),
    type text not null check (type in ('open', 'finish')),
    show_id text not null,
    day text not null,
    won boolean,
    used smallint,
    skips smallint,
    guesses jsonb,
    created_at timestamptz not null default now(),
    constraint movie_plays_once unique (player, puzzle, mode, type)
  )`,
  'create index if not exists movie_plays_puzzle on movie_plays (puzzle)',
  'create index if not exists movie_plays_day on movie_plays (day)',
  // Dashboard key tries (see tries.js): a salted hash of the caller and the time in epoch seconds.
  `create table if not exists key_tries (
    id bigserial primary key,
    who text not null,
    at bigint not null
  )`,
  'create index if not exists key_tries_at on key_tries (at)',
];

export async function ensureSchema(db) {
  for (const statement of [...SCHEMA, ...ROOM_SCHEMA]) await db.query(statement, []);
}

/* ---------- validation ---------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const TYPES = ['open', 'finish'];
const MODES = ['daily', 'archive', 'practice'];
export const GAMES = ['tv', 'movies'];
const TABLES = { tv: 'plays', movies: 'movie_plays' };
const DAY_MS = 86400000;

function isPlainObject(x) {
  return x != null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
}

// Day index of a 'YYYY-MM-DD' string, or null when it is not a real calendar date.
function dayIndex(s) {
  const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return Math.round(t / DAY_MS);
}

function isoOf(index) {
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

const fail = (error) => ({ ok: false, error });

export function validateEvent(body, rules) {
  if (!isPlainObject(body)) return fail('body must be a JSON object');
  if (body.v !== 1) return fail('unknown version');
  const { type, player, puzzle, mode, show, day } = body;
  const game = body.game === undefined ? 'tv' : body.game;
  if (!GAMES.includes(game)) return fail('bad game');
  if (!TYPES.includes(type)) return fail('bad type');
  if (!MODES.includes(mode)) return fail('bad mode');
  if (typeof player !== 'string' || !UUID.test(player)) return fail('bad player');
  if (!Number.isInteger(puzzle) || puzzle < 1 || puzzle > 100000) return fail('bad puzzle');
  if (typeof show !== 'string' || !SLUG.test(show)) return fail('bad show');
  if (dayIndex(day) == null) return fail('bad day');

  const event = { type, player: player.toLowerCase(), puzzle, mode, show, day, won: null, used: null, skips: null, guesses: null };
  if (type === 'finish') {
    const { guesses, won } = body;
    if (!Array.isArray(guesses) || guesses.length < 1 || guesses.length > 6) return fail('bad guesses');
    const seen = new Set();
    for (const g of guesses) {
      if (g === null) continue;
      if (typeof g !== 'string' || !SLUG.test(g)) return fail('bad guess');
      if (seen.has(g)) return fail('same show guessed twice');
      seen.add(g);
    }
    if (typeof won !== 'boolean') return fail('bad won');
    const hit = guesses.indexOf(show);
    if (won && hit !== guesses.length - 1) return fail('won does not match the guesses');
    if (!won && (hit !== -1 || guesses.length !== 6)) return fail('lost does not match the guesses');
    event.won = won;
    event.used = guesses.length;
    event.skips = guesses.filter((g) => g === null).length;
    event.guesses = [...guesses];
  }

  // `rules` is one set of rules, or a function that gives the rules of a game.
  if (typeof rules === 'function') rules = rules(game);
  if (rules) {
    if (puzzle > rules.maxPuzzle) return fail('puzzle not released');
    const sch = rules.schedule;
    if (!Array.isArray(sch) || !sch.length || show !== sch[(puzzle - 1) % sch.length]) return fail('show does not match the puzzle');
    if (event.guesses && event.guesses.some((g) => g !== null && !rules.ids.has(g))) return fail('unknown show guessed');
    if (day < rules.minDay || day > rules.maxDay) return fail('day out of range');
  }
  return { ok: true, event, game };
}

// Rules for validateEvent from the parsed data/shows.json, by UTC date.
export function makeRules(showsData, now = new Date()) {
  const today = Math.floor(now.getTime() / DAY_MS);
  const epoch = dayIndex(showsData.meta.epoch);
  return {
    maxPuzzle: today - epoch + 1 + 1,
    schedule: showsData.schedule,
    ids: new Set(showsData.shows.map((s) => s.id)),
    minDay: isoOf(epoch - 1),
    maxDay: isoOf(today + 2),
  };
}

// The same rules from the parsed data/movies.json.
export function makeMovieRules(moviesData, now = new Date()) {
  return makeRules({ meta: moviesData.meta, schedule: moviesData.schedule, shows: moviesData.movies.map((r) => ({ id: r[0] })) }, now);
}

/* ---------- storage ---------- */

// `game` picks the table: 'tv' (the default) or 'movies'.
export async function storeEvent(db, event, game = 'tv') {
  const rows = await db.query(
    `insert into ${TABLES[game] || 'plays'} (player, puzzle, mode, type, show_id, day, won, used, skips, guesses)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     on conflict (player, puzzle, mode, type) do nothing
     returning 1 as stored`,
    [event.player, event.puzzle, event.mode, event.type, event.show, event.day, event.won, event.used, event.skips,
      event.guesses == null ? null : JSON.stringify(event.guesses)],
  );
  return { stored: rows.length > 0 };
}

/* ---------- summary ---------- */

const DAILY_FINISH = "mode = 'daily' and type = 'finish'";

const PUZZLES_SQL = `
  select puzzle,
    count(distinct player) filter (where mode = 'daily')::int as started,
    count(*) filter (where ${DAILY_FINISH})::int as finished,
    count(*) filter (where ${DAILY_FINISH} and won)::int as won,
    count(*) filter (where ${DAILY_FINISH} and won and used = 1)::int as d1,
    count(*) filter (where ${DAILY_FINISH} and won and used = 2)::int as d2,
    count(*) filter (where ${DAILY_FINISH} and won and used = 3)::int as d3,
    count(*) filter (where ${DAILY_FINISH} and won and used = 4)::int as d4,
    count(*) filter (where ${DAILY_FINISH} and won and used = 5)::int as d5,
    count(*) filter (where ${DAILY_FINISH} and won and used = 6)::int as d6,
    coalesce(sum(used) filter (where ${DAILY_FINISH} and won), 0)::int as win_guesses,
    coalesce(sum(skips) filter (where ${DAILY_FINISH}), 0)::int as skips,
    count(*) filter (where ${DAILY_FINISH} and skips > 0)::int as skippers,
    count(distinct player) filter (where mode = 'practice')::int as practice,
    count(distinct player) filter (where mode = 'archive')::int as archive
  from plays
  group by puzzle
  order by puzzle desc`;

const SHOWS_SQL = `
  select puzzle, show_id, count(*)::int as n
  from plays
  group by puzzle, show_id`;

const WRONG_SQL = `
  select p.puzzle, g.id as show_id, count(*)::int as n
  from plays p
  cross join lateral jsonb_array_elements_text(p.guesses) as g(id)
  where p.mode = 'daily' and p.type = 'finish' and g.id is not null and g.id <> p.show_id
  group by p.puzzle, g.id`;

const PLAYERS_SQL = 'select count(distinct player)::int as players from plays';

const DAYS_SQL = `
  with firsts as (select player, min(day) as first_day from plays group by player)
  select p.day,
    count(distinct p.player)::int as players,
    count(distinct p.player::text || ':' || p.puzzle::text) filter (where p.mode = 'daily')::int as started,
    count(*) filter (where p.mode = 'daily' and p.type = 'finish')::int as finished,
    count(*) filter (where p.mode = 'daily' and p.type = 'finish' and p.won)::int as won,
    count(distinct p.player) filter (where f.first_day = p.day)::int as new_players
  from plays p
  join firsts f on f.player = p.player
  where p.day >= $1
  group by p.day
  order by p.day`;

const RUNS_SQL = `
  select player::text as player, puzzle
  from plays
  where ${DAILY_FINISH}
  order by player, puzzle`;

function histogram(values, key) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([k, players]) => ({ [key]: k, players }));
}

// Per player: best run of consecutive puzzle numbers, the run that ends at their last
// puzzle, and how many daily puzzles they finished.
function playerRuns(rows) {
  const out = [];
  let cur = null;
  for (const r of rows) {
    if (!cur || cur.player !== r.player) {
      cur = { player: r.player, last: r.puzzle, run: 1, best: 1, count: 1 };
      out.push(cur);
      continue;
    }
    cur.run = r.puzzle === cur.last + 1 ? cur.run + 1 : 1;
    cur.best = Math.max(cur.best, cur.run);
    cur.last = r.puzzle;
    cur.count++;
  }
  return out;
}

function pickShow(counts) {
  let best = null;
  for (const c of counts) {
    if (!best || c.n > best.n || (c.n === best.n && c.show_id < best.show_id)) best = c;
  }
  return best ? best.show_id : null;
}

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r[key])) m.set(r[key], []);
    m.get(r[key]).push(r);
  }
  return m;
}

export async function summary(db, { days = 30, today, game = 'tv' }) {
  const table = TABLES[game];
  if (!table) throw new Error('bad game');
  const q = (sql, params) => db.query(sql.replace(/from plays\b/g, 'from ' + table), params);
  const to = dayIndex(today);
  if (to == null) throw new Error('bad today');
  const from = isoOf(to - (days - 1));
  const [puzzleRows, showRows, wrongRows, playerRows, dayRows, runRows] = await Promise.all([
    q(PUZZLES_SQL, []),
    q(SHOWS_SQL, []),
    q(WRONG_SQL, []),
    q(PLAYERS_SQL, []),
    q(DAYS_SQL, [from]),
    q(RUNS_SQL, []),
  ]);

  const shows = groupBy(showRows, 'puzzle');
  const wrong = groupBy(wrongRows, 'puzzle');
  const puzzles = puzzleRows.map((r) => {
    const top = (wrong.get(r.puzzle) || [])
      .sort((a, b) => b.n - a.n || (a.show_id < b.show_id ? -1 : a.show_id > b.show_id ? 1 : 0))
      .slice(0, 5)
      .map((w) => ({ showId: w.show_id, count: w.n }));
    return {
      puzzle: r.puzzle,
      showId: pickShow(shows.get(r.puzzle) || []),
      started: r.started,
      finished: r.finished,
      won: r.won,
      lost: r.finished - r.won,
      dist: [r.d1, r.d2, r.d3, r.d4, r.d5, r.d6],
      avgGuesses: r.won ? Math.round((r.win_guesses / r.won) * 10) / 10 : null,
      skips: r.skips,
      skippers: r.skippers,
      practice: r.practice,
      archive: r.archive,
      topWrong: top,
    };
  });

  const sum = (k) => puzzles.reduce((t, p) => t + p[k], 0);
  const totals = {
    players: playerRows.length ? playerRows[0].players : 0,
    started: sum('started'),
    finished: sum('finished'),
    won: sum('won'),
    practice: sum('practice'),
    archive: sum('archive'),
  };

  const runs = playerRuns(runRows);
  const latest = puzzles.filter((p) => p.started > 0).reduce((m, p) => Math.max(m, p.puzzle), 0);
  const current = latest ? runs.filter((r) => r.last >= latest - 1).map((r) => r.run) : [];

  return {
    game,
    range: { days, from, to: today },
    totals,
    days: dayRows.map((r) => ({
      day: r.day, players: r.players, started: r.started, finished: r.finished, won: r.won, newPlayers: r.new_players,
    })),
    puzzles,
    streaks: { current: histogram(current, 'length'), best: histogram(runs.map((r) => r.best), 'length') },
    retention: histogram(runs.map((r) => r.count), 'daysPlayed'),
  };
}
