// Showtime! owner dashboard. Reads ../api/summary with the admin key and draws it.
// All DOM is built with element creation and textContent: server strings never reach innerHTML.

const KEY_STORE = 'showtime:admin-key';
const SVG_NS = 'http://www.w3.org/2000/svg';
const DAY_MS = 86400000;

const $ = (id) => document.getElementById(id);
const state = { key: null, days: 30, game: 'movies', titles: {}, shows: null, seq: 0 };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

/* ---------- key ---------- */

function readKey() {
  try { return sessionStorage.getItem(KEY_STORE); } catch { return null; }
}

function storeKey(k) {
  state.key = k;
  try {
    if (k) sessionStorage.setItem(KEY_STORE, k);
    else sessionStorage.removeItem(KEY_STORE);
  } catch { /* the key then lives in memory only */ }
}

function setMessage(text, isError = false) {
  const m = $('message');
  m.textContent = text || '';
  m.classList.toggle('error', !!isError);
}

function showLogin(msg) {
  state.seq++; // a load still under way must not draw over the lock screen
  $('login').hidden = false;
  $('toolbar').hidden = true;
  $('report').hidden = true;
  $('report').replaceChildren();
  setMessage(msg || '', !!msg);
  $('key').value = '';
  $('key').focus();
}

function showToolbar() {
  $('login').hidden = true;
  $('toolbar').hidden = false;
}

/* ---------- shows and dates ---------- */

// Titles and the first puzzle's date of the chosen game (films or shows).
async function loadShows() {
  const game = state.game;
  if (!state.titles[game]) {
    try {
      const res = await fetch(game === 'movies' ? '../data/movies.json' : '../data/shows.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      const byId = game === 'movies' ? new Map(d.movies.map((r) => [r[0], r[1]])) : new Map(d.shows.map((s) => [s.id, s.title]));
      state.titles[game] = { byId, epoch: dayIndex(d.meta.epoch) };
    } catch {
      state.titles[game] = { byId: new Map(), epoch: null };
    }
  }
  state.shows = state.titles[game];
  return state.shows;
}

function dayIndex(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS) : null;
}

const fmtDay = (index, opts) => new Date(index * DAY_MS).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const shortDate = (index) => fmtDay(index, { weekday: 'short', day: 'numeric', month: 'short' });
const title = (id) => (state.shows && state.shows.byId.get(id)) || id;

function puzzleDate(n) {
  return state.shows.epoch == null ? '' : shortDate(state.shows.epoch + n - 1);
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');

/* ---------- loading ---------- */

async function load() {
  if (!state.key) { showLogin(); return; }
  // A newer load (range switch, Refresh, Lock) makes this one stale: its answer is dropped.
  const seq = ++state.seq;
  const stale = () => seq !== state.seq;
  setMessage('Loading…');
  $('refresh').disabled = true;
  try {
    let res;
    try {
      res = await fetch('../api/summary?days=' + state.days + '&game=' + state.game, { headers: { 'x-admin-key': state.key }, cache: 'no-store' });
    } catch {
      if (stale()) return;
      showToolbar();
      setMessage('Could not reach the server. Check your connection, then press Refresh.', true);
      return;
    }
    if (stale()) return;
    if (res.status === 401) {
      storeKey(null);
      showLogin('That key is not right. Check it and try again.');
      return;
    }
    showToolbar();
    if (res.status === 503) {
      let err = '';
      try { err = (await res.json()).error; } catch { /* no body */ }
      if (stale()) return;
      setMessage(err === 'dashboard not configured'
        ? 'The dashboard is not set up yet. Set ADMIN_KEY (16 characters or more) in the Vercel project settings, then redeploy the site.'
        : 'The database is not reachable right now. Check DATABASE_URL in the Vercel project, then press Refresh.', true);
      return;
    }
    if (res.status === 429) {
      // The key is kept: it may be right, and the wait applies to right and wrong keys alike.
      const seconds = Number(res.headers.get('retry-after')) || 900;
      const minutes = Math.max(1, Math.ceil(seconds / 60));
      setMessage('Too many wrong keys were tried. Wait about ' + minutes + (minutes === 1 ? ' minute' : ' minutes')
        + ', then press Refresh.', true);
      return;
    }
    if (!res.ok) {
      setMessage('The server answered with an error (' + res.status + '). Press Refresh to try again.', true);
      return;
    }
    const [data] = await Promise.all([res.json(), loadShows()]);
    if (stale()) return;
    render(data);
    setMessage('');
  } catch {
    if (stale()) return;
    showToolbar();
    setMessage('Something went wrong while reading the data. Press Refresh to try again.', true);
  } finally {
    if (!stale()) $('refresh').disabled = false;
  }
}

/* ---------- drawing ---------- */

function section(heading, ...kids) {
  return h('section', { class: 'card-box' }, h('h2', { class: 'section-title' }, heading), ...kids);
}

function statList(items) {
  return h('dl', { class: 'statrow stat' + items.length },
    items.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, String(v)))));
}

function render(s) {
  const report = $('report');
  // Today's puzzle goes by the viewer's own calendar, as it does for players.
  const now = new Date();
  const today = Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS);
  const todayN = state.shows.epoch == null ? null : today - state.shows.epoch + 1;
  $('generated').textContent = 'Data from ' + new Date(s.generatedAt).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  report.replaceChildren(
    headline(s, todayN),
    activity(s),
    puzzleTable(s),
    habits(s),
  );
  report.hidden = false;
}

function headline(s, todayN) {
  const p = s.puzzles.find((x) => x.puzzle === todayN) || { started: 0, finished: 0, won: 0, showId: null };
  const t = s.totals;
  const todayHead = todayN == null ? 'Today' : 'Today · No. ' + todayN + (p.showId ? ' · ' + title(p.showId) : '');
  return h('div', { class: 'headline' },
    section(todayHead, statList([['Started', p.started], ['Finished', p.finished], ['Win rate', pct(p.won, p.finished)]])),
    section('All time', statList([['Players', t.players], ['Finished', t.finished], ['Win rate', pct(t.won, t.finished)]])));
}

function activity(s) {
  const from = dayIndex(s.range.from);
  // Players east of UTC can already be on the next calendar day: keep their day on the chart.
  const to = Math.max(dayIndex(s.range.to), ...s.days.map((d) => dayIndex(d.day)));
  const byDay = new Map(s.days.map((d) => [d.day, d]));
  const series = [];
  for (let i = from; i <= to; i++) {
    const iso = new Date(i * DAY_MS).toISOString().slice(0, 10);
    series.push({ index: i, ...(byDay.get(iso) || { day: iso, players: 0, started: 0, finished: 0, won: 0, newPlayers: 0 }) });
  }
  const rows = [...s.days].reverse().map((d) => h('tr', null,
    h('th', { scope: 'row' }, shortDate(dayIndex(d.day))),
    num(d.players), num(d.newPlayers), num(d.players - d.newPlayers), num(d.started), num(d.finished), num(d.won)));
  const table = rows.length
    ? scroller(h('table', { class: 'data' },
      h('caption', { class: 'sr-only' }, 'Daily activity, newest first'),
      h('thead', null, h('tr', null, ['Day', 'Players', 'New', 'Returning', 'Started', 'Finished', 'Won'].map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', null, rows)))
    : h('p', { class: 'note' }, 'No plays in this range yet.');
  return section('Daily activity · last ' + s.range.days + ' days', dayChart(series), table);
}

function dayChart(series) {
  const max = Math.max(1, ...series.map((d) => d.players));
  const W = 600;
  const H = 120;
  const gap = series.length > 40 ? 1 : 2;
  const bw = (W - gap * (series.length - 1)) / series.length;
  const busiest = series.reduce((a, b) => (b.players > a.players ? b : a), series[0]);
  const newTotal = series.reduce((t, d) => t + d.newPlayers, 0);
  const label = 'Bar chart of players per day from ' + shortDate(series[0].index) + ' to ' + shortDate(series[series.length - 1].index) +
    '. Busiest day: ' + shortDate(busiest.index) + ' with ' + busiest.players + ' players. ' +
    newTotal + ' new players in the range. The table below has every number.';
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'daychart', role: 'img', 'aria-label': label });
  series.forEach((d, i) => {
    const x = i * (bw + gap);
    const hAll = (d.players / max) * (H - 2);
    const hNew = (d.newPlayers / max) * (H - 2);
    if (d.players) chart.append(svg('rect', { x, y: H - hAll, width: bw, height: hAll - hNew, fill: '#111111' }));
    if (d.newPlayers) chart.append(svg('rect', { x, y: H - hNew, width: bw, height: hNew, fill: '#1F5FE0' }));
    if (!d.players) chart.append(svg('rect', { x, y: H - 1, width: bw, height: 1, fill: '#D9D9D9' }));
  });
  return h('figure', { class: 'chart' }, chart,
    h('div', { class: 'chart-dates', 'aria-hidden': 'true' },
      h('span', null, shortDate(series[0].index)), h('span', null, shortDate(series[series.length - 1].index))),
    h('figcaption', { class: 'legend-row' },
      h('span', null, h('i', { class: 'key ret', 'aria-hidden': 'true' }), 'Returning players'),
      h('span', null, h('i', { class: 'key new', 'aria-hidden': 'true' }), 'New players'),
      h('span', { class: 'axis' }, 'Highest: ' + max)));
}

function num(v) {
  return h('td', { class: 'n' }, String(v));
}

function scroller(table) {
  return h('div', { class: 'table-scroll', tabindex: '0', role: 'region', 'aria-label': 'Scrollable table' }, table);
}

function distBars(p) {
  const vals = [...p.dist, p.lost];
  const max = Math.max(1, ...vals);
  const label = p.dist.map((c, i) => 'solved in ' + (i + 1) + ': ' + c).join(', ') + ', lost: ' + p.lost;
  return h('div', { class: 'minibars', role: 'img', 'aria-label': label, title: label },
    vals.map((c, i) => h('span', { class: 'mb' + (i === 6 ? ' lost' : '') },
      h('i', { style: { height: Math.round((c / max) * 100) + '%' } }),
      h('b', { 'aria-hidden': 'true' }, i === 6 ? 'X' : String(i + 1)))));
}

function puzzleTable(s) {
  if (!s.puzzles.length) return section('Puzzles', h('p', { class: 'note' }, 'No plays yet.'));
  const cols = ['No.', 'Date', 'Show', 'Started', 'Finished', 'Completion', 'Win rate', 'Avg guesses',
    'Solved in 1–6, lost', 'Skips', 'Skipped', 'Practice', 'Archive', 'Most common wrong guesses'];
  const rows = s.puzzles.map((p) => h('tr', null,
    h('th', { scope: 'row', class: 'n' }, String(p.puzzle)),
    h('td', { class: 'nowrap' }, puzzleDate(p.puzzle)),
    h('td', { class: 'show' }, title(p.showId)),
    num(p.started), num(p.finished),
    h('td', { class: 'n' }, pct(p.finished, p.started)),
    h('td', { class: 'n' }, pct(p.won, p.finished)),
    h('td', { class: 'n' }, p.avgGuesses == null ? '–' : p.avgGuesses.toFixed(1)),
    h('td', null, distBars(p)),
    num(p.skips), num(p.skippers), num(p.practice), num(p.archive),
    h('td', { class: 'wrong' }, p.topWrong.length
      ? p.topWrong.map((w) => title(w.showId) + ' (' + w.count + ')').join(', ')
      : '–')));
  return section('Puzzles',
    h('p', { class: 'note' }, 'Daily plays only, except Practice (players who used Try again) and Archive (players who played it later). Skipped = players who skipped at least once.'),
    scroller(h('table', { class: 'data puzzles' },
      h('caption', { class: 'sr-only' }, 'Puzzles, newest first'),
      h('thead', null, h('tr', null, cols.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', null, rows))));
}

function histogram(heading, items, key, unit) {
  if (!items.length) return h('div', { class: 'hist' }, h('h3', { class: 'eyebrow ink' }, heading), h('p', { class: 'note' }, 'No data yet.'));
  const max = Math.max(1, ...items.map((x) => x.players));
  return h('div', { class: 'hist' },
    h('h3', { class: 'eyebrow ink' }, heading),
    h('ol', { class: 'dist' }, items.map((x) => h('li', null,
      h('span', { class: 'k' }, String(x[key])),
      h('span', { class: 'bar', style: { width: Math.max(8, Math.round((x.players / max) * 100)) + '%' }, 'aria-hidden': 'true' }, String(x.players)),
      h('span', { class: 'sr-only' }, x[key] + ' ' + unit + (x[key] === 1 ? '' : 's') + ': ' + x.players + (x.players === 1 ? ' player' : ' players'))))));
}

function habits(s) {
  return section('Streaks and return visits',
    h('p', { class: 'note' }, 'Day streak = daily puzzles finished in a row. Current streaks end at the newest puzzle or the one before. Left column: length; bar: players.'),
    h('div', { class: 'hists' },
      histogram('Current day streak', s.streaks.current, 'length', 'day'),
      histogram('Best day streak', s.streaks.best, 'length', 'day'),
      histogram('Daily puzzles finished', s.retention, 'daysPlayed', 'puzzle')));
}

/* ---------- boot ---------- */

function setDays(days) {
  state.days = days;
  for (const b of document.querySelectorAll('[data-days]')) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days));
  load();
}

function setGame(game) {
  state.game = game;
  for (const b of document.querySelectorAll('[data-game]')) b.setAttribute('aria-pressed', String(b.dataset.game === game));
  load();
}

function boot() {
  $('login').addEventListener('submit', (e) => {
    e.preventDefault();
    const k = $('key').value.trim();
    if (!k) return;
    storeKey(k);
    $('login').hidden = true;
    load();
  });
  for (const b of document.querySelectorAll('[data-days]')) b.addEventListener('click', () => setDays(Number(b.dataset.days)));
  for (const b of document.querySelectorAll('[data-game]')) b.addEventListener('click', () => setGame(b.dataset.game));
  $('refresh').addEventListener('click', load);
  $('lock').addEventListener('click', () => {
    storeKey(null);
    showLogin();
    setMessage('Locked. The key is forgotten.');
  });
  state.key = readKey();
  if (state.key) load();
  else showLogin();
}

boot();
