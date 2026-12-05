import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Match } from './types';
import { LEAGUES, bettingOpen, buildMarkets, feedStale, fetchDay } from './espn';
import { observeServerNow, resetClock } from './clock';

/**
 * A Worker that answers with everything it has stored for the day, up to the
 * `budget` competitions one invocation may fetch. An ESPN URL is a failure: the
 * whole point of the feed is that the browser never talks to ESPN.
 */
function endpoint(budget = 20, options: { stalls?: boolean; throttled?: boolean } = {}) {
  const calls: string[] = [];
  const stored = new Set<string>();
  const impl = async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (!url.startsWith('/api/feed')) throw new Error(`pedido directo à ESPN: ${url}`);
    const params = new URL(url, 'https://betbet.example').searchParams;
    const asked = params.get('leagues')?.split(',').filter(Boolean) ?? null;
    if (asked && !options.stalls) for (const slug of asked.slice(0, budget)) stored.add(slug);
    const leagues: Record<string, unknown[]> = {};
    for (const slug of stored) if (!asked || asked.includes(slug)) leagues[slug] = [];
    return {
      ok: true,
      json: async () => ({
        day: params.get('day'),
        at: 1,
        leagues,
        missing: [],
        unchanged: [],
        ...(options.throttled ? { stale: true, throttled: true } : {}),
      }),
    } as unknown as Response;
  };
  return { calls, stored, impl };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function fixture(overrides: Partial<Match> = {}): Match {
  const team = (abbr: string) => ({ name: abbr, short: abbr, abbr, logo: null, score: null, form: null, id: abbr });
  return {
    id: 'm1',
    league: 'eng.1',
    leagueName: 'Premier League',
    leagueAbbr: 'ING',
    kickoff: '2030-06-01T20:00:00Z',
    day: '2030-06-01',
    state: 'pre',
    minute: 0,
    clockText: '',
    detail: '',
    home: team('ARS'),
    away: team('CHE'),
    venue: null,
    raw: { home: 2, draw: 3.4, away: 3.8, totalLine: 2.5, over: 1.9, under: 1.95, provider: 'test' },
    ...overrides,
  };
}

describe('the betting window', () => {
  const KICKOFF = Date.parse('2030-06-01T20:00:00Z');

  it('takes bets up to kick-off', () => {
    const mk = buildMarkets(fixture(), KICKOFF - 1000);
    expect(bettingOpen(fixture(), KICKOFF - 1000)).toBe(true);
    expect(mk.accepting).toBe(true);
    expect(mk.home).not.toBeNull();
  });

  it('shuts at kick-off even when the feed still calls the match upcoming', () => {
    const mk = buildMarkets(fixture(), KICKOFF + 1000);
    expect(mk.accepting).toBe(false);
    expect(mk.closedReason).toBe('Jogo já começou');
  });

  it('keeps the live prices for an early cash-out but takes no new bets', () => {
    const base = fixture();
    const live: Match = {
      ...base,
      state: 'in',
      minute: 55,
      home: { ...base.home, score: 1 },
      away: { ...base.away, score: 0 },
    };
    const mk = buildMarkets(live, KICKOFF + 55 * 60_000);
    expect(mk.accepting).toBe(false);
    expect(mk.closedReason).toBe('Jogo já começou');
    expect(mk.home).not.toBeNull();
  });

  it('shuts a match the feed calls in play even while its kick-off is still ahead', () => {
    const inPlay: Match = { ...fixture(), state: 'in' };
    const beforeKickoff = KICKOFF - 60_000;
    expect(bettingOpen(inPlay, beforeKickoff)).toBe(false);
    expect(buildMarkets(inPlay, beforeKickoff).accepting).toBe(false);
    expect(buildMarkets(inPlay, beforeKickoff).closedReason).toBe('Jogo já começou');
  });
});

describe('the clock the window follows', () => {
  const KICKOFF = Date.parse('2030-06-01T20:00:00Z');

  afterEach(() => {
    resetClock();
    vi.useRealTimers();
  });

  it('shuts when the referee is past kick-off, even if this phone is not', () => {
    vi.useFakeTimers();
    // The phone is two minutes behind; the referee says the match is on.
    vi.setSystemTime(new Date(KICKOFF - 120_000));
    observeServerNow(KICKOFF + 60_000);
    expect(bettingOpen(fixture())).toBe(false);
    expect(buildMarkets(fixture()).closedReason).toBe('Jogo já começou');
  });

  it('stays open while the referee is before kick-off, even if this phone is past it', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(KICKOFF + 120_000));
    observeServerNow(KICKOFF - 60_000);
    expect(bettingOpen(fixture())).toBe(true);
    expect(buildMarkets(fixture()).accepting).toBe(true);
  });
});

describe('the worker holding the feed back', () => {
  it('remembers why the answer came from the cache', async () => {
    const feed = endpoint(20, { throttled: true });
    vi.stubGlobal('fetch', feed.impl);

    expect(feedStale()).toBe(false);
    await fetchDay('20261201');

    // The app can now say the odds are old instead of showing them as fresh.
    expect(feedStale()).toBe(true);
  });
});

describe('fetchDay', () => {
  it('brings the whole table through the endpoint, one invocation budget at a time', async () => {
    const feed = endpoint(20);
    vi.stubGlobal('fetch', feed.impl);

    await fetchDay('20261201');

    // One request for everything cached, then 220 / 20 rounds.
    expect(feed.calls).toHaveLength(1 + Math.ceil(LEAGUES.length / 20));
    expect(feed.stored.size).toBe(LEAGUES.length);
    // Nothing went to ESPN: the endpoint covered the day.
    expect(feed.calls.every((url) => url.startsWith('/api/feed'))).toBe(true);
  });

  it('stops asking when a round answers nothing, instead of asking the same names again', async () => {
    const feed = endpoint(20, { stalls: true });
    const espn = vi.fn(async () => {
      throw new Error('ESPN indisponível');
    });
    vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
      String(input).startsWith('/api/feed') ? feed.impl(input) : espn(),
    );

    await fetchDay('20261201');

    // The uncached first request, then a single round that made no progress.
    expect(feed.calls).toHaveLength(2);
    // The rest was tried directly, which is the last resort and not a crash.
    expect(espn).toHaveBeenCalled();
  });
});

describe('what a whole answer teaches the app', () => {
  const raw = {
    id: '777',
    date: '2026-12-01T20:00:00Z',
    status: { type: { state: 'pre' }, clock: 0, period: 0 },
    competitions: [
      {
        competitors: [
          {
            homeAway: 'home',
            score: '0',
            team: { displayName: 'Casa', shortDisplayName: 'Casa', abbreviation: 'CAS', id: '1' },
          },
          {
            homeAway: 'away',
            score: '0',
            team: { displayName: 'Fora', shortDisplayName: 'Fora', abbreviation: 'FOR', id: '2' },
          },
        ],
        odds: [
          {
            moneyline: {
              home: { close: { odds: -110 } },
              away: { close: { odds: 300 } },
              draw: { close: { odds: 240 } },
            },
          },
        ],
      },
    ],
  };

  /** The endpoint, answering every league with the same list and naming them whole. */
  function endpoint(complete: string[] | 'all', events: Record<string, unknown[]> = {}) {
    return async (input: RequestInfo | URL) => {
      const params = new URL(String(input), 'https://betbet.example').searchParams;
      const asked = params.get('leagues');
      const slugs = asked ? asked.split(',') : LEAGUES.map((league) => league.slug);
      return {
        ok: true,
        json: async () => ({
          day: params.get('day'),
          at: 1,
          leagues: Object.fromEntries(slugs.map((slug) => [slug, events[slug] ?? []])),
          unchanged: [],
          missing: [],
          complete: complete === 'all' ? slugs : complete,
        }),
      } as unknown as Response;
    };
  }

  it('names the day and league that came whole, with the ids it carried', async () => {
    vi.stubGlobal('fetch', endpoint('all', { 'por.1': [raw] }));

    const { matches, truth } = await fetchDay('20261201');

    expect(matches.map((match) => match.id)).toContain('777');
    expect(truth.listed.get('2026-12-01|por.1')?.has('777')).toBe(true);
  });

  it('keeps out of the truth a league the feed did not name whole', async () => {
    vi.stubGlobal('fetch', endpoint([], { 'por.1': [raw] }));

    const { truth } = await fetchDay('20261201');

    // The list still arrives; it just may not say a missing fixture is gone.
    expect(truth.listed.size).toBe(0);
  });
});
