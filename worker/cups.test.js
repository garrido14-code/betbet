import { describe, expect, it } from 'vitest';
import { parseEvent, buildMarkets } from '../src/lib/espn';
import { CUP_LEAGUES, fetchCupEvents, handleCupsFeed, trimCupGame } from './cups.js';

const LEAGUE = CUP_LEAGUES[0];
const T0 = Date.parse('2026-12-22T12:00:00Z');
const ok = (body) => ({ ok: true, json: async () => body });

function game(overrides = {}) {
  return {
    id: 4906146,
    competitionId: 80,
    startTime: '2026-12-22T17:00:00+00:00',
    statusGroup: 2,
    statusText: 'Scheduled',
    shortStatusText: 'Sched.',
    gameTime: -1,
    gameTimeDisplay: '',
    homeCompetitor: { id: 1, name: 'Trabzonspor', shortName: 'Trabzonspor', symbolicName: 'TRA', score: -1 },
    awayCompetitor: { id: 2, name: 'Sebat Genclikspor', shortName: 'Sebat', symbolicName: 'SEB', score: -1 },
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
    if (fail(href)) throw new Error('365Scores indisponível');
    return ok({
      games: [
        game(),
        game({ id: 2, competitionId: 999, startTime: '2026-12-22T19:00:00+00:00' }),
        game({
          id: 3,
          competitionId: 100,
          startTime: '2026-12-22T15:00:00+00:00',
          homeCompetitor: { id: 3, name: 'Antwerp', shortName: 'Antwerp', symbolicName: 'ANT', score: -1 },
          awayCompetitor: { id: 4, name: 'Leuven', shortName: 'Leuven', symbolicName: 'LEU', score: -1 },
        }),
      ],
    });
  };
  return { calls, impl };
}

describe('trimCupGame', () => {
  it('maps a scheduled cup fixture to the contract the app reads', () => {
    const match = parseEvent(trimCupGame(game(), LEAGUE), LEAGUE);

    expect(match.id).toBe('cup-4906146');
    expect(match.league).toBe('tur.turkiye_cup');
    expect(match.leagueAbbr).toBe('TUK');
    expect(match.state).toBe('pre');
    expect(match.kickoff).toBe('2026-12-22T17:00:00+00:00');
    expect(match.home.name).toBe('Trabzonspor');
    expect(match.home.score).toBeNull();
    expect(match.raw.provider).toBe('MODELO');
    expect(match.raw.totalLine).toBe(2.5);
  });

  it('carries the live score and the minute', () => {
    const match = parseEvent(
      trimCupGame(
        game({
          statusGroup: 3,
          statusText: '2nd Half',
          gameTime: 67,
          homeCompetitor: { id: 1, name: 'Trabzonspor', shortName: 'Trabzonspor', symbolicName: 'TRA', score: 2 },
          awayCompetitor: { id: 2, name: 'Sebat', shortName: 'Sebat', symbolicName: 'SEB', score: 1 },
        }),
        LEAGUE,
      ),
      LEAGUE,
    );

    expect(match.state).toBe('in');
    expect(match.minute).toBe(67);
    expect(match.home.score).toBe(2);
    expect(match.away.score).toBe(1);
  });

  it('keeps the final score, including after extra time or penalties', () => {
    for (const statusText of ['Ended', 'After ET', 'After Penalties']) {
      const match = parseEvent(
        trimCupGame(
          game({
            statusGroup: 4,
            statusText,
            homeCompetitor: { id: 1, name: 'A', shortName: 'A', symbolicName: 'A', score: 2 },
            awayCompetitor: { id: 2, name: 'B', shortName: 'B', symbolicName: 'B', score: 1 },
          }),
          LEAGUE,
        ),
        LEAGUE,
      );
      expect(match.state).toBe('post');
      expect(match.home.score).toBe(2);
      expect(match.away.score).toBe(1);
    }
  });

  it('annuls a cancelled fixture instead of reading a score', () => {
    const match = parseEvent(
      trimCupGame(game({ statusGroup: 4, statusText: 'Cancelled', shortStatusText: 'Cancelled' }), LEAGUE),
      LEAGUE,
    );

    expect(match.postponed).toBe(true);
    expect(match.home.score).toBeNull();
    expect(match.away.score).toBeNull();
  });

  it('shows the model market as derived', () => {
    const match = parseEvent(trimCupGame(game(), LEAGUE), LEAGUE);
    const markets = buildMarkets(match, T0);

    expect(markets.oneXtwo).toBe('DERIVADO');
    expect(markets.totals).toBe('DERIVADO');
    expect(markets.value).toEqual({});
  });
});

describe('fetchCupEvents', () => {
  it('asks the provider for the day and keeps only the four cups', async () => {
    const feed = board();
    const events = await fetchCupEvents(feed.impl, '20261222', T0);

    expect(feed.calls).toHaveLength(1);
    expect(feed.calls[0]).toContain('startDate=22/12/2026');
    expect(feed.calls[0]).toContain('endDate=22/12/2026');
    expect(events['tur.turkiye_cup']).toHaveLength(1);
    expect(events['bel.cup']).toHaveLength(1);
    expect(events['gre.cup']).toHaveLength(0);
    expect(events['ksa.super_cup']).toHaveLength(0);
  });

  it('sorts each competition by kick-off', async () => {
    const impl = async () =>
      ok({
        games: [
          game({ id: 10, startTime: '2026-12-22T19:00:00+00:00' }),
          game({ id: 11, startTime: '2026-12-22T15:00:00+00:00' }),
        ],
      });
    const events = await fetchCupEvents(impl, '20261222', T0);

    expect(events[LEAGUE.slug].map((event) => event.id)).toEqual(['cup-11', 'cup-10']);
  });
});

describe('handleCupsFeed', () => {
  it('answers all four competitions and keeps them in the store', async () => {
    const store = memoryStore();
    const feed = board();
    const response = await handleCupsFeed(
      new Request('https://betbet.example/api/cups?day=20261222'),
      {},
      { store, fetchImpl: feed.impl, now: T0 },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(Object.keys(body.leagues).sort()).toEqual(CUP_LEAGUES.map((league) => league.slug).sort());
    expect(body.leagues['tur.turkiye_cup']).toHaveLength(1);
    expect(body.leagues['bel.cup']).toHaveLength(1);
    expect(body.missing).toEqual([]);
    expect(body.stale).toBe(false);
    expect(store.writes).toBeGreaterThan(0);
  });

  it('does not ask again inside the ten-minute TTL', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handleCupsFeed(
        new Request('https://betbet.example/api/cups?day=20261222'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    const body = await (await ask(T0 + 5000)).json();

    expect(feed.calls).toHaveLength(calls);
    expect(body.leagues['tur.turkiye_cup']).toHaveLength(1);
  });

  it('refreshes once the ten minutes are up', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handleCupsFeed(
        new Request('https://betbet.example/api/cups?day=20261222'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    await ask(T0 + 11 * 60 * 1000);

    expect(feed.calls.length).toBe(calls + 1);
  });

  it('keeps the last board, flagged stale, when the provider is down', async () => {
    const store = memoryStore();
    let down = false;
    const feed = board({ fail: () => down });
    const ask = (now) =>
      handleCupsFeed(
        new Request('https://betbet.example/api/cups?day=20261222'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    down = true;
    const body = await (await ask(T0 + 11 * 60 * 1000)).json();

    expect(body.stale).toBe(true);
    expect(body.leagues['tur.turkiye_cup']).toHaveLength(1);
    expect(body.missing).toEqual([]);
  });

  it('refuses a day it cannot key a cache on', async () => {
    const response = await handleCupsFeed(
      new Request('https://betbet.example/api/cups?day=ontem'),
      {},
      { store: memoryStore(), fetchImpl: board().impl, now: T0 },
    );

    expect(response.status).toBe(400);
  });

  it('keeps a live board for half a minute, like the ESPN feed', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handleCupsFeed(
        new Request('https://betbet.example/api/cups?day=live'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    await ask(T0 + 25_000);
    expect(feed.calls).toHaveLength(calls);

    await ask(T0 + 31_000);
    expect(feed.calls.length).toBe(calls + 1);
  });

  it('asks the board again when the button is pressed, unless the guard closed the day', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now, force) =>
      handleCupsFeed(
        new Request(`https://betbet.example/api/cups?day=live${force ? '&force=1' : ''}`),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    // Five seconds in, a poll would still get the copy. The button does not.
    await ask(T0 + 5000, true);
    expect(feed.calls.length).toBe(calls + 1);

    // The day is past its hard step: the guard answers with what is stored.
    store.spend = async () => ({ dayTotal: 9000, liveTotal: 0, liveBase: 0 });
    const response = await ask(T0 + 10_000, true);

    expect(feed.calls.length).toBe(calls + 1);
    expect(await response.json()).toMatchObject({ stale: true, throttled: true });
  });
});
