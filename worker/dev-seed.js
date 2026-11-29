/**
 * Development-only ranking seed.
 *
 * `npm run dev` keeps accounts in memory, so every restart starts with an empty
 * board. With BETBET_SEED=1 the dev middleware registers a few players through
 * the real handler and pays them the XP the referee would have paid them, so the
 * ordering (including the wins tie-break) can be seen without real matches.
 *
 * Nothing here is imported by worker/index.js, so it never reaches the deployed
 * Worker or the app bundle.
 */

import { handleApi } from './api.js';

/** The PIN every seeded player logs in with. */
const PIN = '1234';

/**
 * Two players share 520 XP so the wins tie-break is visible, and one sits at
 * zero so the empty-bank row stays next to the others.
 */
const PLAYERS = [
  { name: 'Caio Mendes', nickname: 'caio', xp: 1520, wins: 40, settled: 70 },
  { name: 'Ana Silva', nickname: 'ana', xp: 520, wins: 15, settled: 34 },
  { name: 'Bia Costa', nickname: 'bia', xp: 520, wins: 12, settled: 31 },
  { name: 'Duda Rocha', nickname: 'duda', xp: 0, wins: 0, settled: 0 },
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
          // otherwise the four seeds would spend almost all of its ten an hour.
          'cf-connecting-ip': `seed-${player.nickname}`,
        },
        body: JSON.stringify({ name: player.name, nickname: player.nickname, pin: PIN, payload: null }),
      }),
      store,
    );
    if (response.status !== 201) throw new Error(`seed ${player.nickname}: HTTP ${response.status}`);
    const { accountId } = await response.json();
    await store.addScore(accountId, { xp: player.xp, wins: player.wins, settled: player.settled });
  }
}
