// Persistence. All access goes through a storage object (localStorage in the browser,
// a fake in tests). Unavailable or corrupt storage never throws: it falls back to defaults.
import { sanitizeStats } from './logic.js';

const KEY = 'showtime:v1';

export function emptyData() {
  return { seen: false, daily: {}, archive: {}, replay: {}, stats: sanitizeStats(null) };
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

export function load(storage) {
  if (!storage) return emptyData();
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return emptyData();
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return emptyData();
    return {
      seen: d.seen === true,
      daily: cleanMap(d.daily),
      archive: cleanMap(d.archive),
      replay: cleanMap(d.replay),
      stats: sanitizeStats(d.stats),
    };
  } catch {
    return emptyData();
  }
}

export function save(storage, data) {
  if (!storage) return false;
  try {
    storage.setItem(KEY, JSON.stringify(data));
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
