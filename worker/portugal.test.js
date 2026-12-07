import { beforeEach, describe, expect, it } from 'vitest';
import { parseEvent, buildMarkets } from '../src/lib/espn';
import {
  PORTUGAL_LEAGUES,
  fetchPortugalEvents,
  handlePortugalFeed,
  modelOdds,
  portugalSeason,
  resetPortugalCache,
  trimPortugalEvent,
} from './portugal.js';

const LEAGUE = PORTUGAL_LEAGUES[0];
const T0 = Date.parse('2026-12-07T12:00:00Z');
const decimal = (american) => (american > 0 ? 1 + american / 100 : 1 - 100 / american);
const ok = (body) => ({ ok: true, json: async () => body });

const TABLE = [
  {
    team_id: 1,
    external_id: '10',
    team_name: 'Casa',
    played: 10,
    total_goals_for: 30,
    total_goals_against: 5,
    home_goals_for: 18,
    away_goals_for: 12,
  },
  {
    team_id: 2,
    external_id: '20',
    team_name: 'Fora',
    played: 10,
    total_goals_for: 5,
    total_goals_against: 25,
    home_goals_for: 3,
    away_goals_for: 2,
  },
];

function fixture(overrides = {}) {
  return {
    fixtureCode: '21102',
    matchweekNumber: 11,
    fixtureNumber: 2,
    matchDate: '2026-12-07T18:00:00Z',
    fixtureStateTypeId: 0,
    fixtureSubStateTypeId: 0,
    homeTeam: { id: 1, external_id: '10', name: 'Casa', fullName: 'Casa FC', abbreviation: 'CAS' },
    awayTeam: { id: 2, external_id: '20', name: 'Fora', fullName: 'Fora FC', abbreviation: 'FOR' },
    homeTeamGoals: 0,
    awayTeamGoals: 0,
    ...overrides,
  };
}

function memoryStore() {
  const days = new Map();
  return {
    writes: 0,
    async read(day) {
      return days.get(day) ?? { at: 0, leagues: {} };
    },
    async write(day, entries) {
      this.writes += 1;
      const current = days.get(day) ?? { at: 0, leagues: {} };
      const at = Math.max(current.at, ...Object.values(entries).map((entry) => entry.at));
      days.set(day, { at, leagues: { ...current.leagues, ...entries } });
    },
  };
}

function board({ fail = () => false } = {}) {
  const calls = [];
  const impl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (fail(href)) throw new Error('Liga Portugal indisponível');
    if (href.includes('/v2/competition/standings')) return ok({ standingsTable: TABLE });
    if (href.includes('/v1/calendar/matches/month/')) {
      const competition = new URL(href).searchParams.get('competition');
      const fixtures = competition === 'ligaportugalmeusuper' ? [fixture()] : [];
      return ok([{ date: '2026-12-07', fixtures }]);
    }
    throw new Error(`pedido inesperado: ${href}`);
  };
  return { calls, impl };
}

beforeEach(() => {
  resetPortugalCache();
});

describe('portugalSeason', () => {
  it('uses the season that starts in August', () => {
    expect(portugalSeason('20261207')).toBe('20262027');
    expect(portugalSeason('20270115')).toBe('20262027');
    expect(portugalSeason('20260630')).toBe('20252026');
  });

  it('refuses a day it cannot read', () => {
    expect(portugalSeason('2026')).toBeNull();
    expect(portugalSeason('20261301')).toBeNull();
  });
});

describe('modelOdds', () => {
  it('prices a neutral match with a three-way and a 2.5 line', () => {
    const odds = modelOdds({ name: 'Casa' }, { name: 'Fora' });

    expect(decimal(odds.moneyline.home.close.odds)).toBeGreaterThan(1);
    expect(decimal(odds.moneyline.draw.close.odds)).toBeGreaterThan(1);
    expect(decimal(odds.moneyline.away.close.odds)).toBeGreaterThan(1);
    expect(odds.total.over.close.line).toBe(2.5);
    expect(odds.total.under.close.line).toBe(2.5);
    expect(odds.provider.name).toBe('MODELO');
  });

  it('makes the stronger attack the favourite without ever pricing below even money', () => {
    const standing = {
      table: new Map(TABLE.map((row) => [row.external_id, {
        played: row.played,
        goalsFor: row.total_goals_for,
        goalsAgainst: row.total_goals_against,
      }])),
      average: 1.75,
      homeAverage: 1.8,
      awayAverage: 0.2,
    };
    const odds = modelOdds(TABLE[0], TABLE[1], standing);
    const home = decimal(odds.moneyline.home.close.odds);
    const away = decimal(odds.moneyline.away.close.odds);

    expect(home).toBeLessThan(away);
    expect(home).toBeGreaterThanOrEqual(1.01);
    expect(decimal(odds.total.over.close.odds)).toBeGreaterThanOrEqual(1.01);
  });
});

describe('trimPortugalEvent', () => {
  it('maps a future fixture to the same contract the app reads from ESPN', () => {
    const match = parseEvent(trimPortugalEvent(fixture(), LEAGUE, undefined, T0), LEAGUE);

    expect(match.id).toBe('pt-21102');
    expect(match.league).toBe('por.2');
    expect(match.leagueAbbr).toBe('POR2');
    expect(match.state).toBe('pre');
    expect(match.kickoff).toBe('2026-12-07T18:00:00Z');
    // Liga Portugal 2 is priced by the bookmakers now: without a quote there is
    // no market, rather than the model's guess.
    expect(match.raw).toBeNull();
  });

  it('carries the live score and the minute', () => {
    const event = trimPortugalEvent(
      fixture({
        fixtureStateTypeId: 3,
        fixtureSubStateTypeId: 4,
        homeTeamGoals: 1,
        awayTeamGoals: 0,
        liveHomeTeamGoals: 2,
      }),
      LEAGUE,
      undefined,
      Date.parse('2026-12-07T18:30:00Z'),
    );
    const match = parseEvent(event, LEAGUE);

    expect(match.state).toBe('in');
    expect(match.minute).toBe(30);
    expect(match.home.score).toBe(2);
    expect(match.away.score).toBe(0);
    expect(match.clockText).toBe("30'");
  });

  it('keeps the final score after the whistle', () => {
    const event = trimPortugalEvent(
      fixture({ fixtureStateTypeId: 5, fixtureSubStateTypeId: 11, homeTeamGoals: 2, awayTeamGoals: 1 }),
      LEAGUE,
    );
    const match = parseEvent(event, LEAGUE);

    expect(match.state).toBe('post');
    expect(match.home.score).toBe(2);
    expect(match.away.score).toBe(1);
    expect(match.postponed).toBe(false);
  });

  it('annuls a postponed or cancelled fixture instead of reading 0-0', () => {
    const postponed = parseEvent(
      trimPortugalEvent(fixture({ fixtureSubStateTypeId: 14 }), LEAGUE),
      LEAGUE,
    );
    const cancelled = parseEvent(
      trimPortugalEvent(fixture({ fixtureSubStateTypeId: 15 }), LEAGUE),
      LEAGUE,
    );

    expect(postponed.postponed).toBe(true);
    expect(postponed.home.score).toBeNull();
    expect(cancelled.postponed).toBe(true);
    expect(cancelled.home.score).toBeNull();
  });

  it('shows a model market as derived, with no value edge', () => {
    // The Taça da Liga has no bookmaker page, so this is where the model still
    // prices a match.
    const cup = PORTUGAL_LEAGUES[1];
    const match = parseEvent(trimPortugalEvent(fixture(), cup, undefined, T0), cup);
    const markets = buildMarkets(match, T0);

    expect(markets.oneXtwo).toBe('DERIVADO');
    expect(markets.totals).toBe('DERIVADO');
    expect(markets.value).toEqual({});
  });

  it('leaves a fixture without a quote out of the market entirely', () => {
    const match = parseEvent(trimPortugalEvent(fixture(), LEAGUE, undefined, T0), LEAGUE);
    const markets = buildMarkets(match, T0);

    expect(markets.accepting).toBe(false);
    expect(markets.closedReason).toBe('Sem mercado');
  });
});

describe('fetchPortugalEvents', () => {
  it('asks the month and the table, and keeps only that day', async () => {
    const feed = board();
    const events = await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0);

    expect(events).toHaveLength(1);
    expect(events[0].id).toBe('pt-21102');
    expect(feed.calls.some((url) => url.includes('/month/12?season=20262027&competition=ligaportugalmeusuper'))).toBe(true);
    expect(feed.calls.filter((url) => url.includes('/v2/competition/standings'))).toHaveLength(1);
  });

  it('reuses the table for an hour', async () => {
    const feed = board();
    await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0);
    await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0 + 5 * 60 * 1000);

    expect(feed.calls.filter((url) => url.includes('/v2/competition/standings'))).toHaveLength(1);
    expect(feed.calls.filter((url) => url.includes('/v1/calendar/'))).toHaveLength(2);
  });
});

describe('handlePortugalFeed', () => {
  it('answers both competitions and keeps them in the store', async () => {
    const store = memoryStore();
    const feed = board();
    const request = new Request('https://betbet.example/api/portugal?day=20261207');

    const response = await handlePortugalFeed(request, {}, { store, fetchImpl: feed.impl, now: T0 });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.leagues['por.2']).toHaveLength(1);
    expect(body.leagues['por.taca.liga']).toHaveLength(0);
    expect(body.missing).toEqual([]);
    expect(body.stale).toBe(false);
    expect(store.writes).toBeGreaterThan(0);
  });

  it('answers a cold day from the store without asking again inside the TTL', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=20261207'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    const body = await (await ask(T0 + 5000)).json();

    expect(feed.calls).toHaveLength(calls);
    expect(body.leagues['por.2']).toHaveLength(1);
  });

  it('refreshes a day once the ten minutes are up', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=20261207'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    await ask(T0 + 11 * 60 * 1000);

    expect(feed.calls.length).toBeGreaterThan(calls);
    expect(feed.calls.filter((url) => url.includes('/v2/competition/standings'))).toHaveLength(1);
  });

  it('keeps the last board, flagged stale, when the provider is down', async () => {
    const store = memoryStore();
    let down = false;
    const feed = board({ fail: () => down });
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=20261207'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    down = true;
    const body = await (await ask(T0 + 11 * 60 * 1000)).json();

    expect(body.stale).toBe(true);
    expect(body.leagues['por.2']).toHaveLength(1);
    expect(body.missing).toEqual([]);
  });

  it('refuses a day it cannot key a cache on', async () => {
    const response = await handlePortugalFeed(
      new Request('https://betbet.example/api/portugal?day=ontem'),
      {},
      { store: memoryStore(), fetchImpl: board().impl, now: T0 },
    );

    expect(response.status).toBe(400);
  });

  it('keeps a live board for twelve seconds', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=live'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    await ask(T0 + 5000);
    expect(feed.calls).toHaveLength(calls);

    await ask(T0 + 13_000);
    expect(feed.calls.length).toBeGreaterThan(calls);
  });
});
