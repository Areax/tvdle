// Runs all puzzles in data/shows.json through the game logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../js/logic.js';

const DB = JSON.parse(readFileSync(new URL('../data/shows.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(DB.shows.map((s) => [s.id, s]));

test('data shape', () => {
  assert.equal(DB.shows.length, 113);
  assert.equal(DB.schedule.length, 113);
  assert.equal(new Set(DB.schedule).size, 113);
  for (const id of DB.schedule) assert.ok(byId[id], 'missing show ' + id);
});

test('every puzzle 1..113 plays through: win, loss, clues, share, layout', () => {
  for (let n = 1; n <= DB.schedule.length; n++) {
    const show = byId[L.showIdFor(n, DB.schedule)];
    assert.ok(show, 'puzzle ' + n);
    const label = `No. ${n} ${show.title}`;
    assert.equal(show.ratings.length, show.titles.length, label);
    assert.equal(show.ratings.length, show.seasonNumbers.length, label);
    show.ratings.forEach((col, s) => assert.equal(col.length, show.titles[s].length, label));
    assert.equal(typeof show.ratings[show.peak[0]][show.peak[1]], 'number', label + ' peak');
    assert.equal(typeof show.ratings[show.low[0]][show.low[1]], 'number', label + ' low');

    const avgs = L.seasonAverages(show);
    const clues = L.clueValues(show);
    assert.equal(clues.length, 5);
    for (const c of clues) assert.ok(typeof c === 'string' && c.length > 0, label + ' clue');
    // the top-episode clue never contains the title
    const peakClue = L.fold(clues[3]);
    const core = L.fold(show.title.replace(/^the\s+/i, ''));
    if (core.length >= 3) assert.ok(!peakClue.includes(core), label + ' unmasked: ' + clues[3]);

    // the show can be found by its own title and by each alias
    assert.ok(L.searchShows(DB.shows, show.title, [], 50).some((s) => s.id === show.id), label + ' search');
    for (const a of show.aliases) assert.ok(L.searchShows(DB.shows, a, [], 50).some((s) => s.id === show.id), label + ' alias ' + a);

    // loss path: five wrong guesses then a skip
    const others = DB.shows.filter((s) => s.id !== show.id).slice(0, 5).map((s) => s.id);
    let g = L.newGame(show.id);
    for (const id of others) g = L.applyGuess(g, id);
    assert.equal(L.openClues(g), 5);
    g = L.applySkip(g);
    assert.equal(g.status, 'lost', label);
    const lossText = L.shareText({ number: n, won: false, guessesUsed: 6, marks: L.markGuesses(g.guesses, show, byId), url: 'https://x.test/finale/?n=' + n });
    assert.ok(lossText.startsWith(`Showtime! No. ${n} · X/6\n`), label);
    assert.equal([...lossText.split('\n')[1]].length, 6, label + ' six squares on a loss');
    assert.equal(lossText.split('\n')[1].endsWith('⬜'), true, label + ' the skip is grey');
    assert.ok(L.genreFamily(show), label + ' has a genre family: ' + show.genres);

    // win path on guess 2
    let w = L.applySkip(L.newGame(show.id));
    w = L.applyGuess(w, show.id);
    assert.equal(w.status, 'won');
    const winText = L.shareText({ number: n, won: true, guessesUsed: 2, marks: L.markGuesses(w.guesses, show, byId), url: 'u' });
    assert.ok(winText.startsWith(`Showtime! No. ${n} · 2/6\n⬜🟩\n`), label);

    // the text alternative does not name the show before the end
    const summary = L.gridSummary(show, false);
    if (!/^\d+$/.test(show.title)) assert.ok(!summary.toLowerCase().includes(show.title.toLowerCase()), label + ' summary');
    L.gridSummary(show, true);

    // layout fits a 320 px phone (280 px content) and a desktop column
    const rows = L.maxEpisodes(show);
    for (const W of [280, 350, 660]) {
      const lay = L.gridLayout({ seasons: show.ratings.length, rows, width: W, budget: 400 });
      const total = lay.labelW + show.ratings.length * (lay.colW + lay.colGap);
      assert.ok(total <= W, `${label} too wide at ${W}: ${total}`);
    }
  }
});

test('puzzle numbers for the long-show checks', () => {
  const find = (id) => DB.schedule.indexOf(id) + 1;
  const nums = {
    simpsons: find('the-simpsons'), deathNote: find('death-note'), greys: find('greys-anatomy'), chernobyl: find('chernobyl'),
  };
  for (const v of Object.values(nums)) assert.ok(v >= 1);
  console.log('long-show puzzle numbers:', JSON.stringify(nums));
});

test('no top-episode clue leaks a word of its show title', () => {
  const stop = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for', 'at', 'by', 'is', 'it', 'its', 'or', 'with', 'from']);
  const leaks = [];
  for (const show of DB.shows) {
    const clue = L.fold(L.maskTitle(show.titles[show.peak[0]][show.peak[1]], show));
    const words = L.fold(show.title).split(' ').filter((w) => w.length >= 3 && !stop.has(w));
    const hit = words.filter((w) => clue.split(' ').some((c) => c === w || (w.length >= 4 && c.startsWith(w))));
    if (hit.length) leaks.push(`${show.title}: "${clue}" shows ${hit.join(', ')}`);
  }
  assert.deepEqual(leaks, []);
});
