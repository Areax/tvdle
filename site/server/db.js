// The production database handle: Neon over HTTP, from DATABASE_URL.
// The driver is imported on first use, so importing this file never fails locally.
import { ensureSchema } from './plays.js';

let ready = null;

export function getDb() {
  if (!ready) {
    ready = connect();
    ready.catch(() => { ready = null; }); // try again on the next request
  }
  return ready;
}

export function setDb(db) {
  ready = Promise.resolve(db);
}

// A db object that connects on its first query. Requests that are turned away before they
// reach the database never open a connection; a failed connection surfaces as a query error.
export const lazyDb = {
  query: async (text, params) => (await getDb()).query(text, params),
};

async function connect() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const { neon } = await import('@neondatabase/serverless');
  const sql = neon(url);
  const db = { query: (text, params = []) => sql.query(text, params) };
  await ensureSchema(db);
  return db;
}
