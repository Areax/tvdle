# Showtime!

A daily web game: you see the episode-ratings grid of a TV show (seasons as columns, episodes as rows, each cell coloured by its IMDb rating) and have six guesses to name the show. Each miss opens a clue.

## Run it

No build step. The game itself has no dependencies, and any static file server can serve it. The local server also runs the play-results API and the tests use an in-process Postgres, so install the development packages once:

```bash
npm install
```

```bash
node tools/serve.mjs
```

Then open `http://localhost:4630/site/`. Add `?n=12` to open puzzle No. 12 in archive mode.

## Test it

```bash
cd site && node --test
```

The tests need `npm install` in the repository root first.

## What is where

- `site/` is the game: `index.html`, `css/style.css`, and ES modules in `js/` (`logic.js` holds the rules and has no DOM access, `app.js` is the page, `store.js` is `localStorage`, `config.js` holds the back link).
- `data/shows.json` is the show pool and the daily schedule. `site/data/shows.json` is a copy of it.
- `tools/build-data.mjs` rebuilds the data file. `tools/serve.mjs` is the local server (static files plus the play-results API); `tools/demo-plays.mjs` makes its demo data.
- `site/api/` and `site/server/` are the play-results API, `site/admin/` the owner's dashboard (see below).
- `design/` holds the design reference boards.

## Rules in short

- One show per day, the same for everyone, changing at local midnight. Puzzle No. 1 is the date in `meta.epoch` of the data file.
- Six guesses. A guess must be picked from the search list. Skip uses up a guess.
- Each miss opens the next clue: years on air, genre, network, top episode, lead.
- Stats and the share text keep the first result. "Try again" starts a practice run that changes neither.
- Each guess gets a colour, in the guess list and as one square in the share text: green for the right show, yellow for a close guess, red for a wrong one, grey for a skip. A guess is close when it shares a franchise with the answer (`FRANCHISES` in `site/js/logic.js`) or its first listed genre falls in the same broad family (`GENRE_FAMILIES`: crime and thriller, sci-fi/fantasy/horror, drama, comedy, animation). Every show in the pool must belong to a family; a test checks it.

## Play results and dashboard

The game reports each play to a small API on the same site, which stores it in Postgres, so the owner can see how each puzzle went.

**What is collected.** Two kinds of report: `open` (a puzzle was shown) and `finish` (a game ended). Each carries a random player id made in the browser (a UUID kept in `localStorage`, not linked to any name or account), the puzzle number, the mode (`daily`, `archive` for `?n=` puzzles, `practice` for "Try again"), the answer's show id, the player's local date, and for a finish whether it was won and the guesses in order (skips as `null`). The server adds the time it arrived. Nothing else: no IP address, no user agent, no cookies, no name. Each (player, puzzle, mode, type) is stored once; the first report wins.

**Endpoints.**

- `POST /api/play`: one report as JSON (at most 4096 bytes). Answers 204 when stored or already stored, 400 for a bad report, 503 when the database is down. Reports are checked against the real schedule (puzzle released, right show, known guesses, sensible date).
- `GET /api/summary?days=30`: the numbers behind the dashboard. Needs the header `x-admin-key`. `days` is 1 to 365 (default 30). Answers 401 for a wrong key and 429 (with `retry-after` in seconds) when too many wrong keys were tried.

The code is in `site/server/` (`plays.js` holds the SQL, validation and summary, `tries.js` the limit on key tries, `http.js` the request handlers, `db.js` the Neon connection). `site/api/play.js` and `site/api/summary.js` are thin Vercel Function wrappers. In the browser, `site/js/plays.js` keeps an outbox in `localStorage` and sends it in the background; play never waits for it, and unsent reports are retried on the next visit.

**Environment variables (Vercel project settings).**

- `DATABASE_URL`: set by the Neon integration (Vercel Marketplace, Storage). The table is created on first use. The live setup uses Neon's Free plan, with the option "Create database branch for deployment" ticked for Preview, so every preview deployment writes to its own copy and test plays never reach the production table. A new connection or a changed variable only applies to deployments made afterwards.
- `ADMIN_KEY`: chosen by the owner, 16 characters or more. Without it the dashboard answers "not configured". Redeploy after changing it.

**Dashboard.** Open `/admin/` on the live site and enter the admin key. The key stays in that browser tab only (`sessionStorage`); "Lock" forgets it. The page is not linked from the game and asks search engines not to index it.

**Limit on key tries.** So the key cannot be found by guessing, one caller gets 5 key checks per 15 minutes and all callers together get 30. Past that, the API answers 429 without checking the key, for the right key too, until the oldest counted try is 15 minutes old. A right key clears that caller's count, requests without a key are not counted, and one caller counts toward the shared 30 only up to its own 5, so a single flooding caller locks out only itself. Someone with many addresses can still hold the shared lock and keep the owner out of the dashboard for as long as they keep trying; the play data stays readable in Neon (Vercel, Storage, `tvdle-plays`, Query), and running `delete from key_tries` there lifts every lock at once. To tell callers apart, each try is stored in the `key_tries` table as a hash of the caller's address salted with the admin key, plus the time. The address itself is not stored, and rows older than 15 minutes are deleted at the next request that carries a key. This applies only to requests that send a dashboard key; play reports still store no address in any form.

**Try it locally.**

```bash
node tools/serve.mjs 4630 --demo
```

This serves the site and the API on an in-memory Postgres (PGlite), filled with deterministic demo plays. Open `http://localhost:4630/site/admin/` and use the key printed at start (`local-admin-key-000000` unless `ADMIN_KEY` is set). Without `--demo` the database starts empty and fills as you play at `http://localhost:4630/site/`. The data is gone when the server stops.

**Switching it off.** A player opens Stats and turns off "Count my results": nothing more is sent from that browser and unsent reports are deleted. To switch reporting off for everyone, set `playsUrl` to `''` in `site/js/config.js`.

## Data

Ratings and episode titles were collected through seriesgraph.com's public JSON endpoints (IMDb ratings, TMDB ids). This is a prototype data source. Before a public launch, replace it with a pipeline of your own and check the licence terms: IMDb's datasets are for non-commercial use.
