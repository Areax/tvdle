// Make your own: rooms and their results. A room is a title a host picked, reached by a
// short code. Players post one result each under a name they choose.
// Everything talks to Postgres through `db.query(text, params) -> Promise<rows>`.
import { randomInt } from 'node:crypto';

export const ROOM_SCHEMA = [
  `create table if not exists rooms (
    code text primary key,
    kind text not null check (kind in ('movie', 'tv')),
    title_id text not null,
    host text not null default '',
    who text not null,
    at bigint not null
  )`,
  'create index if not exists rooms_who on rooms (who, at)',
  `create table if not exists room_results (
    code text not null references rooms (code) on delete cascade,
    player uuid not null,
    name text not null,
    won boolean not null,
    used smallint not null check (used between 1 and 6),
    marks text not null,
    at bigint not null,
    primary key (code, player)
  )`,
];

export const ROOMS_PER_HOUR = 20; // per caller
export const RESULTS_PER_ROOM = 300;
export const NAME_MAX = 20;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no i, l, o, 0, 1
const CODE = /^[a-z0-9]{4,12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE = /^tt\d{5,10}$/;
const MARKS = /^[hcms]{1,6}$/;

const fail = (error) => ({ ok: false, error });
const plain = (x) => x != null && typeof x === 'object' && !Array.isArray(x);

// A display name: control characters dropped, spaces collapsed, at most NAME_MAX characters.
export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return [...raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('').trim();
}

export function newCode(length = 6) {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export const validCode = (c) => typeof c === 'string' && CODE.test(c);

// titles: { movie: Set of ids, tv: Set of ids } a room may be made for.
export function validateRoom(body, titles) {
  if (!plain(body) || body.v !== 1) return fail('unknown version');
  const { kind, title, player } = body;
  if (kind !== 'movie' && kind !== 'tv') return fail('bad kind');
  if (typeof title !== 'string' || !TITLE.test(title)) return fail('bad title');
  if (typeof player !== 'string' || !UUID.test(player)) return fail('bad player');
  if (titles && !(titles[kind] && titles[kind].has(title))) return fail('unknown title');
  return { ok: true, room: { kind, title, host: cleanName(body.host) } };
}

export function validateResult(body) {
  if (!plain(body) || body.v !== 1) return fail('unknown version');
  const { code, player, won, used, marks } = body;
  if (!validCode(code)) return fail('bad code');
  if (typeof player !== 'string' || !UUID.test(player)) return fail('bad player');
  const name = cleanName(body.name);
  if (!name) return fail('bad name');
  if (typeof won !== 'boolean') return fail('bad won');
  if (!Number.isInteger(used) || used < 1 || used > 6) return fail('bad used');
  if (typeof marks !== 'string' || !MARKS.test(marks) || marks.length !== used) return fail('bad marks');
  const hits = [...marks].filter((c) => c === 'h').length;
  if (won ? !(hits === 1 && marks.endsWith('h')) : !(hits === 0 && used === 6)) return fail('result does not match the marks');
  return { ok: true, result: { code, player: player.toLowerCase(), name, won, used, marks } };
}

// Creates a room. Returns { code }, or { limited: true } when the caller made too many.
export async function createRoom(db, room, who, nowS) {
  const recent = await db.query('select count(*)::int as n from rooms where who = $1 and at > $2', [who, nowS - 3600]);
  if (recent[0].n >= ROOMS_PER_HOUR) return { limited: true };
  for (let tries = 0; tries < 6; tries++) {
    const code = newCode(tries < 4 ? 6 : 8);
    const rows = await db.query(
      `insert into rooms (code, kind, title_id, host, who, at) values ($1, $2, $3, $4, $5, $6)
       on conflict (code) do nothing returning code`,
      [code, room.kind, room.title, room.host, who, nowS],
    );
    if (rows.length) return { code };
  }
  throw new Error('no free room code');
}

export async function readRoom(db, code) {
  const rooms = await db.query('select code, kind, title_id, host, at::float8 as at from rooms where code = $1', [code]);
  if (!rooms.length) return null;
  const results = await db.query(
    `select name, won, used::int as used, marks, at::float8 as at from room_results
     where code = $1 order by at limit ${RESULTS_PER_ROOM}`,
    [code],
  );
  const r = rooms[0];
  return { code: r.code, kind: r.kind, title: r.title_id, host: r.host, at: Number(r.at), results: results.map((x) => ({ ...x, at: Number(x.at) })) };
}

// Stores a player's result once: a second post from the same player changes nothing.
// Returns { stored }, { missing: true } for an unknown room, or { full: true }.
export async function storeResult(db, result, nowS) {
  const room = await db.query('select 1 as ok from rooms where code = $1', [result.code]);
  if (!room.length) return { missing: true };
  const count = await db.query('select count(*)::int as n from room_results where code = $1', [result.code]);
  if (count[0].n >= RESULTS_PER_ROOM) return { full: true };
  const rows = await db.query(
    `insert into room_results (code, player, name, won, used, marks, at) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (code, player) do nothing returning 1 as stored`,
    [result.code, result.player, result.name, result.won, result.used, result.marks, nowS],
  );
  return { stored: rows.length > 0 };
}
