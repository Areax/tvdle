# Showtime!

Daily guessing games about films and TV shows, with six guesses and a clue after each miss.

- **Movies** (the front page, `/`): you see a film's scores on IMDb, Rotten Tomatoes and Metacritic, its running time and the same numbers for its prequels and sequels. Name the film.
- **TV shows** (`/tv/`): you see the episode-ratings grid of a show (seasons as columns, episodes as rows, each cell coloured by its IMDb rating). Name the show.
- **Make your own** (`/make/`): pick any film or show, get a link, send it to friends. Everyone who plays the link can post a result under a name and sees the others' results.

## Run it

No build step. The game itself has no dependencies, and any static file server can serve it. The local server also runs the play-results API and the tests use an in-process Postgres, so install the development packages once:

```bash
npm install
```

```bash
node tools/serve.mjs
```

Then open `http://localhost:4630/site/` (movies), `/site/tv/` (TV shows; add `?n=12` for puzzle No. 12 in archive mode) or `/site/make/`.

## Test it

```bash
cd site && node --test
```

The tests need `npm install` in the repository root first.

## What is where

- `site/` is the site. Pages: `index.html` (movies), `tv/index.html` (TV shows), `make/index.html` (Make your own). Styles in `css/` (`style.css` is shared; `movies.css` and `make.css` add to it).
- `site/js/`: `logic.js` holds the shared rules (the six-guess state machine, stats, dates, the TV game's rules) and `movie-logic.js` the film rules; neither touches the DOM. `movie-app.js`, `app.js` (TV) and `make-app.js` are the pages. `ui.js` (search box, dialogs, share), `nav.js` (sidebar and tabs), `rooms.js` (Make your own, browser side), `store.js` (`localStorage`), `plays.js` (result reporting) and `config.js` (URLs) are shared.
- `site/data/movies.json`: the films to guess from and the daily film schedule. `site/data/tv/`: the long list of shows for Make your own (`index.json`, plus each show's full record in `s/<n>.json`). `site/data/shows.json`: the curated shows and schedule of the daily TV game (`data/shows.json` is its source copy).
- `tools/build-pool.mjs` builds `movies.json` and `tv/` (see Data). `tools/build-data.mjs` rebuilds the curated `shows.json`. `tools/serve.mjs` is the local server (static files plus the play-results API); `tools/demo-plays.mjs` makes its demo data.
- `site/api/` and `site/server/` are the API (play results, rooms), `site/admin/` the owner's dashboard (see below).
- `.github/workflows/refresh-data.yml` rebuilds the film and TV data once a month.
- `design/` holds the design reference boards.

## Rules in short

Movies:

- One film per day, the same for everyone, changing at local midnight. Puzzle No. 1 is the date in `meta.epoch` of `movies.json`. Answers come from the 700 best-known films that have all three scores, a director and two stars; at most 10 are from one family of films (Marvel, Bond), and films of one family are at least 14 days apart.
- The three scores share one colour scale out of 100 (an IMDb score of 8.8 counts as 88).
- Each miss opens the next clue: genre, director, two stars, year, the first letter of each word of the title. A wrong guess also says whether the answer is newer or older than the guess.
- A guess is close (yellow) when it is in the answer's family of films, or shares a director or one of the three top-billed stars.
- The strip of prequels and sequels shows the film's tightest group (its trilogy rather than the whole franchise), at most seven films around it.

TV shows:

- One show per day, the same for everyone, changing at local midnight. Puzzle No. 1 is the date in `meta.epoch` of the data file.
- Six guesses. A guess must be picked from the search list. Skip uses up a guess.
- Each miss opens the next clue: years on air, genre, network, top episode, lead.
- Stats and the share text keep the first result. "Try again" starts a practice run that changes neither.
- Each guess gets a colour, in the guess list and as one square in the share text: green for the right show, yellow for a close guess, red for a wrong one, grey for a skip. A guess is close when it shares a franchise with the answer (`FRANCHISES` in `site/js/logic.js`) or its first listed genre falls in the same broad family (`GENRE_FAMILIES`: crime and thriller, sci-fi/fantasy/horror, drama, comedy, animation). Every show in the pool must belong to a family; a test checks it.

## Make your own (rooms)

A host picks a film (about 5,500 to choose from) or a show (10,000) and gets a link such as `/?room=abc234` or `/tv/?room=abc234`. The link holds a random six-character code; the title is stored on the server, so the link does not give it away. Anyone with the link plays the same puzzle, any time. After the game a player may post the result under a name of their choice (at most 20 characters) and sees everyone's results. `&results=1` on the link shows only the results. Room games do not change daily stats and are not counted in the dashboard.

- `POST /api/room` `{ v: 1, kind: 'movie' | 'tv', title: <IMDb id>, host, player }` answers `201 { code, kind }`. One caller can make 20 rooms an hour (429 after that). As for dashboard key tries, the caller is told apart by a salted hash of the address; the address itself is not stored.
- `GET /api/room?c=<code>` answers the room: kind, title id, host name and the results.
- `POST /api/room-result` `{ v: 1, code, player, name, won, used, marks }` stores one result per player and room (the first one wins) and answers the room's results. `marks` has one letter per guess: `h` hit, `c` close, `m` miss, `s` skip. A room takes at most 300 results.

What is stored: the room (code, kind, title, the host's name, time) and each posted result (the player's anonymous id, the name they typed, the outcome, time). The tables `rooms` and `room_results` are created on first use. The code is in `site/server/rooms.js`.

## Play results and dashboard

The game reports each play to a small API on the same site, which stores it in Postgres, so the owner can see how each puzzle went.

**What is collected.** Two kinds of report: `open` (a puzzle was shown) and `finish` (a game ended). Each carries a random player id made in the browser (a UUID kept in `localStorage`, not linked to any name or account), the puzzle number, the mode (`daily`, `archive` for `?n=` puzzles, `practice` for "Try again"), the answer's show id, the player's local date, and for a finish whether it was won and the guesses in order (skips as `null`). The server adds the time it arrived. Nothing else: no IP address, no user agent, no cookies, no name. Each (player, puzzle, mode, type) is stored once; the first report wins.

**Endpoints.**

- `POST /api/play`: one report as JSON (at most 4096 bytes). A report with `game: 'movies'` is a film result and goes to its own table (`movie_plays`); without it, it is a TV result (`plays`). Answers 204 when stored or already stored, 400 for a bad report, 503 when the database is down. Reports are checked against the real schedule (puzzle released, right show, known guesses, sensible date).
- `GET /api/summary?days=30&game=movies`: the numbers behind the dashboard (`game` is `movies` or `tv`, default `tv`). Needs the header `x-admin-key`. `days` is 1 to 365 (default 30). Answers 401 for a wrong key and 429 (with `retry-after` in seconds) when too many wrong keys were tried.

The code is in `site/server/` (`plays.js` holds the SQL, validation and summary, `tries.js` the limit on key tries, `http.js` the request handlers, `db.js` the Neon connection). `site/api/play.js` and `site/api/summary.js` are thin Vercel Function wrappers. In the browser, `site/js/plays.js` keeps an outbox in `localStorage` and sends it in the background; play never waits for it, and unsent reports are retried on the next visit.

**Environment variables (Vercel project settings).**

- `DATABASE_URL`: set by the Neon integration (Vercel Marketplace, Storage). The table is created on first use. The live setup uses Neon's Free plan, with the option "Create database branch for deployment" ticked for Preview, so every preview deployment writes to its own copy and test plays never reach the production table. A new connection or a changed variable only applies to deployments made afterwards.
- `ADMIN_KEY`: chosen by the owner, 16 characters or more. Without it the dashboard answers "not configured". Redeploy after changing it.

**Dashboard.** Open `/admin/` on the live site and enter the admin key. A switch at the top picks Movies or TV shows. The key stays in that browser tab only (`sessionStorage`); "Lock" forgets it. The page is not linked from the game and asks search engines not to index it.

**Limit on key tries.** So the key cannot be found by guessing, one caller gets 5 key checks per 15 minutes and all callers together get 30. Past that, the API answers 429 without checking the key, for the right key too, until the oldest counted try is 15 minutes old. A right key clears that caller's count, requests without a key are not counted, and one caller counts toward the shared 30 only up to its own 5, so a single flooding caller locks out only itself. Someone with many addresses can still hold the shared lock and keep the owner out of the dashboard for as long as they keep trying; the play data stays readable in Neon (Vercel, Storage, `tvdle-plays`, Query), and running `delete from key_tries` there lifts every lock at once. To tell callers apart, each try is stored in the `key_tries` table as a hash of the caller's address salted with the admin key, plus the time. The address itself is not stored, and rows older than 15 minutes are deleted at the next request that carries a key. This applies only to requests that send a dashboard key; play reports still store no address in any form.

**Try it locally.**

```bash
node tools/serve.mjs 4630 --demo
```

This serves the site and the API on an in-memory Postgres (PGlite), filled with deterministic demo plays. Open `http://localhost:4630/site/admin/` and use the key printed at start (`local-admin-key-000000` unless `ADMIN_KEY` is set). Without `--demo` the database starts empty and fills as you play at `http://localhost:4630/site/`. The data is gone when the server stops.

**Switching it off.** A player opens Stats and turns off "Count my results": nothing more is sent from that browser and unsent reports are deleted. To switch reporting off for everyone, set `playsUrl` to `''` in `site/js/config.js`.

## Data

**Films and the long list of shows** are built by `tools/build-pool.mjs`:

```bash
node tools/build-pool.mjs
```

It needs no key and saves nothing large. It reads IMDb's public dataset files (datasets.imdbws.com: ratings, episodes, titles, credits, names; about 1.3 GB compressed) as a stream, keeps only what the game needs, and asks Wikidata's public query service for what IMDb's files lack: the Rotten Tomatoes and Metacritic scores, prequel and sequel links, and TV networks. A run takes about five minutes. Flags: `--movies-only`, `--tv-only`. `POOL_CACHE=<file>` keeps the small IMDb extract between runs while developing.

- Films: the 5,000 with the most IMDb votes, plus the prequels and sequels of those. Cast is IMDb's billing order.
- Shows: the 10,000 with the most votes that have rated episodes (no talk, news or game shows).
- The movie schedule is stable: a rebuild keeps the existing schedule and only appends new films, so past and coming puzzles never change.
- The GitHub Action in `.github/workflows/refresh-data.yml` runs the build on the 3rd of each month, runs the tests (which check the data files) and commits the data if it changed. A push to `main` deploys.

Limits to know: the Rotten Tomatoes and Metacritic numbers are what Wikidata holds, which can be months behind the sites. IMDb's datasets are for personal and non-commercial use; a commercial launch needs a licensed source. Wikidata's data is CC0.

**The curated shows of the daily TV game** (`shows.json`) were collected through seriesgraph.com's public JSON endpoints (IMDb ratings, TMDB ids) by `tools/build-data.mjs`.
