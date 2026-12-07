// Vercel Function: POST /api/play. All logic lives in ../server/.
import data from '../data/shows.json' with { type: 'json' };
import { lazyDb } from '../server/db.js';
import { makeRules } from '../server/plays.js';
import { handleEvent } from '../server/http.js';

// A missing DATABASE_URL or a failed connection surfaces as a database error: 503.
export async function POST(request) {
  return handleEvent(request, { db: lazyDb, rules: makeRules(data, new Date()) });
}

// Answers 405 with the allow header.
export async function GET(request) {
  return handleEvent(request, {});
}
