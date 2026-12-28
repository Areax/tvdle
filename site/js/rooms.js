// Make your own: rooms. A host picks a title and gets a link; friends play it and post
// their result under a name. This file is the browser side: the API calls, the saved room
// games and the results list.
import { CONFIG } from './config.js';
import { h, shareOrCopy } from './ui.js';

const KEY = 'showtime:rooms:v1';
export const CODE = /^[a-z0-9]{4,12}$/;
export const NAME_MAX = 20;

const plain = (x) => x != null && typeof x === 'object' && !Array.isArray(x);

// { name, games: { code: { answer, guesses, status, posted } }, made: [{ code, kind, title, at }] }
// `made` lists the rooms this browser created, newest first.
export function loadRooms(storage) {
  const empty = { name: '', games: {}, made: [] };
  if (!storage) return empty;
  try {
    const d = JSON.parse(storage.getItem(KEY) || 'null');
    if (!plain(d)) return empty;
    const games = {};
    if (plain(d.games)) {
      for (const [k, v] of Object.entries(d.games)) if (CODE.test(k) && plain(v) && Array.isArray(v.guesses)) games[k] = v;
    }
    const made = Array.isArray(d.made)
      ? d.made.filter((m) => plain(m) && CODE.test(m.code) && (m.kind === 'movie' || m.kind === 'tv') && typeof m.title === 'string').slice(0, 20)
      : [];
    return { name: typeof d.name === 'string' ? d.name.slice(0, NAME_MAX) : '', games, made };
  } catch {
    return empty;
  }
}

export function saveRooms(storage, data) {
  if (!storage) return false;
  try {
    // Only the 40 newest room games are kept.
    const keys = Object.keys(data.games);
    for (const k of keys.slice(0, Math.max(0, keys.length - 40))) delete data.games[k];
    data.made = (data.made || []).slice(0, 20);
    storage.setItem(KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function roomCodeFrom(search) {
  const c = (new URLSearchParams(search).get('room') || '').trim().toLowerCase();
  return CODE.test(c) ? c : null;
}

export function roomLink(kind, code) {
  return (kind === 'tv' ? CONFIG.tvPage : CONFIG.moviesPage) + '?room=' + code;
}

// 'h' hit, 'c' close, 'm' miss, 's' skip: one letter per guess.
export const marksString = (marks) => marks.map((m) => (m.kind || 'm')[0]).join('');
const KIND = { h: 'hit', c: 'close', m: 'miss', s: 'skip' };
const WORD = { h: 'right', c: 'close', m: 'wrong', s: 'skipped' };

async function call(url, init) {
  try {
    const res = await fetch(url, init);
    let body = null;
    try { body = await res.json(); } catch { /* no body */ }
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

const post = (url, payload) => call(url, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
});

export const fetchRoom = (code) => call(CONFIG.roomUrl + '?c=' + encodeURIComponent(code), { cache: 'no-store' });
export const createRoom = ({ kind, title, host, player }) => post(CONFIG.roomUrl, { v: 1, kind, title, host, player });
export const postResult = ({ code, player, name, won, used, marks }) => post(CONFIG.roomResultUrl, { v: 1, code, player, name, won, used, marks });

export function failText(r) {
  if (r.status === 404) return 'This room does not exist. Check the link.';
  if (r.status === 429) return 'Too many rooms made from here in the last hour. Try again later.';
  if (r.status === 0) return 'No connection. Check it and try again.';
  return 'The room service is not answering. Try again in a moment.';
}

// The list of results of a room, best first. `mine` is this player's name, if posted.
export function resultsList(results, mine) {
  if (!results.length) return h('p', { class: 'note' }, 'No results yet. Be the first to post one.');
  const sorted = [...results].sort((a, b) => (b.won - a.won) || (a.used - b.used) || (a.at - b.at));
  return h('ol', { class: 'room-results' }, sorted.map((r) => {
    const squares = h('span', {
      class: 'squares', role: 'img',
      'aria-label': [...r.marks].map((c) => WORD[c] || 'wrong').join(', '),
    }, [...r.marks].map((c) => h('i', { class: 'mk-' + (KIND[c] || 'miss') })));
    return h('li', { class: mine && r.name === mine ? 'me' : null },
      h('span', { class: 'who' }, r.name),
      squares,
      h('span', { class: 'sc' }, r.won ? r.used + '/6' : 'X/6'));
  }));
}

/* ---------- shared room views ---------- */

// The "Room results" box: a name form while this player's finished result is not posted,
// the list of results and a refresh link.
// room: { code, results, posted }. rooms: the saved rooms data (holds the name).
// result: null, or { won, used, marks } for a finished game. player: () => anonymous id.
// onChange runs after a post or a refresh: the caller saves and draws again.
export function roomBox({ room, rooms, result, player, onChange, announce }) {
  const kids = [h('h3', { class: 'eyebrow ink' }, 'Room results')];
  if (result && !room.posted) {
    const input = h('input', {
      id: 'roomName', type: 'text', maxlength: String(NAME_MAX), placeholder: 'Your name', autocomplete: 'nickname',
      'aria-label': 'Your name', enterkeyhint: 'send',
    });
    input.value = rooms.name;
    const msg = h('p', { class: 'room-msg', role: 'status' });
    let busy = false;
    const go = async () => {
      const name = input.value.replace(/\s+/g, ' ').trim();
      if (!name) { msg.textContent = 'Type a name first.'; input.focus(); return; }
      if (busy) return;
      busy = true;
      msg.textContent = 'Posting…';
      const r = await postResult({ code: room.code, player: player(), name, won: result.won, used: result.used, marks: result.marks });
      busy = false;
      if (!r.ok) { msg.textContent = failText(r); return; }
      rooms.name = name;
      room.posted = true;
      if (r.body && Array.isArray(r.body.results)) room.results = r.body.results;
      onChange();
      announce('Your result is posted.');
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    kids.push(
      h('p', { class: 'note' }, 'Add your name to show your result to everyone with this link.'),
      h('div', { class: 'room-form' }, input, h('button', { type: 'button', class: 'btn btn-solid', onclick: go }, 'Post')),
      msg);
  }
  kids.push(resultsList(room.results, room.posted ? rooms.name : null));
  kids.push(h('button', {
    type: 'button', class: 'link-btn',
    onclick: async () => {
      const r = await fetchRoom(room.code);
      if (r.ok && r.body) { room.results = r.body.results || []; onChange(); announce('Results refreshed.'); }
      else announce(failText(r));
    },
  }, 'Refresh results'));
  return h('div', { class: 'room-box' }, kids);
}

// Under the results-only view (the host's "See results" link): share the link, or play.
export function resultsFoot(kind, code, announce) {
  const link = roomLink(kind, code);
  const say = h('p', { class: 'room-msg', role: 'status' });
  return h('div', { class: 'again' },
    h('p', { class: 'again-note' }, 'Send this link to friends: ' + link.replace(/^https?:\/\//, '')),
    h('button', { type: 'button', class: 'btn btn-solid', onclick: () => shareOrCopy(link, (t) => { say.textContent = t; announce(t); }) }, 'Share the link'),
    h('a', { class: 'btn', href: link }, 'Play it yourself'),
    say);
}
