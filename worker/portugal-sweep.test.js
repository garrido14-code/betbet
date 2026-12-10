import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApi, memoryStore, sweep } from './api.js';

const AT = new Date().toISOString();
const KICKOFF = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const NOW = Date.parse(KICKOFF) + 3 * 60 * 60 * 1000;

const leg = (overrides = {}) => ({
  matchId: 'pt-999',
  market: 'home',
  label: 'Casa',
  odds: 1.8,
  homeName: 'A',
  awayName: 'B',
  league: 'por.2',
  leagueSlug: 'por.2',
  kickoff: KICKOFF,
  day: new Date(KICKOFF).toISOString().slice(0, 10),
  status: 'pending',
  ...overrides,
});

const pendingBet = (legs = [leg()]) => ({
  id: 'b-1',
  type: 'single',
  legs,
  odds: 1.8,
  stake: 10,
  potential: 18,
  placedAt: 1,
  status: 'pending',
  payout: 0,
  settledAt: null,
  finalScore: null,
});

const bank = (bets = [pendingBet()]) =>
  JSON.stringify({
    app: 'betbet',
    version: 1,
    at: AT,
    wallet: { balance: 90, bets, createdAt: 1, peak: 100 },
    progress: {},
  });

function send(store, method, path, { body, token } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.9' };
  if (token) headers.authorization = `Bearer ${token}`;
  return handleApi(
    new Request(`https://betbet.test/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    store,
  );
}

let playerNumber = 0;
async function openAccount(store, payload = bank()) {
  playerNumber += 1;
  const response = await send(store, 'POST', '/register', {
    body: { name: 'Teste', nickname: `tester${playerNumber}`, pin: '1234', payload },
  });
  return response.json();
}

function fakePortugal() {
  const calendar = [
    {
      date: new Date(KICKOFF).toISOString().slice(0, 10),
      fixtures: [
        {
          seasonCode: '20262027',
          competitionName: 'Liga Portugal Meu Super',
          matchweekNumber: 1,
          fixtureNumber: 1,
          fixtureCode: '999',
          round: 1,
          matchDate: KICKOFF,
          homeTeamGoals: 2,
          awayTeamGoals: 1,
          homeTeam: { name: 'A' },
          awayTeam: { name: 'B' },
          fixtureStateTypeId: 5,
          fixtureSubStateTypeId: 11,
          canceledFixture: false,
          postponedFixture: false,
        },
      ],
    },
  ];
  return vi.fn(async () => new Response(JSON.stringify(calendar), { status: 200, headers: { 'content-type': 'application/json' } }));
}

describe('sweep with Liga Portugal scores', () => {
  let store;
  beforeEach(() => {
    store = memoryStore();
  });

  it('settles a won por.2 ticket and credits XP', async () => {
    const account = await openAccount(store);
    await send(store, 'PUT', '/sync', { body: { payload: bank([pendingBet()]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, { now: NOW, fetch: fakePortugal() });
    expect(result.settled).toBe(1);
    expect(result.scored).toBe(1);
    expect(result.closed).toEqual([expect.objectContaining({ status: 'won', payout: 18 })]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
  });

  it('annuls a por.2 ticket whose match was postponed', async () => {
    const postponedLeg = leg({ matchId: 'pt-777' });
    const postponedBet = pendingBet([postponedLeg]);
    const account = await openAccount(store);
    await send(store, 'PUT', '/sync', { body: { payload: bank([postponedBet]), baseRevision: 1 }, token: account.token });

    const postponedCalendar = [
      {
        date: new Date(KICKOFF).toISOString().slice(0, 10),
        fixtures: [
          {
            seasonCode: '20262027',
            competitionName: 'Liga Portugal Meu Super',
            matchweekNumber: 1,
            fixtureNumber: 2,
            fixtureCode: '777',
            round: 1,
            matchDate: KICKOFF,
            homeTeamGoals: 0,
            awayTeamGoals: 0,
            homeTeam: { name: 'A' },
            awayTeam: { name: 'B' },
            fixtureStateTypeId: 5,
            fixtureSubStateTypeId: 14,
            canceledFixture: false,
            postponedFixture: true,
          },
        ],
      },
    ];
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(postponedCalendar), { status: 200, headers: { 'content-type': 'application/json' } }));

    const result = await sweep(store, { now: NOW, fetch: fetchImpl });
    expect(result.voided).toBe(1);
    expect(result.scored).toBe(1);
    expect(result.closed).toEqual([expect.objectContaining({ status: 'void' })]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });
});
