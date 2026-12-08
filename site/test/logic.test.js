// Run from the project folder: node --test
process.env.TZ = 'America/New_York';

import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';
import { load, save, emptyData, puzzleStatus } from '../js/store.js';

const EPOCH = '2026-12-05';

test('timezone override is active (DST tests depend on it)', () => {
  // New York is UTC-5 in winter and UTC-4 in summer.
  assert.equal(new Date(2027, 0, 15).getTimezoneOffset(), 300);
  assert.equal(new Date(2027, 6, 15).getTimezoneOffset(), 240);
});

test('day numbering: epoch is No. 1, next day No. 2', () => {
  assert.equal(L.puzzleNumberFor(new Date(2026, 11, 5, 0, 0, 1), EPOCH), 1);
  assert.equal(L.puzzleNumberFor(new Date(2026, 11, 5, 23, 59, 59), EPOCH), 1);
  assert.equal(L.puzzleNumberFor(new Date(2026, 11, 6, 0, 0, 0), EPOCH), 2);
  assert.equal(L.puzzleNumberFor(new Date(2027, 0, 10, 12), EPOCH), 37);
});

test('day numbering: date before the epoch never goes below 1', () => {
  assert.equal(L.puzzleNumberFor(new Date(2026, 11, 4, 23, 59), EPOCH), 1);
  assert.equal(L.puzzleNumberFor(new Date(2020, 0, 1), EPOCH), 1);
});

test('day numbering across the spring-forward DST boundary (23-hour day)', () => {
  // US DST starts 14 March 2027 at 02:00 local.
  const before = L.puzzleNumberFor(new Date(2027, 2, 13, 23, 30), EPOCH);
  const sameDayAfterShift = L.puzzleNumberFor(new Date(2027, 2, 14, 23, 30), EPOCH);
  const justAfterMidnight = L.puzzleNumberFor(new Date(2027, 2, 15, 0, 0, 30), EPOCH);
  assert.equal(sameDayAfterShift - before, 1);
  assert.equal(justAfterMidnight - sameDayAfterShift, 1);
  assert.equal(L.puzzleNumberFor(new Date(2027, 2, 14, 0, 0, 0), EPOCH), 100);
  assert.equal(L.puzzleNumberFor(new Date(2027, 2, 14, 23, 59, 59), EPOCH), 100);
});

test('day numbering across the fall-back DST boundary (25-hour day)', () => {
  // US DST ends 7 November 2027 at 02:00 local.
  const n = L.puzzleNumberFor(new Date(2027, 10, 7, 0, 30), EPOCH);
  assert.equal(L.puzzleNumberFor(new Date(2027, 10, 7, 23, 59, 59), EPOCH), n);
  assert.equal(L.puzzleNumberFor(new Date(2027, 10, 8, 0, 0, 1), EPOCH), n + 1);
  assert.equal(L.puzzleNumberFor(new Date(2027, 10, 6, 23, 59, 59), EPOCH), n - 1);
});

test('dateForPuzzle round-trips, schedule wraps, midnight countdown handles DST', () => {
  for (const n of [1, 2, 37, 100, 340, 500]) {
    assert.equal(L.puzzleNumberFor(L.dateForPuzzle(n, EPOCH), EPOCH), n);
  }
  const sched = ['a', 'b', 'c'];
  assert.equal(L.showIdFor(1, sched), 'a');
  assert.equal(L.showIdFor(3, sched), 'c');
  assert.equal(L.showIdFor(4, sched), 'a');
  assert.equal(L.msUntilMidnight(new Date(2027, 2, 13, 23, 0)), 3600000);
  assert.equal(L.msUntilMidnight(new Date(2027, 2, 14, 0, 0)), 23 * 3600000);
  assert.equal(L.formatLongDate(new Date(2026, 11, 5)), 'Saturday 5 December');
});

test('tiers at every threshold', () => {
  const cases = [
    [100, 'blue'], [95, 'blue'], [94, 'green'], [85, 'green'], [84, 'yellow'], [75, 'yellow'],
    [74, 'orange'], [65, 'orange'], [64, 'red'], [50, 'red'], [49, 'purple'], [10, 'purple'], [0, 'purple'],
  ];
  for (const [v, key] of cases) assert.equal(L.tierOf(v).key, key, 'value ' + v);
  assert.equal(L.tierOf(null).key, 'none');
  assert.equal(L.tierOf(95).bg, '#1F5FE0');
  assert.equal(L.tierOf(95).fg, '#FFFFFF');
  assert.equal(L.tierOf(85).bg, '#2B9348');
  assert.equal(L.tierOf(85).fg, '#111111');
  assert.equal(L.tierOf(75).bg, '#F4CE3B');
  assert.equal(L.tierOf(65).bg, '#F59B3A');
  assert.equal(L.tierOf(50).bg, '#B3261E');
  assert.equal(L.tierOf(50).fg, '#FFFFFF');
  assert.equal(L.tierOf(49).bg, '#4A1F6E');
  assert.equal(L.tierOf(null).bg, '#EDEDED');
  assert.equal(L.tierOf(null).fg, '#5F5F5F');
  assert.equal(L.formatRating(87), '8.7');
  assert.equal(L.formatRating(100), '10.0');
  assert.equal(L.formatRating(null), '?');
});

test('season averages ignore unrated episodes', () => {
  assert.equal(L.seasonAverage([88, 86, 91, 88, 92, null, null, null, null, null]), 89);
  assert.equal(L.seasonAverage([80, null, 90]), 85);
  assert.equal(L.seasonAverage([null, null]), null);
  assert.equal(L.seasonAverage([]), null);
  assert.equal(L.seasonAverage([84, 85]), 85); // 84.5 rounds up
});

test('share text has one square per guess: right, close, wrong, skipped', () => {
  const marks = (...kinds) => kinds.map((kind) => ({ kind }));
  assert.equal(
    L.shareText({ number: 37, won: true, guessesUsed: 4, marks: marks('miss', 'skip', 'close', 'hit'), url: 'https://john.fun/finale/?n=3#x' }),
    'Showtime! No. 37 · 4/6\n🟥⬜🟨🟩\nhttps://john.fun/finale/',
  );
  assert.equal(
    L.shareText({ number: 5, won: false, guessesUsed: 6, marks: marks('miss', 'miss', 'close', 'skip', 'close', 'miss'), url: 'http://localhost:8000/swarm/c/' }),
    'Showtime! No. 5 · X/6\n🟥🟥🟨⬜🟨🟥\nhttp://localhost:8000/swarm/c/',
  );
});

test('markGuess: same franchise or same genre family is close', () => {
  const show = (id, genres) => ({ id, genres });
  const dexterNew = show('dexter-new-blood', 'Crime · Drama · Mystery');
  const resurrection = show('dexter-resurrection', 'Crime · Drama · Mystery');
  const ozark = show('ozark', 'Crime · Drama · Thriller');
  const killingEve = show('killing-eve', 'Spy thriller · Dark comedy');
  const office = show('the-office', 'Sitcom · Mockumentary');
  const scrubs = show('scrubs', 'Medical comedy · Sitcom');
  const witcher = show('the-witcher', 'Fantasy · Action');
  assert.deepEqual(L.markGuess(resurrection, resurrection), { kind: 'hit' });
  assert.deepEqual(L.markGuess(null, resurrection), { kind: 'skip' });
  assert.deepEqual(L.markGuess(dexterNew, resurrection), { kind: 'close', why: 'franchise' });
  assert.deepEqual(L.markGuess(ozark, resurrection), { kind: 'close', why: 'Crime & thriller' });
  assert.deepEqual(L.markGuess(killingEve, ozark), { kind: 'close', why: 'Crime & thriller' });
  assert.deepEqual(L.markGuess(scrubs, office), { kind: 'close', why: 'Comedy' });
  assert.deepEqual(L.markGuess(office, witcher), { kind: 'miss' });
  // franchise wins even across families
  assert.deepEqual(L.markGuess(show('better-call-saul', 'Crime · Drama'), show('breaking-bad', 'Sci-fi')), { kind: 'close', why: 'franchise' });
  // a genre outside every family is never close by genre
  assert.deepEqual(L.markGuess(show('a', 'Gameshow'), show('b', 'Gameshow')), { kind: 'miss' });
  const byId = { ozark, 'the-office': office };
  assert.deepEqual(L.markGuesses(['the-office', null, 'ozark'], resurrection, byId).map((m) => m.kind), ['miss', 'skip', 'close']);
});

const SHOWS = [
  { id: 'office', title: 'The Office', aliases: ['The Office US'] },
  { id: 'shogun', title: 'Shōgun', aliases: ['Shogun'] },
  { id: 'got', title: 'Game of Thrones', aliases: ['GoT'] },
  { id: 'greys', title: "Grey's Anatomy", aliases: ['Greys Anatomy'] },
  { id: 'house', title: 'House', aliases: ['House M.D.', 'House MD'] },
  { id: 'hotd', title: 'House of the Dragon', aliases: ['HotD'] },
  { id: 'twd', title: 'The Walking Dead', aliases: ['TWD'] },
  { id: 'money', title: 'Money Heist', aliases: ['La Casa de Papel'] },
  { id: 'dexter', title: 'Dexter', aliases: [] },
  { id: 'dnb', title: 'Dexter: New Blood', aliases: [] },
];
const ids = (r) => r.map((s) => s.id);

test('search: leading "The" optional, case-insensitive', () => {
  assert.deepEqual(ids(L.searchShows(SHOWS, 'office')), ['office']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'THE OFF')), ['office']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'walking')), ['twd']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'the walking dead')), ['twd']);
});

test('search: accents and punctuation', () => {
  assert.deepEqual(ids(L.searchShows(SHOWS, 'shogun')), ['shogun']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'SHŌGUN')), ['shogun']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'greys')), ['greys']);
  assert.deepEqual(ids(L.searchShows(SHOWS, "grey's")), ['greys']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'house md')), ['house']);
});

test('search: aliases', () => {
  assert.deepEqual(ids(L.searchShows(SHOWS, 'got')), ['got']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'casa de papel')), ['money']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'hotd')), ['hotd']);
});

test('search: prefix matches first, then word, then substring', () => {
  assert.deepEqual(ids(L.searchShows(SHOWS, 'house')), ['house', 'hotd']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'dex')), ['dexter', 'dnb']);
  const r = ids(L.searchShows(SHOWS, 'dead'));
  assert.deepEqual(r, ['twd']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'blood')), ['dnb']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'ones')), ['got']);
  assert.deepEqual(L.searchShows(SHOWS, '   '), []);
  assert.deepEqual(L.searchShows(SHOWS, 'zzzz'), []);
});

test('search: already-guessed shows are excluded', () => {
  assert.deepEqual(ids(L.searchShows(SHOWS, 'house', ['house'])), ['hotd']);
  assert.deepEqual(ids(L.searchShows(SHOWS, 'dexter', ['dexter', 'dnb'])), []);
});

test('top-episode masking hides words containing the title', () => {
  const house = { title: 'House', aliases: ['House M.D.', 'House MD'] };
  assert.equal(L.maskTitle("House's Head", house), "•••'s Head");
  assert.equal(L.maskTitle('Housewarming Party', house), '••• Party');
  assert.equal(L.maskTitle('Three Stories', house), 'Three Stories');
  const atla = { title: 'Avatar: The Last Airbender', aliases: ['ATLA'] };
  assert.equal(L.maskTitle("Sozin's Comet, Part 4: Avatar Aang", atla), "Sozin's Comet, Part 4: ••• Aang");
  const office = { title: 'The Office', aliases: [] };
  assert.equal(L.maskTitle('Office Olympics', office), '••• Olympics');
  assert.equal(L.maskTitle('The Office: Pilot', office), 'The •••: Pilot');
  const shogun = { title: 'Shōgun', aliases: ['Shogun'] };
  assert.equal(L.maskTitle('The SHOGUN Returns', shogun), 'The ••• Returns');
  assert.equal(L.maskTitle('Crimson Sky', shogun), 'Crimson Sky');
  const segs = L.maskSegments("House's Head", house);
  assert.deepEqual(segs, [{ text: 'House', masked: true }, { text: "'s Head", masked: false }]);
});

test('top-episode masking hides single title words, prefixes and aliases', () => {
  const hotd = { title: 'House of the Dragon', aliases: ['HotD'] };
  assert.equal(L.maskTitle('The Red Dragon and the Gold', hotd), 'The Red ••• and the Gold');
  const himym = { title: 'How I Met Your Mother', aliases: ['HIMYM'] };
  assert.equal(L.maskTitle('How Your Mother Met Me', himym), '••• ••• ••• ••• Me');
  const ad = { title: 'Arrested Development', aliases: [] };
  assert.equal(L.maskTitle('Development Arrested', ad), '••• •••');
  const rm = { title: 'Rick and Morty', aliases: [] };
  assert.equal(L.maskTitle('The Ricklantis Mixup', rm), 'The ••• Mixup');
  const you = { title: 'You', aliases: [] };
  assert.equal(L.maskTitle('What Is Love, You?', you), 'What Is Love, •••?');
  const shield = { title: "Marvel's Agents of S.H.I.E.L.D.", aliases: ['Agents of SHIELD'] };
  assert.equal(L.maskTitle('Shield of Marvel', shield), '••• of •••');
  const sopranos = { title: 'The Sopranos', aliases: [] };
  assert.equal(L.maskTitle('The Theory of Everything', sopranos), 'The Theory of Everything');
});

test('state machine: wrong guesses and skips open clues in order, win ends', () => {
  let g = L.newGame('a');
  assert.equal(L.openClues(g), 0);
  g = L.applyGuess(g, 'x');
  assert.equal(g.status, 'playing');
  assert.equal(L.openClues(g), 1);
  g = L.applySkip(g);
  assert.equal(L.openClues(g), 2);
  assert.deepEqual(g.guesses, ['x', null]);
  const same = L.applyGuess(g, 'x'); // already guessed: no-op
  assert.equal(same, g);
  assert.equal(L.canGuess(g, 'x'), false);
  g = L.applyGuess(g, 'a');
  assert.equal(g.status, 'won');
  assert.equal(L.guessesUsed(g), 3);
  assert.equal(L.openClues(g), 5);
  assert.equal(L.applyGuess(g, 'y'), g);
  assert.equal(L.applySkip(g), g);
});

test('state machine: six misses lose; the sixth guess can still win', () => {
  let g = L.newGame('a');
  for (const id of ['b', 'c', null, 'd', 'e']) g = id === null ? L.applySkip(g) : L.applyGuess(g, id);
  assert.equal(g.status, 'playing');
  assert.equal(L.openClues(g), 5);
  const win = L.applyGuess(g, 'a');
  assert.equal(win.status, 'won');
  assert.equal(L.guessesUsed(win), 6);
  const lose = L.applySkip(g);
  assert.equal(lose.status, 'lost');
  assert.equal(L.missCount(lose), 6);
});

test('restoreGame replays saves and rejects bad ones', () => {
  const valid = new Set(['a', 'b', 'c']);
  const g = L.restoreGame({ answer: 'a', guesses: ['b', null, 'zzz', 'c'] }, 'a', valid);
  assert.deepEqual(g.guesses, ['b', null, 'c']);
  assert.equal(L.restoreGame({ answer: 'other', guesses: ['b'] }, 'a', valid).guesses.length, 0);
  assert.equal(L.restoreGame('garbage', 'a', valid).status, 'playing');
  assert.equal(L.restoreGame({ answer: 'a', guesses: ['b', 'a', 'c'] }, 'a', valid).status, 'won');
});

test('streak: wins in a row grow, a loss resets', () => {
  let s = L.emptyStats();
  s = L.recordResult(s, 1, true, 3);
  s = L.recordResult(s, 2, true, 1);
  s = L.recordResult(s, 3, true, 6);
  assert.equal(s.streak, 3);
  assert.equal(s.best, 3);
  assert.deepEqual(s.dist, [1, 0, 1, 0, 0, 1]);
  assert.equal(L.currentStreak(s, 3), 3);
  assert.equal(L.currentStreak(s, 4), 3); // today not played yet: still alive
  s = L.recordResult(s, 4, false, 6);
  assert.equal(s.streak, 0);
  assert.equal(s.best, 3);
  assert.equal(s.played, 4);
  assert.equal(s.wins, 3);
  assert.equal(L.winPercent(s), 75);
  s = L.recordResult(s, 5, true, 2);
  assert.equal(s.streak, 1);
});

test('streak: a missed day resets it', () => {
  let s = L.emptyStats();
  s = L.recordResult(s, 10, true, 2);
  s = L.recordResult(s, 11, true, 2);
  assert.equal(L.currentStreak(s, 12), 2);
  assert.equal(L.currentStreak(s, 13), 0); // day 12 missed
  s = L.recordResult(s, 13, true, 4);
  assert.equal(s.streak, 1);
  assert.equal(s.best, 2);
});

test('streak: recording is idempotent', () => {
  let s = L.recordResult(L.emptyStats(), 7, true, 2);
  const again = L.recordResult(s, 7, true, 2);
  assert.equal(again.played, 1);
  assert.equal(again.streak, 1);
});

test('corrupt or missing storage falls back safely', () => {
  const mem = (raw) => ({ getItem: () => raw, setItem() { throw new Error('quota'); } });
  assert.deepEqual(load(null), emptyData());
  assert.deepEqual(load(mem('{not json')), emptyData());
  assert.deepEqual(load(mem('42')), emptyData());
  const d = load(mem(JSON.stringify({ seen: true, daily: { 3: { guesses: ['x'] }, bad: 1 }, stats: { played: 'x', dist: [1] } })));
  assert.equal(d.seen, true);
  assert.deepEqual(Object.keys(d.daily), ['3']);
  assert.deepEqual(d.stats, L.emptyStats());
  assert.equal(save(mem(null), d), false);
  const throwing = { getItem() { throw new Error('denied'); } };
  assert.deepEqual(load(throwing), emptyData());
});

test('archive status never depends on the answer, prefers a finished record', () => {
  const data = emptyData();
  data.daily[2] = { answer: 'a', guesses: ['b'], status: 'playing' };
  data.archive[2] = { answer: 'a', guesses: ['a'], status: 'won' };
  data.daily[3] = { answer: 'a', guesses: ['b', null, 'c', 'd', 'e', 'f'], status: 'lost' };
  assert.deepEqual(puzzleStatus(data, 1), { state: 'none' });
  assert.deepEqual(puzzleStatus(data, 2), { state: 'won', used: 1 });
  assert.deepEqual(puzzleStatus(data, 3), { state: 'lost' });
});

test('grid layout keeps any show inside the width', () => {
  for (const [n, r] of [[1, 5], [2, 10], [8, 10], [23, 27], [38, 25], [1, 37], [29, 18]]) {
    for (const W of [280, 350, 640]) {
      const lay = L.gridLayout({ seasons: n, rows: r, width: W, budget: 400 });
      const total = lay.labelW + n * lay.colW + n * lay.colGap;
      assert.ok(total <= W + 1 || lay.colW === 4, `${n}x${r} at ${W}: ${total}`);
      assert.ok(lay.rowH >= 4);
      if (lay.numbers) assert.ok(lay.font >= 10);
    }
  }
  assert.equal(L.gridLayout({ seasons: 38, rows: 25, width: 350, budget: 400 }).numbers, false);
  assert.equal(L.gridLayout({ seasons: 8, rows: 10, width: 350, budget: 400 }).numbers, true);
  assert.equal(L.gridLayout({ seasons: 1, rows: 37, width: 350, budget: 400 }).numbers, true);
});

test('numbers layout keeps cells readable and marks the grid as expanded', () => {
  const lay = L.numbersLayout();
  assert.equal(lay.numbers, true);
  assert.equal(lay.expanded, true);
  assert.ok(lay.colW >= 40 && lay.font >= 12);
  // The Simpsons at phone width does not fit with numbers, so the fitted layout is colour only.
  const fit = L.gridLayout({ seasons: 38, rows: 25, width: 350, budget: 422 });
  assert.equal(fit.numbers, false);
});

test('practice replays are stored apart from first results and survive a reload', () => {
  const box = { v: null, getItem() { return this.v; }, setItem(_k, v) { this.v = v; }, removeItem() {} };
  const data = emptyData();
  assert.deepEqual(data.replay, {});
  data.daily[3] = { answer: 'a', guesses: ['b', 'a'], status: 'won' };
  data.replay[3] = { answer: 'a', guesses: [null], status: 'playing' };
  data.replay.junk = { guesses: 'nope' };
  assert.equal(save(box, data), true);
  const back = load(box);
  assert.deepEqual(back.daily[3], data.daily[3]);
  assert.deepEqual(back.replay[3], data.replay[3]);
  assert.equal(back.replay.junk, undefined);
  // The archive status still reports the first result, not the practice run.
  assert.deepEqual(puzzleStatus(back, 3), { state: 'won', used: 2 });
  // Stats ignore a second result for the same puzzle number.
  const once = L.recordResult(L.emptyStats(), 3, true, 2);
  assert.deepEqual(L.recordResult(once, 3, false, 6), once);
});
