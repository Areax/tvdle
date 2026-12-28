// Showtime! browser app: DOM, events, persistence wiring. Game rules live in logic.js.
import * as L from './logic.js';
import { CONFIG } from './config.js';
import { getStorage, load, save, puzzleStatus } from './store.js';
import { ensurePlayer, track, flush } from './plays.js';
import { mountNav } from './nav.js';
import * as R from './rooms.js';
import { searchTitles, movieShareText } from './movie-logic.js';

const $ = (id) => document.getElementById(id);
const SVG_X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const SVG_CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"></path></svg>';

const storage = getStorage();
let data = load(storage);
const rooms = R.loadRooms(storage); // Make your own: saved room games and the player's name
let DB = null;
let byId = {};
let idSet = new Set();
let ctx = null; // { n, today, archive, replay, show, avgs, rows, room?, resultsOnly? }
let game = null;
let lastWidth = -1;
let budgetH = 0;
let freshGuess = false;
let freshClue = -1;
let midnightTimer = 0;
let unseen = null; // first game of a puzzle that started while the tab was hidden

const els = {};
const combo = { opts: [], active: -1, pointer: false };
const gridState = { focus: null, sel: null, layout: null, numbers: false };
const wideMQ = window.matchMedia('(min-width: 900px)');

/* ---------- helpers ---------- */

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

let liveTimer = 0;
function announce(msg) {
  clearTimeout(liveTimer);
  els.live.textContent = '';
  liveTimer = setTimeout(() => { els.live.textContent = msg; }, 60);
}

function persist() {
  const rec = { answer: game.answer, guesses: game.guesses, status: game.status };
  if (ctx.room) {
    rooms.games[ctx.room.code] = { ...rec, posted: ctx.room.posted };
    R.saveRooms(storage, rooms);
    return;
  }
  if (ctx.replay) data.replay[ctx.n] = rec; // practice run: the first result is never overwritten
  else if (ctx.archive) data.archive[ctx.n] = rec;
  else data.daily[ctx.n] = rec;
  save(storage, data);
}

function used() { return L.guessesUsed(game); }
function done() { return game.status !== 'playing'; }

function displayUrl(url) {
  return L.cleanUrl(url).replace(/^https?:\/\//, '').replace(/\/index\.html$/, '/').replace(/\/$/, '');
}

/* ---------- play results ---------- */
// Anonymous reporting of opens and results. It must never block or break play: nothing
// in the game flow waits for it, and every error is swallowed.

// Without working storage every page load would count as a new player, so nothing is sent.
function report(type, mode, g, day) {
  try {
    if (!storage || ctx.room) return; // room puzzles are not counted
    const ev = L.buildEvent({
      type, mode, player: ensurePlayer(data), puzzle: ctx.n, show: ctx.show.id, day: day || L.localDay(new Date()), game: g,
    });
    if (track(data, ev)) save(storage, data);
  } catch { /* ignore */ }
}

function sendPlays() {
  try {
    if (!storage || !CONFIG.playsUrl || typeof fetch !== 'function') return;
    flush(data, {
      url: CONFIG.playsUrl,
      fetch: (url, init) => fetch(url, init),
      onChange: () => save(storage, data),
    }).catch(() => {});
  } catch { /* ignore */ }
}

function setOptOut(off) {
  data.optOut = off;
  if (off) data.outbox = [];
  save(storage, data);
  if (!off) sendPlays();
}

/* ---------- boot ---------- */

async function boot() {
  mountNav('tv');
  els.layout = $('layout');
  els.brand = document.querySelector('.brand'); // always as wide as the page content
  els.board = $('board');
  els.aside = $('aside');
  els.panel = $('panel');
  els.grid = $('grid');
  els.gridDesc = $('gridDesc');
  els.readout = $('readout');
  els.gridScroll = $('gridScroll');
  els.numToggle = $('numToggle');
  els.live = $('live');
  els.dateline = $('dateline');
  setupDialogs();
  try { if (storage && !data.player) { ensurePlayer(data); save(storage, data); } } catch { /* ignore */ }
  const code = R.roomCodeFrom(location.search);
  let room = null;
  try {
    if (code) {
      room = await loadRoom(code);
      if (!room) return;
    } else {
      DB = await getJson(CONFIG.dataUrl);
      if (!DB || !Array.isArray(DB.shows) || !Array.isArray(DB.schedule) || !DB.meta) throw new Error('Bad data');
    }
  } catch (err) {
    $('loading').textContent = 'Could not load the shows. Check your connection and reload.';
    return;
  }
  for (const s of DB.shows) byId[s.id] = s;
  idSet = new Set(DB.shows.map((s) => s.id));
  buildPlayPart();
  if (room) startRoom(room);
  else start();
  new ResizeObserver(() => {
    const w = els.brand.clientWidth;
    if (w !== lastWidth) { lastWidth = w; budgetH = 0; render(); }
  }).observe(els.brand);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    checkDay();
    if (unseen) reportStart(unseen);
    sendPlays();
  });
  window.addEventListener('focus', checkDay);
  window.addEventListener('online', sendPlays);
  if (!data.seen && !(ctx.room && ctx.resultsOnly)) openDialog($('howto'));
}

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/* ---------- rooms (Make your own) ---------- */

// Loads a room: its details, the long list of shows to guess from and the full record of
// its show. Returns { code, host, results, posted, show } or null (a message is on screen).
// Throws when the show data cannot be loaded.
async function loadRoom(code) {
  const fail = (text) => {
    $('loading').replaceChildren(text, h('br'), h('a', { href: CONFIG.tvPage }, 'Play today’s show'));
    return null;
  };
  const r = await R.fetchRoom(code);
  if (!r.ok || !r.body) return fail(R.failText(r));
  if (r.body.kind !== 'tv') { location.replace(R.roomLink('movie', code)); return null; }
  const id = r.body.title;
  const index = await getJson(CONFIG.tvIndexUrl);
  const shard = await getJson(CONFIG.tvShardUrl(Number(id.slice(2)) % index.meta.shards));
  const show = shard[id];
  if (!show) return fail('This room’s show is not in the list any more.');
  show.aliases = show.aliases || [];
  show.year = Number(String(show.years).slice(0, 4)) || null;
  // Guessable shows carry just what a guess needs: title, first year and main genre.
  const shows = index.shows.map((s) => (s[0] === id ? show : { id: s[0], title: s[1], aliases: [], year: s[2], genres: s[3] || '' }));
  if (!shows.includes(show)) shows.push(show);
  DB = { shows, schedule: [], meta: index.meta };
  const saved = rooms.games[code];
  return { code, host: r.body.host || '', results: r.body.results || [], posted: !!(saved && saved.posted), show };
}

function startRoom(room) {
  const show = room.show;
  ctx = {
    n: 0, today: 0, archive: false, replay: false, show, avgs: L.seasonAverages(show), rows: L.maxEpisodes(show),
    room, resultsOnly: new URLSearchParams(location.search).has('results'),
  };
  game = L.restoreGame(rooms.games[room.code], show.id, idSet);
  gridState.focus = firstCell();
  gridState.sel = null;
  gridState.numbers = false;
  lastWidth = els.brand.clientWidth;
  budgetH = 0;
  // Stats and the archive belong to the daily show.
  $('openStats').hidden = true;
  $('openArchive').hidden = true;
  setDateline();
  document.title = L.GAME_NAME + ' · ' + roomOwner();
  $('howtoPlay').textContent = 'Play this show';
  els.layout.setAttribute('aria-busy', 'false');
  render();
}

const roomOwner = () => (ctx.room.host ? ctx.room.host + '’s show' : 'A friend’s show');

function buildRoomBox() {
  const r = firstResult();
  return R.roomBox({
    room: ctx.room, rooms,
    result: !ctx.resultsOnly && done() ? { won: r.won, used: r.used, marks: R.marksString(firstMarks(r)) } : null,
    player: () => { const id = ensurePlayer(data); save(storage, data); return id; },
    onChange: () => { persist(); render(); },
    announce,
  });
}

function readN() {
  const q = new URLSearchParams(location.search).get('n');
  if (q == null || !/^\s*\d+\s*$/.test(q)) return null;
  const n = parseInt(q, 10);
  return n >= 1 && n <= 100000 ? n : null;
}

function start() {
  const today = L.puzzleNumberFor(new Date(), DB.meta.epoch);
  const qn = readN();
  const archive = qn != null;
  const n = archive ? qn : today;
  const show = byId[L.showIdFor(n, DB.schedule)];
  ctx = { n, today, archive, replay: false, show, avgs: L.seasonAverages(show), rows: L.maxEpisodes(show) };
  game = L.restoreGame(firstRecord(), show.id, idSet);
  const first = game;
  if (!archive && done()) recordIfNeeded();
  // An unfinished practice run (Try again) resumes; a finished one gives way to the first result.
  const again = data.replay[n];
  if (done() && again && again.status === 'playing') {
    ctx.replay = true;
    game = L.restoreGame(again, show.id, idSet);
  }
  gridState.focus = firstCell();
  gridState.sel = null;
  gridState.numbers = false;
  lastWidth = els.brand.clientWidth;
  budgetH = 0;
  combo.opts = [];
  combo.active = -1;
  if (els.input) { els.input.value = ''; closeList(); }

  setDateline();
  document.title = L.GAME_NAME + ' No. ' + n;
  $('howtoPlay').textContent = archive ? 'Play No. ' + n : 'Play today’s show';
  els.layout.setAttribute('aria-busy', 'false');
  render();
  scheduleMidnight();
  reportStart(first);
}

// The puzzle is on screen. A first result finished before reporting existed (or while
// offline before the outbox was saved) is reported too; the server keeps only one of each.
// A tab left open in the background starts the new day's puzzle at midnight without anyone
// looking at it: that only counts once the tab is seen.
function reportStart(first) {
  if (document.hidden) { unseen = first; return; }
  unseen = null;
  report('open', ctx.archive ? 'archive' : 'daily');
  if (first.status !== 'playing') {
    const fromDaily = !ctx.archive || !data.archive[ctx.n];
    // A daily result belongs to the puzzle's own date, whenever it is reported.
    const day = fromDaily ? L.localDay(L.dateForPuzzle(ctx.n, DB.meta.epoch)) : null;
    report('finish', fromDaily ? 'daily' : 'archive', first, day);
  }
  sendPlays();
}

function checkDay() {
  if (!DB || !ctx || ctx.room) return;
  const t = L.puzzleNumberFor(new Date(), DB.meta.epoch);
  if (t !== ctx.today) {
    if (ctx.archive) { ctx.today = t; return; }
    start();
  }
}

function scheduleMidnight() {
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(checkDay, Math.min(L.msUntilMidnight(new Date()) + 1000, 2147483000));
}

function recordIfNeeded() {
  if (ctx.room || ctx.archive || ctx.replay || !done()) return;
  data.stats = L.recordResult(data.stats, ctx.n, game.status === 'won', used());
  save(storage, data);
}

/* ---------- layout & render ---------- */

function mode() {
  if (wideMQ.matches) return 'wide';
  const n = ctx.show.ratings.length;
  if (n <= 2 && els.layout.clientWidth >= 340) return 'side';
  return 'stack';
}

function place(container, nodes) {
  const cur = [...container.children];
  if (cur.length === nodes.length && cur.every((c, i) => c === nodes[i])) return;
  const active = document.activeElement;
  container.replaceChildren(...nodes);
  if (active && active !== document.body && document.contains(active) && document.activeElement !== active) active.focus();
}

function render() {
  if (!ctx) return;
  const m = mode();
  els.layout.classList.toggle('side', m === 'side');
  els.layout.classList.toggle('wide', m === 'wide');
  const resultsOnly = !!(ctx.room && ctx.resultsOnly);
  els.layout.classList.toggle('done', done() || resultsOnly);
  els.layout.classList.toggle('results-only', resultsOnly);
  document.body.classList.toggle('docked', !done() && !resultsOnly && !wideMQ.matches);
  if (resultsOnly) {
    // The host's "See results" link: the results, without the puzzle.
    place(els.aside, []);
    place(els.panel, [buildRoomBox(), R.resultsFoot('tv', ctx.room.code, announce)]);
    return;
  }
  renderClues();
  renderPlay();
  if (!done()) {
    // Clues get their own column beside the grid (phone, slim grid) or beside the search box (wide),
    // so the list of guesses under the search box never pushes them down.
    if (m === 'side' || m === 'wide') { place(els.aside, [els.clueBlock]); place(els.panel, [els.play]); }
    else { place(els.aside, []); place(els.panel, [els.clueBlock, els.play]); }
  } else {
    const summary = buildSummary();
    const rest = ctx.room
      ? [buildShareCard(), buildShareMsg(), buildRoomBox(), buildNext(), buildPast()]
      : [buildShareCard(), buildShareMsg(), buildStatRow(), buildNext(), buildAgain(), buildPast()];
    if (m === 'side') { place(els.aside, [summary]); place(els.panel, rest); }
    else { place(els.aside, []); place(els.panel, [summary, ...rest]); }
  }
  renderGrid(m);
  freshGuess = false;
  freshClue = -1;
}

/* ---------- grid ---------- */

function firstCell() {
  return { s: 0, row: 0 };
}

function isValid(s, row) {
  const cols = ctx.show.ratings;
  if (s < 0 || s >= cols.length || row < 0 || row > ctx.rows) return false;
  return row === ctx.rows || row < cols[s].length;
}

function computeLayout(m) {
  const n = ctx.show.ratings.length;
  if (m === 'side') {
    // Main design: 60 px columns beside the clues. Long seasons get shorter rows.
    const r = ctx.rows;
    const rowGap = r > 20 ? 2 : 4;
    const rowH = r <= 12 ? 26 : Math.max(16, Math.min(26, Math.floor(440 / r) - rowGap));
    const font = Math.min(15, Math.round(rowH * 0.62));
    return { numbers: true, labelW: 24, colW: 60, rowH, colGap: 4, rowGap, font, avgFont: Math.min(17, font + 2), headFont: 12, every: 1, seasonPrefix: true };
  }
  if (!budgetH) {
    const vh = window.innerHeight || 800;
    budgetH = m === 'wide' ? Math.max(360, Math.min(620, vh - 250)) : Math.max(300, Math.min(440, Math.round(vh * 0.5)));
  }
  const width = Math.max(200, m === 'wide' ? wideBoardRoom() : els.board.clientWidth || els.layout.clientWidth);
  const fit = L.gridLayout({
    seasons: n, rows: ctx.rows, width, budget: budgetH,
    maxCol: m === 'wide' ? 96 : 64, maxRow: m === 'wide' ? 30 : 28,
  });
  if (fit.numbers) return fit;
  // Too big for numbers at this size. The player may switch to numbered cells that scroll sideways.
  if (gridState.numbers) return L.numbersLayout();
  return { ...fit, canExpand: true };
}

// Wide screens: the room left for the grid beside the two fixed right-hand columns.
function wideBoardRoom() {
  const cs = getComputedStyle(els.layout);
  const px = (name) => parseFloat(cs.getPropertyValue(name)) || 0;
  return els.brand.clientWidth - px('--play-w') - px('--clue-w') - 2 * (parseFloat(cs.columnGap) || 0);
}

// Wide screens: the grid column hugs the grid, so grid, search box and clues sit together
// in the middle of the page however few seasons the show has.
function fitBoardColumn(m, lay, seasons) {
  if (m !== 'wide') { els.layout.style.removeProperty('--board-w'); return; }
  const room = Math.max(200, wideBoardRoom());
  const gridW = lay.expanded ? room : lay.labelW + seasons * (lay.colW + lay.colGap);
  els.layout.style.setProperty('--board-w', Math.round(Math.max(220, Math.min(room, gridW))) + 'px');
}

function cellText(s, row) {
  const show = ctx.show;
  if (row === ctx.rows) {
    const a = ctx.avgs[s];
    return 'Season ' + show.seasonNumbers[s] + ' average, ' + (a == null ? 'not rated yet' : L.formatRating(a));
  }
  const v = show.ratings[s][row];
  let t = L.episodeLabel(show, s, row);
  if (done()) t += ', ' + show.titles[s][row];
  t += ', ' + (v == null ? 'not rated yet' : L.formatRating(v));
  if (done() && show.peak[0] === s && show.peak[1] === row) t += ', highest rated';
  if (done() && show.low[0] === s && show.low[1] === row) t += ', lowest rated';
  return t;
}

function renderGrid(m) {
  const show = ctx.show;
  const lay = computeLayout(m);
  gridState.layout = lay;
  const n = show.ratings.length;
  fitBoardColumn(m, lay, n);
  const r = ctx.rows;
  const g = els.grid;
  const headH = lay.numbers ? Math.max(18, Math.min(26, lay.rowH)) : 16;
  const avgH = lay.numbers ? Math.max(20, Math.min(30, lay.rowH + 2)) : 10;
  g.className = 'grid' + (lay.numbers ? '' : ' compact');
  els.gridScroll.classList.toggle('scroll', !!lay.expanded);
  els.numToggle.hidden = !(lay.expanded || lay.canExpand);
  els.numToggle.textContent = lay.expanded ? 'Fit to screen' : 'Show numbers';
  els.numToggle.setAttribute('aria-pressed', lay.expanded ? 'true' : 'false');
  g.style.gridTemplateColumns = lay.labelW + 'px repeat(' + n + ', ' + lay.colW + 'px)';
  g.style.gridTemplateRows = headH + 'px repeat(' + r + ', ' + lay.rowH + 'px) ' + avgH + 'px';
  g.style.columnGap = lay.colGap + 'px';
  g.style.rowGap = lay.rowGap + 'px';
  g.setAttribute('aria-rowcount', String(r + 2));
  g.setAttribute('aria-colcount', String(n + 1));

  const labFont = lay.numbers ? Math.min(11, lay.font) : Math.max(8, Math.min(10, lay.rowH + 1));
  const frag = document.createDocumentFragment();
  const isEnd = done();
  const pk = show.peak;
  const lo = show.low;

  // header row
  const head = h('div', { role: 'row' });
  head.append(h('div', { class: 'gc corner', role: 'columnheader', 'aria-label': 'Episode' }));
  for (let s = 0; s < n; s++) {
    const num = show.seasonNumbers[s];
    const shown = L.labelShown(s, n, lay.every);
    head.append(h('div', {
      class: 'gc head', role: 'columnheader', 'aria-label': 'Season ' + num,
      style: { fontSize: lay.headFont + 'px' },
    }, shown ? (lay.seasonPrefix ? 'S' + num : String(num)) : ''));
  }
  frag.append(head);

  for (let row = 0; row <= r; row++) {
    const isAvg = row === r;
    const tr = h('div', { role: 'row' });
    if (isAvg) {
      tr.append(h('div', {
        class: 'gc avglab', role: 'rowheader', 'aria-label': 'Season average',
        style: { fontSize: (lay.numbers ? 10 : 8) + 'px' },
      }, lay.numbers ? 'AVG' : 'avg'));
    } else {
      tr.append(h('div', {
        class: 'gc elab', role: 'rowheader', 'aria-label': 'Episode ' + (row + 1),
        style: { fontSize: labFont + 'px' },
      }, L.labelShown(row, r, lay.every) && (lay.numbers || lay.rowH >= 7) ? (lay.numbers ? 'E' : '') + (row + 1) : ''));
    }
    for (let s = 0; s < n; s++) {
      if (!isValid(s, row)) {
        tr.append(h('div', { class: 'gc blank', role: 'gridcell' }));
        continue;
      }
      const focusMe = gridState.focus && gridState.focus.s === s && gridState.focus.row === row;
      if (isAvg) {
        const a = ctx.avgs[s];
        const t = L.tierOf(a);
        const cell = h('div', {
          class: 'gc avg cell', role: 'gridcell', tabindex: focusMe ? '0' : '-1',
          'data-s': s, 'data-row': row, 'aria-label': cellText(s, row),
          style: { fontSize: lay.avgFont + 'px' },
        }, lay.numbers && a != null ? L.formatRating(a) : '');
        cell.append(h('span', { class: 'ul', 'aria-hidden': 'true', style: { background: a == null ? 'transparent' : t.bg, height: lay.numbers ? '3px' : '6px' } }));
        tr.append(cell);
        continue;
      }
      const v = show.ratings[s][row];
      const t = L.tierOf(v);
      let cls = 'gc cell';
      if (isEnd && ((pk[0] === s && pk[1] === row) || (lo[0] === s && lo[1] === row))) cls += ' mark';
      if (gridState.sel && gridState.sel.s === s && gridState.sel.row === row) cls += ' sel';
      tr.append(h('div', {
        class: cls, role: 'gridcell', tabindex: focusMe ? '0' : '-1',
        'data-s': s, 'data-row': row, 'aria-label': cellText(s, row),
        style: { background: t.bg, color: t.fg, fontSize: lay.font + 'px' },
      }, lay.numbers ? L.formatRating(v) : ''));
    }
    frag.append(tr);
  }
  g.replaceChildren(frag);
  els.gridDesc.textContent = L.gridSummary(show, isEnd) +
    (lay.numbers ? '' : ' The grid is shown as colours only; move through it with the arrow keys to hear each rating.') +
    ' Use the arrow keys to move between episodes.';
  renderReadout();
}

function renderReadout() {
  const sel = gridState.sel;
  const ro = els.readout;
  ro.replaceChildren();
  if (sel && isValid(sel.s, sel.row)) {
    const show = ctx.show;
    if (sel.row === ctx.rows) {
      const a = ctx.avgs[sel.s];
      ro.append(h('b', null, 'Season ' + show.seasonNumbers[sel.s] + ' average'), ' · ' + (a == null ? 'not rated yet' : L.formatRating(a)));
      return;
    }
    const v = show.ratings[sel.s][sel.row];
    ro.append(h('b', null, L.episodeLabel(show, sel.s, sel.row)));
    if (done()) ro.append(' · ' + show.titles[sel.s][sel.row]);
    ro.append(' · ' + (v == null ? 'not rated yet' : L.formatRating(v)));
    return;
  }
  if (done()) ro.textContent = 'Tap any cell to see its episode.';
  else if (gridState.layout && !gridState.layout.numbers) ro.textContent = 'Colour only at this size. Tap a cell to read its rating.';
  else if (gridState.layout && gridState.layout.expanded) ro.textContent = 'Scroll sideways to see every season.';
  else ro.textContent = '';
}

function selectCell(s, row, focus) {
  if (!isValid(s, row)) return;
  const prev = els.grid.querySelector('.gc.cell.sel');
  if (prev) prev.classList.remove('sel');
  const oldTab = els.grid.querySelector('.gc.cell[tabindex="0"]');
  if (oldTab) oldTab.setAttribute('tabindex', '-1');
  gridState.focus = { s, row };
  gridState.sel = { s, row };
  const el = els.grid.querySelector('.gc.cell[data-s="' + s + '"][data-row="' + row + '"]');
  if (el) {
    el.setAttribute('tabindex', '0');
    el.classList.add('sel');
    if (focus && document.activeElement !== el) el.focus();
  }
  renderReadout();
}

function moveFocus(dir) {
  const f = gridState.focus || firstCell();
  const n = ctx.show.ratings.length;
  let { s, row } = f;
  if (dir === 'home' || dir === 'end') {
    const order = dir === 'home' ? [...Array(n).keys()] : [...Array(n).keys()].reverse();
    for (const k of order) if (isValid(k, row)) return selectCell(k, row, true);
    return;
  }
  const ds = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
  const dr = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
  for (;;) {
    s += ds; row += dr;
    if (s < 0 || s >= n || row < 0 || row > ctx.rows) return;
    if (isValid(s, row)) return selectCell(s, row, true);
    if (ds !== 0) {
      // moving sideways onto a shorter season: drop to the nearest cell above in that column
      let rr = row;
      while (rr >= 0 && !isValid(s, rr)) rr--;
      if (rr >= 0) return selectCell(s, rr, true);
    }
  }
}

function setupGridEvents() {
  const g = els.grid;
  g.addEventListener('click', (e) => {
    const c = e.target.closest('.gc.cell');
    if (!c) return;
    selectCell(+c.dataset.s, +c.dataset.row, true);
  });
  g.addEventListener('focusin', (e) => {
    const c = e.target.closest('.gc.cell');
    if (!c) return;
    const s = +c.dataset.s;
    const row = +c.dataset.row;
    if (!gridState.sel || gridState.sel.s !== s || gridState.sel.row !== row) selectCell(s, row, false);
  });
  g.addEventListener('keydown', (e) => {
    const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end' };
    const d = map[e.key];
    if (!d) return;
    e.preventDefault();
    moveFocus(d);
  });
  // With a mouse, pointing is enough to read a cell when the grid has no numbers,
  // and to see episode titles once the game is over.
  g.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    if (!done() && gridState.layout && gridState.layout.numbers) return;
    const c = e.target.closest('.gc.cell');
    if (!c) return;
    const s = +c.dataset.s;
    const row = +c.dataset.row;
    if (!gridState.sel || gridState.sel.s !== s || gridState.sel.row !== row) selectCell(s, row, false);
  });
  els.numToggle.addEventListener('click', () => {
    gridState.numbers = !gridState.numbers;
    renderGrid(mode());
    els.gridScroll.scrollLeft = 0;
    announce(gridState.numbers ? 'Numbers shown. Scroll sideways to see every season.' : 'Grid fitted to the screen, colours only.');
  });
}

/* ---------- clues ---------- */

// A show from the long list may lack a network or a lead: its record then names what the
// clue holds in their place.
function clueLabel(i) {
  const show = ctx.show;
  if (i === 2 && show.networkLabel) return show.networkLabel;
  if (i === 4 && show.leadLabel) return show.leadLabel;
  return L.CLUE_LABELS[i];
}

function renderClues() {
  if (!els.clueBlock) {
    els.clueBlock = h('div', { class: 'clue-block' },
      h('h2', { class: 'clues-title', id: 'cluesTitle' }, 'Clues'),
      h('ul', { class: 'clues', 'aria-labelledby': 'cluesTitle' }));
  }
  const ul = els.clueBlock.querySelector('ul');
  const open = L.openClues(game);
  const show = ctx.show;
  const vals = [show.years, show.genres, show.network, null, show.lead];
  ul.replaceChildren(...L.CLUE_LABELS.map((_, i) => {
    const label = clueLabel(i);
    const isOpen = i < open;
    const val = h('span', { class: 'val' });
    if (!isOpen) val.textContent = 'After miss ' + (i + 1);
    else if (i === 3) {
      const [s, e] = show.peak;
      for (const seg of L.maskSegments(show.titles[s][e], show)) {
        if (seg.masked) val.append(h('span', { class: 'mask', 'aria-hidden': 'true' }, L.MASK), h('span', { class: 'sr-only' }, 'hidden word'));
        else val.append(seg.text);
      }
    } else val.textContent = vals[i];
    return h('li', { class: 'clue' + (isOpen ? ' open' : '') + (i === freshClue ? ' fresh' : '') },
      h('span', { class: 'eyebrow' }, label), val);
  }));
}

/* ---------- play part (search box, skip, history) ---------- */

function buildPlayPart() {
  const frag = $('tpl-play').content.cloneNode(true);
  els.play = frag.querySelector('#play');
  els.input = frag.querySelector('#guess');
  els.list = frag.querySelector('#sugList');
  els.noMatch = frag.querySelector('#noMatch');
  els.counter = frag.querySelector('#counter');
  els.history = frag.querySelector('#history');
  els.skip = frag.querySelector('#skip');

  els.input.addEventListener('input', updateList);
  els.input.addEventListener('keydown', onInputKey);
  els.input.addEventListener('focus', () => {
    if (els.input.value.trim()) updateList();
  });
  els.input.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== els.input && !combo.pointer) closeList();
  }, 150));
  els.list.addEventListener('pointerdown', (e) => { combo.pointer = true; e.preventDefault(); });
  els.list.addEventListener('mousedown', (e) => e.preventDefault());
  const release = () => setTimeout(() => {
    combo.pointer = false;
    if (document.activeElement !== els.input) closeList();
  }, 400);
  document.addEventListener('pointerup', () => { if (combo.pointer) release(); });
  document.addEventListener('pointercancel', () => { if (combo.pointer) release(); });
  els.list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    combo.pointer = false;
    if (li) pick(li.dataset.id);
  });
  els.skip.addEventListener('click', doSkip);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', followKeyboard);
    window.visualViewport.addEventListener('scroll', followKeyboard);
  }
  setupGridEvents();
}

let countTimer = 0;
function updateList() {
  if (done()) return closeList();
  const q = els.input.value;
  if (!q.trim()) return closeList();
  const exclude = game.guesses.filter(Boolean);
  // The long room list is in order of fame, so the best-known show of a name comes first.
  combo.opts = ctx.room ? searchTitles(DB.shows, q, exclude, 8) : L.searchShows(DB.shows, q, exclude, 8);
  combo.active = -1;
  els.input.removeAttribute('aria-activedescendant');
  if (!combo.opts.length) {
    els.list.hidden = true;
    els.list.replaceChildren();
    els.input.setAttribute('aria-expanded', 'false');
    els.noMatch.hidden = false;
    clearTimeout(countTimer);
    countTimer = setTimeout(() => announce('No matching show.'), 400);
    return;
  }
  els.noMatch.hidden = true;
  const fq = L.fold(q).replace(/^the /, '');
  els.list.replaceChildren(...combo.opts.map((s, i) => {
    const li = h('li', { role: 'option', id: 'opt-' + i, 'data-id': s.id, 'aria-selected': 'false' }, h('span', null, s.title));
    if (!L.fold(s.title).includes(fq)) {
      const alias = (s.aliases || []).find((a) => L.fold(a).includes(fq));
      if (alias) li.append(h('span', { class: 'alias' }, alias));
    }
    if (ctx.room && s.year) li.append(h('span', { class: 'alias' }, String(s.year)));
    return li;
  }));
  els.list.hidden = false;
  els.input.setAttribute('aria-expanded', 'true');
  fitList();
  // The best match is highlighted straight away, so Enter guesses it.
  setActive(0);
  clearTimeout(countTimer);
  const k = combo.opts.length;
  const top = combo.opts[0].title;
  countTimer = setTimeout(() => announce(k + (k === 1 ? ' show matches. ' : ' shows match. ') + top + ' is highlighted. Press Enter to guess it, or use the arrow keys to choose another.'), 400);
}

// On phones the search box is docked to the bottom of the screen (body.docked), so the
// page never has to scroll to make room for the list: the list opens upward instead.
function docked() { return document.body.classList.contains('docked'); }

function fitList() {
  const vv = window.visualViewport;
  const rect = els.input.getBoundingClientRect();
  const avail = docked()
    ? rect.top - (vv ? vv.offsetTop : 0) - 18
    : (vv ? vv.offsetTop + vv.height : window.innerHeight) - rect.bottom - 18;
  els.list.style.maxHeight = Math.max(132, Math.min(264, Math.floor(avail))) + 'px';
}

// Keeps the docked search box just above the on-screen keyboard. Browsers that shrink only
// the visual viewport (iOS Safari) would otherwise leave a bottom-fixed bar under the keyboard.
function followKeyboard() {
  const vv = window.visualViewport;
  const gap = docked() ? Math.max(0, document.documentElement.clientHeight - vv.height - vv.offsetTop) : 0;
  document.documentElement.style.setProperty('--kb', Math.round(gap) + 'px');
  if (els.list && !els.list.hidden) fitList();
}

function closeList() {
  if (!els.list) return;
  els.list.hidden = true;
  els.noMatch.hidden = true;
  els.list.replaceChildren();
  els.input.setAttribute('aria-expanded', 'false');
  els.input.removeAttribute('aria-activedescendant');
  combo.opts = [];
  combo.active = -1;
}

function setActive(i) {
  combo.active = i;
  const items = els.list.querySelectorAll('li');
  items.forEach((li, k) => li.setAttribute('aria-selected', k === i ? 'true' : 'false'));
  if (i >= 0 && items[i]) {
    els.input.setAttribute('aria-activedescendant', items[i].id);
    keepInList(items[i]);
  } else els.input.removeAttribute('aria-activedescendant');
}

// Scrolls the suggestion list (and only the list) so `li` is visible. scrollIntoView would
// also scroll the page, and on phones the browser then scrolls back to the caret, so the
// page jumped up and down on every key.
function keepInList(li) {
  const list = els.list;
  const top = li.offsetTop;
  const bottom = top + li.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

function onInputKey(e) {
  const open = !els.list.hidden && combo.opts.length > 0;
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      if (!open) { updateList(); if (combo.opts.length) setActive(0); return; }
      setActive((combo.active + 1) % combo.opts.length);
      return;
    case 'ArrowUp':
      e.preventDefault();
      if (!open) return;
      setActive(combo.active <= 0 ? combo.opts.length - 1 : combo.active - 1);
      return;
    case 'Enter':
      e.preventDefault();
      if (!open) return;
      pick(combo.opts[combo.active >= 0 ? combo.active : 0].id);
      return;
    case 'Escape':
      if (open || !els.noMatch.hidden) { e.preventDefault(); closeList(); }
      else if (els.input.value) { e.preventDefault(); els.input.value = ''; }
      return;
    case 'Tab':
      closeList();
      return;
    default:
  }
}

function pick(id) {
  if (!L.canGuess(game, id)) return;
  const show = byId[id];
  const before = L.openClues(game);
  game = L.applyGuess(game, id);
  afterMove(show, before);
}

function doSkip() {
  if (done()) return;
  const before = L.openClues(game);
  game = L.applySkip(game);
  afterMove(null, before);
}

function afterMove(show, cluesBefore) {
  persist();
  els.input.value = '';
  closeList();
  freshGuess = true;
  const after = L.openClues(game);
  if (!done() && after > cluesBefore) freshClue = after - 1;
  if (done()) {
    recordIfNeeded();
    report('finish', ctx.replay ? 'practice' : ctx.archive ? 'archive' : 'daily', game);
    sendPlays();
    gridState.sel = null;
    render();
    const msg = game.status === 'won'
      ? 'Correct. It is ' + ctx.show.title + '. Solved in ' + used() + ' of 6.'
      : 'Out of guesses. It was ' + ctx.show.title + '.';
    announce(msg);
    const h2 = document.getElementById('resultTitle');
    if (h2) h2.focus({ preventScroll: false });
    return;
  }
  render();
  let msg = show ? show.title + ' is not it.' : 'Skipped.';
  if (after > cluesBefore) {
    const i = after - 1;
    const vals = L.clueValues(ctx.show);
    msg += ' New clue, ' + clueLabel(i) + ': ' + vals[i].replace(L.MASK, 'hidden word') + '.';
  }
  msg += ' Guess ' + (used() + 1) + ' of 6.';
  announce(msg);
  if (!show) return;
  if (!docked()) { els.input.focus(); return; }
  // Phone: let the keyboard drop so the new row and clue are visible, and bring the row into view.
  els.input.blur();
  const row = els.history.lastElementChild;
  if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function historyRows(includeHit) {
  return game.guesses.map((id, i) => {
    const isLast = i === game.guesses.length - 1;
    const cls = 'hrow' + (freshGuess && isLast ? ' fresh' : '');
    if (id === null) return null; // a skip uses a guess and opens a clue, but gets no row
    const s = byId[id];
    if (id === game.answer) {
      if (!includeHit) return null;
      return h('li', { class: cls + ' hit' }, h('span', { html: SVG_CHECK, style: { display: 'contents' } }),
        h('span', { class: 'name' }, s.title, h('span', { class: 'sr-only' }, ', correct')));
    }
    const m = L.markGuess(s, ctx.show);
    if (m.kind === 'close') {
      const why = m.why === 'franchise' ? 'Same franchise' : 'Same genre: ' + m.why;
      return h('li', { class: cls + ' close' }, h('span', { html: SVG_X, style: { display: 'contents' } }),
        h('span', { class: 'name' }, s.title, h('span', { class: 'sr-only' }, ', wrong but close')),
        h('span', { class: 'why' }, why));
    }
    return h('li', { class: cls + ' miss' }, h('span', { html: SVG_X, style: { display: 'contents' } }),
      h('span', { class: 'name' }, s.title, h('span', { class: 'sr-only' }, ', wrong')));
  }).filter(Boolean);
}

function renderPlay() {
  if (done()) return;
  els.counter.textContent = 'Guess ' + (used() + 1) + ' of 6';
  // The docked search box on phones has no room for the counter, so the placeholder carries it.
  els.input.placeholder = docked() ? 'Guess ' + (used() + 1) + ' of 6: search a show' : 'Search a show';
  els.history.replaceChildren(...historyRows(false));
}

/* ---------- result ---------- */

function epBlock(label, [s, e]) {
  const show = ctx.show;
  return h('div', { class: 'ep' },
    h('div', { class: 'eyebrow' }, label),
    h('div', { class: 't' }, show.titles[s][e]),
    h('div', { class: 'n' }, L.episodeLabel(show, s, e) + ' · ' + L.formatRating(show.ratings[s][e])));
}

function buildSummary() {
  const show = ctx.show;
  const won = game.status === 'won';
  return h('div', { class: 'summary' },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      h('div', { class: 'eyebrow' }, (ctx.replay ? 'Practice run · ' : '') + (won ? 'Solved in ' + used() + ' of 6' : 'Not solved. It was')),
      h('h2', { id: 'resultTitle', tabindex: '-1' }, show.title),
      h('p', { class: 'meta' }, show.years, h('br'), show.network)),
    h('div', { class: 'rule', 'aria-hidden': 'true' }),
    h('div', { class: 'eps' }, epBlock('Peak', show.peak), epBlock('Low', show.low)));
}

function currentShareText() {
  const r = firstResult();
  if (ctx.room) {
    return movieShareText({
      room: roomOwner(), won: r.won, guessesUsed: r.used, marks: firstMarks(r), url: R.roomLink('tv', ctx.room.code),
    });
  }
  return L.shareText({ number: ctx.n, won: r.won, guessesUsed: r.used, marks: firstMarks(r), url: location.href });
}

function buildShareCard() {
  const first = firstResult();
  const marks = firstMarks(first);
  const words = { hit: 'right', close: 'close', miss: 'wrong', skip: 'skipped' };
  const squares = h('div', {
    class: 'squares', role: 'img',
    'aria-label': 'Your guesses: ' + marks.map((m) => words[m.kind]).join(', '),
  });
  for (const m of marks) squares.append(h('i', { class: 'mk-' + m.kind }));
  return h('div', { class: 'share-card' },
    h('div', { class: 'info' },
      h('div', { class: 'score' }, (ctx.room ? roomOwner() : L.GAME_NAME + ' No. ' + ctx.n) + ' · ' + scoreText(first)),
      squares,
      h('div', { class: 'url' }, ctx.room ? R.roomLink('tv', ctx.room.code).replace(/^https?:\/\//, '') : displayUrl(location.href))),
    h('button', { type: 'button', class: 'btn btn-solid', onclick: doShare }, 'Share'));
}

function buildShareMsg() {
  els.shareMsg = h('p', { class: 'share-msg', 'aria-hidden': 'true' });
  return els.shareMsg;
}

function setShareMsg(t) {
  if (els.shareMsg) els.shareMsg.textContent = t;
  announce(t);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
  try {
    const ta = h('textarea', { readonly: true, style: { position: 'fixed', top: '-1000px', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function doShare() {
  const text = currentShareText();
  if (navigator.share) {
    try {
      await navigator.share({ text });
      setShareMsg('Shared.');
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  if (await copyText(text)) setShareMsg('Copied to clipboard.');
  else {
    setShareMsg('Could not copy. Here is the text to copy by hand.');
    window.prompt('Copy your result:', text);
  }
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

function buildStatRow() {
  return statList(statItems());
}

function buildCountSwitch() {
  const input = h('input', {
    type: 'checkbox', role: 'switch', id: 'countMine', class: 'switch-input', 'aria-describedby': 'countNote',
    onchange: (e) => setOptOut(!e.target.checked),
  });
  input.checked = !data.optOut;
  return h('div', { class: 'count' },
    h('p', { class: 'count-note', id: 'countNote' }, 'Results are counted anonymously (no name, no account) to show how each puzzle went.'),
    h('label', { class: 'switch', for: 'countMine' }, input, h('span', { class: 'switch-label' }, 'Count my results')));
}

function buildNext() {
  if (ctx.room) {
    return h('div', { class: 'again' },
      h('p', { class: 'next' }, h('a', { href: CONFIG.tvPage }, 'Play today’s show')),
      h('a', { class: 'btn', href: CONFIG.makePage + '?kind=tv' }, 'Make your own puzzle'),
      h('p', { class: 'again-note' }, 'Pick any film or TV show and send friends the link.'));
  }
  if (ctx.archive) {
    return h('p', { class: 'next' }, 'Archive puzzle: your stats and streak are unchanged. ', h('a', { href: './' }, 'Play today’s show'));
  }
  return h('p', { class: 'next' }, 'Next show at midnight.');
}

// The saved first attempt at this puzzle. Practice runs live in data.replay and never replace it.
function firstRecord() {
  return ctx.archive ? data.archive[ctx.n] || data.daily[ctx.n] : data.daily[ctx.n];
}

// Result that counts (stats, share): the first finished attempt.
function firstResult() {
  const rec = firstRecord();
  if (rec && (rec.status === 'won' || rec.status === 'lost')) {
    return { won: rec.status === 'won', used: rec.guesses.length, guesses: rec.guesses };
  }
  return { won: game.status === 'won', used: used(), guesses: game.guesses };
}

function firstMarks(r) {
  return L.markGuesses(r.guesses, ctx.show, byId);
}

function scoreText(r) {
  return r.won ? r.used + '/6' : 'X/6';
}

function setDateline() {
  if (ctx.room) {
    els.dateline.textContent = 'Room puzzle · ' + (ctx.room.host ? 'picked by ' + ctx.room.host : 'picked by a friend');
    return;
  }
  const date = L.dateForPuzzle(ctx.n, DB.meta.epoch);
  els.dateline.textContent = 'No. ' + ctx.n + ' · ' + L.formatLongDate(date) + (ctx.archive ? ' · Archive' : '') + (ctx.replay ? ' · Practice' : '');
}

function buildAgain() {
  const note = ctx.replay
    ? 'Practice run. Your first result (' + scoreText(firstResult()) + ') is the one that counts and the one you share.'
    : 'Practice only. Your stats and shared result keep your first try.';
  return h('div', { class: 'again' },
    h('button', { type: 'button', class: 'btn', onclick: tryAgain }, 'Try again'),
    h('p', { class: 'again-note' }, note));
}

// Replays the same puzzle from scratch. The run is practice: it is saved apart from the
// first result and never reaches the stats, the streak or the share text.
function tryAgain() {
  if (!done()) return;
  ctx.replay = true;
  game = L.newGame(ctx.show.id);
  gridState.sel = null;
  gridState.focus = firstCell();
  persist();
  setDateline();
  render();
  report('open', 'practice');
  sendPlays();
  announce('Practice run started. Your first result still counts. Guess 1 of 6.');
  els.input.focus();
}

function buildPast() {
  const rows = historyRows(true);
  if (!rows.length) return h('div', { hidden: true });
  return h('details', { class: 'past' },
    h('summary', null, 'Your guesses (' + rows.length + ')'),
    h('ol', { class: 'history' }, rows));
}

/* ---------- dialogs ---------- */

let lastFocus = null;
let openDlg = null;

function focusables(d) {
  return [...d.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function openDialog(d) {
  if (d.open) return;
  if (d.id === 'statsDlg') renderStatsDialog();
  if (d.id === 'archiveDlg') renderArchiveDialog();
  lastFocus = document.activeElement;
  openDlg = d;
  closeList();
  if (typeof d.showModal === 'function') d.showModal();
  else d.setAttribute('open', '');
  const title = d.querySelector('h2');
  if (title) { title.setAttribute('tabindex', '-1'); title.focus(); }
}

function closeDialog(d) {
  if (typeof d.close === 'function' && d.open) d.close();
  else d.removeAttribute('open');
  // Do not wait for the close event: some embedded browsers deliver it late or not at all.
  onDialogClosed(d);
}

function onDialogClosed(d) {
  if (openDlg !== d) return; // already handled
  openDlg = null;
  if (d.id === 'howto' && !data.seen) { data.seen = true; save(storage, data); }
  if (lastFocus && document.contains(lastFocus) && lastFocus !== document.body) lastFocus.focus();
  else if (wideMQ.matches && els.input && document.contains(els.input) && !done()) els.input.focus({ preventScroll: true });
}

function setupDialogs() {
  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('close', () => onDialogClosed(d));
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) { closeDialog(d); return; }
      if (e.target === d) {
        const r = d.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) closeDialog(d);
      }
    });
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeDialog(d); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(d);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !d.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !d.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    });
  }
  $('openHelp').addEventListener('click', () => openDialog($('howto')));
  $('openStats').addEventListener('click', () => openDialog($('statsDlg')));
  $('openArchive').addEventListener('click', () => openDialog($('archiveDlg')));
}

function renderStatsDialog() {
  const body = $('statsBody');
  if (!ctx) { body.textContent = ''; return; }
  const s = data.stats;
  const max = Math.max(1, ...s.dist);
  const todayRec = data.daily[ctx.today];
  const nowK = !ctx.archive && todayRec && todayRec.status === 'won' ? todayRec.guesses.length : 0;
  body.replaceChildren(
    statList(statItems()),
    statList([['Best day streak', s.bestPlay], ['Best win streak', s.best]], 'statrow statrow-best'),
    h('h3', { class: 'eyebrow ink', style: { marginTop: '22px' } }, 'Wins by guess'),
    h('ol', { class: 'dist' }, s.dist.map((c, i) => h('li', null,
      h('span', { class: 'k', 'aria-hidden': 'true' }, String(i + 1)),
      h('span', { class: 'bar' + (nowK === i + 1 ? ' now' : ''), style: { width: Math.max(8, Math.round((c / max) * 100)) + '%' }, 'aria-hidden': 'true' }, String(c)),
      h('span', { class: 'sr-only' }, (i + 1) + (i === 0 ? ' guess: ' : ' guesses: ') + c + (c === 1 ? ' win' : ' wins'))))),
    h('p', { class: 'note' }, ctx.archive
      ? 'You are playing an archive puzzle. Archive games do not change these numbers.'
      : 'Day streak counts days in a row played. Win streak counts days in a row solved.'),
    buildCountSwitch(),
  );
}

function renderArchiveDialog() {
  const body = $('archiveBody');
  if (!ctx) { body.textContent = ''; return; }
  const kids = [];
  if (ctx.archive) kids.push(h('p', { class: 'today-link' }, h('a', { class: 'btn', href: './' }, 'Back to today’s show')));
  const last = ctx.today - 1;
  if (last < 1) {
    kids.push(h('p', { class: 'note' }, 'No past puzzles yet. Each day’s show joins the archive the next day.'));
  } else {
    const list = h('ul', { class: 'arch' });
    for (let k = last; k >= 1; k--) {
      const st = puzzleStatus(data, k);
      const label = st.state === 'won' ? 'Solved in ' + st.used
        : st.state === 'lost' ? 'Not solved'
          : st.state === 'playing' ? 'In progress' : 'Not played';
      const date = L.formatShortDate(L.dateForPuzzle(k, DB.meta.epoch));
      list.append(h('li', null, h('a', { href: '?n=' + k, 'aria-current': ctx.archive && ctx.n === k ? 'page' : null },
        h('span', null, h('span', { class: 'no' }, 'No. ' + k), h('span', { class: 'd' }, date)),
        h('span', { class: 'st' + (st.state === 'none' ? ' none' : '') },
          ctx.archive && ctx.n === k ? h('span', { class: 'cur' }, 'Open · ') : null, label))));
    }
    kids.push(list);
  }
  kids.push(h('p', { class: 'note' }, 'Archive games keep their own progress and do not change your stats or streak.'));
  body.replaceChildren(...kids);
}

boot();
