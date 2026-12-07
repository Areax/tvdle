// Local server for testing. Serves the project folder as static files, and the play-results
// API (the same handlers as the Vercel Functions) on an in-memory Postgres (PGlite).
// Usage: node tools/serve.mjs [port] [--demo]   (default port 4630)
//   --demo  fills the database with deterministic demo plays (tools/demo-plays.mjs)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSchema, makeRules, storeEvent, validateEvent } from '../site/server/plays.js';
import { handleEvent, handleSummary } from '../site/server/http.js';
import { setDb } from '../site/server/db.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const DEMO = args.includes('--demo');
const PORT = Number(args.find((a) => /^\d+$/.test(a)) || process.env.PORT || 4630);
const ADMIN_KEY = process.env.ADMIN_KEY || 'local-admin-key-000000';
const API_BODY_LIMIT = 65536;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

/* ---------- database ---------- */

async function readShows() {
  return JSON.parse(await readFile(join(ROOT, 'site', 'data', 'shows.json'), 'utf8'));
}

async function openDb() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const db = { query: async (text, params = []) => (await pg.query(text, params)).rows };
  await ensureSchema(db);
  setDb(db);
  if (DEMO) {
    const { demoEvents } = await import('./demo-plays.mjs');
    const shows = await readShows();
    const rules = makeRules(shows, new Date());
    let stored = 0;
    let rejected = 0;
    for (const body of demoEvents(shows, new Date())) {
      const v = validateEvent(body, rules);
      if (!v.ok) { rejected++; continue; }
      if ((await storeEvent(db, v.event)).stored) stored++;
    }
    console.log(`Demo data: ${stored} events stored` + (rejected ? `, ${rejected} rejected (a bug in demo-plays.mjs)` : ''));
  }
  return db;
}

const dbReady = openDb();
dbReady.catch((err) => console.error('The play-results API is off: ' + err.message));

/* ---------- API ---------- */

function readBody(req) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= API_BODY_LIMIT) chunks.push(c);
    });
    req.on('end', () => ok(size > API_BODY_LIMIT ? null : Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

async function toRequest(req, url) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  const init = { method: req.method, headers };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const body = await readBody(req);
    if (body == null) return null;
    init.body = body;
  }
  return new Request(url, init);
}

async function sendResponse(res, response) {
  const headers = {};
  response.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function api(req, res, url) {
  const request = await toRequest(req, url);
  if (!request) {
    res.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: 'body too large' }));
    return;
  }
  let db;
  try {
    db = await dbReady;
  } catch {
    res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: 'storage unavailable' }));
    return;
  }
  const response = url.pathname.endsWith('/play')
    ? await handleEvent(request, { db, rules: makeRules(await readShows(), new Date()) })
    : await handleSummary(request, {
      db, adminKey: ADMIN_KEY, today: new Date().toISOString().slice(0, 10), client: req.socket.remoteAddress,
    });
  await sendResponse(res, response);
}

/* ---------- static files ---------- */

async function serveFile(req, res, url) {
  let path = normalize(join(ROOT, decodeURIComponent(url.pathname)));
  if (path !== ROOT && !path.startsWith(ROOT + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  let info = await stat(path);
  if (info.isDirectory()) {
    if (!url.pathname.endsWith('/')) {
      res.writeHead(301, { location: url.pathname + '/' + url.search }).end();
      return;
    }
    path = join(path, 'index.html');
    info = await stat(path);
  }
  const body = await readFile(path);
  res.writeHead(200, {
    'content-type': TYPES[extname(path).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(body);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost:' + PORT);
    if (url.pathname === '/site/api/play' || url.pathname === '/site/api/summary') await api(req, res, url);
    else await serveFile(req, res, url);
  } catch {
    if (!res.headersSent) res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}).listen(PORT, () => {
  console.log(`Showtime! is at http://localhost:${PORT}/site/`);
  console.log(`Dashboard: http://localhost:${PORT}/site/admin/   admin key: ${ADMIN_KEY}`);
});
