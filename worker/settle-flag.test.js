import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApi, memoryStore, sweep } from './api.js';

/**
 * A bet accepted with unconfirmed odds, decided by the server's sweep.
 *
 * The referee half is the Worker itself (register, sync, sweep, settlements)
 * against a simulated ESPN scoreboard; the phone half is the real client code
 * (validateWallet/adoptWallet and applyServerSettlements) applying that verdict
 * and then uploading the bank the other device pulls.
 */

const NOW = Date.now();
// The leg reaches the server minutes after the whistle, well inside the hour
// that decides whether a result can be graded at all.
const KICKOFF = new Date(NOW - 30 * 60 * 1000).toISOString();
const DAY = KICKOFF.slice(0, 10);

const flaggedBet = () => ({
  id: 'b-flag',
  type: 'single',
  legs: [
    {
      matchId: '401',
      market: 'home',
      label: 'Casa',
      odds: 2,
      homeName: 'Nottingham Forest',
      awayName: 'Chelsea',
      league: 'POR',
      leagueSlug: 'por.1',
      kickoff: KICKOFF,
      day: DAY,
      status: 'pending',
    },
  ],
  odds: 2,
  stake: 10,
  potential: 20,
  placedAt: NOW - 2 * 60 * 60 * 1000,
  status: 'pending',
  payout: 0,
  settledAt: null,
  finalScore: null,
  oddsUnconfirmed: true,
});

const bank = () =>
  JSON.stringify({
    app: 'betbet',
    version: 1,
    at: new Date(NOW).toISOString(),
    wallet: { balance: 90, bets: [flaggedBet()], createdAt: NOW - 3600_000, peak: 100 },
    progress: {},
  });

/** The finished match, as the ESPN scoreboard would report it. */
const scoreboard = (id, home, away) => ({
  events: [
    {
      id,
      date: KICKOFF,
      competitions: [
        {
          status: { type: { completed: true } },
          competitors: [
            { homeAway: 'home', score: String(home) },
            { homeAway: 'away', score: String(away) },
          ],
        },
      ],
    },
  ],
});

function send(store, method, path, { body, token } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' };
  if (token) headers.authorization = `Bearer ${token}`;
  return handleApi(
    new Request(`https://betbet.test/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    store,
  );
}

async function openAccount(store, payload) {
  const response = await send(store, 'POST', '/register', {
    body: { name: 'Teste', nickname: `flagsettle${Math.floor(Math.random() * 1e6)}`, pin: '1234', payload },
  });
  if (response.status !== 201) throw new Error(`register: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}

beforeEach(() => {
  localStorage.clear();
});

describe('server settlement of a bet with unconfirmed odds', () => {
  it('decides the bet on the server and the phone applies it without losing the mark', async () => {
    const store = memoryStore();
    const payload = bank();
    const account = await openAccount(store, payload);

    // The phone uploads its bank, so the referee knows which legs to ask about.
    const pushed = await send(store, 'PUT', '/sync', {
      body: { payload, baseRevision: 1 },
      token: account.token,
    });
    expect(pushed.status).toBe(200);
    const { revision } = await pushed.json();

    const espn = vi.fn(async () => new Response(JSON.stringify(scoreboard('401', 2, 1)), { status: 200 }));
    const swept = await sweep(store, { now: NOW + 3 * 60 * 60 * 1000, fetch: espn });
    expect(swept.settled).toBe(1);
    expect(swept.closed).toEqual([expect.objectContaining({ status: 'won', betId: 'b-flag' })]);

    const verdicts = await send(store, 'GET', '/settlements?after=0', { token: account.token });
    const verdict = await verdicts.json();
    expect(verdict.legs).toEqual([
      expect.objectContaining({ matchId: '401', status: 'won', score: '2-1' }),
    ]);

    // The phone: same bank on screen, verdict fetched from the server.
    localStorage.setItem(
      'betbet.account.v2',
      JSON.stringify({
        accountId: account.accountId,
        token: account.token,
        player: { name: 'Teste', nickname: 'flagsettle', xp: 0, wins: 0, settled: 0 },
        revision,
        synced: null,
      }),
    );
    const wallet = await import('../src/lib/wallet');
    const settle = await import('../src/lib/settle');

    const adopted = wallet.validateWallet(JSON.parse(payload).wallet);
    expect(adopted?.bets[0].oddsUnconfirmed).toBe(true);
    wallet.adoptWallet(adopted);

    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const path = String(url).replace(/^.*\/api/, '');
      return send(store, 'GET', path, { token: account.token });
    };

    try {
      const closed = await settle.applyServerSettlements();
      expect(closed).toHaveLength(1);
      expect(closed[0]).toMatchObject({ status: 'won', payout: 20, finalScore: '2–1' });
      expect(closed[0].oddsUnconfirmed).toBe(true);

      const local = wallet.walletSnapshot().bets[0];
      expect(local).toMatchObject({ status: 'won', payout: 20, oddsUnconfirmed: true });
      expect(localStorage.getItem('betbet.settled.v1')).toBe(String(verdict.cursor));

      // What the next sync uploads and the second phone restores.
      const { createBackup } = await import('../src/lib/backup');
      const backup = createBackup();
      expect(backup).toContain('"oddsUnconfirmed": true');

      const reuploaded = await send(store, 'PUT', '/sync', {
        body: { payload: backup, baseRevision: revision },
        token: account.token,
      });
      expect(reuploaded.status).toBe(200);

      const pulled = await (await send(store, 'GET', '/sync', { token: account.token })).json();
      const other = wallet.validateWallet(JSON.parse(pulled.payload).wallet);
      expect(other?.bets[0]).toMatchObject({ status: 'won', payout: 20, oddsUnconfirmed: true });
    } finally {
      globalThis.fetch = realFetch;
      localStorage.clear();
    }
  });
});
