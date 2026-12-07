// A limit on dashboard key tries, so the admin key cannot be found by guessing.
// Every request that carries a key is written down first and counted second, which keeps a
// burst of parallel guesses from slipping through between the count and the write.
// A caller is known only by a salted hash (`who`), never by its address, and rows are
// deleted once they are older than the window.
// Same driver rules as plays.js: one statement per call, counts cast to int.

export const TRY_WINDOW_S = 900; // 15 minutes
export const TRIES_PER_CLIENT = 5; // key checks one caller gets per window
export const TRIES_TOTAL = 30; // key checks all callers together get per window

// Notes one try by `who` at `nowS` (epoch seconds) and says whether the key may be checked.
// When the answer is locked, the try is taken back, so trying again does not extend the wait.
export async function recordTry(db, who, nowS) {
  const cutoff = nowS - TRY_WINDOW_S;
  const [mine] = await db.query(
    `with gone as (delete from key_tries where at <= $3::bigint)
     insert into key_tries (who, at) values ($1::text, $2::bigint)
     returning id::text as id`,
    [who, nowS, cutoff],
  );
  // One caller counts toward the shared total only up to its own limit, so a single caller
  // that floods the endpoint locks itself out and nobody else.
  const [seen] = await db.query(
    `select coalesce(sum(least(n, $4::bigint)), 0)::int as total,
            coalesce(max(n) filter (where who = $1::text), 0)::int as own,
            coalesce(($2::bigint - min(first_at))::int, 0) as age_all,
            coalesce(($2::bigint - min(first_at) filter (where who = $1::text))::int, 0) as age_own
     from (
       select who, count(*) as n, min(at) as first_at
       from key_tries
       where at > $3::bigint
       group by who
     ) callers`,
    [who, nowS, cutoff, TRIES_PER_CLIENT],
  );
  const ownLocked = seen.own > TRIES_PER_CLIENT;
  const allLocked = seen.total > TRIES_TOTAL;
  if (!ownLocked && !allLocked) return { locked: false, retryAfter: 0 };
  await db.query('delete from key_tries where id = $1::bigint', [mine.id]);
  // The lock ends when the oldest counted try leaves the window.
  const wait = Math.max(
    ownLocked ? TRY_WINDOW_S - seen.age_own : 0,
    allLocked ? TRY_WINDOW_S - seen.age_all : 0,
  );
  return { locked: true, retryAfter: Math.min(TRY_WINDOW_S, Math.max(1, wait)) };
}

// The right key was given: this caller starts again from zero.
export async function clearTries(db, who) {
  await db.query('delete from key_tries where who = $1::text', [who]);
}
