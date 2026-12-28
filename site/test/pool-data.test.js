// The built title pools (tools/build-pool.mjs): checks that the files the game loads are
// whole and consistent. The monthly data refresh runs these before it commits new data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as L from '../js/logic.js';
import * as M from '../js/movie-logic.js';

const read = async (path) => JSON.parse(await readFile(new URL('../data/' + path, import.meta.url), 'utf8'));
const movies = await read('movies.json');
const index = await read('tv/index.json');
const db = M.expandMovies(movies);
const ID = /^tt\d{7,9}$/;

test('movies.json: every film is whole', () => {
  assert.ok(db.list.length >= 3000, 'at least 3,000 films to guess from');
  assert.equal(new Set(db.list.map((m) => m.id)).size, db.list.length, 'no film twice');
  for (const m of db.list) {
    assert.match(m.id, ID);
    assert.ok(m.title && typeof m.title === 'string', m.id + ' title');
    assert.ok(m.year >= 1900 && m.year <= 2100, m.id + ' year');
    assert.ok(m.mins > 0 && m.mins < 1000, m.id + ' minutes');
    assert.ok(m.imdb >= 10 && m.imdb <= 100, m.id + ' IMDb score');
    for (const v of [m.rt, m.mc]) assert.ok(v === null || (Number.isInteger(v) && v >= 0 && v <= 100), m.id + ' score');
    for (const name of [...m.genres, ...m.directors, ...m.stars]) assert.ok(name && typeof name === 'string', m.id + ' names');
    assert.ok(m.fr === -1 || movies.franchises[m.fr].includes(m.id), m.id + ' franchise');
  }
});

test('movies.json: franchises hold known films in release order', () => {
  for (const ids of movies.franchises) {
    assert.ok(ids.length >= 2 && ids.length <= 45, 'a franchise has 2 to 45 films');
    for (const id of ids) assert.ok(db.byId[id], id + ' is in the list');
    const years = ids.map((id) => db.byId[id].year);
    assert.deepEqual(years, [...years].sort((a, b) => a - b));
    // Every film of a franchise list is of one family.
    assert.equal(new Set(ids.map((id) => db.byId[id].fam)).size, 1, 'one family: ' + ids.map((id) => db.byId[id].title).join(' / '));
  }
  for (const m of db.list) assert.equal(m.fr >= 0, m.fam >= 0, m.title + ' has a family when it has a franchise');
});

test('movies.json: the schedule is long, has no repeats and every answer has every clue', () => {
  assert.match(movies.meta.epoch, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(movies.schedule.length >= 365, 'at least a year of films');
  assert.equal(new Set(movies.schedule).size, movies.schedule.length);
  for (const id of movies.schedule) {
    const m = db.byId[id];
    assert.ok(m, id + ' is in the list');
    assert.ok(m.rt != null && m.mc != null, m.title + ' has all three scores');
    assert.ok(m.genres.length && m.directors.length && m.stars.length >= 2, m.title + ' has every clue');
    assert.ok(/_/.test(M.titleLetters(m.title)) || m.title.length <= 2, m.title + ' title letters hide something');
  }
});

test('movies.json: films of one franchise are at least two weeks apart', () => {
  const last = new Map();
  movies.schedule.forEach((id, i) => {
    const fr = db.byId[id].fam;
    if (fr < 0) return;
    if (last.has(fr)) assert.ok(i - last.get(fr) >= 14, db.byId[id].title + ' is too close to its franchise');
    last.set(fr, i);
  });
});

test('tv/index.json: every show is listed once', () => {
  assert.ok(index.shows.length >= 1000, 'at least 1,000 shows to pick from');
  assert.ok(Number.isInteger(index.meta.shards) && index.meta.shards > 0);
  assert.equal(new Set(index.shows.map((s) => s[0])).size, index.shows.length);
  for (const [id, title, year, genre] of index.shows) {
    assert.match(id, ID);
    assert.ok(title && typeof title === 'string');
    assert.ok(Number.isInteger(year));
    assert.equal(typeof genre, 'string');
  }
});

test('tv shards: every listed show has a full record the game can draw', async () => {
  const files = (await readdir(new URL('../data/tv/s/', import.meta.url))).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, index.meta.shards);
  const shards = new Map();
  for (const f of files) shards.set(Number(f.replace('.json', '')), await read('tv/s/' + f));
  let count = 0;
  for (const [id, title] of index.shows) {
    const show = shards.get(Number(id.slice(2)) % index.meta.shards)[id];
    assert.ok(show, title + ' has a record');
    count++;
    assert.equal(show.id, id);
    assert.equal(show.title, title);
    assert.ok(show.ratings.length >= 1 && show.ratings.length === show.titles.length && show.ratings.length === show.seasonNumbers.length, title + ' seasons');
    show.ratings.forEach((col, s) => {
      assert.equal(col.length, show.titles[s].length, title + ' season ' + s);
      for (const v of col) assert.ok(v === null || (v >= 10 && v <= 100), title + ' rating');
    });
    for (const [s, e] of [show.peak, show.low]) assert.ok(show.ratings[s][e] != null, title + ' peak and low');
    for (const k of ['years', 'genres', 'network', 'lead']) assert.ok(show[k] && typeof show[k] === 'string', title + ' ' + k);
    assert.equal(L.clueValues(show).length, L.CLUE_LABELS.length);
  }
  const total = [...shards.values()].reduce((n, sh) => n + Object.keys(sh).length, 0);
  assert.equal(total, count, 'no stray records');
});
