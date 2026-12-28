// Vercel Function: GET and POST /api/room (Make your own). All logic lives in ../server/.
import movies from '../data/movies.json' with { type: 'json' };
import tv from '../data/tv/index.json' with { type: 'json' };
import { lazyDb } from '../server/db.js';
import { handleRoom } from '../server/http.js';

const titles = { movie: new Set(movies.movies.map((r) => r[0])), tv: new Set(tv.shows.map((r) => r[0])) };
const options = () => ({ db: lazyDb, titles, salt: process.env.ADMIN_KEY || 'showtime' });

export async function GET(request) {
  return handleRoom(request, options());
}

export async function POST(request) {
  return handleRoom(request, options());
}
