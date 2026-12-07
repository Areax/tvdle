// HTTP handlers for the play-results API: web-standard Request in, Response out.
// The database, the rules and the admin key are passed in, so tests, the local server and
// the Vercel Functions share this code.
import { createHash, timingSafeEqual } from 'node:crypto';
import { validateEvent, storeEvent, summary } from './plays.js';

export const MAX_BODY = 4096;

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

const error = (status, message, headers) => json(status, { error: message }, headers);

// Reads the body as text, giving up (null) as soon as it passes `limit` bytes.
async function readLimited(request, limit) {
  const declared = Number(request.headers.get('content-length'));
  if (declared > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(bytes);
}

export async function handleEvent(request, { db, rules } = {}) {
  if (request.method !== 'POST') return error(405, 'method not allowed', { allow: 'POST' });
  let text;
  try {
    text = await readLimited(request, MAX_BODY);
  } catch {
    return error(400, 'unreadable body');
  }
  if (text === null) return error(413, 'body too large');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return error(400, 'body is not JSON');
  }
  const v = validateEvent(body, rules);
  if (!v.ok) return error(400, v.error);
  try {
    await storeEvent(db, v.event);
  } catch {
    return error(503, 'storage unavailable');
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

function sameKey(given, expected) {
  const a = createHash('sha256').update(String(given)).digest();
  const b = createHash('sha256').update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

function readDays(url) {
  const raw = url.searchParams.get('days');
  if (raw == null || !/^\d{1,3}$/.test(raw)) return 30;
  const n = Number(raw);
  return n >= 1 && n <= 365 ? n : 30;
}

export async function handleSummary(request, { db, adminKey, today } = {}) {
  if (request.method !== 'GET') return error(405, 'method not allowed', { allow: 'GET' });
  if (typeof adminKey !== 'string' || adminKey.length < 16) return error(503, 'dashboard not configured');
  const given = request.headers.get('x-admin-key');
  if (!given || !sameKey(given, adminKey)) return error(401, 'wrong key');
  const days = readDays(new URL(request.url));
  try {
    const s = await summary(db, { days, today });
    return json(200, { ...s, generatedAt: new Date().toISOString() });
  } catch {
    return error(503, 'storage unavailable');
  }
}
