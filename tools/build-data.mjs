// Builds data/shows.json: a snapshot of episode ratings for the Showtime! show pool.
//
// Usage: node tools/build-data.mjs
//
// Ratings and episode titles come from seriesgraph.com's public JSON endpoints
// (IMDb ratings, TMDB ids). This is a prototype data source: before a public
// launch, replace it with a pipeline you own (IMDb non-commercial datasets plus
// the TMDB API) and check the licence terms. Genre, network and lead are
// hand-written below because the endpoints do not return them.
//
// Every id is checked against the expected title; a mismatch is skipped and
// reported, so a wrong id can never put the wrong show in the pool.

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'data/shows.json');
const API = 'https://seriesgraph.com/api/shows';
const EPOCH = '2026-12-05'; // local date of puzzle No. 1
const DELAY_MS = 250;

// [tmdbId, title, genres, network, lead, extra search aliases]
const POOL = [
  [259909, 'Dexter: Resurrection', 'Crime · Drama · Mystery', 'Paramount+ with Showtime', 'Michael C. Hall'],
  [1405, 'Dexter', 'Crime · Drama · Mystery', 'Showtime', 'Michael C. Hall'],
  [131927, 'Dexter: New Blood', 'Crime · Drama · Mystery', 'Showtime', 'Michael C. Hall'],
  [1396, 'Breaking Bad', 'Crime · Drama · Thriller', 'AMC', 'Bryan Cranston', ['BB']],
  [60059, 'Better Call Saul', 'Crime · Drama', 'AMC', 'Bob Odenkirk', ['BCS']],
  [1398, 'The Sopranos', 'Crime · Drama', 'HBO', 'James Gandolfini'],
  [1438, 'The Wire', 'Crime · Drama', 'HBO', 'Dominic West'],
  [46648, 'True Detective', 'Crime · Drama · Mystery', 'HBO', 'Matthew McConaughey'],
  [76331, 'Succession', 'Drama · Dark comedy', 'HBO', 'Brian Cox'],
  [95396, 'Severance', 'Sci-fi · Mystery · Drama', 'Apple TV+', 'Adam Scott'],
  [40008, 'Hannibal', 'Crime · Horror · Thriller', 'NBC', 'Hugh Dancy'],
  [67744, 'Mindhunter', 'Crime · Drama · Thriller', 'Netflix', 'Jonathan Groff'],
  [78191, 'You', 'Thriller · Crime · Romance', 'Netflix', 'Penn Badgley'],
  [1399, 'Game of Thrones', 'Fantasy · Drama · Adventure', 'HBO', 'Peter Dinklage', ['GoT']],
  [94997, 'House of the Dragon', 'Fantasy · Drama', 'HBO', 'Matt Smith', ['HotD']],
  [1104, 'Mad Men', 'Period drama', 'AMC', 'Jon Hamm'],
  [1425, 'House of Cards', 'Political thriller · Drama', 'Netflix', 'Kevin Spacey'],
  [63247, 'Westworld', 'Sci-fi · Western · Drama', 'HBO', 'Evan Rachel Wood'],
  [4607, 'Lost', 'Mystery · Adventure · Drama', 'ABC', 'Matthew Fox'],
  [1402, 'The Walking Dead', 'Horror · Drama', 'AMC', 'Andrew Lincoln', ['TWD']],
  [66732, 'Stranger Things', 'Sci-fi · Horror · Mystery', 'Netflix', 'Millie Bobby Brown'],
  [87108, 'Chernobyl', 'Historical drama', 'HBO', 'Jared Harris'],
  [82856, 'The Mandalorian', 'Sci-fi · Western · Adventure', 'Disney+', 'Pedro Pascal'],
  [76479, 'The Boys', 'Superhero · Satire · Action', 'Prime Video', 'Karl Urban'],
  [60574, 'Peaky Blinders', 'Crime · Period drama', 'BBC', 'Cillian Murphy'],
  [19885, 'Sherlock', 'Crime · Mystery', 'BBC One', 'Benedict Cumberbatch'],
  [2288, 'Prison Break', 'Action · Crime · Thriller', 'Fox', 'Wentworth Miller'],
  [1639, 'Heroes', 'Sci-fi · Superhero · Drama', 'NBC', 'Milo Ventimiglia'],
  [60622, 'Fargo', 'Crime · Dark comedy', 'FX', 'Billy Bob Thornton'],
  [65494, 'The Crown', 'Historical drama', 'Netflix', 'Claire Foy'],
  [69740, 'Ozark', 'Crime · Drama · Thriller', 'Netflix', 'Jason Bateman'],
  [63351, 'Narcos', 'Crime · Drama', 'Netflix', 'Wagner Moura'],
  [72750, 'Killing Eve', 'Spy thriller · Dark comedy', 'BBC America', 'Sandra Oh'],
  [71912, 'The Witcher', 'Fantasy · Action', 'Netflix', 'Henry Cavill'],
  [93405, 'Squid Game', 'Thriller · Survival drama', 'Netflix', 'Lee Jung-jae'],
  [100088, 'The Last of Us', 'Post-apocalyptic drama', 'HBO', 'Pedro Pascal', ['TLOU']],
  [97546, 'Ted Lasso', 'Comedy · Sports', 'Apple TV+', 'Jason Sudeikis'],
  [136315, 'The Bear', 'Comedy-drama', 'FX on Hulu', 'Jeremy Allen White'],
  [1920, 'Twin Peaks', 'Mystery · Drama · Surreal', 'ABC', 'Kyle MacLachlan'],
  [4087, 'The X-Files', 'Sci-fi · Mystery', 'Fox', 'David Duchovny', ['X Files']],
  [1408, 'House', 'Medical drama', 'Fox', 'Hugh Laurie', ['House M.D.', 'House MD']],
  [1407, 'Homeland', 'Spy thriller · Drama', 'Showtime', 'Claire Danes'],
  [1973, '24', 'Action · Thriller', 'Fox', 'Kiefer Sutherland', ['Twenty Four']],
  [44217, 'Vikings', 'Historical drama · Action', 'History', 'Travis Fimmel'],
  [71446, 'Money Heist', 'Heist · Crime · Thriller', 'Netflix', 'Úrsula Corberó', ['La Casa de Papel']],
  [70523, 'Dark', 'Sci-fi · Mystery · Thriller', 'Netflix', 'Louis Hofmann'],
  [62560, 'Mr. Robot', 'Thriller · Drama', 'USA Network', 'Rami Malek', ['Mr Robot']],
  [69478, "The Handmaid's Tale", 'Dystopian drama', 'Hulu', 'Elisabeth Moss', ['Handmaids Tale']],
  [1622, 'Supernatural', 'Horror · Fantasy', 'The CW', 'Jared Padalecki'],
  [1412, 'Arrow', 'Superhero · Action', 'The CW', 'Stephen Amell'],
  [60735, 'The Flash', 'Superhero', 'The CW', 'Grant Gustin'],
  [63174, 'Lucifer', 'Urban fantasy · Crime', 'Fox, then Netflix', 'Tom Ellis'],
  [85271, 'WandaVision', 'Superhero · Mystery', 'Disney+', 'Elizabeth Olsen'],
  [84958, 'Loki', 'Superhero · Sci-fi', 'Disney+', 'Tom Hiddleston'],
  [83867, 'Andor', 'Sci-fi · Spy thriller', 'Disney+', 'Diego Luna'],
  [73586, 'Yellowstone', 'Western · Drama', 'Paramount Network', 'Kevin Costner'],
  [87739, "The Queen's Gambit", 'Drama', 'Netflix', 'Anya Taylor-Joy', ['Queens Gambit']],
  [66788, '13 Reasons Why', 'Teen drama · Mystery', 'Netflix', 'Dylan Minnette', ['Thirteen Reasons Why']],
  [69050, 'Riverdale', 'Teen drama · Mystery', 'The CW', 'KJ Apa'],
  [37680, 'Suits', 'Legal drama', 'USA Network', 'Gabriel Macht'],
  [1409, 'Sons of Anarchy', 'Crime · Drama', 'FX', 'Charlie Hunnam'],
  [54344, 'The Leftovers', 'Mystery · Drama', 'HBO', 'Justin Theroux'],
  [85552, 'Euphoria', 'Teen drama', 'HBO', 'Zendaya'],
  [119051, 'Wednesday', 'Fantasy · Comedy · Mystery', 'Netflix', 'Jenna Ortega'],
  [84773, 'The Lord of the Rings: The Rings of Power', 'Fantasy · Adventure', 'Prime Video', 'Morfydd Clark', ['Rings of Power', 'LOTR']],
  [106379, 'Fallout', 'Sci-fi · Post-apocalyptic', 'Prime Video', 'Ella Purnell'],
  [126308, 'Shōgun', 'Historical drama', 'FX', 'Hiroyuki Sanada', ['Shogun']],
  [61889, "Marvel's Daredevil", 'Superhero · Crime', 'Netflix', 'Charlie Cox', ['Daredevil']],
  [1403, "Marvel's Agents of S.H.I.E.L.D.", 'Superhero · Action', 'ABC', 'Clark Gregg', ['Agents of SHIELD']],
  [75006, 'The Umbrella Academy', 'Superhero · Sci-fi', 'Netflix', 'Elliot Page'],
  [77169, 'Cobra Kai', 'Martial arts · Comedy-drama', 'Netflix', 'Ralph Macchio'],
  [1413, 'American Horror Story', 'Horror anthology', 'FX', 'Sarah Paulson', ['AHS']],
  [1424, 'Orange Is the New Black', 'Comedy-drama', 'Netflix', 'Taylor Schilling', ['OITNB']],
  [34307, 'Shameless', 'Comedy-drama', 'Showtime', 'William H. Macy'],
  [688, 'The West Wing', 'Political drama', 'NBC', 'Martin Sheen'],
  [111803, 'The White Lotus', 'Dark comedy · Drama', 'HBO', 'Jennifer Coolidge'],
  [66292, 'Big Little Lies', 'Drama · Mystery', 'HBO', 'Reese Witherspoon'],
  [1972, 'Battlestar Galactica', 'Sci-fi · Drama', 'Sci-Fi Channel', 'Edward James Olmos', ['BSG']],
  [1437, 'Firefly', 'Sci-fi · Western', 'Fox', 'Nathan Fillion'],
  [95, 'Buffy the Vampire Slayer', 'Fantasy · Horror', 'The WB', 'Sarah Michelle Gellar', ['Buffy']],
  [63639, 'The Expanse', 'Sci-fi', 'Syfy', 'Steven Strait'],
  [60573, 'Silicon Valley', 'Comedy', 'HBO', 'Thomas Middleditch'],
  [2316, 'The Office', 'Comedy · Mockumentary', 'NBC', 'Steve Carell', ['The Office US']],
  [1668, 'Friends', 'Sitcom', 'NBC', 'Jennifer Aniston'],
  [1400, 'Seinfeld', 'Sitcom', 'NBC', 'Jerry Seinfeld'],
  [1100, 'How I Met Your Mother', 'Sitcom · Romance', 'CBS', 'Josh Radnor', ['HIMYM']],
  [4589, 'Arrested Development', 'Comedy', 'Fox', 'Jason Bateman'],
  [18347, 'Community', 'Comedy', 'NBC', 'Joel McHale'],
  [8592, 'Parks and Recreation', 'Comedy · Mockumentary', 'NBC', 'Amy Poehler', ['Parks and Rec']],
  [1418, 'The Big Bang Theory', 'Sitcom', 'CBS', 'Jim Parsons', ['TBBT']],
  [48891, 'Brooklyn Nine-Nine', 'Comedy · Police', 'Fox', 'Andy Samberg', ['Brooklyn 99', 'B99']],
  [1421, 'Modern Family', 'Sitcom · Mockumentary', 'ABC', "Ed O'Neill"],
  [66573, 'The Good Place', 'Comedy · Fantasy', 'NBC', 'Kristen Bell'],
  [65495, 'Atlanta', 'Comedy-drama', 'FX', 'Donald Glover'],
  [67070, 'Fleabag', 'Comedy-drama', 'BBC Three', 'Phoebe Waller-Bridge'],
  [2691, 'Two and a Half Men', 'Sitcom', 'CBS', 'Charlie Sheen'],
  [2710, "It's Always Sunny in Philadelphia", 'Sitcom · Dark comedy', 'FX', 'Charlie Day', ['Always Sunny', 'IASIP']],
  [4556, 'Scrubs', 'Medical comedy', 'NBC', 'Zach Braff'],
  [2004, 'Malcolm in the Middle', 'Sitcom', 'Fox', 'Frankie Muniz'],
  [1420, 'New Girl', 'Sitcom', 'Fox', 'Zooey Deschanel'],
  [1417, 'Glee', 'Musical · Comedy-drama', 'Fox', 'Lea Michele'],
  [456, 'The Simpsons', 'Animation · Sitcom', 'Fox', 'Dan Castellaneta'],
  [2190, 'South Park', 'Animation · Satire', 'Comedy Central', 'Trey Parker'],
  [1434, 'Family Guy', 'Animation · Sitcom', 'Fox', 'Seth MacFarlane'],
  [60625, 'Rick and Morty', 'Animation · Sci-fi · Comedy', 'Adult Swim', 'Justin Roiland'],
  [61222, 'BoJack Horseman', 'Animation · Comedy-drama', 'Netflix', 'Will Arnett'],
  [615, 'Futurama', 'Animation · Sci-fi · Comedy', 'Fox', 'Billy West'],
  [1429, 'Attack on Titan', 'Anime · Action · Dark fantasy', 'NHK', 'Yuki Kaji', ['AoT', 'Shingeki no Kyojin']],
  [246, 'Avatar: The Last Airbender', 'Animation · Fantasy · Adventure', 'Nickelodeon', 'Zach Tyler Eisen', ['ATLA']],
  [94605, 'Arcane', 'Animation · Action · Fantasy', 'Netflix', 'Hailee Steinfeld'],
  [95557, 'Invincible', 'Animation · Superhero', 'Prime Video', 'Steven Yeun'],
  [13916, 'Death Note', 'Anime · Thriller', 'Nippon TV', 'Mamoru Miyano'],
  [1416, "Grey's Anatomy", 'Medical drama', 'ABC', 'Ellen Pompeo', ['Greys Anatomy']],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function getJson(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
    } catch {
      // retry below
    }
    await sleep(800 * attempt);
  }
  return null;
}

function years(show) {
  const from = (show.first_air_date || '').slice(0, 4);
  const to = (show.last_air_date || '').slice(0, 4);
  const over = show.status === 'Ended' || show.status === 'Canceled';
  if (!from) return '';
  if (!over) return `${from} – now`;
  return to && to !== from ? `${from} – ${to}` : from;
}

function shape(seasonsRaw) {
  const seasons = seasonsRaw
    .filter((s) => s.season_number > 0 && Array.isArray(s.episodes) && s.episodes.length)
    .sort((a, b) => a.season_number - b.season_number)
    .map((s) => ({
      n: s.season_number,
      eps: [...s.episodes]
        .sort((a, b) => a.episode_number - b.episode_number)
        .map((e) => {
          const r = e.imdb_rating ?? e.vote_average;
          return {
            r: typeof r === 'number' && r > 0 ? Math.round(r * 10) : null,
            v: e.imdb_votes ?? e.num_votes ?? 0,
            t: (e.name || '').trim(),
          };
        }),
    }));
  // Seasons that have not aired at all (no rated episode) are dropped from the end.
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

// Deterministic shuffle (mulberry32), so the schedule is stable between runs.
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

const FRANCHISES = [
  ['dexter', 'dexter-new-blood', 'dexter-resurrection'],
  ['breaking-bad', 'better-call-saul'],
  ['game-of-thrones', 'house-of-the-dragon'],
  ['arrow', 'the-flash'],
  ['the-mandalorian', 'andor'],
  ['wandavision', 'loki'],
];
const franchiseOf = (id) => FRANCHISES.findIndex((f) => f.includes(id));

function schedule(ids) {
  const first = 'dexter-resurrection';
  const rest = ids.filter((id) => id !== first);
  for (let seed = 1; seed < 500; seed++) {
    const order = [first, ...shuffled(rest, seed)];
    // Same-franchise shows stay at least 7 days apart, wrap-around included.
    const ok = order.every((id, i) => {
      const f = franchiseOf(id);
      if (f < 0) return true;
      for (let d = 1; d <= 7; d++) if (franchiseOf(order[(i + d) % order.length]) === f) return false;
      return true;
    });
    if (ok) return order;
  }
  throw new Error('No schedule satisfies the franchise spacing rule.');
}

const shows = [];
const skipped = [];

for (const [tmdb, title, genres, network, lead, aliases = []] of POOL) {
  const info = await getJson(`${API}/${tmdb}`);
  await sleep(DELAY_MS);
  if (!info || norm(info.name || '') !== norm(title) && !aliases.some((a) => norm(a) === norm(info.name || ''))) {
    skipped.push(`${tmdb} expected "${title}", got "${info ? info.name : 'no response'}"`);
    continue;
  }
  const raw = await getJson(`${API}/${tmdb}/season-ratings`);
  await sleep(DELAY_MS);
  const seasons = raw ? shape(raw) : [];
  const rated = seasons.reduce((n, s) => n + s.eps.filter((e) => e.r != null).length, 0);
  if (rated < 5) {
    skipped.push(`${tmdb} "${title}": only ${rated} rated episodes`);
    continue;
  }
  shows.push({
    id: slug(title),
    title,
    aliases,
    tmdb,
    imdb: info.external_ids?.imdb_id || null,
    years: years(info),
    genres,
    network,
    lead,
    seasonNumbers: seasons.map((s) => s.n),
    ratings: seasons.map((s) => s.eps.map((e) => e.r)),
    titles: seasons.map((s) => s.eps.map((e) => e.t)),
    peak: extreme(seasons, 1),
    low: extreme(seasons, -1),
  });
  process.stdout.write('.');
}
process.stdout.write('\n');

const ids = shows.map((s) => s.id);
if (new Set(ids).size !== ids.length) throw new Error('Duplicate show ids.');

const data = {
  meta: {
    snapshot: new Date().toISOString().slice(0, 10),
    epoch: EPOCH,
    note: 'ratings are IMDb scores in tenths (87 = 8.7); null = not rated yet. peak and low are [seasonIndex, episodeIndex].',
  },
  schedule: schedule(ids),
  shows,
};

await mkdir(dirname(OUT), { recursive: true });
const body = '{\n"meta": ' + JSON.stringify(data.meta) + ',\n"schedule": ' + JSON.stringify(data.schedule) + ',\n"shows": [\n' + shows.map((s) => JSON.stringify(s)).join(',\n') + '\n]\n}\n';
await writeFile(OUT, body);

console.log(`Wrote ${shows.length} shows to ${OUT} (${(body.length / 1024).toFixed(0)} KB)`);
if (skipped.length) console.log('Skipped:\n  ' + skipped.join('\n  '));
const widest = [...shows].sort((a, b) => b.ratings.length - a.ratings.length).slice(0, 5);
console.log('Most seasons: ' + widest.map((s) => `${s.title} (${s.ratings.length})`).join(', '));
const tallest = [...shows].sort((a, b) => Math.max(...b.ratings.map((r) => r.length)) - Math.max(...a.ratings.map((r) => r.length))).slice(0, 5);
console.log('Longest seasons: ' + tallest.map((s) => `${s.title} (${Math.max(...s.ratings.map((r) => r.length))})`).join(', '));
