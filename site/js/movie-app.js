// Showtime! movies: the daily film and room puzzles. DOM, events and persistence; the
// rules live in logic.js (shared state machine, stats, dates) and movie-logic.js.
import * as L from './logic.js';
import * as M from './movie-logic.js';
import * as R from './rooms.js';
import { CONFIG } from './config.js';
import { getStorage, load, save, MOVIE_KEY } from './store.js';
import { ensurePlayer, track, flush } from './plays.js';
import { mountNav } from './nav.js';
import { $, h, SVG_X, SVG_CHECK, makeAnnouncer, shareOrCopy, displayUrl, setupDialogs, createCombo, docked } from './ui.js';

const storage = getStorage();
const data = load(storage, MOVIE_KEY);
const rooms = R.loadRooms(storage);
let DB = null; // { list, byId, franchises, meta, schedule }
let idSet = new Set();
let ctx = null; // { n, today, movie, strip, room?, resultsOnly? }
let game = null;
let freshGuess = false;
let freshClue = -1;
let midnightTimer = 0;
let combo = null;
let dialogs = null;
let announce = () => {};

const els = {};
const wideMQ = window.matchMedia('(min-width: 900px)');

const saveData = () => save(storage, data, MOVIE_KEY);
const used = () => L.guessesUsed(game);
const done = () => game.status !== 'playing';

/* ---------- play results (anonymous counts, daily film only) ---------- */

function report(type, g, day) {
  try {
    if (!storage || ctx.room) return;
    const ev = L.buildEvent({
      type, mode: 'daily', player: ensurePlayer(data), puzzle: ctx.n, show: ctx.movie.id, day: day || L.localDay(new Date()), game: g,
    });
    ev.game = 'movies';
    if (track(data, ev)) saveData();
  } catch { /* reporting never breaks play */ }
}

function sendPlays() {
  try {
    if (!storage || !CONFIG.playsUrl || typeof fetch !== 'function') return;
    flush(data, { url: CONFIG.playsUrl, fetch: (url, init) => fetch(url, init), onChange: saveData }).catch(() => {});
  } catch { /* ignore */ }
}

function setOptOut(off) {
  data.optOut = off;
  if (off) data.outbox = [];
  saveData();
  if (!off) sendPlays();
}

/* ---------- boot ---------- */

function fail(message) {
  $('loading').replaceChildren(message, h('br'), h('a', { href: CONFIG.moviesPage }, 'Play today’s film'));
}

async function boot() {
  // Old links to a numbered TV puzzle (/?n=12) pointed at this address before the TV game moved.
  const params = new URLSearchParams(location.search);
  if (/^\d+$/.test(params.get('n') || '') && !params.has('room')) { location.replace(CONFIG.tvPage + '?n=' + params.get('n')); return; }
  mountNav('movies');
  for (const id of ['layout', 'board', 'aside', 'panel', 'scores', 'strip', 'live', 'dateline']) els[id] = $(id);
  announce = makeAnnouncer(els.live);
  dialogs = setupDialogs({
    onOpen: (d) => { if (combo) combo.close(); if (d.id === 'statsDlg') renderStatsDialog(); },
    onClosed: (d) => {
      if (d.id === 'howto' && !data.seen) { data.seen = true; saveData(); }
      if (wideMQ.matches && els.input && document.contains(els.input) && game && !done()) els.input.focus({ preventScroll: true });
    },
  });
  $('openHelp').addEventListener('click', () => dialogs.open($('howto')));
  $('openStats').addEventListener('click', () => dialogs.open($('statsDlg')));
  try { if (storage && !data.player) { ensurePlayer(data); saveData(); } } catch { /* ignore */ }
  try {
    const res = await fetch(CONFIG.moviesUrl, { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const raw = await res.json();
    if (!raw || !Array.isArray(raw.movies) || !Array.isArray(raw.schedule) || !raw.meta) throw new Error('Bad data');
    DB = { ...M.expandMovies(raw), meta: raw.meta, schedule: raw.schedule };
  } catch {
    $('loading').textContent = 'Could not load the films. Check your connection and reload.';
    return;
  }
  idSet = new Set(DB.list.map((m) => m.id));
  buildPlayPart();
  const code = R.roomCodeFrom(location.search);
  if (code) { if (!(await startRoom(code))) return; } else startDaily();
  wideMQ.addEventListener('change', render);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkDay(); sendPlays(); } });
  window.addEventListener('focus', checkDay);
  window.addEventListener('online', sendPlays);
  if (!data.seen && !ctx.resultsOnly) dialogs.open($('howto'));
}

function begin() {
  ctx.strip = M.franchiseStrip(ctx.movie, DB);
  if (els.input) { els.input.value = ''; combo.close(); }
  els.layout.setAttribute('aria-busy', 'false');
  setDateline();
  render();
}

function startDaily() {
  const today = L.puzzleNumberFor(new Date(), DB.meta.epoch);
  const movie = DB.byId[L.showIdFor(today, DB.schedule)];
  ctx = { n: today, today, movie };
  game = L.restoreGame(data.daily[today], movie.id, idSet);
  if (done()) recordIfNeeded();
  $('howtoPlay').textContent = 'Play today’s film';
  begin();
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(checkDay, Math.min(L.msUntilMidnight(new Date()) + 1000, 2147483000));
  report('open');
  if (done()) report('finish', game, L.localDay(L.dateForPuzzle(ctx.n, DB.meta.epoch)));
  sendPlays();
}

async function startRoom(code) {
  const r = await R.fetchRoom(code);
  if (!r.ok || !r.body) { fail(R.failText(r)); return false; }
  if (r.body.kind === 'tv') { location.replace(R.roomLink('tv', code)); return false; }
  const movie = DB.byId[r.body.title];
  if (!movie) { fail('This room’s film is not in the list any more.'); return false; }
  const saved = rooms.games[code];
  ctx = {
    n: 0, today: 0, movie,
    room: { code, host: r.body.host || '', results: r.body.results || [], posted: !!(saved && saved.posted) },
    resultsOnly: new URLSearchParams(location.search).has('results'),
  };
  game = L.restoreGame(saved, movie.id, idSet);
  $('howtoPlay').textContent = 'Play this film';
  begin();
  return true;
}

function checkDay() {
  if (!DB || !ctx || ctx.room) return;
  if (L.puzzleNumberFor(new Date(), DB.meta.epoch) !== ctx.today) startDaily();
}

function persist() {
  const rec = { answer: game.answer, guesses: game.guesses, status: game.status };
  if (ctx.room) {
    rooms.games[ctx.room.code] = { ...rec, posted: ctx.room.posted };
    R.saveRooms(storage, rooms);
  } else {
    data.daily[ctx.n] = rec;
    saveData();
  }
}

function recordIfNeeded() {
  if (ctx.room || !done()) return;
  data.stats = L.recordResult(data.stats, ctx.n, game.status === 'won', used());
  saveData();
}

const roomOwner = () => (ctx.room.host ? ctx.room.host + '’s film' : 'A friend’s film');

function setDateline() {
  if (ctx.room) {
    els.dateline.textContent = 'Room puzzle · ' + (ctx.room.host ? 'picked by ' + ctx.room.host : 'picked by a friend');
    document.title = L.GAME_NAME + ' · ' + roomOwner();
    return;
  }
  els.dateline.textContent = 'Movies · No. ' + ctx.n + ' · ' + L.formatLongDate(L.dateForPuzzle(ctx.n, DB.meta.epoch));
  document.title = L.GAME_NAME + ' Movies No. ' + ctx.n;
}

/* ---------- render ---------- */

function place(container, nodes) {
  const cur = [...container.children];
  if (cur.length === nodes.length && cur.every((c, i) => c === nodes[i])) return;
  const active = document.activeElement;
  container.replaceChildren(...nodes);
  if (active && active !== document.body && document.contains(active) && document.activeElement !== active) active.focus();
}

function render() {
  if (!ctx) return;
  const over = done();
  els.layout.classList.toggle('done', over || !!ctx.resultsOnly);
  els.layout.classList.toggle('results-only', !!ctx.resultsOnly);
  document.body.classList.toggle('docked', !over && !ctx.resultsOnly && !wideMQ.matches);
  if (ctx.resultsOnly) {
    place(els.aside, []);
    place(els.panel, [buildRoomBox(), R.resultsFoot('movie', ctx.room.code, announce)]);
    return;
  }
  renderBoard();
  renderClues();
  renderPlay();
  if (!over) {
    if (wideMQ.matches) { place(els.aside, [els.clueBlock]); place(els.panel, [els.play]); }
    else { place(els.aside, []); place(els.panel, [els.clueBlock, els.play]); }
  } else {
    place(els.aside, []);
    place(els.panel, [
      buildSummary(), buildShareCard(), buildShareMsg(),
      ctx.room ? buildRoomBox() : statList(statItems()),
      buildNext(), buildPast(),
    ]);
  }
  freshGuess = false;
  freshClue = -1;
}

function renderBoard() {
  const m = ctx.movie;
  els.scores.replaceChildren(
    h('div', { class: 'tiles' }, M.scoreTiles(m).map((t) => h('div', {
      class: 'tile', role: 'img', style: { background: t.tier.bg, color: t.tier.fg },
      'aria-label': t.label + ': ' + (t.value == null ? 'no score' : t.text),
    }, h('span', { class: 'tile-label', 'aria-hidden': 'true' }, t.label), h('span', { class: 'tile-num', 'aria-hidden': 'true' }, t.text)))),
    h('div', { class: 'runtime' },
      h('span', { class: 'eyebrow' }, 'Running time'),
      h('span', { class: 'runtime-val' }, M.formatMins(m.mins)),
      h('span', { class: 'runtime-min' }, m.mins + ' min')));
  els.strip.replaceChildren(...buildStrip());
}

// The answer's franchise as a small grid: one column per film, in release order.
function buildStrip() {
  const strip = ctx.strip;
  const over = done();
  if (!strip) {
    return [h('h2', { class: 'clues-title' }, 'Prequels and sequels'),
      h('p', { class: 'standalone' }, 'None. This film stands alone.')];
  }
  const me = strip.films.find((f) => f.isAnswer);
  const cell = (v, text, isMe) => {
    const t = L.tierOf(v);
    return h('span', { class: 'sc' + (isMe ? ' me' : ''), style: { background: t.bg, color: t.fg } }, v == null ? '–' : text);
  };
  const row = (label, make) => [h('span', { class: 'sl' }, label), ...strip.films.map((f) => make(f.movie, f.isAnswer))];
  const grid = h('div', {
    class: 'strip', role: 'img',
    style: { gridTemplateColumns: '40px repeat(' + strip.films.length + ', minmax(0, 1fr))' },
    'aria-label': 'Its franchise has ' + strip.total + ' films. The mystery film is number ' + me.place + '. '
      + strip.films.map((f) => (f.isAnswer ? 'The mystery film' : 'Film ' + f.place) + ': IMDb ' + (f.movie.imdb / 10).toFixed(1)
        + (f.movie.rt != null ? ', Rotten Tomatoes ' + f.movie.rt + ' percent' : '')
        + (f.movie.mc != null ? ', Metacritic ' + f.movie.mc : '') + ', ' + f.movie.mins + ' minutes').join('. ') + '.',
  },
  h('span', { class: 'sl' }),
  ...strip.films.map((f) => h('span', { class: 'sh' + (f.isAnswer ? ' me' : '') }, f.isAnswer && !over ? '?' : String(f.place))),
  ...row('IMDb', (m, isMe) => cell(m.imdb, (m.imdb / 10).toFixed(1), isMe)),
  ...row('RT', (m, isMe) => cell(m.rt, m.rt + '%', isMe)),
  ...row('MC', (m, isMe) => cell(m.mc, String(m.mc), isMe)),
  ...row('Min', (m, isMe) => h('span', { class: 'sm' + (isMe ? ' me' : '') }, String(m.mins))));
  const out = [
    h('h2', { class: 'clues-title' }, 'Prequels and sequels'),
    h('p', { class: 'strip-note' }, over
      ? 'Film ' + me.place + ' of ' + strip.total + ' in its franchise.'
      : 'The mystery film is the ? column: film ' + me.place + ' of ' + strip.total + ', in release order.'),
    grid,
  ];
  if (strip.before || strip.after) {
    out.push(h('p', { class: 'strip-note' }, 'Showing films ' + (strip.before + 1) + ' to ' + (strip.before + strip.films.length) + ' of ' + strip.total + '.'));
  }
  if (over) {
    out.push(h('ol', { class: 'strip-names' }, strip.films.map((f) => h('li', { class: f.isAnswer ? 'me' : null },
      h('span', { class: 'k' }, String(f.place)), f.movie.title, h('span', { class: 'y' }, String(f.movie.year))))));
  }
  return out;
}

function renderClues() {
  if (!els.clueBlock) {
    els.clueBlock = h('div', { class: 'clue-block' },
      h('h2', { class: 'clues-title', id: 'cluesTitle' }, 'Clues'),
      h('ul', { class: 'clues', 'aria-labelledby': 'cluesTitle' }));
  }
  const open = L.openClues(game);
  const vals = M.movieClueValues(ctx.movie);
  els.clueBlock.querySelector('ul').replaceChildren(...M.MOVIE_CLUE_LABELS.map((label, i) => {
    const isOpen = i < open;
    return h('li', { class: 'clue' + (isOpen ? ' open' : '') + (i === freshClue ? ' fresh' : '') },
      h('span', { class: 'eyebrow' }, label),
      h('span', { class: 'val' + (isOpen && i === 4 ? ' letters' : '') }, isOpen ? vals[i] : 'After miss ' + (i + 1)));
  }));
}

/* ---------- play part ---------- */

function buildPlayPart() {
  const frag = $('tpl-play').content.cloneNode(true);
  els.play = frag.querySelector('#play');
  els.input = frag.querySelector('#guess');
  els.counter = frag.querySelector('#counter');
  els.history = frag.querySelector('#history');
  frag.querySelector('#skip').addEventListener('click', doSkip);
  combo = createCombo({
    input: els.input,
    list: frag.querySelector('#sugList'),
    noMatch: frag.querySelector('#noMatch'),
    search: (q) => (game && !done() ? M.searchTitles(DB.list, q, game.guesses.filter(Boolean), 8) : []),
    label: (m) => ({ title: m.title, note: String(m.year) }),
    onPick: (m) => pick(m.id),
    announce: (t) => announce(t),
  });
}

function pick(id) {
  if (!L.canGuess(game, id)) return;
  const before = L.openClues(game);
  game = L.applyGuess(game, id);
  afterMove(DB.byId[id], before);
}

function doSkip() {
  if (done()) return;
  const before = L.openClues(game);
  game = L.applySkip(game);
  afterMove(null, before);
}

function afterMove(guess, cluesBefore) {
  persist();
  els.input.value = '';
  combo.close();
  freshGuess = true;
  const after = L.openClues(game);
  if (!done() && after > cluesBefore) freshClue = after - 1;
  if (done()) {
    recordIfNeeded();
    report('finish', game);
    sendPlays();
    render();
    announce(game.status === 'won'
      ? 'Correct. It is ' + ctx.movie.title + '. Solved in ' + used() + ' of 6.'
      : 'Out of guesses. It was ' + ctx.movie.title + '.');
    const h2 = $('resultTitle');
    if (h2) h2.focus();
    return;
  }
  render();
  let msg = 'Skipped.';
  if (guess) {
    const mark = M.markMovieGuess(guess, ctx.movie);
    msg = guess.title + ' is not it. ' + (mark.why ? mark.why + '. ' : '') + M.YEAR_TEXT[mark.year] + '.';
  }
  if (after > cluesBefore) msg += ' New clue, ' + M.MOVIE_CLUE_LABELS[after - 1] + ': ' + M.movieClueValues(ctx.movie)[after - 1] + '.';
  announce(msg + ' Guess ' + (used() + 1) + ' of 6.');
  if (!guess) return;
  if (!docked()) { els.input.focus(); return; }
  // Phone: let the keyboard drop so the new row and clue are visible, and bring the row into view.
  els.input.blur();
  const row = els.history.lastElementChild;
  if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function yearChip(guess, mark) {
  const text = mark.year === 'newer' ? '▲ after ' + guess.year : mark.year === 'older' ? '▼ before ' + guess.year : '= ' + guess.year;
  return h('span', { class: 'yr' }, h('span', { 'aria-hidden': 'true' }, text),
    h('span', { class: 'sr-only' }, ', ' + M.YEAR_TEXT[mark.year].toLowerCase() + ' than ' + guess.year));
}

function historyRows(includeHit) {
  return game.guesses.map((id, i) => {
    if (id === null) return null; // a skip uses a guess and opens a clue, but gets no row
    const g = DB.byId[id];
    const cls = 'hrow' + (freshGuess && i === game.guesses.length - 1 ? ' fresh' : '');
    const mark = M.markMovieGuess(g, ctx.movie);
    if (mark.kind === 'hit') {
      return includeHit ? h('li', { class: cls + ' hit' }, h('span', { html: SVG_CHECK, style: { display: 'contents' } }),
        h('span', { class: 'name' }, g.title, h('span', { class: 'sr-only' }, ', correct'))) : null;
    }
    return h('li', { class: cls + ' ' + mark.kind }, h('span', { html: SVG_X, style: { display: 'contents' } }),
      h('span', { class: 'name' }, g.title, h('span', { class: 'sr-only' }, mark.kind === 'close' ? ', close' : ', wrong')),
      yearChip(g, mark),
      mark.why ? h('span', { class: 'why' }, mark.why) : null);
  }).filter(Boolean);
}

function renderPlay() {
  if (done()) return;
  els.counter.textContent = 'Guess ' + (used() + 1) + ' of 6';
  // The docked search box on phones has no room for the counter, so the placeholder carries it.
  els.input.placeholder = docked() ? 'Guess ' + (used() + 1) + ' of 6: search a film' : 'Search a film';
  els.history.replaceChildren(...historyRows(false));
}

/* ---------- result ---------- */

const scoreText = () => (game.status === 'won' ? used() + '/6' : 'X/6');
const marks = () => M.markMovieGuesses(game.guesses, ctx.movie, DB.byId);

function buildSummary() {
  const m = ctx.movie;
  const won = game.status === 'won';
  return h('div', { class: 'summary' },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      h('div', { class: 'eyebrow' }, won ? 'Solved in ' + used() + ' of 6' : 'Not solved. It was'),
      h('h2', { id: 'resultTitle', tabindex: '-1' }, m.title),
      h('p', { class: 'meta' }, m.year + ' · ' + M.formatMins(m.mins) + ' · ' + m.genres.join(' · '), h('br'),
        (m.directors.length ? 'Directed by ' + m.directors.join(' & ') : '') + (m.stars.length ? ' · With ' + m.stars.slice(0, 2).join(', ') : ''))),
    h('div', { class: 'rule', 'aria-hidden': 'true' }));
}

function shareText() {
  return M.movieShareText({
    number: ctx.n, room: ctx.room ? roomOwner() : null, won: game.status === 'won', guessesUsed: used(), marks: marks(),
    url: ctx.room ? R.roomLink('movie', ctx.room.code) : location.href,
  });
}

function buildShareCard() {
  const words = { hit: 'right', close: 'close', miss: 'wrong', skip: 'skipped' };
  const ms = marks();
  const squares = h('div', { class: 'squares', role: 'img', 'aria-label': 'Your guesses: ' + ms.map((k) => words[k.kind]).join(', ') },
    ms.map((k) => h('i', { class: 'mk-' + k.kind })));
  return h('div', { class: 'share-card' },
    h('div', { class: 'info' },
      h('div', { class: 'score' }, (ctx.room ? roomOwner() : L.GAME_NAME + ' Movies No. ' + ctx.n) + ' · ' + scoreText()),
      squares,
      h('div', { class: 'url' }, displayUrl(ctx.room ? R.roomLink('movie', ctx.room.code) : L.cleanUrl(location.href)))),
    h('button', { type: 'button', class: 'btn btn-solid', onclick: () => shareOrCopy(shareText(), setShareMsg) }, 'Share'));
}

function buildShareMsg() {
  els.shareMsg = h('p', { class: 'share-msg', 'aria-hidden': 'true' });
  return els.shareMsg;
}

function setShareMsg(t) {
  if (els.shareMsg) els.shareMsg.textContent = t;
  announce(t);
}

function statItems() {
  const s = data.stats;
  return [
    ['Played', s.played],
    ['Win %', L.winPercent(s)],
    ['Day streak', L.currentPlayStreak(s, ctx.today)],
    ['Win streak', L.currentStreak(s, ctx.today)],
  ];
}

function statList(items, cls = 'statrow') {
  return h('dl', { class: cls }, items.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, String(v)))));
}

function buildNext() {
  return h('div', { class: 'again' },
    h('p', { class: 'next' }, ctx.room
      ? h('a', { href: CONFIG.moviesPage }, 'Play today’s film')
      : 'Next film at midnight.'),
    h('a', { class: 'btn', href: CONFIG.makePage }, 'Make your own puzzle'),
    h('p', { class: 'again-note' }, 'Pick any film or TV show and send friends the link.'));
}

function buildPast() {
  const rows = historyRows(true);
  if (!rows.length) return h('div', { hidden: true });
  return h('details', { class: 'past' },
    h('summary', null, 'Your guesses (' + rows.length + ')'),
    h('ol', { class: 'history' }, rows));
}

/* ---------- rooms ---------- */

function buildRoomBox() {
  return R.roomBox({
    room: ctx.room, rooms,
    result: !ctx.resultsOnly && done() ? { won: game.status === 'won', used: used(), marks: R.marksString(marks()) } : null,
    player: () => { const id = ensurePlayer(data); saveData(); return id; },
    onChange: () => { persist(); render(); },
    announce,
  });
}

/* ---------- stats dialog ---------- */

function renderStatsDialog() {
  const body = $('statsBody');
  if (!ctx) { body.textContent = ''; return; }
  const s = data.stats;
  const max = Math.max(1, ...s.dist);
  const input = h('input', {
    type: 'checkbox', role: 'switch', id: 'countMine', class: 'switch-input', 'aria-describedby': 'countNote',
    onchange: (e) => setOptOut(!e.target.checked),
  });
  input.checked = !data.optOut;
  body.replaceChildren(
    statList(statItems()),
    statList([['Best day streak', s.bestPlay], ['Best win streak', s.best]], 'statrow statrow-best'),
    h('h3', { class: 'eyebrow ink', style: { marginTop: '22px' } }, 'Wins by guess'),
    h('ol', { class: 'dist' }, s.dist.map((c, i) => h('li', null,
      h('span', { class: 'k', 'aria-hidden': 'true' }, String(i + 1)),
      h('span', { class: 'bar', style: { width: Math.max(8, Math.round((c / max) * 100)) + '%' }, 'aria-hidden': 'true' }, String(c)),
      h('span', { class: 'sr-only' }, (i + 1) + (i === 0 ? ' guess: ' : ' guesses: ') + c + (c === 1 ? ' win' : ' wins'))))),
    h('p', { class: 'note' }, 'These numbers are for the daily film. Room puzzles and the TV game do not change them.'),
    h('div', { class: 'count' },
      h('p', { class: 'count-note', id: 'countNote' }, 'Results are counted anonymously (no name, no account) to show how each puzzle went.'),
      h('label', { class: 'switch', for: 'countMine' }, input, h('span', { class: 'switch-label' }, 'Count my results'))));
}

boot();
