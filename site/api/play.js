// Vercel Function: POST /api/play. All logic lives in ../server/.
import shows from '../data/shows.json' with { type: 'json' };
import movies from '../data/movies.json' with { type: 'json' };
import { lazyDb } from '../server/db.js';
import { makeRules, makeMovieRules } from '../server/plays.js';
import { handleEvent } from '../server/http.js';

// A missing DATABASE_URL or a failed connection surfaces as a database error: 503.
export async function POST(request) {
  const now = new Date();
  return handleEvent(request, { db: lazyDb, rules: (game) => (game === 'movies' ? makeMovieRules(movies, now) : makeRules(shows, now)) });
}

// Answers 405 with the allow header.
export async function GET(request) {
  return handleEvent(request, {});
}
