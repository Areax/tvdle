// Shared fixture for the play-results acceptance tests: a small, hand-checked set of events
// and the summary the server must produce from it.

export const P1 = '11111111-1111-4111-8111-111111111111';
export const P2 = '22222222-2222-4222-8222-222222222222';
export const P3 = '33333333-3333-4333-8333-333333333333';
export const P4 = '44444444-4444-4444-8444-444444444444';
export const P5 = '55555555-5555-4555-8555-555555555555';

export const A = 'dexter-resurrection'; // puzzle 1
export const B = 'avatar-the-last-airbender'; // puzzle 2
export const C = 'the-witcher'; // puzzle 3

export const D1 = '2026-12-05';
export const D2 = '2026-12-06';
export const D3 = '2026-12-07';
export const TODAY = D3;

export function open(player, puzzle, show, day, mode = 'daily') {
  return { v: 1, type: 'open', player, puzzle, mode, show, day };
}

export function finish(player, puzzle, show, day, guesses, mode = 'daily') {
  return { v: 1, type: 'finish', player, puzzle, mode, show, day, won: guesses[guesses.length - 1] === show, guesses };
}

// In arrival order.
export const EVENTS = [
  // Puzzle 1 on day 1.
  open(P1, 1, A, D1), finish(P1, 1, A, D1, [A]),
  open(P2, 1, A, D1), finish(P2, 1, A, D1, ['lost', null, A]),
  open(P3, 1, A, D1), finish(P3, 1, A, D1, ['lost', 'house', null, null, 'breaking-bad', 'mad-men']),
  open(P4, 1, A, D1), // opened, never finished
  // Practice runs on puzzle 1.
  open(P1, 1, A, D1, 'practice'), finish(P1, 1, A, D1, ['lost', A], 'practice'),
  open(P3, 1, A, D1, 'practice'),
  // A second daily finish from the same player for the same puzzle: must be ignored.
  finish(P1, 1, A, D1, ['house', 'lost', A]),
  // Puzzle 2 on day 2.
  open(P1, 2, B, D2), finish(P1, 2, B, D2, ['house', 'lost', B]),
  open(P2, 2, B, D2), // opened, never finished
  open(P5, 2, B, D2), finish(P5, 2, B, D2, ['lost', 'house', 'breaking-bad', 'mad-men', 'the-office', 'lucifer']),
  // Puzzle 3 on day 3.
  open(P1, 3, C, D3), finish(P1, 3, C, D3, ['lost', 'house', 'mad-men', C]),
  open(P2, 3, C, D3),
  open(P3, 3, C, D3), finish(P3, 3, C, D3, [C]),
  open(P5, 3, C, D3), finish(P5, 3, C, D3, [null, C]),
  // Archive: player 5 plays puzzle 1 on day 3.
  open(P5, 1, A, D3, 'archive'), finish(P5, 1, A, D3, ['house', A], 'archive'),
];

// summary(db, { days: 30, today: TODAY }) for EVENTS, without `generatedAt`.
export const EXPECTED = {
  range: { days: 30, from: '2026-11-08', to: '2026-12-07' },
  totals: { players: 5, started: 11, finished: 8, won: 6, practice: 2, archive: 1 },
  days: [
    { day: D1, players: 4, started: 4, finished: 3, won: 2, newPlayers: 4 },
    { day: D2, players: 3, started: 3, finished: 2, won: 1, newPlayers: 1 },
    { day: D3, players: 4, started: 4, finished: 3, won: 3, newPlayers: 0 },
  ],
  puzzles: [
    {
      puzzle: 3, showId: C, started: 4, finished: 3, won: 3, lost: 0,
      dist: [1, 1, 0, 1, 0, 0], avgGuesses: 2.3, skips: 1, skippers: 1, practice: 0, archive: 0,
      topWrong: [{ showId: 'house', count: 1 }, { showId: 'lost', count: 1 }, { showId: 'mad-men', count: 1 }],
    },
    {
      puzzle: 2, showId: B, started: 3, finished: 2, won: 1, lost: 1,
      dist: [0, 0, 1, 0, 0, 0], avgGuesses: 3, skips: 0, skippers: 0, practice: 0, archive: 0,
      topWrong: [
        { showId: 'house', count: 2 }, { showId: 'lost', count: 2 }, { showId: 'breaking-bad', count: 1 },
        { showId: 'lucifer', count: 1 }, { showId: 'mad-men', count: 1 },
      ],
    },
    {
      puzzle: 1, showId: A, started: 4, finished: 3, won: 2, lost: 1,
      dist: [1, 0, 1, 0, 0, 0], avgGuesses: 2, skips: 3, skippers: 2, practice: 2, archive: 1,
      topWrong: [
        { showId: 'lost', count: 2 }, { showId: 'breaking-bad', count: 1 },
        { showId: 'house', count: 1 }, { showId: 'mad-men', count: 1 },
      ],
    },
  ],
  streaks: {
    current: [{ length: 1, players: 1 }, { length: 2, players: 1 }, { length: 3, players: 1 }],
    best: [{ length: 1, players: 2 }, { length: 2, players: 1 }, { length: 3, players: 1 }],
  },
  retention: [{ daysPlayed: 1, players: 1 }, { daysPlayed: 2, players: 2 }, { daysPlayed: 3, players: 1 }],
};
