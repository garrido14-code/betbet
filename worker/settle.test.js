import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchFinalScores, handleApi, indexedLegs, memoryStore, repairScores, sweep } from './api.js';

// The clock is real: a leg pushed now is still ahead of its kick-off, and the
// referee is asked for a score hours later.
const AT = new Date().toISOString();
const KICKOFF = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const TOMORROW = new Date(Date.parse(KICKOFF) + 24 * 60 * 60 * 1000).toISOString();

const leg = (overrides = {}) => ({
  matchId: '401',
  market: 'home',
  label: 'Casa',
  odds: 1.8,
  homeName: 'A',
  awayName: 'B',
  league: 'POR',
  leagueSlug: 'por.1',
  kickoff: KICKOFF,
  day: '2026-11-25',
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

function send(store, method, path, { body, token, options } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.9' };
  if (token) headers.authorization = `Bearer ${token}`;
  return handleApi(
    new Request(`https://betbet.test/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    store,
    options,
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

/** A finished match, as the ESPN scoreboard would report it. */
function scoreboard(id, home, away, completed = true, date = KICKOFF) {
  return {
    events: [
      {
        id,
        date,
        competitions: [
          {
            status: { type: { completed } },
            competitors: [
              { homeAway: 'home', score: String(home) },
              { homeAway: 'away', score: String(away) },
            ],
          },
        ],
      },
    ],
  };
}

/** A match ESPN still lists, but marked as postponed or cancelled. */
function annulledBoard(id, description = 'Postponed', name = 'STATUS_POSTPONED') {
  return {
    events: [
      {
        id,
        date: KICKOFF,
        competitions: [
          {
            status: { type: { name, description, completed: false } },
            competitors: [
              { homeAway: 'home', score: '0' },
              { homeAway: 'away', score: '0' },
            ],
          },
        ],
      },
    ],
  };
}

function fakeEspn(byId) {
  return vi.fn(async () => new Response(JSON.stringify(byId), { status: 200 }));
}

// The referee waits 150 minutes after kick-off before asking for a score.
const NOW = Date.parse(KICKOFF) + 3 * 60 * 60 * 1000;

/** A bet whose match is already over, for the routes that sweep on the real clock. */
const playedBank = () => bank([pendingBet([leg({ kickoff: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString() })])]);

describe('referee extraction', () => {
  it('indexes every leg of a bet, whatever state the device gave it', () => {
    const parsed = indexedLegs(bank([pendingBet([leg(), leg({ matchId: '402', status: 'won' })])]));
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ betId: 'b-1', matchId: '401', league: 'por.1', market: 'home' });
  });

  it('reads the real kick-off of every event it fetches', async () => {
    const started = '2026-01-01T18:00:00.000Z';
    const sheet = await fetchFinalScores(fakeEspn(scoreboard('401', 2, 0, true, started)), 'por.1', '2026-01-01');
    expect(sheet.starts.get('401')).toBe(Date.parse(started));
  });

  it('keeps a bet the device settled recently, so the referee still decides it', () => {
    const at = Date.parse(AT);
    const closed = { ...pendingBet(), status: 'won', payout: 18, settledAt: at };
    expect(indexedLegs(bank([closed]), at + 60_000)).toHaveLength(1);

    const old = { ...closed, settledAt: at - 8 * 24 * 60 * 60 * 1000 };
    expect(indexedLegs(bank([old]), at)).toEqual([]);
  });

  it('accepts a leg whose slug is missing by mapping the league code', () => {
    const parsed = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'ING' })])]));
    expect(parsed[0].league).toBe('eng.1');
  });

  it('names a competition the app lists even when it is not one of the big leagues', () => {
    const parsed = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'ACL' })])]));
    expect(parsed[0].league).toBe('afc.champions');

    const women = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'FW3' })])]));
    expect(women[0].league).toBe('fifa.wworldq.uefa');
  });

  it('takes a competition that is already a slug', () => {
    const parsed = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'fifa.friendly.w' })])]));
    expect(parsed[0].league).toBe('fifa.friendly.w');
  });

  it('still drops a leg whose competition it cannot name', () => {
    expect(indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'XXX' })])]))).toEqual([]);
  });

  it('ignores junk payloads instead of throwing', () => {
    expect(indexedLegs('not json')).toEqual([]);
    expect(indexedLegs(null)).toEqual([]);
  });
});

describe('settlement referee', () => {
  let store;
  let account;

  beforeEach(async () => {
    store = memoryStore();
    account = await openAccount(store);
  });

  it('keeps the legs of a bet the device closed, so the referee can still decide it', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    expect(await store.settledLegs(account.accountId, 0, 10)).toHaveLength(0);

    const settledBet = { ...pendingBet(), status: 'won', payout: 18, settledAt: Date.now() };
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([settledBet]), baseRevision: 2 },
      token: account.token,
    });
    const due = await store.dueLegGroups(NOW, 10);
    expect(due).toHaveLength(1);
  });

  it('settles a won and a lost leg and never decides one twice', async () => {
    const twoLegs = [
      leg({ matchId: '401', market: 'home' }),
      leg({ betId: 'b-2', matchId: '402', market: 'over25' }),
    ];
    await send(store, 'PUT', '/sync', {
      body: {
        payload: JSON.stringify({
          app: 'betbet',
          version: 1,
          at: AT,
          wallet: {
            balance: 90,
            bets: [pendingBet(twoLegs.slice(0, 1)), { ...pendingBet([twoLegs[1]]), id: 'b-2' }],
            createdAt: 1,
            peak: 100,
          },
          progress: {},
        }),
        baseRevision: 1,
      },
      token: account.token,
    });

    const espn = fakeEspn({
      events: [
        {
          id: '401',
          date: KICKOFF,
          competitions: [
            {
              status: { type: { completed: true } },
              competitors: [
                { homeAway: 'home', score: '2' },
                { homeAway: 'away', score: '0' },
              ],
            },
          ],
        },
        {
          id: '402',
          date: KICKOFF,
          competitions: [
            {
              status: { type: { completed: true } },
              competitors: [
                { homeAway: 'home', score: '1' },
                { homeAway: 'away', score: '0' },
              ],
            },
          ],
        },
      ],
    });

    const first = await sweep(store, { now: NOW, fetch: espn });
    expect(first.settled).toBe(2);
    expect(first.scored).toBe(2);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 45, wins: 1, settled: 2 });
    expect(espn).toHaveBeenCalledTimes(1);

    const legs = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(legs.legs.map((l) => [l.matchId, l.status, l.score])).toEqual([
      ['401', 'won', '2-0'],
      ['402', 'lost', '1-0'],
    ]);
    expect(legs.cursor).toBe(NOW);

    const again = await sweep(store, { now: NOW + 60_000, fetch: espn });
    expect(again.settled).toBe(0);
    expect(again.scored).toBe(0);
    expect((await store.accountById(account.accountId)).xp).toBe(45);
  });

  it('pays a multiple only when its last leg is decided, and only once', async () => {
    const bet = pendingBet([
      leg({ matchId: '401', kickoff: KICKOFF }),
      leg({ matchId: '402', kickoff: TOMORROW }),
    ]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const espn = fakeEspn({
      events: [
        {
          id: '401',
          date: KICKOFF,
          competitions: [
            {
              status: { type: { completed: true } },
              competitors: [
                { homeAway: 'home', score: '2' },
                { homeAway: 'away', score: '0' },
              ],
            },
          ],
        },
        {
          id: '402',
          date: KICKOFF,
          competitions: [
            {
              status: { type: { completed: true } },
              competitors: [
                { homeAway: 'home', score: '1' },
                { homeAway: 'away', score: '1' },
              ],
            },
          ],
        },
      ],
    });

    // One group at a time: the ticket is still open after the first leg.
    const first = await sweep(store, { now: NOW, fetch: espn, maxGroups: 1 });
    expect(first.settled).toBe(1);
    expect(first.scored).toBe(0);
    expect((await store.accountById(account.accountId)).xp).toBe(0);

    // The second leg only becomes due the next day, 150 minutes after its kick-off.
    const second = await sweep(store, { now: NOW + 25 * 60 * 60 * 1000, fetch: espn });
    expect(second.settled).toBe(1);
    expect(second.scored).toBe(1);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 10, wins: 0, settled: 1 });

    const third = await sweep(store, { now: NOW + 26 * 60 * 60 * 1000, fetch: espn });
    expect(third.scored).toBe(0);
    expect((await store.accountById(account.accountId)).xp).toBe(10);
  });

  it('pays a multiple when one of its legs is annulled, instead of dropping the ticket', async () => {
    const oldKickoff = new Date(Date.parse(KICKOFF) - 26 * 60 * 60 * 1000).toISOString();
    const bet = pendingBet([
      leg({ matchId: '401', kickoff: KICKOFF }),
      leg({ matchId: '999', kickoff: oldKickoff }),
    ]);
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([bet]), baseRevision: 1 },
      token: account.token,
    });

    // 401 has a result; 999 never shows up in its day, so it is annulled.
    const result = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(result.settled).toBe(1);
    expect(result.voided).toBe(1);
    expect(result.scored).toBe(1);
    expect(result.closed).toEqual([expect.objectContaining({ status: 'won' })]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 35, wins: 1, settled: 1 });
  });

  it('closes a ticket that only reached the server after the kick-off, without paying it', async () => {
    const lateKickoff = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    const lateBet = pendingBet([leg({ kickoff: lateKickoff })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([lateBet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, {
      now: NOW,
      fetch: fakeEspn(scoreboard('401', 2, 0, true, lateKickoff)),
    });
    expect(result.settled).toBe(1);
    expect(result.scored).toBe(1);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });

  it('refuses XP when the scoreboard says the match started long before the leg arrived', async () => {
    // The device claims a kick-off half an hour away; ESPN says the match was
    // played three hours ago, so the ticket cannot count.
    const played = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const lie = pendingBet([leg({ kickoff: new Date(Date.now() + 30 * 60 * 1000).toISOString() })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([lie]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, {
      now: Date.now() + 4 * 60 * 60 * 1000,
      fetch: fakeEspn(scoreboard('401', 2, 0, true, played)),
    });
    expect(result.settled).toBe(1);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });

  it('pays nothing for a leg the scoreboard never confirmed', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const later = Date.parse(KICKOFF) + 26 * 60 * 60 * 1000;
    const result = await sweep(store, { now: later, fetch: fakeEspn({ events: [] }) });
    expect(result.voided).toBe(1);
    expect((await store.accountById(account.accountId)).xp).toBe(0);
  });

  it('still pays a bet that arrives inside the offline grace', async () => {
    const justOffline = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const bet = pendingBet([leg({ kickoff: justOffline })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, {
      now: Date.now() + 3 * 60 * 60 * 1000,
      fetch: fakeEspn(scoreboard('401', 2, 0, true, justOffline)),
    });
    expect(result.scored).toBe(1);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 35, wins: 1, settled: 1 });
  });

  it('keeps the moment a leg first arrived, so a later sync cannot move it', async () => {
    const seen = { betId: 'b-1', matchId: '401', league: 'por.1', market: 'home', kickoff: Date.parse(KICKOFF), day: '2026-11-26' };
    await store.syncLegs(account.accountId, [seen], 1000);
    await store.syncLegs(account.accountId, [seen, { ...seen, matchId: '402' }], 2000);
    await store.syncLegs(account.accountId, [seen], 3000);
    expect(await store.legsOfBet(account.accountId, 'b-1')).toEqual([
      { status: 'pending', realKickoff: null, indexedAt: 1000 },
      { status: 'pending', realKickoff: null, indexedAt: 2000 },
    ]);
  });

  it('leaves a match that is not finished yet alone', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    const espn = fakeEspn(scoreboard('401', 1, 1, false));
    const result = await sweep(store, { now: NOW, fetch: espn });
    expect(result.settled).toBe(0);
    expect((await store.dueLegGroups(NOW, 10)).length).toBe(1);
  });

  it('annuls a leg whose match was postponed, without deciding it twice', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const first = await sweep(store, { now: NOW, fetch: fakeEspn(annulledBoard('401')) });
    expect(first.voided).toBe(1);
    expect(first.settled).toBe(0);

    const legs = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(legs.legs).toEqual([{ betId: 'b-1', matchId: '401', status: 'void', score: null, settledAt: NOW }]);

    const again = await sweep(store, { now: NOW + 60_000, fetch: fakeEspn(annulledBoard('401')) });
    expect(again.voided).toBe(0);
    expect(again.settled).toBe(0);
  });

  it('keeps a suspended match open in case it resumes', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const board = annulledBoard('401', 'Suspended', 'STATUS_SUSPENDED');
    const result = await sweep(store, { now: NOW, fetch: fakeEspn(board) });
    expect(result.voided).toBe(0);
    expect((await store.dueLegGroups(NOW, 10)).length).toBe(1);
  });

  it('annuls a leg whose match vanished from the scoreboard a day after kick-off', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const later = Date.parse(KICKOFF) + 26 * 60 * 60 * 1000;
    const result = await sweep(store, { now: later, fetch: fakeEspn({ events: [] }) });
    expect(result.voided).toBe(1);
    expect(result.settled).toBe(0);
  });

  it('annuls a leg whose day never answers, instead of holding a sweep slot', async () => {
    const abandoned = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const stale = pendingBet([leg({ kickoff: abandoned })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([stale]), baseRevision: 1 }, token: account.token });

    const espn = vi.fn(async () => new Response('nope', { status: 500 }));
    const result = await sweep(store, { now: Date.now(), fetch: espn });
    expect(result.failed).toBe(1);
    expect(result.voided).toBe(1);
    expect(result.scored).toBe(1);
    expect((await store.accountById(account.accountId)).xp).toBe(0);

    const legs = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(legs.legs.map((l) => l.status)).toEqual(['void']);

    // The group is gone: the next sweep has nothing left to fetch for it.
    const next = await sweep(store, { now: Date.now() + 60_000, fetch: espn });
    expect(next.groups).toBe(0);
    expect(next.voided).toBe(0);
  });

  it('leaves a leg alone until the expiry window closes', async () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const waiting = pendingBet([leg({ kickoff: recent })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([waiting]), baseRevision: 1 }, token: account.token });

    const espn = vi.fn(async () => new Response('nope', { status: 500 }));
    const result = await sweep(store, { now: Date.now(), fetch: espn });
    expect(result.failed).toBe(1);
    expect(result.voided).toBe(0);
    expect((await store.dueLegGroups(Date.now(), 10)).length).toBe(1);
  });

  it('keeps a missing match open while it may still be played', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const soon = Date.parse(KICKOFF) + 3 * 60 * 60 * 1000;
    const result = await sweep(store, { now: soon, fetch: fakeEspn({ events: [] }) });
    expect(result.groups).toBe(1);
    expect(result.voided).toBe(0);
    expect((await store.dueLegGroups(soon, 10)).length).toBe(1);
  });

  it('does not settle a leg before the match could have ended', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    const espn = fakeEspn(scoreboard('401', 3, 0));
    const soon = Date.parse(KICKOFF) + 60_000;
    const result = await sweep(store, { now: soon, fetch: espn });
    expect(result.groups).toBe(0);
    expect(result.settled).toBe(0);
  });

  it('survives ESPN being down', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    const espn = vi.fn(async () => new Response('nope', { status: 500 }));
    const result = await sweep(store, { now: NOW, fetch: espn });
    expect(result.failed).toBe(1);
    expect(result.settled).toBe(0);
  });

  it('returns verdicts from the cursor it is given', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 1)) });

    const forward = await (await send(store, 'GET', `/settlements?after=${NOW}`, { token: account.token })).json();
    expect(forward.legs).toHaveLength(0);
    expect(forward.cursor).toBe(NOW);
  });

  it('requires the account token to read verdicts', async () => {
    expect((await send(store, 'GET', '/settlements')).status).toBe(401);
    expect((await send(store, 'GET', '/settlements', { token: 'forged' })).status).toBe(401);
  });

  it('runs a manual sweep only with the admin token', async () => {
    const options = { adminToken: 'segredo' };
    expect((await send(store, 'POST', '/settle', { options })).status).toBe(401);
    expect((await send(store, 'POST', '/settle', { token: 'errado', options })).status).toBe(401);

    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(scoreboard('401', 2, 0));
    try {
      await send(store, 'PUT', '/sync', { body: { payload: playedBank(), baseRevision: 1 }, token: account.token });
      const response = await send(store, 'POST', '/settle', { token: 'segredo', options });
      expect(response.status).toBe(200);
      expect((await response.json()).settled).toBe(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('forgets the legs of a deleted account', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 1)) });

    expect((await send(store, 'DELETE', '/account', { token: account.token })).status).toBe(204);
    expect(await store.dueLegGroups(NOW, 10)).toHaveLength(0);
    expect(await store.settledLegs(account.accountId, 0, 10)).toHaveLength(0);
  });

  it('notifies the caller after a sync so a sweep can follow', async () => {
    let after = 0;
    await send(store, 'PUT', '/sync', {
      body: { payload: bank(), baseRevision: 1 },
      token: account.token,
      options: { afterPush: () => (after += 1) },
    });
    expect(after).toBe(1);
  });

  it('writes the leg index only when the pending set changes', async () => {
    const indexed = memoryStore();
    const sync = indexed.syncLegs.bind(indexed);
    const stamp = indexed.setLegFingerprint.bind(indexed);
    let indexWrites = 0;
    let stamps = 0;
    indexed.syncLegs = async (id, legs) => {
      indexWrites += 1;
      return sync(id, legs);
    };
    indexed.setLegFingerprint = async (id, fingerprint) => {
      stamps += 1;
      return stamp(id, fingerprint);
    };

    const owner = await openAccount(indexed);
    const put = (payload, baseRevision) =>
      send(indexed, 'PUT', '/sync', { body: { payload, baseRevision }, token: owner.token });

    let revision = 1;
    for (let round = 1; round <= 3; round += 1) {
      const response = await put(bank(), revision);
      expect(response.status).toBe(200);
      revision = (await response.json()).revision;
    }

    expect(indexWrites).toBe(1);
    expect(stamps).toBe(1);

    const settledBet = { ...pendingBet(), status: 'won', payout: 18, settledAt: 5 };
    await put(bank([settledBet]), revision);
    expect(indexWrites).toBe(2);
    expect(stamps).toBe(2);
  });

  it('accepts the sweep token in the query string for simple schedulers', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: playedBank(), baseRevision: 1 }, token: account.token });
    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(scoreboard('401', 2, 0));
    try {
      const options = { adminToken: 'segredo' };
      expect((await send(store, 'GET', '/settle?token=errado', { options })).status).toBe(401);
      const response = await send(store, 'GET', '/settle?token=segredo', { options });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.ok).toBe(true);
      expect(body.settled).toBe(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('accepts the sweep token in an x-admin-token header', async () => {
    const options = { adminToken: 'segredo' };
    const response = await handleApi(
      new Request('https://betbet.test/api/settle', { method: 'POST', headers: { 'x-admin-token': 'segredo' } }),
      store,
      options,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).ok).toBe(true);
  });
});

describe('heartbeat freshness', () => {
  let store;
  let account;

  beforeEach(async () => {
    store = memoryStore();
    account = await openAccount(store);
  });

  it('confirms the feed only when no group failed', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const refused = await sweep(store, { now: NOW, fetch: down });
    expect(refused.failed).toBe(1);
    expect(await store.lastConfirmed()).toBeNull();

    const good = await sweep(store, { now: NOW + 60_000, fetch: fakeEspn(scoreboard('401', 2, 0)) });
    expect(good.failed).toBe(0);
    expect(await store.lastConfirmed()).toBe(NOW + 60_000);
  });

  it('gives the heartbeat the feed clock and the sweep counts separately', async () => {
    const twoBets = [
      pendingBet([leg({ matchId: '401' })]),
      { ...pendingBet([leg({ matchId: '402' })]), id: 'b-2' },
    ];
    await send(store, 'PUT', '/sync', {
      body: { payload: bank(twoBets), baseRevision: 1 },
      token: account.token,
    });

    await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0)) });
    expect(await store.lastConfirmed()).toBe(NOW);

    // A later sweep runs, but the feed refuses the group still waiting.
    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const failed = await sweep(store, { now: NOW + 60_000, fetch: down });
    const { closed, ...detail } = failed;
    await store.markSweep(NOW + 60_000, { ok: true, trigger: 'test', ...detail });

    const beat = await (await send(store, 'GET', '/heartbeat')).json();
    expect(beat.lastSweepAt).toBe(NOW + 60_000);
    expect(beat.lastConfirmedAt).toBe(NOW);
    expect(beat.lastSweep).toMatchObject({ groups: 1, fetched: 0, failed: 1 });
  });
});

describe('repair of a ticket that never scored', () => {
  it('pays a bet placed before its match once its legs are finally decided', async () => {
    const store = memoryStore();
    const account = await openAccount(store);
    const started = Date.now() - 5 * 60 * 60 * 1000;
    const kickoff = new Date(started).toISOString();
    // Placed an hour before the match, but only indexed now: the referee read
    // that as a bet that arrived after the result and paid it nothing.
    const bet = {
      ...pendingBet([leg({ league: 'ACL', leagueSlug: undefined, kickoff })]),
      placedAt: started - 60 * 60 * 1000,
      status: 'won',
      payout: 18,
      settledAt: Date.now(),
      finalScore: '2-0',
    };
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([bet]), baseRevision: 1 },
      token: account.token,
    });

    const espn = fakeEspn(scoreboard('401', 2, 0, true, kickoff));
    await sweep(store, { now: Date.now(), fetch: espn });
    // It reached the referee after the match, but the bet itself was placed
    // before it, so the repair that runs after a sweep pays it.
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 35, wins: 1, settled: 1 });
    expect((await store.claimScores(account.accountId)).get('b-1')).toBe(35);

    // Running the repair again pays nothing: the claim already carries the XP.
    const again = await repairScores(store, { now: Date.now() });
    expect(again.scored).toBe(0);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 35, wins: 1, settled: 1 });
  });

  it('allows the same hour of slack the referee gives any leg', async () => {
    const store = memoryStore();
    const account = await openAccount(store);
    const started = Date.now() - 5 * 60 * 60 * 1000;
    const kickoff = new Date(started).toISOString();
    const bet = {
      ...pendingBet([leg({ league: 'ACL', leagueSlug: undefined, kickoff })]),
      placedAt: started + 30 * 60 * 1000,
      status: 'won',
      payout: 18,
      settledAt: Date.now(),
      finalScore: '2-0',
    };
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([bet]), baseRevision: 1 },
      token: account.token,
    });

    await sweep(store, { now: Date.now(), fetch: fakeEspn(scoreboard('401', 2, 0, true, kickoff)) });
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 35, wins: 1, settled: 1 });
  });

  it('refuses a bet that only appeared after its match had started', async () => {
    const store = memoryStore();
    const account = await openAccount(store);
    const started = Date.now() - 5 * 60 * 60 * 1000;
    const kickoff = new Date(started).toISOString();
    const bet = {
      ...pendingBet([leg({ league: 'ACL', leagueSlug: undefined, kickoff })]),
      placedAt: Date.now() - 2 * 60 * 60 * 1000,
      status: 'won',
      payout: 18,
      settledAt: Date.now(),
      finalScore: '2-0',
    };
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([bet]), baseRevision: 1 },
      token: account.token,
    });

    await sweep(store, { now: Date.now(), fetch: fakeEspn(scoreboard('401', 2, 0, true, kickoff)) });
    const fixed = await repairScores(store, { now: Date.now() });
    expect(fixed.scored).toBe(0);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });
});
