// Builds the large title pools: site/data/movies.json and site/data/tv/ (index + shards).
//
// Usage: node tools/build-pool.mjs [--movies-only | --tv-only]
//
// Nothing large is saved. IMDb's public dataset files (datasets.imdbws.com, personal and
// non-commercial use only) are read as a stream and filtered on the fly; only the small
// JSON files the game needs are written. Ratings, running times, genres, episodes, cast
// (in billing order) and directors come from IMDb. Review scores (Rotten Tomatoes,
// Metacritic), prequel/sequel links and TV networks come from Wikidata's public query
// service, which needs no key.
//
// The movie schedule is stable: an existing schedule in movies.json is kept and new answer
// films are only ever appended, so a rebuild never changes a past or coming puzzle.

import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = resolve(ROOT, 'site/data');
const UA = 'showtime-game-build/1.0 (static data build)';
const args = new Set(process.argv.slice(2));
const DO_MOVIES = !args.has('--tv-only');
const DO_TV = !args.has('--movies-only');

const MOVIE_POOL = Number(process.env.MOVIE_POOL || 5000); // guess list, by IMDb votes
const MOVIE_ANSWERS = Number(process.env.MOVIE_ANSWERS || 700); // daily answers: the best known
const FAMILY_ANSWERS = 10; // daily answers from one family of films (Marvel, Bond…)
const MOVIE_EXTRA_MIN_VOTES = 2000; // franchise films outside the pool need this many votes
const MOVIE_EPOCH = process.env.MOVIE_EPOCH || '2026-12-26'; // local date of movie puzzle No. 1
const TV_POOL = Number(process.env.TV_POOL || 10000);
const TV_MIN_VOTES = 1000;
const TV_SHARDS = 128;
const TV_SKIP_GENRES = new Set(['Talk-Show', 'News', 'Game-Show']);
const MAX_SEASONS = 45;
const MAX_SEASON_EPISODES = 60;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (tconst) => Number(tconst.slice(2));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ---------- IMDb streams ---------- */

async function* lines(name) {
  const res = await fetch(`https://datasets.imdbws.com/${name}.tsv.gz`, { headers: { 'user-agent': UA } });
  if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
  const rl = createInterface({ input: Readable.fromWeb(res.body).pipe(createGunzip()), crlfDelay: Infinity });
  let first = true;
  for await (const line of rl) {
    if (first) { first = false; continue; }
    yield line;
  }
}

async function* tsv(name) {
  for await (const line of lines(name)) yield line.split('\t');
}

/* ---------- Wikidata ---------- */

// Wikidata asks busy clients to slow down (HTTP 429 with Retry-After): wait and try again.
async function getJson(url, tries = 9) {
  let last = '';
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(70000) });
      if (res.ok) return await res.json();
      last = 'HTTP ' + res.status;
      log('  Wikidata ' + last + ', waiting…');
      if (res.status !== 429 && res.status < 500) break;
      const wait = Number(res.headers.get('retry-after'));
      await sleep(Math.min(120, wait > 0 ? wait + 1 : 4 * i) * 1000);
    } catch (err) {
      last = String(err && err.message);
      log('  Wikidata request failed (' + last + '), trying again…');
      await sleep(3000 * i);
    }
  }
  throw new Error('Wikidata did not answer (' + last + '): ' + url.slice(0, 120));
}

async function sparql(query) {
  const data = await getJson('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(query));
  await sleep(400);
  return data.results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value])));
}

const qid = (uri) => uri.slice(uri.lastIndexOf('/') + 1);
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

// IMDb id -> Wikidata id, for many ids.
async function wikidataIds(imdbIds) {
  const out = new Map();
  for (const part of chunks(imdbIds, 300)) {
    const rows = await sparql(`SELECT ?i ?f WHERE { VALUES ?i { ${part.map((t) => `"${t}"`).join(' ')} } ?f wdt:P345 ?i }`);
    for (const r of rows) if (!out.has(r.i)) out.set(r.i, qid(r.f));
    if (out.size % 1500 < 300) log(`  ${out.size} ids…`);
  }
  return out;
}

const RT = 'Q105584';
const TOMATOMETER = 'Q108403393';
const METACRITIC = 'Q150248';
const values = (qids) => qids.map((q) => 'wd:' + q).join(' ');

// Newest Tomatometer and Metascore of each film: Map(qid -> { rt, mc }).
async function reviewScores(qids) {
  const best = new Map(); // qid -> { rt: {v, when}, mc: {v, when} }
  for (const part of chunks(qids, 250)) {
    const rows = await sparql(`SELECT ?f ?by ?val ?m ?d WHERE { VALUES ?f { ${values(part)} } ?f p:P444 ?s . ?s ps:P444 ?val ; pq:P447 ?by ; wikibase:rank ?rank . FILTER(?by IN (wd:${RT}, wd:${METACRITIC})) FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?s pq:P459 ?m } OPTIONAL { ?s pq:P585 ?d } }`);
    for (const r of rows) {
      const isRt = qid(r.by) === RT;
      if (isRt && (!r.m || qid(r.m) !== TOMATOMETER)) continue;
      const m = (isRt ? /^(\d{1,3})\s?%$/ : /^(\d{1,3})\/100$/).exec(String(r.val).trim());
      if (!m || Number(m[1]) > 100) continue;
      const f = qid(r.f);
      if (!best.has(f)) best.set(f, {});
      const slot = best.get(f);
      const key = isRt ? 'rt' : 'mc';
      const when = r.d || '';
      if (!slot[key] || when >= slot[key].when) slot[key] = { v: Number(m[1]), when };
    }
  }
  return new Map([...best].map(([f, b]) => [f, { rt: b.rt ? b.rt.v : null, mc: b.mc ? b.mc.v : null }]));
}

// Links of each film: [film, other, kind]. kind 1: a direct prequel or sequel ("follows",
// "followed by"). kind 2: a series the film is part of.
async function filmLinks(qids) {
  const out = [];
  for (const part of chunks(qids, 250)) {
    const rows = await sparql(`SELECT ?f ?o ?k WHERE { VALUES ?f { ${values(part)} } { ?f wdt:P155 ?o BIND(1 AS ?k) } UNION { ?f wdt:P156 ?o BIND(1 AS ?k) } UNION { ?f wdt:P179 ?o BIND(2 AS ?k) } }`);
    for (const r of rows) if (String(r.o).includes('/entity/Q')) out.push([qid(r.f), qid(r.o), Number(r.k)]);
  }
  return out;
}

// Which of these series are real film series or franchises, and the films in them:
// Map(series qid -> [[film qid, imdb id]]). Wikidata also files studio catalogues and
// critics' lists under "part of the series" (every Pixar film, a top-100 list): those are
// left out by their type and by their name.
const NOT_A_FRANCHISE = /^list of |\bfilms$|\bfeature films?$|\bgreatest\b|\bcollection$/i;
async function filmSeries(seriesIds) {
  const out = new Map();
  for (const part of chunks(seriesIds, 80)) {
    const kinds = await sparql(`SELECT ?s ?l WHERE { VALUES ?s { ${values(part)} } FILTER EXISTS { ?s wdt:P31/wdt:P279* ?c . VALUES ?c { wd:Q24856 wd:Q196600 } } FILTER NOT EXISTS { ?s wdt:P31 wd:Q13406463 } OPTIONAL { ?s rdfs:label ?l . FILTER(LANG(?l) = "en") } }`);
    const good = kinds.filter((r) => !NOT_A_FRANCHISE.test(r.l || '')).map((r) => qid(r.s));
    if (!good.length) continue;
    const rows = await sparql(`SELECT ?s ?f ?i WHERE { VALUES ?s { ${values(good)} } ?f wdt:P179 ?s ; wdt:P345 ?i . }`);
    for (const r of rows) {
      const key = qid(r.s);
      if (!out.has(key)) out.set(key, []);
      out.get(key).push([qid(r.f), r.i]);
    }
  }
  return out;
}

// IMDb ids of Wikidata items: Map(qid -> [imdb id]).
async function imdbIds(qids) {
  const out = new Map();
  for (const part of chunks(qids, 250)) {
    const rows = await sparql(`SELECT ?f ?i WHERE { VALUES ?f { ${values(part)} } ?f wdt:P345 ?i }`);
    for (const r of rows) { const f = qid(r.f); if (!out.has(f)) out.set(f, []); out.get(f).push(r.i); }
  }
  return out;
}

// Original networks of each show, best known first: Map(qid -> [name]).
async function networks(qids) {
  const got = new Map();
  for (const part of chunks(qids, 250)) {
    const rows = await sparql(`SELECT ?f ?l ?n WHERE { VALUES ?f { ${values(part)} } ?f wdt:P449 ?net . ?net rdfs:label ?l ; wikibase:sitelinks ?n . FILTER(LANG(?l) = "en") }`);
    for (const r of rows) { const f = qid(r.f); if (!got.has(f)) got.set(f, []); got.get(f).push([r.l, Number(r.n)]); }
  }
  return new Map([...got].map(([f, list]) => [f, [...new Map(list.sort((a, b) => b[1] - a[1])).keys()]]));
}

/* ---------- shared helpers ---------- */

// Deterministic shuffle (mulberry32).
function shuffled(list, seed) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const GENRE_NAMES = { 'Sci-Fi': 'Sci-fi', 'Reality-TV': 'Reality', 'Film-Noir': 'Film noir', 'Talk-Show': 'Talk show', 'Game-Show': 'Game show' };
const genreList = (raw) => (raw && raw !== '\\N' ? raw.split(',').map((g) => GENRE_NAMES[g] || g) : []);

// Broad family of a title, used for "close" guesses. The family's genre is listed first.
const FAMILY_ORDER = [
  ['animation', ['Animation']],
  ['comedy', ['Comedy']],
  ['speculative', ['Sci-fi', 'Fantasy', 'Horror', 'Mystery']],
  ['crime', ['Crime', 'Thriller', 'Action']],
  ['drama', ['Drama', 'Western']],
];
function familyFirst(genres) {
  for (const [, names] of FAMILY_ORDER) {
    const hit = genres.find((g) => names.includes(g));
    if (hit) return [hit, ...genres.filter((g) => g !== hit)];
  }
  return genres;
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}

/* ---------- IMDb passes ---------- */
// POOL_CACHE=<file> keeps the small extract of the IMDb passes, so a re-run during
// development (for example after Wikidata refused a request) does not read IMDb again.

const CACHE = process.env.POOL_CACHE || '';
const cached = CACHE ? await readJson(CACHE) : null;
const rating = new Map(); // numeric id -> [rating in tenths, votes]
const showEps = new Map(); // show numeric id -> flat [episode id, season, episode, ...]
const epTitle = new Map(); // episode numeric id -> title
const showInfo = new Map(); // numeric id -> { title, type, start, end, genres }
const films = new Map(); // numeric id -> { id, title, year, mins, genres, r, v }

if (cached) {
  for (const [k, v] of cached.rating) rating.set(k, v);
  for (const [k, v] of cached.showEps) showEps.set(k, v);
  for (const [k, v] of cached.epTitle) epTitle.set(k, v);
  for (const [k, v] of cached.showInfo) showInfo.set(k, v);
  for (const [k, v] of cached.films) films.set(k, v);
  log(`Read the IMDb extract from ${CACHE}: ${showInfo.size} shows, ${films.size} films`);
} else {
log('Reading IMDb ratings…');
for await (const [t, r, v] of tsv('title.ratings')) rating.set(num(t), [Math.round(Number(r) * 10), Number(v)]);
log(`  ${rating.size} rated titles`);

/* ---------- pass 2: episodes of well-known shows ---------- */

if (DO_TV) {
  log('Reading IMDb episode list…');
  for await (const [t, parent, s, e] of tsv('title.episode')) {
    const p = num(parent);
    const pr = rating.get(p);
    if (!pr || pr[1] < TV_MIN_VOTES || s === '\\N' || e === '\\N') continue;
    const sn = Number(s);
    if (!(sn >= 1)) continue;
    let list = showEps.get(p);
    if (!list) showEps.set(p, list = []);
    list.push(num(t), sn, Number(e));
  }
  // A margin over TV_POOL, because the type, genre and size rules below drop some.
  const keep = [...showEps.keys()].sort((a, b) => rating.get(b)[1] - rating.get(a)[1]).slice(0, Math.round(TV_POOL * 1.5));
  const keepSet = new Set(keep);
  for (const k of [...showEps.keys()]) if (!keepSet.has(k)) showEps.delete(k);
  log(`  ${showEps.size} candidate shows`);
}
for (const list of showEps.values()) for (let i = 0; i < list.length; i += 3) epTitle.set(list[i], '');

/* ---------- pass 3: titles ---------- */

log('Reading IMDb titles (the large file)…');
for await (const [t, type, title, , adult, start, end, mins, genres] of tsv('title.basics')) {
  const n = num(t);
  if (type === 'tvEpisode') {
    if (epTitle.has(n)) epTitle.set(n, title);
  } else if (type === 'tvSeries' || type === 'tvMiniSeries') {
    if (showEps.has(n)) showInfo.set(n, { title, type, start: start === '\\N' ? null : Number(start), end: end === '\\N' ? null : Number(end), genres: genreList(genres) });
  } else if (type === 'movie' && DO_MOVIES && adult !== '1') {
    const r = rating.get(n);
    if (r && r[1] >= MOVIE_EXTRA_MIN_VOTES && start !== '\\N' && mins !== '\\N') {
      films.set(n, { id: t, title, year: Number(start), mins: Number(mins), genres: genreList(genres), r: r[0], v: r[1] });
    }
  }
}
log(`  ${showInfo.size} shows, ${films.size} films with enough votes`);
if (CACHE) {
  const used = new Map();
  for (const n of showInfo.keys()) used.set(n, rating.get(n));
  for (const n of epTitle.keys()) if (rating.has(n)) used.set(n, rating.get(n));
  await writeFile(CACHE, JSON.stringify({
    rating: [...used], showEps: [...showEps], epTitle: [...epTitle], showInfo: [...showInfo], films: [...films],
  }));
}
}

/* ================= MOVIES ================= */

// Decides the film pool and gathers what Wikidata knows. Returns
// { pool: Map(imdb id -> film), franchises: [[imdb id]], frOf: Map(imdb id -> index) }.
async function planMovies() {
  const ranked = [...films.values()].sort((a, b) => b.v - a.v);
  const pool = new Map(ranked.slice(0, MOVIE_POOL).map((f) => [f.id, f]));
  const byImdb = new Map(ranked.map((f) => [f.id, f]));
  log(`Movies: Wikidata ids for ${pool.size} films…`);
  const qOf = await wikidataIds([...pool.keys()]); // imdb id -> qid
  const imdbOf = new Map([...qOf].map(([i, q]) => [q, i]));

  // Franchises: follow prequel/sequel links and series outward for a few rounds. A linked
  // film outside the pool joins it when it is a feature film with enough votes.
  const SERIES_MAX = 45; // a longer "series" is a catalogue, not a franchise
  const edges = [];
  const series = new Map(); // series qid -> Set(film qid), accepted series only
  const seenSeries = new Set();
  const admit = (q, imdb) => {
    if (imdbOf.has(q)) return false;
    if (!byImdb.has(imdb) || qOf.has(imdb)) return false; // not a known film, or a second item for one
    imdbOf.set(q, imdb);
    qOf.set(imdb, q);
    pool.set(imdb, byImdb.get(imdb));
    return true;
  };
  let frontier = [...imdbOf.keys()];
  for (let round = 1; round <= 3 && frontier.length; round++) {
    const unknown = new Set();
    const newSeries = new Set();
    for (const [f, o, k] of await filmLinks(frontier)) {
      if (k === 2) { if (!seenSeries.has(o)) newSeries.add(o); continue; }
      edges.push([f, o]);
      if (!imdbOf.has(o)) unknown.add(o);
    }
    const added = [];
    for (const [q, ids] of await imdbIds([...unknown])) {
      const imdb = ids.find((i) => byImdb.has(i));
      if (imdb && admit(q, imdb)) added.push(q);
    }
    for (const s of newSeries) seenSeries.add(s);
    for (const [s, films] of await filmSeries([...newSeries])) {
      const known = films.filter(([, i]) => byImdb.has(i));
      if (new Set(known.map(([, i]) => i)).size > SERIES_MAX) continue;
      const set = new Set();
      for (const [q, i] of known) {
        if (admit(q, i)) added.push(q);
        if (imdbOf.get(q) === i) set.add(q);
      }
      if (set.size >= 2) series.set(s, set);
    }
    log(`  franchise round ${round}: ${added.length} linked films added, ${series.size} series so far`);
    frontier = added;
  }
  log(`  pool is now ${pool.size} films`);

  // Family: films joined by any link or shared series. A guess in the answer's family is
  // "close", and two films of one family are kept apart in the schedule.
  const parent = new Map([...imdbOf.keys()].map((q) => [q, q]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const join = (a, b) => { if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b)); };
  const grouped = () => {
    const groups = new Map();
    for (const q of parent.keys()) { const r = find(q); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(q); }
    return [...groups.values()].filter((g) => g.length >= 2);
  };
  // Chains of direct sequels first: each is a candidate for the strip, like a series.
  for (const [a, b] of edges) join(a, b);
  const candidates = [...series.values()].map((set) => [...set]);
  for (const chain of grouped()) if (chain.length <= SERIES_MAX) candidates.push(chain);
  for (const set of series.values()) { const [first, ...rest] = [...set]; for (const r of rest) join(first, r); }
  const famOf = new Map();
  grouped().forEach((g, i) => g.forEach((q) => famOf.set(imdbOf.get(q), i)));

  // The strip of a film shows its tightest group: the smallest series or sequel chain it is
  // in (the trilogy rather than every film of the franchise).
  const byYear = (a, b) => pool.get(a).year - pool.get(b).year || num(a) - num(b);
  const franchises = [];
  const frKey = new Map();
  const frOf = new Map();
  const tightest = new Map(); // film qid -> its smallest candidate
  for (const c of candidates) for (const q of c) if (!tightest.has(q) || c.length < tightest.get(q).length) tightest.set(q, c);
  for (const [q, c] of tightest) {
    const ids = c.map((x) => imdbOf.get(x)).sort(byYear);
    const key = ids.join(',');
    if (!frKey.has(key)) { frKey.set(key, franchises.length); franchises.push(ids); }
    frOf.set(imdbOf.get(q), frKey.get(key));
  }

  log(`  review scores for ${imdbOf.size} films…`);
  const scores = await reviewScores([...imdbOf.keys()]);
  for (const [imdb, f] of pool) {
    const sc = scores.get(qOf.get(imdb)) || {};
    f.rt = sc.rt == null ? null : sc.rt;
    f.mc = sc.mc == null ? null : sc.mc;
  }
  return { pool, franchises, frOf, famOf };
}

async function writeMovies({ pool, franchises, frOf, famOf }, credits) {
  const people = [];
  const personIdx = new Map();
  const person = (name) => {
    if (!personIdx.has(name)) { personIdx.set(name, people.length); people.push(name); }
    return personIdx.get(name);
  };
  const genres = [];
  const genreIdx = (g) => { let i = genres.indexOf(g); if (i < 0) { i = genres.length; genres.push(g); } return i; };
  for (const f of pool.values()) {
    const c = credits.get(f.id) || { d: [], c: [] };
    f.dirs = c.d.slice(0, 2);
    f.cast = c.c.slice(0, 3);
  }

  const list = [...pool.values()].sort((a, b) => b.v - a.v);
  const rows = list.map((f) => [
    f.id, f.title, f.year, f.mins, f.r, f.rt, f.mc,
    f.genres.map(genreIdx), f.dirs.map(person), f.cast.map(person),
    frOf.has(f.id) ? frOf.get(f.id) : -1,
    famOf.has(f.id) ? famOf.get(f.id) : -1,
  ]);

  // Daily answers: the best-known films with every score and clue present.
  const complete = (f) => f.rt != null && f.mc != null && f.dirs.length && f.cast.length >= 2 && f.genres.length;
  // No family fills the calendar: at most FAMILY_ANSWERS of its films (the best known) are answers.
  const perFamily = new Map();
  const answers = list.filter((f) => {
    if (!complete(f)) return false;
    const fam = famOf.get(f.id);
    if (fam == null) return true;
    perFamily.set(fam, (perFamily.get(fam) || 0) + 1);
    return perFamily.get(fam) <= FAMILY_ANSWERS;
  }).slice(0, MOVIE_ANSWERS).map((f) => f.id);
  const old = await readJson(resolve(DATA, 'movies.json'));
  const kept = old && Array.isArray(old.schedule) ? old.schedule.filter((id) => pool.has(id)) : [];
  const fresh = answers.filter((id) => !kept.includes(id));
  const schedule = [...kept, ...spaced(fresh, kept, famOf)];

  const meta = {
    snapshot: new Date().toISOString().slice(0, 10),
    epoch: (old && old.meta && old.meta.epoch) || MOVIE_EPOCH,
    note: 'movie row: [imdb id, title, year, minutes, IMDb score in tenths, Tomatometer %, Metascore, genre indexes, director indexes, star indexes, franchise index or -1, family index or -1]. franchises list imdb ids in release order: the films shown beside a film. Films with one family index are related (a guess in the answer\'s family is close).',
  };
  const body = '{\n"meta": ' + JSON.stringify(meta) + ',\n"schedule": ' + JSON.stringify(schedule)
    + ',\n"genres": ' + JSON.stringify(genres) + ',\n"people": ' + JSON.stringify(people)
    + ',\n"franchises": ' + JSON.stringify(franchises) + ',\n"movies": [\n' + rows.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n}\n';
  await writeFile(resolve(DATA, 'movies.json'), body);
  const withRt = list.filter((f) => f.rt != null).length;
  const withMc = list.filter((f) => f.mc != null).length;
  log(`Movies: wrote ${rows.length} films (${(body.length / 1024).toFixed(0)} KB). Tomatometer ${withRt}, Metascore ${withMc}, in a franchise ${frOf.size} (${franchises.length} groups), schedule ${schedule.length} (${kept.length} kept).`);
}

// Orders `fresh` at random, but with films of one family at least GAP puzzles apart, also
// counting the tail of the schedule that is already fixed. A big family (the 30 or so
// Marvel films) is spread out: when its films only just fit in what is left, it goes first.
function spaced(fresh, kept, famOf) {
  const GAP = 14;
  const left = shuffled(fresh, 1);
  const remaining = new Map();
  for (const id of left) { const f = famOf.get(id); if (f != null) remaining.set(f, (remaining.get(f) || 0) + 1); }
  const out = [];
  const tail = kept.slice(-GAP);
  while (left.length) {
    const recent = new Set(tail.slice(-GAP).map((id) => famOf.get(id)).filter((f) => f != null));
    const free = (id) => !recent.has(famOf.get(id));
    // A family is urgent when its remaining films, GAP apart, need nearly every slot left.
    const need = (id) => { const f = famOf.get(id); return f == null ? 0 : (remaining.get(f) - 1) * (GAP + 1) + 1; };
    let at = -1;
    let most = left.length - 2 * GAP;
    left.forEach((id, i) => { if (free(id) && need(id) > most) { most = need(id); at = i; } });
    if (at < 0) at = left.findIndex(free);
    if (at < 0) at = 0; // no film keeps the gap: only with very few films left
    const [id] = left.splice(at, 1);
    const f = famOf.get(id);
    if (f != null) remaining.set(f, remaining.get(f) - 1);
    out.push(id);
    tail.push(id);
  }
  return out;
}

/* ================= TV ================= */

function shapeShow(n) {
  const flat = showEps.get(n);
  const bySeason = new Map();
  for (let i = 0; i < flat.length; i += 3) {
    const [ep, s, e] = [flat[i], flat[i + 1], flat[i + 2]];
    if (!bySeason.has(s)) bySeason.set(s, []);
    const r = rating.get(ep);
    bySeason.get(s).push({ e, r: r ? r[0] : null, v: r ? r[1] : 0, t: epTitle.get(ep) || '' });
  }
  const seasons = [...bySeason.entries()].sort((a, b) => a[0] - b[0]).map(([sn, eps]) => ({ n: sn, eps: eps.sort((a, b) => a.e - b.e) }));
  while (seasons.length && seasons[seasons.length - 1].eps.every((e) => e.r == null)) seasons.pop();
  return seasons;
}

function extreme(seasons, sign) {
  let best = null;
  seasons.forEach((s, si) => s.eps.forEach((e, ei) => {
    if (e.r == null) return;
    if (!best || sign * (e.r - best.r) > 0 || (e.r === best.r && e.v > best.v)) best = { r: e.r, v: e.v, at: [si, ei] };
  }));
  return best.at;
}

function showYears(info) {
  if (!info.start) return '';
  if (info.type === 'tvMiniSeries') return info.end && info.end !== info.start ? `${info.start} – ${info.end}` : String(info.start);
  if (!info.end) return `${info.start} – now`;
  return info.end !== info.start ? `${info.start} – ${info.end}` : String(info.start);
}

const compactVotes = (v) => (v >= 1e6 ? (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : String(v));
const initials = (title) => title.split(/\s+/).filter(Boolean).map((w) => (/[\p{L}\p{N}]/u.exec(w) || [''])[0].toUpperCase() + '…').join(' ');

function planTv() {
  const shows = [];
  for (const [n, info] of showInfo) {
    if (info.genres.some((g) => TV_SKIP_GENRES.has(g) || g === 'Talk show' || g === 'Game show')) continue;
    const seasons = shapeShow(n);
    const rated = seasons.reduce((k, s) => k + s.eps.filter((e) => e.r != null).length, 0);
    if (rated < 5 || !seasons.length || seasons.length > MAX_SEASONS) continue;
    if (seasons.some((s) => s.eps.length > MAX_SEASON_EPISODES)) continue;
    shows.push({ n, id: 'tt' + String(n).padStart(7, '0'), info, seasons, r: rating.get(n) });
  }
  shows.sort((a, b) => b.r[1] - a.r[1]);
  shows.length = Math.min(shows.length, TV_POOL);
  return shows;
}

async function writeTv(shows, credits) {
  log(`TV: ${shows.length} shows. Wikidata networks…`);
  const qOf = await wikidataIds(shows.map((s) => s.id));
  const netOf = await networks([...new Set(qOf.values())]);

  await rm(resolve(DATA, 'tv'), { recursive: true, force: true });
  await mkdir(resolve(DATA, 'tv/s'), { recursive: true });
  const shards = Array.from({ length: TV_SHARDS }, () => ({}));
  const index = [];
  let withNet = 0;
  let withLead = 0;
  for (const s of shows) {
    const nets = netOf.get(qOf.get(s.id)) || [];
    const network = nets.slice(0, 2).join(' · ') || null;
    const lead = ((credits.get(s.id) || {}).c || [])[0] || null;
    if (network) withNet++;
    if (lead) withLead++;
    const genres = familyFirst(s.info.genres);
    const rec = {
      id: s.id, title: s.info.title, aliases: [], imdb: s.id,
      years: showYears(s.info),
      genres: genres.join(' · ') || 'Not listed',
      network: network || `${(s.r[0] / 10).toFixed(1)} on IMDb · ${compactVotes(s.r[1])} votes`,
      lead: lead || initials(s.info.title),
      seasonNumbers: s.seasons.map((x) => x.n),
      ratings: s.seasons.map((x) => x.eps.map((e) => e.r)),
      titles: s.seasons.map((x) => x.eps.map((e) => e.t)),
      peak: extreme(s.seasons, 1),
      low: extreme(s.seasons, -1),
    };
    if (!network) rec.networkLabel = 'Show rating';
    if (!lead) rec.leadLabel = 'Initials';
    shards[s.n % TV_SHARDS][s.id] = rec;
    index.push([s.id, s.info.title, s.info.start || 0, genres[0] || '']);
  }
  let bytes = 0;
  for (let k = 0; k < TV_SHARDS; k++) {
    const body = JSON.stringify(shards[k]);
    bytes += body.length;
    await writeFile(resolve(DATA, `tv/s/${k}.json`), body);
  }
  const meta = { snapshot: new Date().toISOString().slice(0, 10), shards: TV_SHARDS, note: 'show row: [imdb id, title, first year, main genre]. A show\'s full record is in s/<numeric id mod shards>.json.' };
  const body = '{\n"meta": ' + JSON.stringify(meta) + ',\n"shows": [\n' + index.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n}\n';
  await writeFile(resolve(DATA, 'tv/index.json'), body);
  log(`TV: wrote ${index.length} shows in ${TV_SHARDS} files (${(bytes / 1048576).toFixed(1)} MB) and an index (${(body.length / 1024).toFixed(0)} KB). Network ${withNet}, lead ${withLead}.`);
}

/* ================= CREDITS ================= */

// Directors and cast of the wanted titles, in IMDb's billing order:
// Map(imdb id -> { d: [director names], c: [cast names] }). Two more IMDb files are read
// as a stream: the credits of every title, then the names of the people found.
async function readCredits(want) {
  const cacheFile = CACHE ? CACHE + '.credits.json' : '';
  const saved = cacheFile ? await readJson(cacheFile) : null;
  if (saved) {
    const map = new Map(saved);
    if ([...want].every((id) => map.has(id))) { log(`Read credits from ${cacheFile}`); return map; }
  }
  log(`Reading IMDb credits for ${want.size} titles (the largest file)…`);
  const raw = new Map(); // imdb id -> { d: [[order, nconst]], c: [...], s: [...] }
  const needed = new Set();
  for await (const line of lines('title.principals')) {
    const tab = line.indexOf('\t');
    const t = line.slice(0, tab);
    if (!want.has(t)) continue;
    const [, order, person, category] = line.split('\t');
    const key = category === 'director' ? 'd' : category === 'actor' || category === 'actress' ? 'c' : category === 'self' ? 's' : null;
    if (!key) continue;
    if (!raw.has(t)) raw.set(t, { d: [], c: [], s: [] });
    raw.get(t)[key].push([Number(order), person]);
  }
  for (const r of raw.values()) {
    for (const key of ['d', 'c', 's']) {
      r[key] = r[key].sort((a, b) => a[0] - b[0]).slice(0, 4).map((x) => x[1]);
      r[key].forEach((p) => needed.add(p));
    }
  }
  log(`  ${raw.size} titles with credits. Reading ${needed.size} names…`);
  const nameOf = new Map();
  for await (const line of lines('name.basics')) {
    const tab = line.indexOf('\t');
    const p = line.slice(0, tab);
    if (!needed.has(p)) continue;
    nameOf.set(p, line.slice(tab + 1, line.indexOf('\t', tab + 1)));
  }
  const out = new Map();
  const named = (list) => [...new Set(list.map((p) => nameOf.get(p)).filter(Boolean))];
  for (const id of want) {
    const r = raw.get(id);
    // A documentary has no actors: the people who appear as themselves stand in.
    out.set(id, r ? { d: named(r.d), c: named(r.c.length ? r.c : r.s) } : { d: [], c: [] });
  }
  if (cacheFile) await writeFile(cacheFile, JSON.stringify([...out]));
  return out;
}

await mkdir(DATA, { recursive: true });
const moviePlan = DO_MOVIES ? await planMovies() : null;
const tvShows = DO_TV ? planTv() : [];
const credits = await readCredits(new Set([...(moviePlan ? moviePlan.pool.keys() : []), ...tvShows.map((s) => s.id)]));
if (moviePlan) await writeMovies(moviePlan, credits);
if (DO_TV) await writeTv(tvShows, credits);
log('Done.');
