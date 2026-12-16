import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchFinalScores,
  handleApi,
  indexedLegs,
  memoryStore,
  openVoidNotice,
  sweep,
} from './api.js';

// The XP rule changes on 21 December 2026. These tests check settlement, not
// the date of the rule, so the clock stays in the week before it: the suite
// gives the same result before and after the changeover.
const PINNED = Date.parse('2026-12-09T10:00:00Z');
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(PINNED);
// A leg pushed now is still ahead of its kick-off, and the referee is asked for
// a score hours later.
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
function scoreboard(id, home, away, completed = true, date = KICKOFF, state = completed ? 'post' : 'pre') {
  return {
    events: [
      {
        id,
        date,
        competitions: [
          {
            status: { type: { completed, state } },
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

/** A match the scoreboard lists as being played right now. */
function liveBoard(id, home, away, date = KICKOFF) {
  return scoreboard(id, home, away, false, date, 'in');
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

// The referee starts asking for a score once a match could have ended.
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

  it('knows a match that is under way, and never reads a running score as a final', async () => {
    const started = '2026-01-01T18:00:00.000Z';
    const sheet = await fetchFinalScores(fakeEspn(liveBoard('401', 1, 0, started)), 'por.1', '2026-01-01');
    expect([...sheet.live]).toEqual(['401']);
    expect(sheet.scores.has('401')).toBe(false);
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
    const parsed = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'SCD' })])]));
    expect(parsed[0].league).toBe('esp.copa_del_rey');

    const qualifier = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'UEC' })])]));
    expect(qualifier[0].league).toBe('uefa.euro');
  });

  it('takes a competition that is already a slug', () => {
    const parsed = indexedLegs(bank([pendingBet([leg({ leagueSlug: undefined, league: 'fifa.world' })])]));
    expect(parsed[0].league).toBe('fifa.world');
  });

  it('drops a leg from a competition the ESPN referee cannot read', () => {
    const parsed = indexedLegs(bank([pendingBet([leg({ leagueSlug: 'tur.turkiye_cup', league: 'TUR' })])]));
    expect(parsed).toEqual([]);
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

  it('sends the owner the XP of each closed ticket with the account data', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });

    const pulled = await (await send(store, 'GET', '/sync', { token: account.token })).json();
    expect(pulled.claims).toEqual({ 'b-1': 1.8 });

    const pushed = await (
      await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 2 }, token: account.token })
    ).json();
    expect(pushed.claims).toEqual({ 'b-1': 1.8 });

    const login = await send(store, 'POST', '/login', {
      body: { nickname: account.player.nickname, pin: '1234' },
    });
    expect((await login.json()).claims).toEqual({ 'b-1': 1.8 });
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
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 2 });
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
    expect((await store.accountById(account.accountId)).xp).toBe(1.8);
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
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 1 });

    const third = await sweep(store, { now: NOW + 26 * 60 * 60 * 1000, fetch: espn });
    expect(third.scored).toBe(0);
    expect((await store.accountById(account.accountId)).xp).toBe(0);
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
    // The payment follows the surviving leg, so the notification can say what
    // the ticket paid instead of only that it won.
    expect(result.closed).toEqual([expect.objectContaining({ status: 'won', payout: 18 })]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
  });

  it('annuls a ticket that only reached the server an hour after the kick-off', async () => {
    // Ninety minutes after the whistle the ticket can no longer be graded: the
    // stake comes back and nothing is counted, not even the closed ticket.
    const lateKickoff = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    const lateBet = pendingBet([leg({ kickoff: lateKickoff })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([lateBet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, {
      now: NOW,
      fetch: fakeEspn(scoreboard('401', 2, 0, true, lateKickoff)),
    });
    expect(result).toMatchObject({ settled: 0, voided: 1, scored: 1 });
    // The notification is told what the phone will show: the cause and the stake
    // that came back, never a bare "annulled".
    expect(result.closed).toEqual([
      expect.objectContaining({ status: 'void', reason: 'late', refund: 10 }),
    ]);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });

  it('annuls a ticket placed after its match had started, and returns the stake', async () => {
    // The old build let a bet through on a match already on screen; it is
    // annulled now, so the phone refunds the stake and nothing is counted.
    const bet = { ...pendingBet(), placedAt: Date.parse(KICKOFF) + 30 * 60 * 1000 };
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(result.settled).toBe(0);
    expect(result.voided).toBe(1);
    expect(result.scored).toBe(1);
    expect(result.closed).toEqual([expect.objectContaining({ status: 'void' })]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });

    // The reason reaches the phone with the verdict: it is the whole message of
    // the refund, and without it the app could only say "annulled".
    const verdicts = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(verdicts.legs).toEqual([
      { betId: 'b-1', matchId: '401', status: 'void', score: null, settledAt: NOW, reason: 'placed' },
    ]);
  });

  it('annuls only the ticket placed after the whistle, on a match both tickets share', async () => {
    // One match, one scoreboard, one sweep: the tickets differ only in when they
    // were placed, so the pass must pick the late one and leave the other to be
    // graded by the score.
    const kickoff = Date.parse(KICKOFF);
    const early = { ...pendingBet(), id: 'b-early', placedAt: kickoff - 90 * 60 * 1000 };
    const late = { ...pendingBet(), id: 'b-late', placedAt: kickoff + 10 * 60 * 1000 };
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([early, late]), baseRevision: 1 },
      token: account.token,
    });

    const result = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(result).toMatchObject({ settled: 1, voided: 1 });
    // The late pass closes its ticket before the scoreboard is even asked for one.
    expect(result.closed).toEqual([
      expect.objectContaining({ betId: 'b-late', status: 'void' }),
      expect.objectContaining({ betId: 'b-early', status: 'won' }),
    ]);
    const verdicts = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(verdicts.legs).toHaveLength(2);
    expect(verdicts.legs).toEqual(
      expect.arrayContaining([
        { betId: 'b-early', matchId: '401', status: 'won', score: '2-0', settledAt: NOW, reason: null },
        { betId: 'b-late', matchId: '401', status: 'void', score: null, settledAt: NOW, reason: 'placed' },
      ]),
    );

    // Only the honest ticket counts: the refunded one pays nothing and adds no XP.
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
  });

  it('closes a ticket cashed out before the end once, and pays nothing for it', async () => {
    // A ticket closed early keeps its legs pending on the server, so a late one
    // still goes through the late pass. That close is recorded — but an all-void
    // ticket neither wins nor scores, and the claim stops a later sweep from
    // closing it again.
    const bet = {
      ...pendingBet(),
      placedAt: Date.parse(KICKOFF) + 10 * 60 * 1000,
      status: 'cashed',
      payout: 15,
      settledAt: Date.now(),
    };
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const first = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(first).toMatchObject({ voided: 1, settled: 0, scored: 1 });
    expect(first.closed).toEqual([expect.objectContaining({ betId: 'b-1', status: 'void' })]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
    expect((await store.claimScores(account.accountId)).get('b-1')).toBe(0);

    const again = await sweep(store, { now: NOW + 60 * 1000, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(again).toMatchObject({ voided: 0, settled: 0, scored: 0 });
    expect(again.closed).toEqual([]);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
  });

  it('annuls a multiple as a whole when only one of its legs had started', async () => {
    const bet = {
      ...pendingBet([
        leg({ matchId: '401', kickoff: KICKOFF }),
        leg({ matchId: '402', kickoff: TOMORROW }),
      ]),
      placedAt: Date.parse(KICKOFF) + 30 * 60 * 1000,
    };
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(result.voided).toBe(2);
    expect(result.closed).toEqual([expect.objectContaining({ status: 'void' })]);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void', 'void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });

  it('annuls a ticket placed after kick-off even when its league never answers', async () => {
    // One leg sits in a competition the feed refuses and the other would win the
    // next day: without this pass the ticket would be paid at the odds that ran.
    const bet = {
      ...pendingBet([
        leg({ matchId: '401', kickoff: KICKOFF }),
        leg({ matchId: '402', kickoff: TOMORROW }),
      ]),
      placedAt: Date.parse(KICKOFF) + 30 * 60 * 1000,
    };
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const first = await sweep(store, { now: NOW, fetch: down });
    expect(first.fetched).toBe(0);
    expect(first.voided).toBe(2);
    expect(first.closed).toEqual([expect.objectContaining({ status: 'void' })]);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void', 'void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });

    // The other leg comes in the next day: the ticket has already been refunded
    // and cannot pay at the odds of the selection that survived.
    const second = await sweep(store, {
      now: NOW + 25 * 60 * 60 * 1000,
      fetch: fakeEspn(scoreboard('402', 2, 0, true, TOMORROW)),
    });
    expect(second.scored).toBe(0);
    expect(second.closed).toEqual([]);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });

  it('leaves a ticket placed before kick-off alone when the feed is down', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const result = await sweep(store, { now: NOW, fetch: down });
    expect(result.voided).toBe(0);
    expect(result.closed).toEqual([]);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['pending']);
  });

  it('still pays a bet placed moments before kick-off', async () => {
    const bet = { ...pendingBet(), placedAt: Date.parse(KICKOFF) - 2 * 60 * 1000 };
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(result.settled).toBe(1);
    expect(result.voided).toBe(0);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
  });

  it('annuls a leg that only reached the server long after its match began', async () => {
    // The backup can claim any `placedAt`; the arrival is the server's clock. A
    // ticket written with the result already on screen keeps neither the payout
    // nor the ranking credit, even when the backup says it was placed early.
    const kickoff = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    await send(store, 'PUT', '/sync', { body: { payload: bank([forged]), baseRevision: 1 }, token: account.token });

    const now = Date.now() + 4 * 60 * 60 * 1000;
    const result = await sweep(store, { now, fetch: fakeEspn(scoreboard('401', 2, 0, true, kickoff)) });
    expect(result).toMatchObject({ settled: 0, voided: 1 });
    expect(result.closed).toEqual([expect.objectContaining({ betId: 'b-1', status: 'void' })]);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });

    const verdicts = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(verdicts.legs).toEqual([
      { betId: 'b-1', matchId: '401', status: 'void', score: null, settledAt: now, reason: 'late' },
    ]);
  });

  it('annuls a leg that reaches the server twenty minutes into the match', async () => {
    // A few minutes late is a reconnection; twenty minutes in is a ticket written
    // with the game already running, however early the backup says it was placed.
    const kickoff = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(scoreboard('401', 2, 0, true, kickoff));
    try {
      await send(store, 'PUT', '/sync', { body: { payload: bank([forged]), baseRevision: 1 }, token: account.token });
    } finally {
      globalThis.fetch = original;
    }

    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
  });

  it('annuls a late leg as soon as the scoreboard shows the match under way', async () => {
    // No final score is needed: the scoreboard already says the ball rolled, and
    // the leg only reached the server twenty minutes in.
    const kickoff = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(liveBoard('401', 1, 0, kickoff));
    try {
      await send(store, 'PUT', '/sync', { body: { payload: bank([forged]), baseRevision: 1 }, token: account.token });
    } finally {
      globalThis.fetch = original;
    }

    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
    const verdicts = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(verdicts.legs).toEqual([expect.objectContaining({ betId: 'b-1', status: 'void', score: null })]);
  });

  it('keeps a late arrival open while the scoreboard still shows the match ahead', async () => {
    // The fixture moved later: arriving after the date the backup carries is not
    // arriving after the whistle, so the leg waits for the real start.
    const kickoff = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const later = new Date(Date.now() + 90 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(scoreboard('401', 0, 0, false, later, 'pre'));
    try {
      await send(store, 'PUT', '/sync', { body: { payload: bank([forged]), baseRevision: 1 }, token: account.token });
    } finally {
      globalThis.fetch = original;
    }

    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['pending']);
  });

  it('annuls a late arrival in the sweep while the match is still being played', async () => {
    const kickoff = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('down', { status: 503 }));
    try {
      await send(store, 'PUT', '/sync', { body: { payload: bank([forged]), baseRevision: 1 }, token: account.token });
    } finally {
      globalThis.fetch = original;
    }
    // The push could not ask the scoreboard, and the group is not due for a
    // result yet, so only the late-arrival pass can decide this leg.
    expect(await store.dueLegGroups(Date.now() - 150 * 60 * 1000, 10)).toHaveLength(0);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['pending']);

    const result = await sweep(store, { now: Date.now(), fetch: fakeEspn(liveBoard('401', 0, 1, kickoff)) });
    expect(result.voided).toBe(1);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
  });

  it('annuls a late leg in the sync itself, before any sweep runs', async () => {
    // The match ended hours ago and the backup only arrives now: the push asks
    // the scoreboard and voids the leg, so the phone is not left waiting for a
    // sweep that may never fetch this day again.
    const kickoff = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(scoreboard('401', 2, 0, true, kickoff));
    try {
      await send(store, 'PUT', '/sync', { body: { payload: bank([forged]), baseRevision: 1 }, token: account.token });
    } finally {
      globalThis.fetch = original;
    }

    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });

    const verdicts = await (await send(store, 'GET', '/settlements?after=0', { token: account.token })).json();
    expect(verdicts.legs).toEqual([
      expect.objectContaining({ betId: 'b-1', matchId: '401', status: 'void', score: null }),
    ]);
    // Nothing is left for the sweep: the group would not even be fetched.
    expect(await store.dueLegGroups(Date.now() + 4 * 60 * 60 * 1000, 10)).toHaveLength(0);
  });

  it('leaves a late leg for the sweep when the scoreboard does not answer', async () => {
    const kickoff = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
    const forged = { ...pendingBet([leg({ kickoff })]), placedAt: Date.parse(kickoff) - 30 * 60 * 1000 };
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('down', { status: 503 }));
    try {
      const response = await send(store, 'PUT', '/sync', {
        body: { payload: bank([forged]), baseRevision: 1 },
        token: account.token,
      });
      // The push never fails because the feed did.
      expect(response.status).toBe(200);
    } finally {
      globalThis.fetch = original;
    }

    // Undecided, and still the sweep's group to fetch.
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['pending']);
    expect(await store.dueLegGroups(Date.now() + 60_000, 10)).toHaveLength(1);

    // When the feed answers, the sweep applies the same rule and annuls it.
    const result = await sweep(store, {
      now: Date.now(),
      fetch: fakeEspn(scoreboard('401', 2, 0, true, kickoff)),
    });
    expect(result.voided).toBe(1);
    expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['void']);
  });

  it('leaves a leg that arrived on time alone when it is synced again hours later', async () => {
    // The first push is before kick-off; the second one carries a new ticket,
    // hours later. The old leg keeps its own arrival, so it is not annulled.
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const later = Date.now() + 4 * 60 * 60 * 1000;
    vi.setSystemTime(later);
    try {
      const other = { ...pendingBet([leg({ matchId: '402', kickoff: TOMORROW })]), id: 'b-2' };
      const response = await send(store, 'PUT', '/sync', {
        body: { payload: bank([pendingBet(), other]), baseRevision: 2 },
        token: account.token,
      });
      expect(response.status).toBe(200);
      expect((await store.legsOfBet(account.accountId, 'b-1')).map((row) => row.status)).toEqual(['pending']);
    } finally {
      vi.setSystemTime(PINNED);
    }
  });

  it('pays nothing for a leg the scoreboard never confirmed', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    const later = Date.parse(KICKOFF) + 26 * 60 * 60 * 1000;
    const result = await sweep(store, { now: later, fetch: fakeEspn({ events: [] }) });
    expect(result.voided).toBe(1);
    expect((await store.accountById(account.accountId)).xp).toBe(0);
  });

  it('still pays a bet that arrives inside the offline grace', async () => {
    // The phone lost the network right after the whistle: a few minutes later it
    // still pays, because the grace that governs the verdict has not run out.
    const justOffline = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    const bet = pendingBet([leg({ kickoff: justOffline })]);
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: account.token });

    const result = await sweep(store, {
      now: Date.now() + 3 * 60 * 60 * 1000,
      fetch: fakeEspn(scoreboard('401', 2, 0, true, justOffline)),
    });
    expect(result).toMatchObject({ voided: 0, settled: 1, scored: 1 });
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
  });

  it('keeps the moment a leg first arrived, so a later sync cannot move it', async () => {
    const seen = { betId: 'b-1', matchId: '401', league: 'por.1', market: 'home', kickoff: Date.parse(KICKOFF), day: '2026-11-26' };
    await store.syncLegs(account.accountId, [seen], 1000);
    await store.syncLegs(account.accountId, [seen, { ...seen, matchId: '402' }], 2000);
    await store.syncLegs(account.accountId, [seen], 3000);
    // The matchId comes back with the row: a ticket's price is read per match.
    expect(await store.legsOfBet(account.accountId, 'b-1')).toEqual([
      { matchId: '401', status: 'pending', kickoff: Date.parse(KICKOFF), realKickoff: null, indexedAt: 1000, placedAt: 0, reason: null },
      { matchId: '402', status: 'pending', kickoff: Date.parse(KICKOFF), realKickoff: null, indexedAt: 2000, placedAt: 0, reason: null },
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
    expect(legs.legs).toEqual([
      { betId: 'b-1', matchId: '401', status: 'void', score: null, settledAt: NOW, reason: 'postponed' },
    ]);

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

  it('does not ask for a score before the match could have ended', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    const espn = fakeEspn(scoreboard('401', 3, 0));
    const soon = Date.parse(KICKOFF) + 60_000;
    const result = await sweep(store, { now: soon, fetch: espn });
    expect(result.groups).toBe(0);
    expect(result.settled).toBe(0);
    expect(espn).not.toHaveBeenCalled();
  });

  it('asks for the score once the match could have ended', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
    const espn = fakeEspn(scoreboard('401', 3, 0));
    const later = Date.parse(KICKOFF) + 95 * 60_000;
    const result = await sweep(store, { now: later, fetch: espn });
    expect(result.groups).toBe(1);
    expect(result.settled).toBe(1);
  });

  // The scoreboard does not always carry the real kick-off. The referee then
  // reads the bet against the kick-off the app itself closed betting on, so a
  // bet placed before the whistle keeps its XP.
  it('credits a bet placed before kick-off when the scoreboard has no start', async () => {
    const kickoff = Date.parse(KICKOFF);
    const bet = { ...pendingBet([leg()]), placedAt: kickoff - 5 * 60 * 1000 };
    const player = await openAccount(store, bank([bet]));
    // Registering stores the bank; the legs are indexed by the next push.
    await send(store, 'PUT', '/sync', { body: { payload: bank([bet]), baseRevision: 1 }, token: player.token });
    // A finished match whose event carries no date: no real start to compare.
    const espn = fakeEspn(scoreboard('401', 2, 0, true, null));

    const result = await sweep(store, { now: NOW, fetch: espn });
    expect(result.closed).toEqual([expect.objectContaining({ status: 'won' })]);
    expect(await store.accountById(player.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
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

  it('lists the tickets the old build paid after the whistle, and writes nothing', async () => {
    const options = { adminToken: 'segredo' };
    const kickoff = Date.parse(KICKOFF);
    const late = { ...pendingBet(), id: 'b-late', status: 'won', payout: 20, settledAt: Date.now(), placedAt: kickoff + 10 * 60 * 1000 };
    const honest = { ...pendingBet(), id: 'b-early', status: 'won', payout: 20, settledAt: Date.now(), placedAt: kickoff - 60 * 60 * 1000 };
    const paid = await openAccount(store, bank([late, honest]));
    // As the build that let the bet through left it: closed, and its XP paid.
    for (const id of ['b-late', 'b-early']) {
      await store.claimTicket(paid.accountId, id, NOW);
      await store.addScore(paid.accountId, { xp: 1.8, wins: 1, settled: 1 });
      await store.setClaimScore(paid.accountId, id, 1.8);
    }

    expect((await send(store, 'GET', '/admin/late-settled', { options })).status).toBe(401);
    expect((await send(store, 'GET', '/admin/late-settled', { token: 'errado', options })).status).toBe(401);

    const before = await store.accountById(paid.accountId);
    const snapshot = { xp: before.xp, wins: before.wins, settled: before.settled, payload: before.payload };
    const response = await send(store, 'GET', '/admin/late-settled', { token: 'segredo', options });
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({ tickets: 1, scanned: 2, xp: 1.8, paid: 20 });
    expect(report.list).toEqual([
      expect.objectContaining({ betId: 'b-late', status: 'won', lateByMin: 10, stake: 10, payout: 20, xp: 1.8, ledger: null }),
    ]);
    // Reading is all it does: the ticket, the XP and the counters are untouched.
    expect(await store.accountById(paid.accountId)).toMatchObject(snapshot);
    expect((await store.claimScores(paid.accountId)).get('b-late')).toBe(1.8);
  });

  it('lists the paid tickets the referee annulled, and writes nothing', async () => {
    const options = { adminToken: 'segredo' };
    const paid = await openAccount(store, bank([{ ...pendingBet(), status: 'won', payout: 20, settledAt: Date.now() }]));
    const honest = await openAccount(
      store,
      bank([{ ...pendingBet([leg({ matchId: '402' })]), id: 'b-honest', status: 'won', payout: 20, settledAt: Date.now() }]),
    );
    // The push that indexes each backup: the payloads are the same ones opened.
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([{ ...pendingBet(), status: 'won', payout: 20, settledAt: Date.now() }]), baseRevision: 1 },
      token: paid.token,
    });
    await send(store, 'PUT', '/sync', {
      body: {
        payload: bank([
          { ...pendingBet([leg({ matchId: '402' })]), id: 'b-honest', status: 'won', payout: 20, settledAt: Date.now() },
        ]),
        baseRevision: 1,
      },
      token: honest.token,
    });

    // The referee annuls one leg of the first ticket; the other stays a real win.
    await store.settleLeg({ accountId: paid.accountId, betId: 'b-1', matchId: '401', status: 'void', score: null, now: NOW, realKickoff: null });
    await store.settleLeg({
      accountId: honest.accountId,
      betId: 'b-honest',
      matchId: '402',
      status: 'won',
      score: '2-0',
      now: NOW,
      realKickoff: Date.parse(KICKOFF),
    });

    expect((await send(store, 'GET', '/admin/arrival-paid', { options })).status).toBe(401);
    expect((await send(store, 'GET', '/admin/arrival-paid', { token: 'errado', options })).status).toBe(401);

    const before = await store.accountById(paid.accountId);
    const response = await send(store, 'GET', '/admin/arrival-paid', { token: 'segredo', options });
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({ tickets: 1, accounts: 1, stake: 10, payout: 20, takeBack: 10, refund: 0 });
    expect(report.list).toEqual([
      expect.objectContaining({ betId: 'b-1', status: 'won', payout: 20, legs: 1, ledger: ['void'], xp: null }),
    ]);
    // Reading is all it does: the backup is untouched.
    expect(await store.accountById(paid.accountId)).toMatchObject({ payload: before.payload, xp: before.xp });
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

  it('rejects the sweep token in the query string and accepts it in a header', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: playedBank(), baseRevision: 1 }, token: account.token });
    const original = globalThis.fetch;
    globalThis.fetch = fakeEspn(scoreboard('401', 2, 0));
    try {
      const options = { adminToken: 'segredo' };
      expect((await send(store, 'GET', '/settle?token=errado', { options })).status).toBe(401);
      expect((await send(store, 'GET', '/settle?token=segredo', { options })).status).toBe(401);
      // The rejected attempts leave the leg pending, so the header call settles it.
      const response = await send(store, 'GET', '/settle', { options, token: 'segredo' });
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

  it('exposes a public scheduler status for external monitors', async () => {
    const missing = await send(store, 'GET', '/scheduler/status');
    expect(missing.status).toBe(503);
    expect((await missing.json()).stale).toBe(true);

    const fallback = memoryStore();
    await fallback.markSweep(Date.now(), { ok: true, trigger: 'scheduler', groups: 0, fetched: 0, failed: 0 });
    const fallbackReply = await send(fallback, 'GET', '/scheduler/status');
    expect(fallbackReply.status).toBe(200);
    // A store that cannot count the feed's writes says so with null.
    const fallbackBody = await fallbackReply.json();
    expect(fallbackBody.feedWritesToday).toBeNull();
    expect(fallbackBody.feedWriteStep).toBeNull();

    // The same number the write guard reads: the day's rows plus the live
    // board's since the day opened.
    store.feedSpend = async () => ({ dayTotal: 2000, liveTotal: 900, liveBase: 100 });
    await store.markSchedulerPing(Date.now());
    const fresh = await send(store, 'GET', '/scheduler/status');
    expect(fresh.status).toBe(200);
    const body = await fresh.json();
    expect(body.ok).toBe(true);
    expect(body.stale).toBe(false);
    // 2 800 of 3 200 is past 85%: the day is at the hard step.
    expect(body.feedWritesToday).toBe(2800);
    expect(body.feedWriteStep).toBe('limitado');
    expect(body.feedTraffic).toMatchObject({ httpCalls: expect.any(Number), alert: expect.any(Boolean) });

    // Twenty minutes without a sweep or a ping is the feed window: 503.
    await store.markSchedulerPing(Date.now() - 20 * 60_000);
    expect((await send(store, 'GET', '/scheduler/status')).status).toBe(503);

    // A sweep keeps the public status green while the GitHub ping is hours old:
    // the 503 is about the feed, and `schedulerStale` carries the GitHub gap.
    await store.markSchedulerPing(Date.now() - 200 * 60_000);
    await store.markSweep(Date.now(), { ok: true, trigger: 'scheduler-cron', groups: 0, fetched: 0, failed: 0 });
    const swept = await send(store, 'GET', '/scheduler/status');
    expect(swept.status).toBe(200);
    const sweptBody = await swept.json();
    expect(sweptBody.stale).toBe(false);
    expect(sweptBody.schedulerStale).toBe(true);
  });

  it('keeps the external cron ticks apart from the GitHub schedule', async () => {
    const cronStore = memoryStore();
    const asked = [];
    const tickOption = async (source) => {
      asked.push(source);
      await cronStore.markSchedulerPing(Date.now(), source);
      return null;
    };

    // A: the cron path is closed too, and with no secret configured at all it
    // stays closed: an anonymous call never sweeps.
    expect((await send(cronStore, 'GET', '/tick?source=cron')).status).toBe(401);
    expect(asked).toEqual([]);

    const cronOptions = { cronToken: 'cron-segredo', tick: tickOption };
    expect((await send(cronStore, 'GET', '/tick?source=cron', { options: cronOptions })).status).toBe(401);

    const viaCron = await send(cronStore, 'GET', '/tick?source=cron', {
      token: 'cron-segredo',
      options: cronOptions,
    });
    expect(viaCron.status).toBe(200);
    expect((await viaCron.json()).source).toBe('cron');

    // The secrets are separate: only CRON_TOKEN opens the cron path. Neither the
    // GitHub token nor the admin token does, so a leaked one cannot sweep here.
    for (const [token, extra] of [
      ['segredo', { tickToken: 'segredo' }],
      ['admin-segredo', { adminToken: 'admin-segredo' }],
    ]) {
      const otherSecretOnCron = await send(cronStore, 'GET', '/tick?source=cron', {
        token,
        options: { ...cronOptions, ...extra },
      });
      expect(otherSecretOnCron.status).toBe(401);
    }

    // With CRON_TOKEN missing the path stays closed, even with both of the other
    // secrets configured.
    const noCronSecret = await send(cronStore, 'GET', '/tick?source=cron', {
      token: 'segredo',
      options: { tickToken: 'segredo', adminToken: 'admin-segredo', tick: tickOption },
    });
    expect(noCronSecret.status).toBe(401);
    expect(asked).toEqual(['cron']);

    // B: the primary (GitHub) ping is privileged. An unauthenticated call
    // must not be able to move it and blind the watchdog.
    const options = { tickToken: 'segredo', cronToken: 'cron-segredo', tick: tickOption };
    const unauth = await send(cronStore, 'GET', '/tick', { options: { tick: tickOption } });
    expect(unauth.status).toBe(401);

    // A cron that keeps sweeping keeps the feed healthy, but must not clear the
    // GitHub signal: the public status goes green while `schedulerStale` stays
    // true, so a dead GitHub schedule is still readable.
    const cronOnly = await send(cronStore, 'GET', '/scheduler/status');
    expect(cronOnly.status).toBe(200);
    const cronOnlyBody = await cronOnly.json();
    expect(cronOnlyBody.stale).toBe(false);
    expect(cronOnlyBody.schedulerStale).toBe(true);
    expect(cronOnlyBody.lastSchedulerAt).toBeNull();
    expect(cronOnlyBody.cronStale).toBe(false);
    expect(cronOnlyBody.lastCronAt).toBeGreaterThan(0);

    const viaGithub = await send(cronStore, 'GET', '/tick', { token: 'segredo', options });
    expect((await viaGithub.json()).source).toBe('primary');
    expect(asked).toEqual(['cron', 'primary']);

    const both = await send(cronStore, 'GET', '/scheduler/status');
    expect(both.status).toBe(200);
    const bothBody = await both.json();
    expect(bothBody.stale).toBe(false);
    expect(bothBody.schedulerStale).toBe(false);
    expect(bothBody.cronStale).toBe(false);
  });

  it('fails the scheduler status when the last sweep failed', async () => {
    await store.markSchedulerPing(Date.now());
    await store.markSweep(Date.now(), { ok: false, trigger: 'scheduler', error: 'ESPN em baixo' });

    const failed = await send(store, 'GET', '/scheduler/status');
    expect(failed.status).toBe(503);
    const body = await failed.json();
    expect(body.ok).toBe(false);
    expect(body.stale).toBe(false);
    expect(body.sweepFailed).toBe(true);
    expect(body.lastSweepOk).toBe(false);
    expect(body.lastSweepError).toBe('ESPN em baixo');

    await store.markSweep(Date.now(), { ok: true, trigger: 'scheduler', groups: 0, fetched: 0, failed: 0 });
    expect((await send(store, 'GET', '/scheduler/status')).status).toBe(200);
  });

  it('fails the scheduler status when a sweep never finished', async () => {
    const now = Date.now();
    await store.markSchedulerPing(now);
    await store.markSweep(now - 6 * 60_000, { ok: true, trigger: 'scheduler', running: true });

    const stuck = await send(store, 'GET', '/scheduler/status');
    expect(stuck.status).toBe(503);
    const body = await stuck.json();
    expect(body.ok).toBe(false);
    expect(body.stale).toBe(false);
    expect(body.sweepFailed).toBe(true);
    expect(body.lastSweepStuck).toBe(true);
  });

  it('closes a won ticket with the stake and odds of the first sync, not later edits', async () => {
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });

    // The phone edits the same ticket to a huge stake and odd, then syncs it.
    const inflated = {
      ...pendingBet(),
      odds: 50,
      stake: 1000,
      potential: 50000,
      legs: [leg({ odds: 50 })],
    };
    const pushed = await send(store, 'PUT', '/sync', {
      body: { payload: bank([inflated]), baseRevision: 2 },
      token: account.token,
    });
    expect(pushed.status).toBe(200);

    const result = await sweep(store, { now: NOW, fetch: fakeEspn(scoreboard('401', 2, 0, true, KICKOFF)) });
    expect(result).toMatchObject({ settled: 1, voided: 0, scored: 1 });
    // Before the profit week: (10 × 1,8) / 10 = 1,8, not (1000 × 50) / 10.
    expect(await store.accountById(account.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
    expect((await store.claimScores(account.accountId)).get('b-1')).toBe(1.8);
  });

  it('names the payout and refund of a close from the first sync, not later edits', async () => {
    const voidBet = { ...pendingBet([leg({ matchId: '402', market: 'over25' })]), id: 'b-void' };
    // First sync with the honest values: stake 10, odd 1,8 on both tickets.
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([pendingBet(), voidBet]), baseRevision: 1 },
      token: account.token,
    });

    // The phone edits both tickets to a huge stake and odd, then syncs them.
    const edit = (bet, matchId, market) => ({
      ...bet,
      odds: 50,
      stake: 1000,
      potential: 50000,
      legs: [leg({ matchId, market, odds: 50 })],
    });
    const pushed = await send(store, 'PUT', '/sync', {
      body: {
        payload: bank([edit(pendingBet(), '401', 'home'), edit(voidBet, '402', 'over25')]),
        baseRevision: 2,
      },
      token: account.token,
    });
    expect(pushed.status).toBe(200);

    const board = {
      events: [
        scoreboard('401', 2, 0, true, KICKOFF).events[0],
        annulledBoard('402').events[0],
      ],
    };
    const result = await sweep(store, { now: NOW, fetch: fakeEspn(board) });
    const won = result.closed.find((ticket) => ticket.betId === 'b-1');
    const refunded = result.closed.find((ticket) => ticket.betId === 'b-void');
    // Payout: 10 × 1,8 = 18, not 1000 × 50. Refund: the stake 10, not 1000.
    expect(won).toMatchObject({ status: 'won', payout: 18 });
    expect(refunded).toMatchObject({ status: 'void', refund: 10 });
  });

  it('counts a close by the server arrival, not the placedAt of the backup', async () => {
    const fresh = memoryStore();
    // The match really started at 10:00. The phone says the bet was placed at
    // 10:20, but the server first received it at 10:00, inside the grace.
    const realStart = AT;
    const bet = { ...pendingBet([leg()]), placedAt: Date.parse(KICKOFF) - 10 * 60 * 1000 };
    const player = await openAccount(fresh, bank([bet]));
    await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([bet]), baseRevision: 1 },
      token: player.token,
    });

    const result = await sweep(fresh, {
      now: NOW,
      fetch: fakeEspn(scoreboard('401', 2, 0, true, realStart)),
    });
    expect(result.closed).toEqual([expect.objectContaining({ betId: 'b-1', status: 'won', payout: 18 })]);
    expect(await fresh.accountById(player.accountId)).toMatchObject({ xp: 1.8, wins: 1, settled: 1 });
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

/**
 * A multiple that loses a leg but is still waiting on the others is not a
 * closed ticket: it is a ticket whose price just changed, and the phone is
 * showing the old one.
 */
describe('open multiple re-priced by an annulled leg', () => {
  let store;
  let account;

  const multiple = (legs) => ({
    ...pendingBet(legs),
    id: 'b-multi',
    type: 'multiple',
    odds: 3,
  });

  beforeEach(async () => {
    store = memoryStore();
    account = await openAccount(store);
  });

  async function sync(bets) {
    await send(store, 'PUT', '/sync', {
      body: { payload: bank(bets), baseRevision: 1 },
      token: account.token,
    });
  }

  it('names the new odds and the cause of the annulled leg', async () => {
    await sync([
      multiple([leg({ matchId: '401', odds: 2 }), leg({ matchId: '402', odds: 1.5, market: 'over25' })]),
    ]);
    await store.settleLeg({
      accountId: account.accountId,
      betId: 'b-multi',
      matchId: '402',
      status: 'void',
      score: null,
      now: Date.now(),
      realKickoff: null,
      reason: 'postponed',
    });

    expect(await openVoidNotice(store, { accountId: account.accountId, betId: 'b-multi' })).toEqual({
      accountId: account.accountId,
      betId: 'b-multi',
      odds: 2,
      cause: 'postponed',
    });
  });

  it('reads the new odds from the first sync, not from a later backup', async () => {
    await sync([
      multiple([leg({ matchId: '401', odds: 2 }), leg({ matchId: '402', odds: 1.5, market: 'over25' })]),
    ]);
    // The phone inflates the multiple and both legs, then syncs it again.
    const pushed = await send(store, 'PUT', '/sync', {
      body: {
        payload: bank([
          {
            ...multiple([
              leg({ matchId: '401', odds: 50 }),
              leg({ matchId: '402', odds: 50, market: 'over25' }),
            ]),
            odds: 2500,
          },
        ]),
        baseRevision: 2,
      },
      token: account.token,
    });
    expect(pushed.status).toBe(200);
    await store.settleLeg({
      accountId: account.accountId,
      betId: 'b-multi',
      matchId: '402',
      status: 'void',
      score: null,
      now: Date.now(),
      realKickoff: null,
      reason: 'postponed',
    });

    expect(await openVoidNotice(store, { accountId: account.accountId, betId: 'b-multi' })).toEqual({
      accountId: account.accountId,
      betId: 'b-multi',
      odds: 2,
      cause: 'postponed',
    });
  });

  it('tells the player on the sweep, through the push config it was given', async () => {
    await sync([
      multiple([leg({ matchId: '401', odds: 2 }), leg({ matchId: '402', odds: 1.5, market: 'over25' })]),
    ]);
    // No device registered: what matters is that the notice was built and that
    // delivery was attempted, not the bytes (messageForOpenVoid covers those).
    store.pushSubsFor = vi.fn(async () => []);
    const board = {
      events: [scoreboard('401', 1, 0, false).events[0], annulledBoard('402').events[0]],
    };

    const result = await sweep(store, {
      now: NOW,
      fetch: fakeEspn(board),
      // Outside the quiet window, whatever hour this suite runs at.
      quiet: false,
      push: { publicKey: 'k', subject: 'https://betbet.example', privateJwk: { d: '1', x: '2', y: '3' } },
    });

    expect(result).toMatchObject({ voided: 1, settled: 0 });
    expect(store.pushSubsFor).toHaveBeenCalledWith(account.accountId);
  });

  it('keeps the news until the morning instead of waking a phone at night', async () => {
    await sync([
      multiple([leg({ matchId: '401', odds: 2 }), leg({ matchId: '402', odds: 1.5, market: 'over25' })]),
    ]);
    store.pushSubsFor = vi.fn(async () => []);
    const push = { publicKey: 'k', subject: 'https://betbet.example', privateJwk: { d: '1', x: '2', y: '3' } };
    const board = {
      events: [scoreboard('401', 1, 0, false).events[0], annulledBoard('402').events[0]],
    };

    const night = await sweep(store, { now: NOW, fetch: fakeEspn(board), quiet: true, push });
    expect(night).toMatchObject({ voided: 1 });
    expect(store.pushSubsFor).not.toHaveBeenCalled();
    expect(await store.queuedPushes(10)).toMatchObject([
      { accountId: account.accountId, kind: 'open-void' },
    ]);

    // The first sweep of the morning tells it, once, and empties the queue.
    const morning = await sweep(store, {
      now: NOW + 60_000,
      fetch: fakeEspn({ events: [] }),
      quiet: false,
      push,
    });
    expect(morning.voided).toBe(0);
    expect(store.pushSubsFor).toHaveBeenCalledWith(account.accountId);
    expect(await store.queuedPushes(10)).toEqual([]);
  });

  it('stays quiet for a single, and for a ticket with nothing left to wait for', async () => {
    await sync([pendingBet()]);
    expect(await openVoidNotice(store, { accountId: account.accountId, betId: 'b-1' })).toBeNull();

    // Both legs decided: the normal result notification covers it instead.
    await sync([
      multiple([leg({ matchId: '401', odds: 2 }), leg({ matchId: '402', odds: 1.5, market: 'over25' })]),
    ]);
    for (const [matchId, status] of [
      ['401', 'won'],
      ['402', 'void'],
    ]) {
      await store.settleLeg({
        accountId: account.accountId,
        betId: 'b-multi',
        matchId,
        status,
        score: null,
        now: Date.now(),
        realKickoff: null,
      });
    }
    expect(await openVoidNotice(store, { accountId: account.accountId, betId: 'b-multi' })).toBeNull();
  });
});

describe('kick-off warning', () => {
  let store;
  let account;
  const PUSH = { publicKey: 'k', subject: 'https://betbet.example', privateJwk: { d: '1', x: '2', y: '3' } };

  beforeEach(async () => {
    store = memoryStore();
    account = await openAccount(store);
  });

  it('warns once, twenty minutes before an open ticket starts', async () => {
    const soon = new Date(NOW + 10 * 60 * 1000).toISOString();
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([pendingBet([leg({ kickoff: soon })])]), baseRevision: 1 },
      token: account.token,
    });
    store.pushSubsFor = vi.fn(async () => []);

    const first = await sweep(store, { now: NOW, quiet: false, push: PUSH, fetch: fakeEspn({ events: [] }) });
    expect(first.settled).toBe(0);
    expect(store.pushSubsFor).toHaveBeenCalledWith(account.accountId);
    // The row went through the queue and was cleared by the same run.
    expect(await store.queuedPushes(10)).toEqual([]);

    // Five minutes later the same ticket is not told again.
    store.pushSubsFor.mockClear();
    await sweep(store, { now: NOW + 5 * 60 * 1000, quiet: false, push: PUSH, fetch: fakeEspn({ events: [] }) });
    expect(store.pushSubsFor).not.toHaveBeenCalled();
  });

  it('says nothing at night, and nothing for a match still far away', async () => {
    const tomorrow = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([pendingBet([leg({ kickoff: tomorrow })])]), baseRevision: 1 },
      token: account.token,
    });
    store.pushSubsFor = vi.fn(async () => []);

    await sweep(store, { now: NOW, quiet: false, push: PUSH, fetch: fakeEspn({ events: [] }) });
    expect(store.pushSubsFor).not.toHaveBeenCalled();

    const night = Date.parse('2026-12-09T23:45:00Z');
    await sweep(store, { now: night, quiet: true, push: PUSH, fetch: fakeEspn({ events: [] }) });
    expect(store.pushSubsFor).not.toHaveBeenCalled();
  });
});
