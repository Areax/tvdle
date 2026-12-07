// Deterministic demo plays for looking at the dashboard locally (node tools/serve.mjs --demo).
// About 60 players over the last 14 puzzles up to today's (fewer when the schedule is younger):
// wins at every guess count, losses, skips, people who open and leave, practice runs,
// archive plays and streaks of different lengths. Same output for the same day.

const DAY_MS = 86400000;
const PLAYERS = 60;
const SPAN = 14;

// Small seeded generator (mulberry32).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function uuid(rand) {
  const hex = Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16));
  hex[12] = '4';
  hex[16] = '89ab'[Math.floor(rand() * 4)];
  const s = hex.join('');
  return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20);
}

const dayIndex = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY_MS);
const isoOf = (i) => new Date(i * DAY_MS).toISOString().slice(0, 10);

export function demoEvents(showsData, now = new Date()) {
  const rand = rng(20261207);
  const epoch = dayIndex(showsData.meta.epoch);
  const today = Math.floor(now.getTime() / DAY_MS) - epoch + 1; // puzzle number by UTC date
  if (today < 1) return [];
  const first = Math.max(1, today - SPAN + 1);
  const answerOf = (n) => showsData.schedule[(n - 1) % showsData.schedule.length];
  const dayOf = (n) => isoOf(epoch + n - 1);
  const ids = showsData.shows.map((s) => s.id);
  const popular = ids.slice(0, 25); // wrong guesses cluster on well-known shows

  const players = Array.from({ length: PLAYERS }, (_, i) => ({
    id: uuid(rand),
    joins: i < PLAYERS * 0.4 ? first : first + Math.floor(rand() * (today - first + 1)),
    loyalty: i % 10 === 0 ? 0.08 : 0.35 + rand() * 0.62, // a few drift away
    skill: rand(),
    played: new Set(),
  }));

  function playGame(answer, skill) {
    const guesses = [];
    for (let k = 0; k < 6; k++) {
      if (rand() < 0.05 + skill * 0.25 + k * 0.05) { guesses.push(answer); return { won: true, guesses }; }
      if (rand() < 0.12) { guesses.push(null); continue; }
      let g;
      do {
        const pool = rand() < 0.7 ? popular : ids;
        g = pool[Math.floor(rand() * pool.length)];
      } while (g === answer || guesses.includes(g));
      guesses.push(g);
    }
    return { won: false, guesses };
  }

  const events = [];
  const base = (p, type, n, mode, day) => ({ v: 1, type, player: p.id, puzzle: n, mode, show: answerOf(n), day });
  const play = (p, n, mode, day, finishChance) => {
    events.push(base(p, 'open', n, mode, day));
    if (rand() >= finishChance) return false; // opened and left
    const g = playGame(answerOf(n), p.skill);
    events.push({ ...base(p, 'finish', n, mode, day), won: g.won, guesses: g.guesses });
    return true;
  };

  for (let n = first; n <= today; n++) {
    const day = dayOf(n);
    for (const p of players) {
      if (n < p.joins || (n > p.joins && rand() >= p.loyalty)) continue;
      p.played.add(n);
      const finished = play(p, n, 'daily', day, n === today ? 0.75 : 0.9);
      if (finished && rand() < 0.18) play(p, n, 'practice', day, 0.7);
      const missed = [];
      for (let m = first; m < n; m++) if (!p.played.has(m)) missed.push(m);
      if (missed.length && rand() < 0.3) {
        const m = missed[Math.floor(rand() * missed.length)];
        p.played.add(m);
        play(p, m, 'archive', day, 0.85);
      }
    }
  }
  return events;
}
