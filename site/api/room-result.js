// Vercel Function: POST /api/room-result (Make your own). All logic lives in ../server/.
import { lazyDb } from '../server/db.js';
import { handleRoomResult } from '../server/http.js';

export async function POST(request) {
  return handleRoomResult(request, { db: lazyDb });
}

// Answers 405 with the allow header.
export async function GET(request) {
  return handleRoomResult(request, {});
}
