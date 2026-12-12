/**
 * Development-only ranking seed.
 *
 * `npm run dev` keeps accounts in memory, so every restart starts with an empty
 * board. With BETBET_SEED=1 the dev middleware registers a few players through
 * the real handler and pays them the XP the referee would have paid them, so the
 * ordering (including the wins tie-break) can be seen without real matches.
 *
 * Every seeded player sits in division 2 and closed a ticket this week, so the
 * ranking shows both cut lines: two places go up and, on a division of twelve,
 * two go down.
 *
 * Nothing here is imported by worker/index.js, so it never reaches the deployed
 * Worker or the app bundle.
 */

import { handleApi } from './api.js';

/** The PIN every seeded player logs in with. */
const PIN = '1234';

/** One division, big enough for the relegation rule to apply. */
const DIVISION = 2;

/**
 * `weeklyXp` is this week's XP, and every row has at least one closed ticket so
 * no player is frozen. The total XP keeps the general list apart from the
 * weekly one.
 */
const PLAYERS = [
  { name: 'Caio Mendes', nickname: 'caio', xp: 1520, wins: 40, settled: 70, weeklyXp: 60 },
  { name: 'Bia Costa', nickname: 'bia', xp: 1210, wins: 18, settled: 40, weeklyXp: 45 },
  { name: 'Ana Silva', nickname: 'ana', xp: 1120, wins: 15, settled: 34, weeklyXp: 41 },
  { name: 'Duda Rocha', nickname: 'duda', xp: 980, wins: 16, settled: 33, weeklyXp: 34 },
  { name: 'Eva Pinto', nickname: 'eva', xp: 870, wins: 12, settled: 29, weeklyXp: 31 },
  { name: 'Fábio Reis', nickname: 'fabio', xp: 760, wins: 11, settled: 27, weeklyXp: 27 },
  { name: 'Gabi Nunes', nickname: 'gabi', xp: 650, wins: 10, settled: 25, weeklyXp: 24 },
  { name: 'Hugo Lima', nickname: 'hugo', xp: 540, wins: 9, settled: 23, weeklyXp: 20 },
  { name: 'Ivo Matos', nickname: 'ivo', xp: 430, wins: 8, settled: 20, weeklyXp: 16 },
  { name: 'Joana Alves', nickname: 'joana', xp: 320, wins: 6, settled: 17, weeklyXp: 12 },
  { name: 'Lara Sousa', nickname: 'lara', xp: 210, wins: 4, settled: 12, weeklyXp: 8 },
  { name: 'Manu Lopes', nickname: 'manu', xp: 100, wins: 2, settled: 7, weeklyXp: 3 },
];

/** Registers the seeded players and pays their XP. */
export async function seedDevStore(store) {
  for (const player of PLAYERS) {
    const response = await handleApi(
      new Request('http://127.0.0.1/api/register', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // One address per seed keeps the browser's own registration budget:
          // otherwise the seeds would spend almost all of its ten an hour.
          'cf-connecting-ip': `seed-${player.nickname}`,
        },
        body: JSON.stringify({ name: player.name, nickname: player.nickname, pin: PIN, payload: null }),
      }),
      store,
    );
    if (response.status !== 201) throw new Error(`seed ${player.nickname}: HTTP ${response.status}`);
    const { accountId } = await response.json();
    await store.addScore(accountId, { xp: player.xp, wins: player.wins, settled: player.settled });
    // Registration places a new player by its own rule; the seed puts them all
    // in the same division so a cut line can be seen.
    await store.setDivision(accountId, DIVISION);
    await store.recordLeagueXp(accountId, player.weeklyXp, Date.now(), 1);
  }
}
