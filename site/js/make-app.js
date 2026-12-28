// Showtime! Make your own: pick a film or a TV show, get a link for friends.
import * as M from './movie-logic.js';
import * as R from './rooms.js';
import { CONFIG } from './config.js';
import { getStorage, load, save, MOVIE_KEY } from './store.js';
import { ensurePlayer } from './plays.js';
import { mountNav } from './nav.js';
import { $, h, makeAnnouncer, shareOrCopy, copyText, displayUrl, createCombo } from './ui.js';

const storage = getStorage();
const data = load(storage, MOVIE_KEY); // the anonymous player id lives with the movie game
const rooms = R.loadRooms(storage);
const pools = { movie: null, tv: null };
const WORD = { movie: 'film', tv: 'TV show' };
let kind = 'movie';
let chosen = null;
let combo = null;
let announce = () => {};
let busy = false;

async function loadPool(k) {
  if (pools[k]) return pools[k];
  const res = await fetch(k === 'movie' ? CONFIG.moviesUrl : CONFIG.tvIndexUrl, { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const raw = await res.json();
  pools[k] = k === 'movie'
    ? M.expandMovies(raw).list.filter(M.playable)
    : raw.shows.map((r) => ({ id: r[0], title: r[1], year: r[2], genre: r[3] }));
  return pools[k];
}

function setMsg(text) {
  $('msg').textContent = text;
  if (text) announce(text);
}

async function setKind(k) {
  kind = k;
  $('kindMovie').setAttribute('aria-pressed', String(k === 'movie'));
  $('kindTv').setAttribute('aria-pressed', String(k === 'tv'));
  $('pickLabel').textContent = 'Search a ' + WORD[k];
  $('pick').value = '';
  combo.close();
  choose(null);
  $('poolNote').textContent = 'Loading the list…';
  try {
    const list = await loadPool(k);
    if (kind === k) $('poolNote').textContent = list.length.toLocaleString('en') + (k === 'movie' ? ' films' : ' TV shows') + ' to pick from, best known first.';
  } catch {
    if (kind === k) $('poolNote').textContent = 'Could not load the list. Check your connection and reload.';
  }
}

function describe(item) {
  if (kind === 'tv') return [item.year || '', item.genre].filter(Boolean).join(' · ');
  const scores = M.scoreTiles(item).filter((t) => t.value != null).map((t) => (t.key === 'imdb' ? 'IMDb ' : t.key === 'rt' ? 'RT ' : 'MC ') + t.text);
  return [item.year, M.formatMins(item.mins), ...scores].join(' · ');
}

function choose(item) {
  chosen = item;
  const box = $('chosen');
  $('create').disabled = !item;
  if (!item) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  box.replaceChildren(
    h('div', { class: 'info' },
      h('span', { class: 'eyebrow' }, 'Your ' + WORD[kind]),
      h('span', { class: 't' }, item.title),
      h('span', { class: 'm' }, describe(item))),
    h('button', { type: 'button', class: 'link-btn', onclick: () => { choose(null); $('pick').focus(); } }, 'Change'));
  setMsg('');
}

async function create() {
  if (!chosen || busy) return;
  busy = true;
  $('create').disabled = true;
  setMsg('Making your link…');
  const host = $('host').value.replace(/\s+/g, ' ').trim().slice(0, R.NAME_MAX);
  const made = { kind, title: chosen.title };
  const r = await R.createRoom({ kind, title: chosen.id, host, player: ensurePlayer(data) });
  busy = false;
  if (!r.ok || !r.body || !r.body.code) {
    $('create').disabled = false;
    setMsg(r.status === 400 ? 'That title cannot be used for a room. Pick another.' : R.failText(r));
    return;
  }
  save(storage, data, MOVIE_KEY);
  rooms.name = host || rooms.name;
  rooms.made.unshift({ code: r.body.code, kind: made.kind, title: made.title, at: Date.now() });
  R.saveRooms(storage, rooms);
  setMsg('');
  showDone(r.body.code, made, host);
  renderMine();
}

function showDone(code, made, host) {
  const link = R.roomLink(made.kind, code);
  const text = (host || 'A friend') + ' made you a Showtime! puzzle. Can you name this ' + WORD[made.kind] + ' in 6 guesses?\n' + link;
  const note = h('p', { class: 'make-msg', role: 'status' });
  const say = (t) => { note.textContent = t; announce(t); };
  const title = h('h2', { class: 'make-title', tabindex: '-1' }, 'Your link is ready');
  $('stepPick').hidden = true;
  const done = $('stepDone');
  done.hidden = false;
  done.replaceChildren(
    title,
    h('p', { class: 'make-lede' }, 'Your ' + WORD[made.kind] + ': ' + made.title + '. Friends who open the link do not see the title.'),
    h('div', { class: 'link-box' },
      h('span', { class: 'eyebrow' }, 'Send this to friends'),
      h('span', { class: 'url' }, displayUrl(link)),
      h('div', { class: 'link-row' },
        h('button', { type: 'button', class: 'btn btn-solid', onclick: () => shareOrCopy(text, say) }, 'Share'),
        h('button', { type: 'button', class: 'btn', onclick: async () => say((await copyText(link)) ? 'Link copied.' : 'Could not copy. Select the link above.') }, 'Copy link'))),
    note,
    h('div', { class: 'link-row' },
      h('a', { class: 'btn', href: link + '&results=1' }, 'See results'),
      h('button', {
        type: 'button', class: 'btn',
        onclick: () => { done.hidden = true; $('stepPick').hidden = false; choose(null); $('pick').value = ''; $('pick').focus(); },
      }, 'Make another')));
  title.focus();
  announce('Your link is ready.');
}

function renderMine() {
  $('mine').hidden = !rooms.made.length;
  $('mineList').replaceChildren(...rooms.made.map((m) => h('li', null,
    h('a', { href: R.roomLink(m.kind, m.code) + '&results=1' },
      h('span', null, h('span', { class: 't' }, m.title),
        h('span', { class: 'd' }, (m.kind === 'tv' ? 'TV show' : 'Film') + ' · ' + new Date(m.at).toLocaleDateString('en', { day: 'numeric', month: 'short' }))),
      h('span', { class: 'go' }, 'Results')))));
}

function boot() {
  mountNav('make');
  announce = makeAnnouncer($('live'));
  $('host').value = rooms.name;
  combo = createCombo({
    input: $('pick'),
    list: $('pickList'),
    noMatch: $('pickNone'),
    search: (q) => (pools[kind] ? M.searchTitles(pools[kind], q, [], 8) : []),
    label: (item) => ({ title: item.title, note: item.year ? String(item.year) : '' }),
    onPick: (item) => { $('pick').value = ''; combo.close(); choose(item); $('create').focus(); },
    announce: (t) => announce(t),
  });
  $('kindMovie').addEventListener('click', () => setKind('movie'));
  $('kindTv').addEventListener('click', () => setKind('tv'));
  $('create').addEventListener('click', create);
  renderMine();
  setKind(new URLSearchParams(location.search).get('kind') === 'tv' ? 'tv' : 'movie');
}

boot();
