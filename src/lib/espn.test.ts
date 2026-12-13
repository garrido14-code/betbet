import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Match } from './types';
import {
  DIRECT_LIMIT,
  LEAGUES,
  bettingOpen,
  buildMarkets,
  feedConfirmedAt,
  feedStale,
  fetchDay,
  fetchLeagueDay,
  fetchLive,
  forcedWasHeldBack,
  unplayedLabel,
} from './espn';
import { observeServerNow, resetClock } from './clock';

/**
 * A Worker that answers with everything it has stored for the day, up to the
 * `budget` competitions one invocation may fetch. An ESPN URL is a failure: the
 * whole point of the feed is that the browser never talks to ESPN.
 */
function endpoint(
  budget = 20,
  options: { stalls?: boolean; throttled?: boolean; at?: number } = {},
) {
  const calls: string[] = [];
  const stored = new Set<string>();
  const impl = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/portugal')) return portugal();
    if (url.startsWith('/api/cups')) return cups();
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
        at: options.at ?? 1,
        leagues,
        missing: [],
        unchanged: [],
        ...(options.throttled ? { stale: true, throttled: true } : {}),
      }),
    } as unknown as Response;
  };
  return { calls, stored, impl };
}

const PORTUGUESE = LEAGUES.filter((league) => league.provider === 'pt').map((league) => league.slug);
const CUPS = LEAGUES.filter((league) => league.provider === 'cups').map((league) => league.slug);
const FED = LEAGUES.filter((league) => !league.external);

/** An external provider answering its competitions (empty by default). */
function external(slugs: string[], answer: string[] = slugs) {
  return {
    ok: true,
    json: async () => ({
      day: '20261201',
      at: 1,
      leagues: Object.fromEntries(answer.map((slug) => [slug, []])),
      unchanged: [],
      missing: [],
    }),
  } as unknown as Response;
}

const portugal = (answer: string[] = PORTUGUESE) => external(PORTUGUESE, answer);
const cups = (answer: string[] = CUPS) => external(CUPS, answer);

describe('unplayedLabel', () => {
  it('names why a fixture was not played, from the feed’s own detail', () => {
    expect(unplayedLabel('Postponed')).toBe('ADIADO');
    expect(unplayedLabel('Canceled')).toBe('CANCELADO');
    expect(unplayedLabel('Abandoned')).toBe('ABANDONADO');
    expect(unplayedLabel('')).toBe('ADIADO');
  });
});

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

  it('confirms the odds from a feed answer, without the heartbeat', async () => {
    vi.stubGlobal('fetch', endpoint(20, { at: 6_000 }).impl);
    await fetchDay('20261201');

    expect(feedConfirmedAt()).toBe(6_000);
  });

  it('does not confirm anything from an answer the worker held back', async () => {
    vi.stubGlobal('fetch', endpoint(20, { at: 7_000 }).impl);
    await fetchDay('20261201');
    expect(feedConfirmedAt()).toBe(7_000);

    vi.stubGlobal('fetch', endpoint(20, { at: 9_000, throttled: true }).impl);
    await fetchDay('20261201');

    // The board came from the cache: its own clock is what may confirm it.
    expect(feedConfirmedAt()).toBeLessThan(9_000);
  });

  it('tells a hand refresh that the board came back from the cache', async () => {
    const serve = (feed: ReturnType<typeof endpoint>) =>
      vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/portugal')) return portugal();
        if (url.startsWith('/api/cups')) return cups();
        return feed.impl(input);
      });

    serve(endpoint(20));
    await fetchLive(undefined, undefined, true);
    expect(forcedWasHeldBack()).toBe(false);

    serve(endpoint(20, { throttled: true }));
    await fetchLive(undefined, undefined, true);
    // The screen can say the odds were not confirmed now, instead of silence
    // that makes the button look broken.
    expect(forcedWasHeldBack()).toBe(true);
  });
});

describe('fetchDay', () => {
  it('brings the whole table through the endpoint, one invocation budget at a time', async () => {
    const feed = endpoint(20);
    vi.stubGlobal('fetch', feed.impl);

    await fetchDay('20261201');

    // One request for everything cached, then 220 / 20 rounds.
    expect(feed.calls).toHaveLength(1 + Math.ceil(FED.length / 20));
    expect(feed.stored.size).toBe(FED.length);
    // Nothing went to ESPN: the endpoint covered the day.
    expect(feed.calls.every((url) => url.startsWith('/api/feed'))).toBe(true);
  });

  it('asks a round that answered nothing once more, then leaves it for the next pass', async () => {
    const feed = endpoint(20, { stalls: true });
    const espn = vi.fn(async () => {
      throw new Error('ESPN indisponível');
    });
    vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
      String(input).startsWith('/api/portugal')
        ? portugal()
        : String(input).startsWith('/api/cups')
          ? cups()
          : String(input).startsWith('/api/feed')
            ? feed.impl(input)
            : espn(),
    );

    // Nobody answered, so the day failed: it is not a day without games.
    await expect(fetchDay('20261201')).rejects.toThrow('feed indisponível');
    // The uncached first request, then every full round, its retry and the two
    // halves it splits into; the short last round has no half to split.
    const full = Math.floor(FED.length / 20);
    const shortRounds = FED.length % 20 > 0 ? 2 : 0;
    expect(feed.calls).toHaveLength(1 + full * 4 + shortRounds);
    // The leftover is left for the endpoint's next pass, not read from ESPN here.
    expect(espn).not.toHaveBeenCalled();
  });

  it('splits a round refused twice into two of ten before giving up on those leagues', async () => {
    const sizes: number[] = [];
    const impl = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/portugal')) return portugal();
      if (url.startsWith('/api/cups')) return cups();
      if (!url.startsWith('/api/feed')) throw new Error(`pedido directo à ESPN: ${url}`);
      const params = new URL(url, 'https://betbet.example').searchParams;
      const asked = params.get('leagues')?.split(',').filter(Boolean) ?? [];
      sizes.push(asked.length);
      // Twenty at a time is refused, every time; ten at a time is answered.
      const refused = asked.length > 10;
      const leagues: Record<string, unknown[]> = {};
      for (const slug of asked) if (!refused) leagues[slug] = [];
      return {
        ok: true,
        json: async () => ({
          day: params.get('day'),
          at: 1,
          leagues,
          unchanged: [],
          missing: refused ? asked : [],
        }),
      } as unknown as Response;
    };
    vi.stubGlobal('fetch', impl);

    const { whole, matches } = await fetchDay('20261201');

    // The day still comes whole, through rounds of ten.
    expect(whole).toBe(true);
    expect(matches).toHaveLength(0);
    expect(sizes.filter((n) => n === 10)).toHaveLength(Math.floor(FED.length / 20) * 2);
    expect(Math.max(...sizes)).toBe(20);
  });

  it('recovers a day whose round was refused once, instead of losing the day', async () => {
    const refused = new Set<string>();
    const impl = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/portugal')) return portugal();
      if (url.startsWith('/api/cups')) return cups();
      if (!url.startsWith('/api/feed')) throw new Error(`pedido directo à ESPN: ${url}`);
      const params = new URL(url, 'https://betbet.example').searchParams;
      const asked = params.get('leagues')?.split(',').filter(Boolean) ?? [];
      const key = asked.join(',');
      // The first invocation naming a whole chunk is refused, as ESPN does in a
      // burst; the retry of the same names is answered.
      const refuse = asked.length > 10 && !refused.has(key);
      if (refuse) refused.add(key);
      const leagues: Record<string, unknown[]> = {};
      for (const slug of asked) if (!refuse) leagues[slug] = [];
      return {
        ok: true,
        json: async () => ({
          day: params.get('day'),
          at: 1,
          leagues,
          unchanged: [],
          missing: refuse ? asked : [],
        }),
      } as unknown as Response;
    };
    vi.stubGlobal('fetch', impl);

    const { whole, matches } = await fetchDay('20261201');

    // A refused round is asked again, so the day still comes whole.
    expect(refused.size).toBeGreaterThan(0);
    expect(whole).toBe(true);
    expect(matches).toHaveLength(0);
  });

  it('reads only a handful of scoreboards when the endpoint is down', async () => {
    const feed = endpoint(20, { stalls: true });
    // ESPN answering one scoreboard each: the call list is what matters here.
    const event = {
      id: 'e1',
      date: '2026-12-01T20:00:00Z',
      status: { type: { state: 'pre' } },
      competitions: [
        {
          competitors: [
            { homeAway: 'home', score: '0', team: { displayName: 'A', abbreviation: 'A' } },
            { homeAway: 'away', score: '0', team: { displayName: 'B', abbreviation: 'B' } },
          ],
          odds: [],
        },
      ],
    };
    const espn = vi.fn(
      async (_input: RequestInfo | URL) =>
        ({ ok: true, json: async () => ({ events: [event] }) }) as unknown as Response,
    );
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/portugal')) return portugal();
      if (String(input).startsWith('/api/cups')) return cups();
      if (String(input).startsWith('/api/feed')) return Promise.reject(new Error('feed 503'));
      return espn(input);
    });

    const prefer = ['por.1', 'esp.1'];
    const { whole } = await fetchDay('20261201', undefined, prefer);

    expect(whole).toBe(false);
    const asked = espn.mock.calls.length + feed.calls.length;
    expect(asked).toBeLessThanOrEqual(DIRECT_LIMIT + 1);
    // The leagues with a fixture that day go first.
    expect(String(espn.mock.calls[0][0])).toContain('/por.1/scoreboard');
    expect(String(espn.mock.calls[1][0])).toContain('/esp.1/scoreboard');
  });

  it('says the day failed to load when neither the endpoint nor ESPN answers', async () => {
    const espn = vi.fn(async (_input: RequestInfo | URL) => ({ ok: false, status: 500 }) as unknown as Response);
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/portugal')) return portugal();
      if (String(input).startsWith('/api/cups')) return cups();
      if (String(input).startsWith('/api/feed')) return Promise.reject(new Error('feed 503'));
      return espn(input);
    });

    // An empty screen would read as "there is nothing to bet on"; it is a failure.
    await expect(fetchDay('20261201')).rejects.toThrow('feed indisponível');
    expect(espn).toHaveBeenCalled();
  });
});

describe('a reply that still calls a finished match in play', () => {
  it('reads ESPN\'s completed flag before the state it carries', async () => {
    const event = {
      id: '900',
      date: '2026-12-01T20:00:00Z',
      status: { type: { state: 'in', completed: true, detail: 'FT' }, clock: 5400, period: 2 },
      competitions: [
        {
          competitors: [
            { homeAway: 'home', score: '2', team: { displayName: 'A', abbreviation: 'A' } },
            { homeAway: 'away', score: '1', team: { displayName: 'B', abbreviation: 'B' } },
          ],
        },
      ],
    };
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ events: [event] }) }) as unknown as Response);

    const [match] = await fetchLeagueDay({ slug: 'eng.1', name: 'Premier League', abbr: 'ING' }, '2026-12-01');

    expect(match.state).toBe('post');
    expect(match.clockText).toBe('FT');
    expect(match.home.score).toBe(2);
  });
});

describe('whether a day came whole', () => {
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
        odds: [{ moneyline: { home: { close: { odds: -110 } }, away: { close: { odds: 300 } } } }],
      },
    ],
  };

  /** The endpoint, answering every competition but `skip`; ESPN itself is down. */
  function endpoint(skip?: string) {
    return async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/portugal')) return portugal();
      if (url.startsWith('/api/cups')) return cups();
      if (!url.startsWith('/api/feed')) throw new Error('ESPN indisponível');
      const params = new URL(url, 'https://betbet.example').searchParams;
      const asked = params.get('leagues')?.split(',').filter(Boolean) ?? LEAGUES.map((l) => l.slug);
      const answered = asked.filter((slug) => slug !== skip);
      return {
        ok: true,
        json: async () => ({
          day: params.get('day'),
          at: 1,
          leagues: Object.fromEntries(answered.map((slug) => [slug, slug === 'por.1' ? [raw] : []])),
          unchanged: [],
          missing: [],
        }),
      } as unknown as Response;
    };
  }

  it('is whole when every competition answered', async () => {
    vi.stubGlobal('fetch', endpoint());

    const { matches, whole } = await fetchDay('20261201');

    expect(whole).toBe(true);
    expect(matches.map((match) => match.id)).toContain('777');
  });

  it('is not whole while a competition still has to answer', async () => {
    vi.stubGlobal('fetch', endpoint(LEAGUES[0].slug));

    const { whole } = await fetchDay('20261201');

    // The rest arrived; the missing one may be why a fixture is absent.
    expect(whole).toBe(false);
  });
});
