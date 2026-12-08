// Showtime! game logic. Pure functions only: no DOM, no storage, no globals.
// Imported by the browser app and by the Node tests.

export const GAME_NAME = 'Showtime!';
export const MAX_GUESSES = 6;
export const CLUE_KEYS = ['years', 'genres', 'network', 'peak', 'lead'];
export const CLUE_LABELS = ['On air', 'Genre', 'Network', 'Top episode', 'Lead'];

/* ---------- Days and puzzle numbers ---------- */

const DAY_MS = 86400000;

// Calendar day index of an ISO date string 'YYYY-MM-DD' (no time zone involved).
export function isoDayIndex(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) throw new Error('Bad ISO date: ' + iso);
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
}

// Calendar day index of a Date in the runtime's local time zone. Uses the local
// Y/M/D only, so daylight-saving shifts (23 or 25 hour days) cannot skew it.
export function localDayIndex(date) {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

export function puzzleNumberFor(date, epochIso) {
  return Math.max(1, localDayIndex(date) - isoDayIndex(epochIso) + 1);
}

export function showIdFor(n, schedule) {
  const len = schedule.length;
  return schedule[(((n - 1) % len) + len) % len];
}

// Local Date (midnight) on which puzzle n is the daily puzzle.
export function dateForPuzzle(n, epochIso) {
  const [y, m, d] = epochIso.split('-').map(Number);
  return new Date(y, m - 1, d + n - 1);
}

// Milliseconds from `date` until the next local midnight.
export function msUntilMidnight(date) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return next.getTime() - date.getTime();
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

export function formatLongDate(date) {
  return WEEKDAYS[date.getDay()] + ' ' + date.getDate() + ' ' + MONTHS[date.getMonth()];
}

export function formatShortDate(date) {
  return date.getDate() + ' ' + MONTHS[date.getMonth()].slice(0, 3) + ' ' + date.getFullYear();
}

/* ---------- Ratings ---------- */

export const TIERS = [
  { key: 'blue', min: 95, bg: '#1F5FE0', fg: '#FFFFFF', emoji: '🟦', name: 'All-timer' },
  { key: 'green', min: 85, bg: '#2B9348', fg: '#111111', emoji: '🟩', name: 'Great' },
  { key: 'yellow', min: 75, bg: '#F4CE3B', fg: '#111111', emoji: '🟨', name: 'Good' },
  { key: 'orange', min: 65, bg: '#F59B3A', fg: '#111111', emoji: '🟧', name: 'Mixed' },
  { key: 'red', min: 50, bg: '#B3261E', fg: '#FFFFFF', emoji: '🟥', name: 'Bad' },
  { key: 'purple', min: -Infinity, bg: '#4A1F6E', fg: '#FFFFFF', emoji: '🟪', name: 'Disaster' },
];
export const UNRATED = { key: 'none', bg: '#EDEDED', fg: '#5F5F5F', emoji: '⬜', name: 'Not rated' };

export function tierOf(v) {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return UNRATED;
  for (const t of TIERS) if (v >= t.min) return t;
  return TIERS[TIERS.length - 1];
}

export function formatRating(v) {
  return v == null ? '?' : (v / 10).toFixed(1);
}

// Average of one season in tenths, rounded; unrated episodes ignored; null if none rated.
export function seasonAverage(col) {
  let sum = 0;
  let k = 0;
  for (const v of col) {
    if (typeof v === 'number') { sum += v; k++; }
  }
  return k ? Math.round(sum / k) : null;
}

export function seasonAverages(show) {
  return show.ratings.map(seasonAverage);
}

export function maxEpisodes(show) {
  return show.ratings.reduce((m, c) => Math.max(m, c.length), 0);
}

export function episodeLabel(show, s, e) {
  return 'S' + show.seasonNumbers[s] + ' E' + (e + 1);
}

/* ---------- Share ---------- */

export function cleanUrl(href) {
  return String(href).split('#')[0].split('?')[0];
}

// One square per guess used, like the guess list: right, close, wrong or skipped.
export const MARK_EMOJI = { hit: '🟩', close: '🟨', miss: '🟥', skip: '⬜' };

export function shareSquares(marks) {
  return marks.map((m) => MARK_EMOJI[m.kind] || MARK_EMOJI.miss).join('');
}

export function shareText({ number, won, guessesUsed, marks, url }) {
  const score = won ? guessesUsed + '/' + MAX_GUESSES : 'X/' + MAX_GUESSES;
  return GAME_NAME + ' No. ' + number + ' · ' + score + '\n' + shareSquares(marks) + '\n' + cleanUrl(url);
}

/* ---------- Close guesses ---------- */
// A wrong guess is "close" when it shares a franchise with the answer, or its main genre
// (the first one listed) falls in the same broad family. The franchise list is also used by
// tools/build-data.mjs to keep related shows apart in the schedule.

export const FRANCHISES = [
  ['dexter', 'dexter-new-blood', 'dexter-resurrection'],
  ['breaking-bad', 'better-call-saul'],
  ['game-of-thrones', 'house-of-the-dragon'],
  ['arrow', 'the-flash'],
  ['the-mandalorian', 'andor'],
  ['wandavision', 'loki'],
];

export const GENRE_FAMILIES = [
  { key: 'crime', name: 'Crime & thriller',
    genres: ['Crime', 'Thriller', 'Political thriller', 'Spy thriller', 'Heist', 'Action'] },
  { key: 'speculative', name: 'Sci-fi, fantasy & horror',
    genres: ['Sci-fi', 'Fantasy', 'Urban fantasy', 'Superhero', 'Horror', 'Horror anthology',
      'Post-apocalyptic drama', 'Dystopian drama', 'Mystery'] },
  { key: 'drama', name: 'Drama',
    genres: ['Drama', 'Period drama', 'Historical drama', 'Medical drama', 'Teen drama', 'Legal drama',
      'Political drama', 'Western', 'Martial arts'] },
  { key: 'comedy', name: 'Comedy',
    genres: ['Comedy', 'Comedy-drama', 'Sitcom', 'Medical comedy', 'Musical', 'Dark comedy'] },
  { key: 'animation', name: 'Animation', genres: ['Animation', 'Anime'] },
];

export function franchiseOf(id) {
  return FRANCHISES.findIndex((f) => f.includes(id));
}

export function genreFamily(show) {
  const main = String((show && show.genres) || '').split(' · ')[0].trim();
  return GENRE_FAMILIES.find((f) => f.genres.includes(main)) || null;
}

// How one guess relates to the answer: { kind: 'hit' | 'close' | 'miss' | 'skip', why? }.
// `why` is 'franchise' or the genre family's name for a close guess.
export function markGuess(guess, answer) {
  if (guess == null) return { kind: 'skip' };
  if (guess.id === answer.id) return { kind: 'hit' };
  const f = franchiseOf(guess.id);
  if (f >= 0 && f === franchiseOf(answer.id)) return { kind: 'close', why: 'franchise' };
  const a = genreFamily(answer);
  if (a && a === genreFamily(guess)) return { kind: 'close', why: a.name };
  return { kind: 'miss' };
}

// Marks for a list of guessed ids (null = skip), looked up in `byId`.
export function markGuesses(ids, answer, byId) {
  return ids.map((id) => markGuess(id == null ? null : (byId[id] || { id, genres: '' }), answer));
}

/* ---------- Search ---------- */

export function fold(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripThe(s) {
  return s.startsWith('the ') ? s.slice(4) : s;
}

function rankName(name, q, qs) {
  const n = fold(name);
  const variants = [n, stripThe(n)];
  let best = Infinity;
  for (const v of variants) {
    for (const needle of [q, qs]) {
      if (!needle) continue;
      if (v.startsWith(needle)) best = Math.min(best, 0);
      else if (v.includes(' ' + needle)) best = Math.min(best, 1);
      else if (v.includes(needle)) best = Math.min(best, 2);
    }
  }
  return best;
}

// Returns matching shows (objects), prefix matches first. `exclude` = ids not offered.
export function searchShows(shows, query, exclude = [], limit = 8) {
  const q = fold(query);
  if (!q) return [];
  const qs = stripThe(q);
  const ex = new Set(exclude);
  const out = [];
  for (const show of shows) {
    if (ex.has(show.id)) continue;
    let best = rankName(show.title, q, qs);
    for (const a of show.aliases || []) best = Math.min(best, rankName(a, q, qs) + 0.5);
    if (best < Infinity) out.push({ show, rank: Math.floor(best) });
  }
  out.sort((a, b) => a.rank - b.rank || a.show.title.localeCompare(b.show.title));
  return out.slice(0, limit).map((o) => o.show);
}

/* ---------- Top-episode masking ---------- */

const MASK_STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for', 'at', 'by', 'is', 'it', 'its', 'or', 'with', 'from']);
const WORDS = /[\p{L}\p{N}]+/gu;

// Words that would give the show away: every significant word of its title and aliases.
function maskWords(show) {
  const words = new Set();
  const keep = (w) => {
    if (!w || MASK_STOP.has(w)) return;
    if (w.length >= 3 || (/^\d+$/.test(w) && w.length >= 2)) words.add(w);
  };
  for (const name of [show.title, ...(show.aliases || [])]) {
    // Two splits: on every non-letter ("Marvel", "s") and with dots and apostrophes
    // dropped first ("marvels", "shield"), so either spelling in an episode title is caught.
    for (const m of String(name).matchAll(WORDS)) keep(fold(m[0]));
    const parts = fold(name).split(' ').filter(Boolean);
    parts.forEach(keep);
    // A one-word title is always hidden, however short ("You", "24").
    const core = parts.filter((w) => !MASK_STOP.has(w));
    if (name === show.title && core.length === 1) words.add(core[0]);
  }
  return words;
}

// Splits an episode title into segments, hiding each word that is a word of the show's
// title or of an alias, or that starts with one of four letters or more ("Ricklantis").
// Returns [{ text, masked }].
export function maskSegments(epTitle, show) {
  const src = String(epTitle);
  const words = maskWords(show);
  const long = [...words].filter((w) => w.length >= 4);
  const segs = [];
  let at = 0;
  for (const m of src.matchAll(WORDS)) {
    const w = fold(m[0]);
    if (!w || !(words.has(w) || long.some((t) => w.startsWith(t)))) continue;
    if (m.index > at) segs.push({ text: src.slice(at, m.index), masked: false });
    segs.push({ text: m[0], masked: true });
    at = m.index + m[0].length;
  }
  if (at < src.length || !segs.length) segs.push({ text: src.slice(at), masked: false });
  return segs;
}

export const MASK = '•••';

export function maskTitle(epTitle, show) {
  return maskSegments(epTitle, show).map((s) => (s.masked ? MASK : s.text)).join('');
}

export function clueValues(show) {
  const [s, e] = show.peak;
  return [show.years, show.genres, show.network, maskTitle(show.titles[s][e], show), show.lead];
}

/* ---------- Game state machine ---------- */
// guesses: array of show ids; null = skip.

export function newGame(answerId) {
  return { answer: answerId, guesses: [], status: 'playing' };
}

export function missCount(game) {
  return game.guesses.filter((g) => g !== game.answer).length;
}

export function guessesUsed(game) {
  return game.guesses.length;
}

export function openClues(game) {
  return game.status === 'playing' ? Math.min(CLUE_KEYS.length, missCount(game)) : CLUE_KEYS.length;
}

export function canGuess(game, id) {
  return game.status === 'playing' && typeof id === 'string' && !game.guesses.includes(id);
}

function advance(game, entry) {
  const guesses = [...game.guesses, entry];
  let status = 'playing';
  if (entry !== null && entry === game.answer) status = 'won';
  else if (guesses.length >= MAX_GUESSES) status = 'lost';
  return { ...game, guesses, status };
}

export function applyGuess(game, id) {
  if (!canGuess(game, id)) return game;
  return advance(game, id);
}

export function applySkip(game) {
  if (game.status !== 'playing') return game;
  return advance(game, null);
}

// Restores a saved game for `answerId`, or a new one if the save is missing or invalid.
export function restoreGame(saved, answerId, validIds) {
  if (!saved || typeof saved !== 'object' || saved.answer !== answerId || !Array.isArray(saved.guesses)) {
    return newGame(answerId);
  }
  let g = newGame(answerId);
  for (const x of saved.guesses.slice(0, MAX_GUESSES)) {
    if (x === null) g = applySkip(g);
    else if (typeof x === 'string' && (!validIds || validIds.has(x))) g = applyGuess(g, x);
    if (g.status !== 'playing') break;
  }
  return g;
}

/* ---------- Stats and streaks ---------- */

export function emptyStats() {
  return {
    played: 0, wins: 0, dist: [0, 0, 0, 0, 0, 0], streak: 0, best: 0, lastWon: null, lastRecorded: null,
    playStreak: 0, bestPlay: 0,
  };
}

const nonNeg = (x) => (Number.isInteger(x) && x >= 0 ? x : 0);
const intOrNull = (x) => (Number.isInteger(x) ? x : null);

export function sanitizeStats(s) {
  const base = emptyStats();
  if (!s || typeof s !== 'object') return base;
  const dist = Array.isArray(s.dist) && s.dist.length === 6 ? s.dist.map(nonNeg) : base.dist;
  const out = {
    played: nonNeg(s.played), wins: nonNeg(s.wins), dist, streak: nonNeg(s.streak), best: nonNeg(s.best),
    lastWon: intOrNull(s.lastWon), lastRecorded: intOrNull(s.lastRecorded),
  };
  if (out.wins > out.played) out.wins = out.played;
  if (out.best < out.streak) out.best = out.streak;
  // The day streak came later: older saves get one worked out from what they have.
  if (out.lastRecorded == null) out.playStreak = 0;
  else if (Number.isInteger(s.playStreak) && s.playStreak >= 1) out.playStreak = s.playStreak;
  else out.playStreak = out.lastWon === out.lastRecorded ? Math.max(1, out.streak) : 1;
  out.bestPlay = Math.max(Number.isInteger(s.bestPlay) && s.bestPlay >= 0 ? s.bestPlay : out.best, out.playStreak);
  return out;
}

// Records a finished daily puzzle n. Idempotent: a puzzle already recorded is ignored.
export function recordResult(stats, n, won, used) {
  const s = sanitizeStats(stats);
  if (s.lastRecorded != null && n <= s.lastRecorded) return s;
  const dist = [...s.dist];
  let streak = 0;
  if (won) {
    streak = s.lastWon === n - 1 ? s.streak + 1 : 1;
    if (used >= 1 && used <= 6) dist[used - 1]++;
  }
  const playStreak = s.lastRecorded === n - 1 ? s.playStreak + 1 : 1;
  return {
    played: s.played + 1,
    wins: s.wins + (won ? 1 : 0),
    dist,
    streak,
    best: Math.max(s.best, streak),
    lastWon: won ? n : s.lastWon,
    lastRecorded: n,
    playStreak,
    bestPlay: Math.max(s.bestPlay, playStreak),
  };
}

// Streak to display on day `today`: broken if the last win is older than yesterday.
export function currentStreak(stats, today) {
  const s = sanitizeStats(stats);
  if (s.lastWon == null || s.lastWon < today - 1) return 0;
  return s.streak;
}

// Day streak to display on day `today`: broken if the last puzzle played is older than yesterday.
export function currentPlayStreak(stats, today) {
  const s = sanitizeStats(stats);
  if (s.lastRecorded == null || s.lastRecorded < today - 1) return 0;
  return s.playStreak;
}

export function winPercent(stats) {
  const s = sanitizeStats(stats);
  return s.played ? Math.round((s.wins / s.played) * 100) : 0;
}

/* ---------- Play results ---------- */

const pad2 = (x) => String(x).padStart(2, '0');

// 'YYYY-MM-DD' of a Date in the runtime's local time zone.
export function localDay(date) {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

// Identifies an event for the "already reported" marks: type, mode and puzzle.
export function eventKey(ev) {
  return ev.type + ':' + ev.mode + ':' + ev.puzzle;
}

// The payload POSTed to the play-results API.
export function buildEvent({ type, mode, player, puzzle, show, day, game }) {
  const ev = { v: 1, type, player, puzzle, mode, show, day };
  if (type === 'finish') {
    ev.won = game.status === 'won';
    ev.guesses = [...game.guesses];
  }
  return ev;
}

/* ---------- Grid layout ---------- */

const gapFor = (k) => (k <= 10 ? 4 : k <= 20 ? 2 : 1);

// Picks cell sizes so a show's whole grid fits `width` and roughly `budget` px of height.
// numbers=true: each cell prints its rating. numbers=false: compact heat map, values are
// read by tapping/focusing a cell (the app shows a readout line).
export function gridLayout({ seasons: n, rows: r, width: W, budget: H, maxCol = 64, maxRow = 30 }) {
  const colGap = gapFor(n);
  const rowGap = gapFor(r);
  const fitRow = Math.floor((H - (r - 1) * rowGap) / r);

  const labelN = 26;
  const colN = Math.min(maxCol, Math.floor((W - labelN - colGap * n) / n));
  const rowN = Math.min(maxRow, Math.max(16, fitRow));
  const font = Math.min(15, Math.floor(colN * 0.42), Math.round(rowN * 0.62));
  // Few wide columns (e.g. one 37-episode season) may run taller: the shape stays simple.
  const tall = r * (rowN + rowGap) <= H * (colN >= 48 ? 2.4 : 1.75);
  if (colN >= 24 && font >= 10 && tall) {
    return {
      numbers: true, labelW: labelN, colW: colN, rowH: rowN, colGap, rowGap, font,
      avgFont: Math.min(17, font + 2), headFont: Math.min(12, font), every: 1, seasonPrefix: colN >= 30,
    };
  }
  const labelC = 22;
  const colC = Math.max(4, Math.min(maxCol, Math.floor((W - labelC - colGap * n) / n)));
  const rowC = Math.max(4, Math.min(24, fitRow, Math.round(colC * 1.25)));
  return {
    numbers: false, labelW: labelC, colW: colC, rowH: rowC, colGap, rowGap, font: 0,
    avgFont: 0, headFont: Math.max(9, Math.min(11, colC)), every: 5, seasonPrefix: false,
  };
}

// Layout for a show too big to print numbers at the fitted size, when the player asks for
// them anyway: readable fixed-size cells; the grid then scrolls sideways.
export function numbersLayout() {
  return {
    numbers: true, expanded: true, labelW: 28, colW: 40, rowH: 24, colGap: 2, rowGap: 2, font: 13,
    avgFont: 14, headFont: 11, every: 1, seasonPrefix: true,
  };
}

// Whether a label is shown for index i (0-based) out of k when only every `every`th is printed.
export function labelShown(i, k, every) {
  if (every <= 1 || k <= 12) return true;
  return i === 0 || (i + 1) % every === 0;
}

/* ---------- Text alternative ---------- */

export function gridSummary(show, revealed) {
  const avgs = seasonAverages(show);
  const n = show.ratings.length;
  const parts = [];
  parts.push(n === 1 ? 'One season.' : n + ' seasons.');
  show.ratings.forEach((col, i) => {
    const unrated = col.filter((v) => v == null).length;
    let t = 'Season ' + show.seasonNumbers[i] + ': ' + col.length + (col.length === 1 ? ' episode' : ' episodes');
    t += avgs[i] == null ? ', not rated yet' : ', average ' + formatRating(avgs[i]);
    if (unrated && avgs[i] != null) t += ', ' + unrated + ' not rated yet';
    parts.push(t + '.');
  });
  if (revealed) {
    parts.push('Highest rated: ' + episodeLabel(show, show.peak[0], show.peak[1]) + ', ' +
      formatRating(show.ratings[show.peak[0]][show.peak[1]]) + '.');
    parts.push('Lowest rated: ' + episodeLabel(show, show.low[0], show.low[1]) + ', ' +
      formatRating(show.ratings[show.low[0]][show.low[1]]) + '.');
  }
  return parts.join(' ');
}
