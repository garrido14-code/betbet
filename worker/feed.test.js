import { describe, expect, it } from 'vitest';
import { parseEvent } from '../src/lib/espn';
import { MAX_FETCHES, d1Cache, handleFeed, trimScoreboard } from './feed.js';

const LEAGUE = { slug: 'eng.1', name: 'Premier League', abbr: 'ING' };
const DAY = '20261124';
const T0 = 1_800_000_000_000;

/** An ESPN event in the shape the site sends, before the trim. */
function rawEvent(id = 'm1') {
  return {
    id,
    date: '2026-11-24T20:00:00Z',
    season: { year: 2026, type: 1 },
    links: [{ href: 'https://espn.example/1' }],
    status: {
      clock: 2700,
      displayClock: "45'",
      period: 1,
      type: { name: 'STATUS_IN_PROGRESS', detail: "45'", state: 'in' },
    },
    competitions: [
      {
        id,
        date: '2026-11-24T20:00:00Z',
        venue: { fullName: 'Emirates Stadium', address: { city: 'London' } },
        competitors: [
          {
            homeAway: 'home',
            score: '1',
            form: 'WWDLW',
            team: {
              id: '359',
              displayName: 'Arsenal',
              shortDisplayName: 'Arsenal',
              abbreviation: 'ARS',
              logo: 'https://a.espncdn.com/ars.png',
              links: [{ href: 'x' }],
              record: { summary: '10-2-1' },
            },
          },
          {
            homeAway: 'away',
            score: '0',
            form: 'LDWLL',
            team: {
              id: '363',
              displayName: 'Chelsea',
              shortDisplayName: 'Chelsea',
              abbreviation: 'CHE',
              logo: 'https://a.espncdn.com/che.png',
            },
          },
        ],
        odds: [
          {
            provider: { name: 'DraftKings', displayName: 'DraftKings', priority: 1, links: [] },
            moneyline: {
              home: { close: { odds: '-150', spread: 0, line: '-1.5' }, open: { odds: '-140' } },
              away: { close: { odds: '+380' } },
              draw: { close: { odds: '+280' } },
            },
            homeTeamOdds: { moneyLine: -150, favorite: true },
            awayTeamOdds: { moneyLine: 380, favorite: false },
            drawOdds: { moneyLine: 280 },
            total: {
              over: { close: { odds: '-110', line: '2.5' }, open: { odds: '-105', line: '2.5' } },
              under: { close: { odds: '-110', line: '2.5' } },
            },
            overUnder: 2.5,
            overOdds: -110,
            underOdds: -110,
            links: [{ href: 'https://draftkings.example' }],
          },
          { provider: { name: 'Caesars' }, moneyline: { home: { close: { odds: '-160' } } } },
        ],
      },
    ],
  };
}

const board = (id = 'm1') => ({ events: [rawEvent(id)] });

const ok = (json) => ({ ok: true, status: 200, json: async () => json });

function fakeCache() {
  const entries = new Map();
  return {
    entries,
    async match(key) {
      const value = entries.get(String(key));
      return value ? new Response(JSON.stringify(value)) : null;
    },
    async put(key, res) {
      entries.set(String(key), JSON.parse(await res.text()));
    },
  };
}

function harness(options = {}) {
  const cache = options.cache ?? fakeCache();
  const board$ = { calls: [], body: options.body ?? board() };
  const fetchImpl = async (url) => {
    board$.calls.push(String(url));
    if (options.fail) throw new Error('offline');
    return ok(board$.body);
  };
  const jobs = [];
  const ctx = { waitUntil: (job) => jobs.push(job) };
  const ask = async (params, now = T0) => {
    const qs = new URLSearchParams(params).toString();
    const request = new Request(`https://betbet.example/api/feed?${qs}`);
    const response = await handleFeed(request, ctx, { cache, fetchImpl, now });
    await Promise.all(jobs.splice(0));
    return { status: response.status, body: await response.json() };
  };
  return { cache, fetch: board$, ask, jobs };
}

const many = (count) => Array.from({ length: count }, (_, i) => `liga.${i + 1}`);

describe('trimScoreboard', () => {
  it('parses to exactly the same match as ESPN’s own payload', () => {
    const raw = rawEvent('m7');
    const trimmedOnly = trimScoreboard({ events: [raw] })[0];

    expect(parseEvent(trimmedOnly, LEAGUE)).toEqual(parseEvent(raw, LEAGUE));
  });

  it('keeps the postponed wording and the odds the app prices with', () => {
    const raw = rawEvent('m8');
    raw.status.type = { name: 'STATUS_POSTPONED', detail: 'Adiado', state: 'post' };
    const trimmed = trimScoreboard({ events: [raw] })[0];

    const match = parseEvent(trimmed, LEAGUE);
    expect(match?.postponed).toBe(true);
    expect(match?.raw).toMatchObject({ home: 1 + 100 / 150, draw: 3.8, away: 4.8, totalLine: 2.5, provider: 'DraftKings' });
  });
});


describe('d1Cache', () => {
  /** The two statements the feed uses, over a Map. */
  function fakeDb() {
    const rows = new Map();
    return {
      rows,
      prepare(sql) {
        const statement = {
          args: [],
          bind(...args) {
            statement.args = args;
            return statement;
          },
          async run() {
            if (sql.startsWith('INSERT INTO feed_day')) {
              const [day, at, body] = statement.args;
              rows.set(day, { at, body });
            }
            return { success: true };
          },
          async first() {
            const [day] = statement.args;
            return rows.get(day) ?? null;
          },
        };
        return statement;
      },
    };
  }

  it('stores a day and gives the same body back', async () => {
    const db = fakeDb();
    const cache = d1Cache(db);
    const body = JSON.stringify({ at: T0, leagues: { 'eng.1': { at: T0, events: [] } } });

    await cache.put('https://feed.betbet.internal/live', new Response(body));

    const hit = await cache.match('https://feed.betbet.internal/live');
    expect(await hit.text()).toBe(body);
    expect(db.rows.size).toBe(1);
  });

  it('answers nothing for a day it never stored', async () => {
    expect(await d1Cache(fakeDb()).match('https://feed.betbet.internal/20261201')).toBeNull();
  });
});

describe('handleFeed', () => {
  it('rejects a day it cannot key a cache on', async () => {
    const { ask } = harness();
    expect((await ask({ day: 'ontem' })).status).toBe(400);
  });

  it('a cold cache fills the table across the chunks a client asks for', async () => {
    const { ask, fetch } = harness();
    const slugs = many(90);
    let missing = slugs;
    let rounds = 0;
    while (missing.length > 0 && rounds < 10) {
      const { body } = await ask({ day: DAY, leagues: missing.join(',') });
      expect(Object.keys(body.leagues).length).toBeLessThanOrEqual(MAX_FETCHES);
      missing = body.missing;
      rounds += 1;
    }
    expect(missing).toEqual([]);
    expect(fetch.calls).toHaveLength(90);
    expect(rounds).toBe(3);
  });

  it('a warm cache answers the whole day in one request, with no ESPN traffic', async () => {
    const { ask, fetch } = harness();
    const slugs = many(220);
    let missing = slugs;
    let guard = 0;
    while (missing.length > 0 && guard < 10) {
      missing = (await ask({ day: DAY, leagues: missing.join(',') })).body.missing;
      guard += 1;
    }
    expect(missing).toEqual([]);
    const coldCalls = fetch.calls.length;

    const { body } = await ask({ day: DAY, leagues: slugs.join(',') }, T0 + 60_000);

    expect(fetch.calls).toHaveLength(coldCalls);
    expect(Object.keys(body.leagues)).toHaveLength(220);
    expect(body.missing).toEqual([]);
  });

  it('answers with everything it has when the client names no leagues', async () => {
    const { ask } = harness();
    let missing = many(90);
    let guard = 0;
    while (missing.length > 0 && guard < 10) {
      missing = (await ask({ day: DAY, leagues: missing.join(',') })).body.missing;
      guard += 1;
    }

    const { body } = await ask({ day: DAY });

    expect(Object.keys(body.leagues)).toHaveLength(90);
    expect(body.missing).toEqual([]);
  });

  it('tops up a live day in the background, still answering in one request', async () => {
    const { ask, fetch } = harness();
    await ask({ day: 'live', leagues: 'a.1,b.1' });
    const before = fetch.calls.length;

    const { body } = await ask({ day: 'live', leagues: 'a.1,b.1' }, T0 + 30_000);

    expect(fetch.calls.length).toBe(before + 2);
    expect(Object.keys(body.leagues)).toHaveLength(2);
  });

  it('keeps a finished day for ten minutes', async () => {
    const { ask, fetch } = harness();
    await ask({ day: DAY, leagues: 'eng.1' });
    const before = fetch.calls.length;

    await ask({ day: DAY, leagues: 'eng.1' }, T0 + 2 * 60 * 1000);

    expect(fetch.calls).toHaveLength(before);
  });

  it('sends only what the client does not have yet when it says since', async () => {
    const { ask } = harness();
    const { body: first } = await ask({ day: DAY, leagues: 'eng.1,esp.1' });

    const { body: second } = await ask({ day: DAY, leagues: 'eng.1,esp.1', since: String(first.at) });

    expect(Object.keys(second.leagues)).toHaveLength(0);
    expect(second.unchanged.sort()).toEqual(['eng.1', 'esp.1']);
  });

  it('never empties a league whose scoreboard failed', async () => {
    const cache = fakeCache();
    const warm = harness({ cache });
    await warm.ask({ day: 'live', leagues: 'eng.1' });

    const broken = harness({ cache, fail: true });
    const { body } = await broken.ask({ day: 'live', leagues: 'eng.1' }, T0 + 60_000);

    expect(body.leagues['eng.1']).toHaveLength(1);
    expect(body.missing).toEqual([]);
  });

  it('refuses a slug that is not a competition', async () => {
    const { ask, fetch } = harness();
    const { body } = await ask({ day: DAY, leagues: 'eng.1,../../etc/passwd,esp.1' });

    expect(Object.keys(body.leagues).sort()).toEqual(['eng.1', 'esp.1']);
    expect(fetch.calls.every((url) => url.includes('site.api.espn.com'))).toBe(true);
  });

  it('stays inside the subrequest budget of one invocation', async () => {
    const { ask, fetch } = harness();
    await ask({ day: DAY, leagues: many(200).join(',') });

    expect(fetch.calls).toHaveLength(MAX_FETCHES);
  });
});
