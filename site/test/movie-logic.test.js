// Movie game: pure logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';
import * as M from '../js/movie-logic.js';

// A small data file in the shape tools/build-pool.mjs writes.
const DATA = {
  meta: { epoch: '2026-12-27' },
  schedule: ['tt0000002'],
  genres: ['Action', 'Crime', 'Drama', 'Sci-fi', 'Comedy'],
  people: ['Chris Nolan', 'Christian Bale', 'Heath Ledger', 'Michael Caine', 'Leo DiCaprio', 'Some Director', 'A Star', 'B Star'],
  franchises: [['tt0000001', 'tt0000002', 'tt0000003']],
  movies: [
    ['tt0000002', 'The Dark Knight', 2008, 152, 90, 94, 84, [0, 1, 2], [0], [1, 2, 3], 0],
    ['tt0000004', 'Inception', 2010, 148, 88, 87, 74, [0, 3], [0], [4, 3], -1],
    ['tt0000001', 'Batman Begins', 2005, 140, 82, 85, 70, [0, 1], [0], [1, 3], 0],
    ['tt0000003', 'The Dark Knight Rises', 2012, 164, 84, 87, 78, [0, 2], [0], [1, 3], 0],
    ['tt0000005', 'The Departed', 2006, 151, 85, 91, 85, [1, 2], [5], [4, 6], -1],
    ['tt0000006', 'Knight and Day', 2010, 109, 63, 52, 46, [0, 4], [5], [6, 7], -1],
    ['tt0000007', 'Obscure Film', 1999, 95, 61, null, null, [2], [], [], -1],
  ],
};
const db = M.expandMovies(DATA);
const by = db.byId;
const TDK = by.tt0000002;

test('expandMovies turns rows into films with names', () => {
  assert.equal(db.list.length, 7);
  assert.deepEqual(TDK, {
    id: 'tt0000002', title: 'The Dark Knight', aliases: [], year: 2008, mins: 152, imdb: 90, rt: 94, mc: 84,
    genres: ['Action', 'Crime', 'Drama'], directors: ['Chris Nolan'], stars: ['Christian Bale', 'Heath Ledger', 'Michael Caine'], fr: 0, fam: 0,
  });
  assert.equal(M.playable(TDK), true);
  assert.equal(M.playable(null), false);
});

test('formatMins', () => {
  assert.equal(M.formatMins(152), '2h 32m');
  assert.equal(M.formatMins(120), '2h 00m');
  assert.equal(M.formatMins(125), '2h 05m');
  assert.equal(M.formatMins(45), '45m');
});

test('scoreTiles puts the three scores on one scale', () => {
  const tiles = M.scoreTiles(TDK);
  assert.deepEqual(tiles.map((t) => t.key), ['imdb', 'rt', 'mc']);
  assert.deepEqual(tiles.map((t) => t.text), ['9.0', '94%', '84']);
  assert.deepEqual(tiles.map((t) => t.value), [90, 94, 84]);
  assert.equal(tiles[0].tier, L.tierOf(90));
  const none = M.scoreTiles(by.tt0000007);
  assert.equal(none[1].value, null);
  assert.equal(none[1].text, '–');
});

test('titleLetters keeps first letters, spaces and punctuation', () => {
  assert.equal(M.titleLetters('The Dark Knight'), 'T__ D___ K_____');
  assert.equal(M.titleLetters('Se7en'), 'S____');
  assert.equal(M.titleLetters('WALL·E').length, 'WALL·E'.length);
  assert.equal(M.titleLetters("Ocean's Eleven")[0], 'O');
  assert.ok(!/[a-z]/.test(M.titleLetters('Spider-Man: No Way Home').replace(/[SMNWH]/g, '')));
});

test('movieClueValues: genre, director, two stars, year, letters', () => {
  assert.deepEqual(M.movieClueValues(TDK), ['Action · Crime · Drama', 'Chris Nolan', 'Christian Bale, Heath Ledger', '2008', 'T__ D___ K_____']);
  assert.equal(M.movieClueValues(by.tt0000007)[1], 'Not listed');
  assert.equal(M.MOVIE_CLUE_LABELS.length, L.CLUE_KEYS.length); // the shared state machine opens one clue per miss
});

test('franchiseStrip lists the franchise in release order and marks the answer', () => {
  const s = M.franchiseStrip(TDK, db);
  assert.equal(s.total, 3);
  assert.deepEqual(s.films.map((f) => f.movie.title), ['Batman Begins', 'The Dark Knight', 'The Dark Knight Rises']);
  assert.deepEqual(s.films.map((f) => f.isAnswer), [false, true, false]);
  assert.deepEqual(s.films.map((f) => f.place), [1, 2, 3]);
  assert.equal(M.franchiseStrip(by.tt0000004, db), null); // standalone
});

test('franchiseStrip keeps a window around the answer in a long franchise', () => {
  const ids = Array.from({ length: 12 }, (_, i) => 'tt10000' + String(i).padStart(2, '0'));
  const big = M.expandMovies({
    ...DATA, franchises: [ids],
    movies: ids.map((id, i) => [id, 'Film ' + i, 2000 + i, 100, 70, 70, 70, [0], [0], [1], 0]),
  });
  const mid = M.franchiseStrip(big.byId[ids[6]], big);
  assert.equal(mid.films.length, M.STRIP_MAX);
  assert.equal(mid.films.filter((f) => f.isAnswer).length, 1);
  assert.equal(mid.before + mid.films.length + mid.after, 12);
  const last = M.franchiseStrip(big.byId[ids[11]], big);
  assert.equal(last.after, 0);
  assert.equal(last.films[last.films.length - 1].isAnswer, true);
  const first = M.franchiseStrip(big.byId[ids[0]], big);
  assert.equal(first.before, 0);
  assert.equal(first.films[0].isAnswer, true);
});

test('markMovieGuess: hit, close reasons in order, miss, skip, and the year hint', () => {
  assert.deepEqual(M.markMovieGuess(null, TDK), { kind: 'skip' });
  assert.deepEqual(M.markMovieGuess(TDK, TDK), { kind: 'hit' });
  assert.deepEqual(M.markMovieGuess(by.tt0000001, TDK), { kind: 'close', why: 'Same franchise', year: 'newer' });
  assert.deepEqual(M.markMovieGuess(by.tt0000003, TDK), { kind: 'close', why: 'Same franchise', year: 'older' });
  assert.deepEqual(M.markMovieGuess(by.tt0000004, TDK), { kind: 'close', why: 'Same director: Chris Nolan', year: 'older' });
  assert.deepEqual(M.markMovieGuess(by.tt0000004, by.tt0000005), { kind: 'close', why: 'Shares a star: Leo DiCaprio', year: 'older' });
  assert.deepEqual(M.markMovieGuess(by.tt0000006, TDK), { kind: 'miss', year: 'older' });
  assert.deepEqual(M.markMovieGuess(by.tt0000006, by.tt0000004), { kind: 'miss', year: 'same' });
});

test('a film of the same family is close even when its strip is another group', () => {
  // Two trilogies of one saga: separate strips (fr), one family (fam).
  const saga = M.expandMovies({
    ...DATA, franchises: [['tt1', 'tt2'], ['tt3', 'tt4']],
    movies: [
      ['tt1', 'Saga I', 1999, 100, 70, 70, 70, [0], [5], [6], 0, 0],
      ['tt2', 'Saga II', 2002, 100, 70, 70, 70, [0], [5], [6], 0, 0],
      ['tt3', 'Saga IV', 1977, 100, 70, 70, 70, [0], [0], [1], 1, 0],
      ['tt4', 'Saga V', 1980, 100, 70, 70, 70, [0], [0], [1], 1, 0],
    ],
  });
  assert.deepEqual(M.markMovieGuess(saga.byId.tt1, saga.byId.tt3), { kind: 'close', why: 'Same franchise', year: 'older' });
  assert.deepEqual(M.franchiseStrip(saga.byId.tt3, saga).films.map((f) => f.movie.id), ['tt3', 'tt4']);
});

test('markMovieGuesses handles skips and unknown ids', () => {
  const marks = M.markMovieGuesses([null, 'tt0000006', 'tt9999999', 'tt0000002'], TDK, by);
  assert.deepEqual(marks.map((m) => m.kind), ['skip', 'miss', 'miss', 'hit']);
});

test('searchTitles: prefix first, then word starts, then anywhere; list order breaks ties', () => {
  const titles = (q, ex) => M.searchTitles(db.list, q, ex).map((m) => m.title);
  assert.deepEqual(titles('dark'), ['The Dark Knight', 'The Dark Knight Rises']);
  assert.deepEqual(titles('the dark'), ['The Dark Knight', 'The Dark Knight Rises']);
  assert.deepEqual(titles('knight'), ['Knight and Day', 'The Dark Knight', 'The Dark Knight Rises']);
  assert.deepEqual(titles('cept'), ['Inception']);
  assert.deepEqual(titles('dark', ['tt0000002']), ['The Dark Knight Rises']);
  assert.deepEqual(titles('   '), []);
  assert.deepEqual(titles('zzz'), []);
  assert.equal(M.searchTitles(db.list, 'e', [], 3).length, 3);
});

test('movieShareText for the daily film and for a room', () => {
  const marks = [{ kind: 'skip' }, { kind: 'miss' }, { kind: 'close' }, { kind: 'hit' }];
  assert.equal(
    M.movieShareText({ number: 12, won: true, guessesUsed: 4, marks, url: 'https://example.com/?x=1#y' }),
    'Showtime! Movies No. 12 · 4/6\n⬜🟥🟨🟩\n' + L.cleanUrl('https://example.com/?x=1#y'),
  );
  const lost = M.movieShareText({ room: 'Sam’s film', won: false, guessesUsed: 6, marks: marks.slice(0, 3), url: 'https://example.com/?room=abc234' });
  assert.equal(lost, 'Showtime! · Sam’s film · X/6\n⬜🟥🟨\nhttps://example.com/?room=abc234');
});

test('the shared state machine plays a film game', () => {
  let g = L.newGame(TDK.id);
  g = L.applySkip(g);
  g = L.applyGuess(g, 'tt0000004');
  assert.equal(L.openClues(g), 2);
  g = L.applyGuess(g, TDK.id);
  assert.equal(g.status, 'won');
  assert.equal(L.guessesUsed(g), 3);
});
