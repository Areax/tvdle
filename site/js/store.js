// Persistence. All access goes through a storage object (localStorage in the browser,
// a fake in tests). Unavailable or corrupt storage never throws: it falls back to defaults.
import { sanitizeStats } from './logic.js';

const KEY = 'showtime:v1'; // the TV game
export const MOVIE_KEY = 'showtime:movies:v1'; // the movie game keeps its own games and stats

export const OUTBOX_MAX = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRACKED_KEY = /^(open|finish):(daily|archive|practice):\d+$/;

// player: anonymous id for play results. outbox: results not sent yet. tracked: event keys
// already queued, so nothing is reported twice. optOut: the player switched reporting off.
export function emptyData() {
  return {
    seen: false, daily: {}, archive: {}, replay: {}, stats: sanitizeStats(null),
    player: null, outbox: [], tracked: {}, optOut: false,
  };
}

const isPlainObject = (x) => x != null && typeof x === 'object' && !Array.isArray(x);

function cleanOutbox(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((ev) => isPlainObject(ev) && ev.v === 1 && typeof ev.type === 'string').slice(-OUTBOX_MAX);
}

function cleanTracked(m) {
  const out = {};
  if (!isPlainObject(m)) return out;
  for (const [k, v] of Object.entries(m)) if (v === true && TRACKED_KEY.test(k)) out[k] = true;
  return out;
}

function cleanMap(m) {
  const out = {};
  if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
  for (const [k, v] of Object.entries(m)) {
    if (/^\d+$/.test(k) && v && typeof v === 'object' && Array.isArray(v.guesses)) out[k] = v;
  }
  return out;
}

export function getStorage() {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    const probe = KEY + ':probe';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function load(storage, key = KEY) {
  if (!storage) return emptyData();
  try {
    const raw = storage.getItem(key);
    if (!raw) return emptyData();
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return emptyData();
    return {
      seen: d.seen === true,
      daily: cleanMap(d.daily),
      archive: cleanMap(d.archive),
      replay: cleanMap(d.replay),
      stats: sanitizeStats(d.stats),
      player: typeof d.player === 'string' && UUID.test(d.player) ? d.player.toLowerCase() : null,
      outbox: cleanOutbox(d.outbox),
      tracked: cleanTracked(d.tracked),
      optOut: d.optOut === true,
    };
  } catch {
    return emptyData();
  }
}

export function save(storage, data, key = KEY) {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

// Status of puzzle n for the archive list: 'none' | 'playing' | {won, used}.
export function puzzleStatus(data, n) {
  const d = data.daily[n];
  const a = data.archive[n];
  const g = d && d.status !== 'playing' ? d : a || d;
  if (!g || !Array.isArray(g.guesses) || !g.guesses.length) return { state: 'none' };
  if (g.status === 'won') return { state: 'won', used: g.guesses.length };
  if (g.status === 'lost') return { state: 'lost' };
  return { state: 'playing', used: g.guesses.length };
}
