// Vercel Function: GET /api/summary (the owner's dashboard). All logic lives in ../server/.
import { lazyDb } from '../server/db.js';
import { handleSummary } from '../server/http.js';

export async function GET(request) {
  const today = new Date().toISOString().slice(0, 10);
  return handleSummary(request, { db: lazyDb, adminKey: process.env.ADMIN_KEY, today });
}
