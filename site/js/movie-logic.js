// Showtime! movies: pure logic. No DOM, no storage, no clock.
// The state machine, stats, search and dates are shared with the TV game (logic.js).
import { MAX_GUESSES, GAME_NAME, MARK_EMOJI, cleanUrl, tierOf, fold } from './logic.js';

export const MOVIE_CLUE_LABELS = ['Genre', 'Director', 'Stars', 'Year', 'Title letters'];
export const STRIP_MAX = 7; // films shown in the franchise strip

/* ---------- data ---------- */

// Turns the compact movies.json into objects. Returns { list, byId, franchises }.
// Movie: { id, title, aliases, year, mins, imdb, rt, mc, genres[], directors[], stars[], fr, fam }.
// imdb is in tenths (88 = 8.8); rt and mc are 0-100 or null. fr is the index of the franchise
// list shown beside the film, or -1. fam is its family: films of one family are related.
export function expandMovies(data) {
  const name = (i) => data.people[i];
  const list = data.movies.map((r) => ({
    id: r[0], title: r[1], aliases: [], year: r[2], mins: r[3], imdb: r[4], rt: r[5], mc: r[6],
    genres: r[7].map((i) => data.genres[i]),
    directors: r[8].map(name),
    stars: r[9].map(name),
    fr: r[10],
    fam: r[11] == null ? r[10] : r[11],
  }));
  const byId = {};
  for (const m of list) byId[m.id] = m;
  return { list, byId, franchises: data.franchises || [] };
}

// A film can be a puzzle when it has a running time and at least the IMDb score.
export function playable(m) {
  return !!m && typeof m.imdb === 'number' && typeof m.mins === 'number' && m.mins > 0;
}

/* ---------- search ---------- */

const folded = new WeakMap();
function names(item) {
  let f = folded.get(item);
  if (!f) {
    const n = fold(item.title);
    f = [n, n.startsWith('the ') ? n.slice(4) : n];
    folded.set(item, f);
  }
  return f;
}

// Matching titles from a long list, best match first: a title that starts with the query,
// then a word that starts with it, then any other match. Ties keep the list's own order,
// which is by popularity, so the best-known title of a name comes first.
// Items are { id, title }. `exclude` = ids not offered.
export function searchTitles(list, query, exclude = [], limit = 8) {
  const q = fold(query);
  if (!q) return [];
  const qs = q.startsWith('the ') ? q.slice(4) : q;
  const ex = new Set(exclude);
  const tiers = [[], [], []];
  for (const item of list) {
    if (ex.has(item.id)) continue;
    const [n, short] = names(item);
    let rank = 3;
    for (const needle of qs && qs !== q ? [q, qs] : [q]) {
      if (n.startsWith(needle) || short.startsWith(needle)) rank = 0;
      else if (n.includes(' ' + needle)) rank = Math.min(rank, 1);
      else if (n.includes(needle)) rank = Math.min(rank, 2);
    }
    if (rank < 3 && tiers[rank].length < limit) tiers[rank].push(item);
    if (tiers[0].length >= limit) break;
  }
  return [...tiers[0], ...tiers[1], ...tiers[2]].slice(0, limit);
}

/* ---------- formatting ---------- */

export function formatMins(mins) {
  if (typeof mins !== 'number' || !(mins > 0)) return '?';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? h + 'h ' + String(m).padStart(2, '0') + 'm' : m + 'm';
}

// The three scores as { key, label, value (0-100 or null), text, tier }.
export function scoreTiles(m) {
  const tile = (key, label, value, text) => ({ key, label, value, text: value == null ? '–' : text, tier: tierOf(value) });
  return [
    tile('imdb', 'IMDb', m.imdb, (m.imdb / 10).toFixed(1)),
    tile('rt', 'Rotten Tomatoes', m.rt, m.rt + '%'),
    tile('mc', 'Metacritic', m.mc, String(m.mc)),
  ];
}

// "The Dark Knight" -> "T__ D___ K_____": the first letter of each word, the rest hidden.
export function titleLetters(title) {
  return String(title).split(/\s+/).filter(Boolean).map((word) => {
    let first = true;
    let out = '';
    for (const ch of word) {
      if (/[\p{L}\p{N}]/u.test(ch)) {
        out += first ? ch.toUpperCase() : '_';
        first = false;
      } else out += ch;
    }
    return out;
  }).join(' ');
}

export function movieClueValues(m) {
  return [
    m.genres.join(' · ') || 'Not listed',
    m.directors.join(' & ') || 'Not listed',
    m.stars.slice(0, 2).join(', ') || 'Not listed',
    String(m.year),
    titleLetters(m.title),
  ];
}

/* ---------- franchise strip ---------- */

// The films of the answer's franchise in release order, at most STRIP_MAX of them, kept
// around the answer. Returns { films: [{ movie, isAnswer, place }], total, before, after }
// or null for a standalone film. `place` is the 1-based position in the whole franchise.
export function franchiseStrip(answer, db, max = STRIP_MAX) {
  if (!answer || answer.fr < 0) return null;
  const ids = (db.franchises[answer.fr] || []).filter((id) => db.byId[id]);
  const at = ids.indexOf(answer.id);
  if (at < 0 || ids.length < 2) return null;
  let from = Math.max(0, at - Math.floor((max - 1) / 2));
  const to = Math.min(ids.length, from + max);
  from = Math.max(0, to - max);
  return {
    films: ids.slice(from, to).map((id, i) => ({ movie: db.byId[id], isAnswer: id === answer.id, place: from + i + 1 })),
    total: ids.length,
    before: from,
    after: ids.length - to,
  };
}

/* ---------- guesses ---------- */

const shared = (a, b) => a.find((x) => b.includes(x)) || null;

// How one guess relates to the answer:
// { kind: 'hit' | 'close' | 'miss' | 'skip', why?, year? }.
// why: text for a close guess. year: 'newer' | 'older' | 'same', the answer against the guess.
export function markMovieGuess(guess, answer) {
  if (guess == null) return { kind: 'skip' };
  if (guess.id === answer.id) return { kind: 'hit' };
  const year = answer.year > guess.year ? 'newer' : answer.year < guess.year ? 'older' : 'same';
  if (guess.fam >= 0 && guess.fam === answer.fam) return { kind: 'close', why: 'Same franchise', year };
  const director = shared(guess.directors, answer.directors);
  if (director) return { kind: 'close', why: 'Same director: ' + director, year };
  const star = shared(guess.stars, answer.stars);
  if (star) return { kind: 'close', why: 'Shares a star: ' + star, year };
  return { kind: 'miss', year };
}

export function markMovieGuesses(ids, answer, byId) {
  return ids.map((id) => {
    if (id == null) return { kind: 'skip' };
    const g = byId[id];
    return g ? markMovieGuess(g, answer) : { kind: id === answer.id ? 'hit' : 'miss' };
  });
}

export const YEAR_TEXT = { newer: 'Answer is newer', older: 'Answer is older', same: 'Same year' };

/* ---------- share ---------- */

export function movieShareText({ number, room, won, guessesUsed, marks, url }) {
  const score = won ? guessesUsed + '/' + MAX_GUESSES : 'X/' + MAX_GUESSES;
  const head = room ? GAME_NAME + ' · ' + room : GAME_NAME + ' Movies No. ' + number;
  const squares = marks.map((m) => MARK_EMOJI[m.kind] || MARK_EMOJI.miss).join('');
  return head + ' · ' + score + '\n' + squares + '\n' + (room ? String(url) : cleanUrl(url));
}
