# Finale (working title)

A daily web game: you see the episode-ratings grid of a TV show (seasons as columns, episodes as rows, each cell coloured by its IMDb rating) and have six guesses to name the show. Each miss opens a clue.

## Run it

No build step and no dependencies. Any static file server works.

```bash
node tools/serve.mjs
```

Then open `http://localhost:4630/site/`. Add `?n=12` to open puzzle No. 12 in archive mode.

## Test it

```bash
cd site && node --test
```

## What is where

- `site/` is the game: `index.html`, `css/style.css`, and ES modules in `js/` (`logic.js` holds the rules and has no DOM access, `app.js` is the page, `store.js` is `localStorage`, `config.js` holds the back link).
- `data/shows.json` is the show pool and the daily schedule. `site/data/shows.json` is a copy of it.
- `tools/build-data.mjs` rebuilds the data file. `tools/serve.mjs` is the local server.
- `design/` holds the design reference boards.

## Rules in short

- One show per day, the same for everyone, changing at local midnight. Puzzle No. 1 is the date in `meta.epoch` of the data file.
- Six guesses. A guess must be picked from the search list. Skip uses up a guess.
- Each miss opens the next clue: years on air, genre, network, top episode, lead.
- Stats and the share text keep the first result. "Try again" starts a practice run that changes neither.

## Data

Ratings and episode titles were collected through seriesgraph.com's public JSON endpoints (IMDb ratings, TMDB ids). This is a prototype data source. Before a public launch, replace it with a pipeline of your own and check the licence terms: IMDb's datasets are for non-commercial use.
