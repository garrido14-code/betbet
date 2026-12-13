import { describe, expect, it } from 'vitest';
import { parseEvent } from '../src/lib/espn';
import { LEAGUES } from '../src/lib/leagues';
import {
  DAILY_WRITE_TARGET,
  MAX_FETCHES,
  MAX_PARALLEL,
  d1FeedStore,
  feedDayKey,
  handleFeed,
  trimScoreboard,
  warmFeed,
  writeGuard,
  writesFor,
} from './feed.js';
import { FEED_LEAGUES, LEAGUE_SLUGS } from './leagues.js';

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

/** The real store, in memory: one row per day and competition. */
function memoryStore() {
  const days = new Map();
  return {
    days,
    async read(day) {
      const rows = days.get(day) ?? {};
      const leagues = {};
      let at = 0;
      for (const [slug, entry] of Object.entries(rows)) {
        leagues[slug] = entry;
        at = Math.max(at, entry.at);
      }
      return { at, leagues };
    },
    async write(day, entries) {
      const rows = days.get(day) ?? {};
      for (const [slug, entry] of Object.entries(entries)) {
        if (!rows[slug] || entry.at >= rows[slug].at) rows[slug] = entry;
      }
      days.set(day, rows);
    },
  };
}

function harness(options = {}) {
  const store = options.store ?? memoryStore();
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
    const response = await handleFeed(request, ctx, { store, fetchImpl, now });
    await Promise.all(jobs.splice(0));
    return { status: response.status, body: await response.json() };
  };
  return { store, fetch: board$, ask, jobs };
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


describe('the write guard', () => {
  /** An ESPN that answers with nothing, and counts what it was asked. */
  const espnStub = () => {
    const calls = [];
    return {
      calls,
      impl: async (url) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ events: [] }) };
      },
    };
  };

  it('opens at 50% of the day share and tightens at 85%', () => {
    expect(writeGuard(0)).toBe('normal');
    expect(writeGuard(DAILY_WRITE_TARGET * 0.49)).toBe('normal');
    expect(writeGuard(DAILY_WRITE_TARGET * 0.5)).toBe('tight');
    expect(writeGuard(DAILY_WRITE_TARGET * 0.85)).toBe('throttle');
    // A target the caller passes in moves both points with it.
    expect(writeGuard(70, 100)).toBe('tight');
    expect(writeGuard(40, 100)).toBe('normal');
  });

  it('counts the live board only from where the day opened', () => {
    expect(writesFor({ a: { writes: 3 } }, { l: { writes: 10 } }, 8)).toBe(5);
    // A live counter behind its base (a pruned row) never goes negative.
    expect(writesFor({}, { l: { writes: 3 } }, 10)).toBe(0);
  });

  it('answers from what it has, flagged stale, once the day has passed the hard step', async () => {
    const today = feedDayKey(T0);
    const store = memoryStore();
    await store.write(today, { 'eng.1': { at: T0 - 30 * 60 * 1000, events: [] } });
    store.spend = async () => ({ dayTotal: 9000, liveTotal: 0, liveBase: 0 });
    const espn = espnStub();

    const res = await handleFeed(
      new Request(`https://betbet.example/api/feed?day=${today}&leagues=eng.1,esp.1`),
      undefined,
      { store, fetchImpl: espn.impl, now: T0 },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    // The reason travels with the answer: the screen can say the odds are old
    // without having to guess it from `stale` (a quiet live board is stale too).
    expect(body).toMatchObject({ stale: true, throttled: true });
    // What was stored still answers, and the one it never had is named missing.
    expect(body.leagues['eng.1']).toEqual([]);
    expect(body.missing).toEqual(['esp.1']);
    // Nothing went to ESPN, so the poll wrote nothing either.
    expect(espn.calls).toHaveLength(0);
  });

  it('still fetches for the client while the day is inside its allowance', async () => {
    const today = feedDayKey(T0);
    const store = memoryStore();
    await store.write(today, { 'eng.1': { at: T0 - 30 * 60 * 1000, events: [] } });
    store.spend = async () => ({ dayTotal: 100, liveTotal: 0, liveBase: 0 });
    const espn = espnStub();

    const res = await handleFeed(
      new Request(`https://betbet.example/api/feed?day=${today}&leagues=eng.1,esp.1`),
      undefined,
      { store, fetchImpl: espn.impl, now: T0 },
    );
    const body = await res.json();

    expect(body.throttled).toBeUndefined();
    // Both are fetched as usual: one is missing and the other is past its TTL.
    expect(espn.calls).toHaveLength(2);
  });
});

describe('d1FeedStore', () => {
  /** D1's statements over a Map, including the `at` guard on an upsert. */
  function fakeDb() {
    const rows = new Map();
    const db = {
      rows,
      deletes: 0,
      prepare: null,
      batch: null,
    };
    const budgets = new Map();
    db.budgets = budgets;
    const apply = (statement) => {
      if (statement.sql.startsWith('INSERT OR IGNORE INTO feed_budget')) {
        const [day, liveBase, at] = statement.args;
        if (!budgets.has(day)) budgets.set(day, { day, live_base: liveBase, at });
        return { success: true };
      }
      if (statement.sql.startsWith('UPDATE feed_league')) {
        const [at, day, slug] = statement.args;
        const key = `${day}|${slug}`;
        const row = rows.get(key);
        if (row) rows.set(key, { ...row, tried: at, writes: (row.writes ?? 0) + 1 });
        return { success: true };
      }
      const [day, slug, at, events] = statement.args;
      const key = `${day}|${slug}`;
      const previous = rows.get(key);
      // A fresh row takes the column default; an update records the attempt too.
      // Every write of a row counts itself, which is the day's write bill.
      if (!previous) rows.set(key, { day, slug, at, tried: 0, writes: 1, events });
      else if (at >= previous.at) rows.set(key, { day, slug, at, tried: at, writes: (previous.writes ?? 0) + 1, events });
      return { success: true };
    };
    db.prepare = (sql) => {
        const statement = {
          sql,
          args: [],
          writes: sql.startsWith('INSERT INTO feed_league') || sql.startsWith('INSERT OR IGNORE INTO feed_budget'),
          bind(...args) {
            statement.args = args;
            return statement;
          },
          async run() {
            if (sql.startsWith('DELETE FROM feed_league')) db.deletes += 1;
            return statement.writes ? apply(statement) : { success: true };
          },
          async all() {
            if (sql.includes('feed_budget')) {
              const [day] = statement.args;
              const row = budgets.get(day);
              return { results: row ? [row] : [] };
            }
            const [day, ...rest] = statement.args;
            const results = [...rows.values()].filter((row) => (rest.length > 0 ? row.day === day && rest.includes(row.slug) : row.day === day));
            return { results };
          },
        };
        return statement;
      };
    db.batch = async (statements) => statements.map(apply);
    return db;
  }

  it('stores the leagues it was given and reads them back together', async () => {
    const db = fakeDb();
    const store = d1FeedStore(db);

    await store.write('live', { 'eng.1': { at: T0, events: [rawEvent()] } });
    await store.write('live', { 'esp.1': { at: T0 + 1, events: [] } });

    const { at, leagues } = await store.read('live');
    expect(Object.keys(leagues).sort()).toEqual(['eng.1', 'esp.1']);
    expect(leagues['eng.1'].events).toHaveLength(1);
    expect(at).toBe(T0 + 1);
  });

  it('never lets a slower fetch replace a newer one', async () => {
    const store = d1FeedStore(fakeDb());

    await store.write('live', { 'eng.1': { at: T0 + 60_000, events: [rawEvent('novo')] } });
    await store.write('live', { 'eng.1': { at: T0, events: [] } });

    expect((await store.read('live')).leagues['eng.1'].events).toHaveLength(1);
  });

  it('records the attempt apart from the stored change', async () => {
    const store = d1FeedStore(fakeDb());

    await store.write('live', { 'eng.1': { at: T0, events: [] } });
    await store.touch('live', ['eng.1'], T0 + 60_000);

    const { leagues } = await store.read('live');
    // `at` is when the bytes changed; `tried` is when we last asked.
    expect(leagues['eng.1'].at).toBe(T0);
    expect(leagues['eng.1'].tried).toBe(T0 + 60_000);
  });

  it('answers nothing for a day it never stored', async () => {
    expect(await d1FeedStore(fakeDb()).read('20261201')).toEqual({ at: 0, leagues: {} });
  });

  it('counts every write a row takes, so the day can report what it spent', async () => {
    const store = d1FeedStore(fakeDb());

    await store.write(DAY, { 'eng.1': { at: T0, events: [] } });
    await store.write(DAY, { 'eng.1': { at: T0 + 1, events: [] } });
    await store.touch(DAY, ['eng.1'], T0 + 2);

    const { leagues } = await store.read(DAY);
    // A brand-new row, its rewrite and the attempt: three rows written, and no
    // extra statement spent recording the number.
    expect(leagues['eng.1'].writes).toBe(3);
    expect(writesFor(leagues, {}, 0)).toBe(3);
  });

  it('keeps one budget row a day, and a second open does not reset it', async () => {
    const store = d1FeedStore(fakeDb());

    expect(await store.budget(DAY)).toBe(null);
    await store.openBudget(DAY, 40, T0);
    await store.openBudget(DAY, 90, T0 + 1);

    expect(await store.budget(DAY)).toEqual({ liveBase: 40, at: T0 });
  });

  it('does not pay for a delete on every write', async () => {
    const db = fakeDb();
    const store = d1FeedStore(db, { now: () => T0 });

    await store.write('live', { 'eng.1': { at: T0, events: [] } });
    const afterFirst = db.deletes;
    await store.write('live', { 'esp.1': { at: T0 + 1, events: [] } });
    await store.write('live', { 'ita.1': { at: T0 + 2, events: [] } });

    expect(db.deletes).toBe(afterFirst);
    expect(afterFirst).toBeLessThanOrEqual(1);
  });

  it('tidies the old days once the hour is up', async () => {
    const db = fakeDb();
    let now = T0;
    const store = d1FeedStore(db, { now: () => now });
    await store.write('live', { 'eng.1': { at: T0, events: [] } });
    const before = db.deletes;

    now = T0 + 2 * 60 * 60 * 1000;
    await store.write('live', { 'esp.1': { at: now, events: [] } });

    expect(db.deletes).toBe(before + 1);
  });
});

describe('warmFeed', () => {
  const counter = () => {
    const calls = [];
    return {
      calls,
      impl: async (url) => {
        calls.push(String(url));
        return ok(board());
      },
    };
  };

  it('lists the same ESPN competitions as the app', () => {
    const espn = LEAGUES.filter((league) => !league.external);
    expect(FEED_LEAGUES).toEqual(espn.map((league) => league.slug));
  });

  it('names the slug behind every ESPN league code a bet leg may carry', () => {
    const espn = LEAGUES.filter((league) => !league.external);
    expect(LEAGUE_SLUGS).toEqual(Object.fromEntries(espn.map((league) => [league.abbr, league.slug])));
  });

  it('does not list the Intercontinental Cup in India nor any women competition', () => {
    expect(FEED_LEAGUES).not.toContain('fifa.intercontinental.cup');
    expect(FEED_LEAGUES.some((slug) => /\.w(\.|$)|wworld|wchamp/.test(slug))).toBe(false);
  });

  it('knows the day the app opens on', () => {
    expect(feedDayKey(Date.UTC(2026, 11, 1, 22, 30))).toBe('20261201');
    expect(feedDayKey(Date.UTC(2026, 11, 2, 0, 30))).toBe('20261202');
  });

  it('fills the day one budget at a time, before anyone asks', async () => {
    const store = memoryStore();
    const espn = counter();

    const first = await warmFeed(store, { day: DAY, leagues: many(45), fetchImpl: espn.impl, now: T0 });
    const second = await warmFeed(store, { day: DAY, leagues: many(45), fetchImpl: espn.impl, now: T0 });
    const third = await warmFeed(store, { day: DAY, leagues: many(45), fetchImpl: espn.impl, now: T0 });

    expect(first.fetched).toBe(MAX_FETCHES);
    expect(second.fetched).toBe(MAX_FETCHES);
    expect(third.fetched).toBe(45 - 2 * MAX_FETCHES);
    expect(third.leagues).toBe(45);
    expect(espn.calls).toHaveLength(45);
  });

  it('keeps every scoreboard of a batch, instead of dropping the ones past the connection ceiling', async () => {
    const store = memoryStore();
    let active = 0;
    let peak = 0;
    // A fetch that opens more connections than the runtime allows fails: this is
    // what used to lose half of every batch of forty.
    const impl = async () => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        if (active > MAX_PARALLEL) throw new Error('too many simultaneous connections');
        await new Promise((resolve) => setTimeout(resolve, 2));
        return ok(board());
      } finally {
        active -= 1;
      }
    };

    const result = await warmFeed(store, { day: DAY, leagues: many(90), fetchImpl: impl, now: T0 });

    expect(result.fetched).toBe(MAX_FETCHES);
    expect(result.saved).toBe(MAX_FETCHES);
    expect(result.failed).toBe(0);
    expect(peak).toBeLessThanOrEqual(MAX_PARALLEL);
  });

  it('says how many scoreboards did not answer, and keeps the ones that did', async () => {
    const store = memoryStore();
    const impl = async (url) => {
      if (String(url).includes('esp.1')) throw new Error('ESPN 503');
      return ok(board());
    };

    const result = await warmFeed(store, { day: DAY, leagues: ['eng.1', 'esp.1'], fetchImpl: impl, now: T0 });

    expect(result).toMatchObject({ fetched: 2, saved: 1, failed: 1, error: 'ESPN 503', leagues: 1 });
  });

  it('names the competitions that actually play that day, for the live warm', async () => {
    const store = memoryStore();
    const impl = async (url) => ok(String(url).includes('eng.1') ? board() : { events: [] });

    const result = await warmFeed(store, { day: DAY, leagues: ['eng.1', 'esp.1'], fetchImpl: impl, now: T0 });

    expect(result.busy).toEqual(['eng.1']);
  });

  it('knows which competitions have a match in the live window now', async () => {
    const store = memoryStore();
    const at = (minutes) => new Date(T0 + minutes * 60 * 1000).toISOString();
    const events = (date, state) => [{ id: date, date, status: { type: { state } } }];
    await store.write(DAY, {
      'eng.1': { at: T0, events: events(at(-30), 'in') },
      'esp.1': { at: T0, events: events(at(15), 'pre') },
      'ita.1': { at: T0, events: events(at(180), 'pre') },
      'fra.1': { at: T0, events: events(at(-180), 'in') },
      'por.1': { at: T0, events: [] },
    });

    const result = await warmFeed(store, {
      day: DAY,
      leagues: ['eng.1', 'esp.1', 'ita.1', 'fra.1', 'por.1'],
      fetchImpl: async () => ok({ events: [] }),
      now: T0,
    });

    // On the pitch first — a status left on `in` three hours after kick-off is
    // not live work — then the kick-off inside half an hour. A match in three
    // hours is not in the window yet, and a competition with no fixture is not
    // live work at all.
    expect(result.playing).toEqual(['eng.1', 'esp.1']);
    expect(result.fetched).toBe(0);
  });

  it('spends the live budget on the competitions that are playing', async () => {
    const store = memoryStore();
    const hour = 60 * 60 * 1000;
    // Both rows are due; the quiet one is the staler, so only the priority list
    // can put the board whose score is moving first.
    await store.write('live', {
      'esp.1': { at: T0 - 2 * hour, events: [] },
      'eng.1': { at: T0 - hour, events: [] },
    });
    const espn = counter();

    const result = await warmFeed(store, {
      day: 'live',
      leagues: ['esp.1', 'eng.1'],
      priority: ['eng.1'],
      maxFetches: 1,
      fetchImpl: espn.impl,
      now: T0,
    });

    expect(result.fetched).toBe(1);
    expect(espn.calls).toHaveLength(1);
    expect(espn.calls[0]).toContain('/eng.1/scoreboard');
    expect(espn.calls[0]).not.toContain('dates=');
  });

  it('walks the live window by attempt, not by stored change', async () => {
    const days = new Map();
    const store = {
      async read(day) {
        const rows = days.get(day) ?? {};
        let at = 0;
        for (const entry of Object.values(rows)) at = Math.max(at, entry.at);
        return { at, leagues: { ...rows } };
      },
      async write(day, entries) {
        const rows = days.get(day) ?? {};
        for (const [slug, entry] of Object.entries(entries)) {
          if (!rows[slug] || entry.at >= rows[slug].at) rows[slug] = entry;
        }
        days.set(day, rows);
      },
      async touch(day, slugs, at) {
        const rows = days.get(day) ?? {};
        for (const slug of slugs) if (rows[slug]) rows[slug] = { ...rows[slug], tried: at };
        days.set(day, rows);
      },
    };
    const slugs = many(6);
    const asked = [];
    const impl = async (url) => {
      asked.push(String(url).match(/soccer\/([^/]+)\/scoreboard/)[1]);
      // The very same empty board every time, so nothing is ever rewritten.
      return ok({ events: [] });
    };

    await warmFeed(store, { day: 'live', leagues: slugs, priority: slugs, fetchImpl: impl, now: T0, maxFetches: 3 });
    await warmFeed(store, {
      day: 'live',
      leagues: slugs,
      priority: slugs,
      fetchImpl: impl,
      now: T0 + 5 * 60 * 1000,
      maxFetches: 3,
    });

    // Six competitions in the window and three slots: the second tick takes the
    // three that were not asked the first time, not the same three again.
    expect(asked).toHaveLength(6);
    expect(new Set(asked).size).toBe(6);
  });

  it('walks the discovery slice instead of re-reading the same empty rows', async () => {
    const days = new Map();
    const touched = [];
    const play = Array.from({ length: 20 }, (_, i) => `play.${i + 1}`);
    const empty = Array.from({ length: 8 }, (_, i) => `empty.${i + 1}`);
    const rows = {};
    for (const slug of play) rows[slug] = { at: T0 - 60 * 60 * 1000, events: board(slug).events };
    for (const slug of empty) rows[slug] = { at: T0 - 60 * 60 * 1000, events: [] };
    days.set(DAY, rows);
    const store = {
      async read(day) {
        const stored = days.get(day) ?? {};
        let at = 0;
        for (const entry of Object.values(stored)) at = Math.max(at, entry.at);
        return { at, leagues: { ...stored } };
      },
      async write(day, entries) {
        const stored = days.get(day) ?? {};
        for (const [slug, entry] of Object.entries(entries)) {
          if (!stored[slug] || entry.at >= stored[slug].at) stored[slug] = entry;
        }
        days.set(day, stored);
      },
      async touch(day, slugs, at) {
        const stored = days.get(day) ?? {};
        for (const slug of slugs) {
          touched.push(slug);
          if (stored[slug]) stored[slug] = { ...stored[slug], tried: at };
        }
        days.set(day, stored);
      },
    };
    // The same answers as stored: the plays are never rewritten either.
    const impl = async (url) => {
      const slug = String(url).match(/soccer\/([^/]+)\/scoreboard/)[1];
      return ok({ events: slug.startsWith('play.') ? board(slug).events : [] });
    };
    const leagues = [...play, ...empty];
    for (let tick = 0; tick < 2; tick += 1) {
      await warmFeed(store, {
        day: DAY,
        leagues,
        fetchImpl: impl,
        now: T0 + tick * 5 * 60 * 1000,
        maxFetches: 8,
      });
    }

    // Eight fetches, a quarter of them for discovery: two a tick, and the second
    // tick takes the two that were not asked, not the same pair again.
    expect(new Set(touched)).toEqual(new Set(['empty.1', 'empty.2', 'empty.3', 'empty.4']));
  });

  it('spends the day on the competitions that play, with a quarter for the empty ones', async () => {
    const store = memoryStore();
    const stale = (events) => ({ at: T0 - 120 * 60 * 1000, events });
    const fixture = (id) => ({
      id,
      date: new Date(T0 + 120 * 60 * 1000).toISOString(),
      status: { type: { state: 'pre' } },
    });
    const leagues = ['liga.1', 'liga.2', 'liga.3', 'liga.4', 'eng.1', 'esp.1', 'ita.1'];
    await store.write(DAY, {
      'liga.1': stale([]),
      'liga.2': stale([]),
      'liga.3': stale([]),
      'liga.4': stale([]),
      'eng.1': stale([fixture('a')]),
      'esp.1': stale([fixture('b')]),
      'ita.1': stale([fixture('c')]),
    });
    const espn = counter();

    const result = await warmFeed(store, { day: DAY, leagues, fetchImpl: espn.impl, now: T0, maxFetches: 4 });

    // A quarter of four is one discovery board: the three competitions with a
    // match go first even though every empty row is staler than they are.
    const dated = espn.calls.filter((url) => url.includes('dates='));
    expect(result.fetched).toBe(4);
    expect(dated).toHaveLength(4);
    expect(dated.filter((url) => /eng\.1|esp\.1|ita\.1/.test(url))).toHaveLength(3);
    expect(dated.filter((url) => url.includes('liga.'))).toHaveLength(1);
  });

  it('fills a day from the competitions never fetched before re-reading empty ones', async () => {
    const store = memoryStore();
    await store.write(DAY, { 'liga.1': { at: T0 - 120 * 60 * 1000, events: [] } });
    const espn = counter();

    await warmFeed(store, {
      day: DAY,
      leagues: ['liga.1', 'eng.1', 'esp.1'],
      fetchImpl: espn.impl,
      now: T0,
      maxFetches: 2,
    });

    const dated = espn.calls.filter((url) => url.includes('dates='));
    expect(dated).toHaveLength(2);
    expect(dated.some((url) => url.includes('liga.1'))).toBe(false);
  });

  it('spends only the discovery quarter on a day where no competition plays', async () => {
    const store = memoryStore();
    const slugs = many(6);
    await store.write(
      DAY,
      Object.fromEntries(slugs.map((slug) => [slug, { at: T0 - 120 * 60 * 1000, events: [] }])),
    );
    const espn = counter();

    const result = await warmFeed(store, { day: DAY, leagues: slugs, fetchImpl: espn.impl, now: T0, maxFetches: 4 });

    // Every empty board fetched is an attempt recorded: one of four here, and
    // never more than two in a tick's real budget.
    expect(result.fetched).toBe(1);
    expect(espn.calls).toHaveLength(1);
  });

  it('spends two of the quarter it holds for discovery and leaves the rest idle', async () => {
    const store = memoryStore();
    const play = Array.from({ length: 20 }, (_, i) => `play.${i + 1}`);
    const empty = Array.from({ length: 8 }, (_, i) => `empty.${i + 1}`);
    const rows = {};
    for (const slug of play) rows[slug] = { at: T0 - 120 * 60 * 1000, events: board(slug).events };
    for (const slug of empty) rows[slug] = { at: T0 - 120 * 60 * 1000, events: [] };
    await store.write(DAY, rows);
    const espn = counter();

    const result = await warmFeed(store, {
      day: DAY,
      leagues: [...play, ...empty],
      fetchImpl: espn.impl,
      now: T0,
      maxFetches: 17,
    });

    // Seventeen is the day's budget in the tick: four are held for discovery,
    // two are spent, and the other two stay idle instead of going to the plays.
    const dated = espn.calls.filter((url) => url.includes('dates='));
    expect(result.fetched).toBe(15);
    expect(dated.filter((url) => url.includes('play.'))).toHaveLength(13);
    expect(dated.filter((url) => url.includes('empty.'))).toHaveLength(2);
  });

  it('costs nothing once the day is warm', async () => {
    const store = memoryStore();
    const espn = counter();
    await warmFeed(store, { day: DAY, leagues: many(3), fetchImpl: espn.impl, now: T0 });
    const before = espn.calls.length;

    const again = await warmFeed(store, { day: DAY, leagues: many(3), fetchImpl: espn.impl, now: T0 });

    expect(again.fetched).toBe(0);
    expect(espn.calls).toHaveLength(before);
  });

  it('reuses a day the caller has already read', async () => {
    const store = memoryStore();
    await store.write(DAY, { 'eng.1': { at: T0 - 120 * 60 * 1000, events: [rawEvent('old')] } });
    const snapshot = await store.read(DAY);
    let reads = 0;
    const spied = {
      async read(day) {
        reads += 1;
        return store.read(day);
      },
      write: (day, entries) => store.write(day, entries),
    };
    const espn = counter();

    const result = await warmFeed(spied, {
      day: DAY,
      leagues: ['eng.1'],
      snapshot,
      fetchImpl: espn.impl,
      now: T0,
      maxFetches: 1,
    });

    // The day is not read again: the tick pays one D1 read for it, not two.
    expect(reads).toBe(0);
    expect(result.fetched).toBe(1);
    expect(result.saved).toBe(1);
    expect(result.leagues).toBe(1);
  });

  it('leaves the first visitor with nothing to fetch', async () => {
    const store = memoryStore();
    const espn = counter();
    const slugs = many(2 * MAX_FETCHES);
    for (let i = 0; i < 2; i += 1) await warmFeed(store, { day: DAY, leagues: slugs, fetchImpl: espn.impl, now: T0 });
    const warmed = espn.calls.length;

    const { ask, fetch } = harness({ store });
    const { body } = await ask({ day: DAY, leagues: slugs.join(',') }, T0);

    expect(fetch.calls).toHaveLength(0);
    expect(Object.keys(body.leagues)).toHaveLength(slugs.length);
    expect(warmed).toBe(slugs.length);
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
    expect(rounds).toBe(Math.ceil(90 / MAX_FETCHES));
  });

  it('a warm cache answers the whole day in one request, with no ESPN traffic', async () => {
    const { ask, fetch } = harness();
    const slugs = many(220);
    let missing = slugs;
    let guard = 0;
    while (missing.length > 0 && guard < 20) {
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

  it('never sends the second provider competitions to ESPN, nor echoes them back', async () => {
    const { ask, fetch } = harness();
    await ask({ day: DAY, leagues: 'por.2,eng.1' });

    expect(fetch.calls.some((url) => url.includes('por.2'))).toBe(false);
    expect(fetch.calls.some((url) => url.includes('eng.1'))).toBe(true);

    const { body } = await ask({ day: DAY, leagues: 'por.2' });
    expect(body.leagues).toEqual({});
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

    const { body } = await ask({ day: 'live', leagues: 'a.1,b.1' }, T0 + 35_000);

    expect(fetch.calls.length).toBe(before + 2);
    expect(Object.keys(body.leagues)).toHaveLength(2);
  });

  it('keeps a live board for half a minute, so a match day stays inside its writes', async () => {
    const { ask, fetch } = harness();
    await ask({ day: 'live', leagues: 'eng.1' });
    const before = fetch.calls.length;

    // Two poll rounds are inside the TTL: the same board answers both.
    await ask({ day: 'live', leagues: 'eng.1' }, T0 + 25_000);
    expect(fetch.calls).toHaveLength(before);

    // Past it, the board is asked again: this is the goal's delay.
    await ask({ day: 'live', leagues: 'eng.1' }, T0 + 31_000);
    expect(fetch.calls.length).toBe(before + 1);
  });

  it('asks the live board again when the button is pressed, inside the copy', async () => {
    const { ask, fetch } = harness();
    await ask({ day: 'live', leagues: 'eng.1' });
    const before = fetch.calls.length;

    // Five seconds in, a poll would still get the copy. The hand refresh does
    // not: it waits for ESPN, so the screen shows what the referee sees now.
    await ask({ day: 'live', leagues: 'eng.1', force: '1' }, T0 + 5_000);

    expect(fetch.calls.length).toBe(before + 1);
  });

  it('does not fetch for a hand refresh once the guard has closed the day', async () => {
    const { store, ask, fetch } = harness();
    await ask({ day: 'live', leagues: 'eng.1' });
    store.spend = async () => ({ dayTotal: 9000, liveTotal: 0, liveBase: 0 });
    const before = fetch.calls.length;

    const { body } = await ask({ day: 'live', leagues: 'eng.1', force: '1' }, T0 + 5_000);

    expect(fetch.calls).toHaveLength(before);
    expect(body).toMatchObject({ stale: true, throttled: true });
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
    const store = memoryStore();
    const warm = harness({ store });
    await warm.ask({ day: 'live', leagues: 'eng.1' });

    const broken = harness({ store, fail: true });
    const { body } = await broken.ask({ day: 'live', leagues: 'eng.1' }, T0 + 60_000);

    expect(body.leagues['eng.1']).toHaveLength(1);
    expect(body.missing).toEqual([]);
  });

  it('one request does not erase the leagues another just stored', async () => {
    const store = memoryStore();

    // Two people open the site at the same time and each fills a different part
    // of the table; the day is one row per competition, so neither write is lost.
    await Promise.all([
      harness({ store }).ask({ day: 'live', leagues: 'eng.1' }),
      harness({ store }).ask({ day: 'live', leagues: 'esp.1' }),
    ]);

    const { body } = await harness({ store }).ask({ day: 'live' });

    expect(Object.keys(body.leagues).sort()).toEqual(['eng.1', 'esp.1']);
  });

  it('refuses a slug that is not a competition', async () => {
    const { ask, fetch } = harness();
    const { body } = await ask({ day: DAY, leagues: 'eng.1,../../etc/passwd,esp.1' });

    expect(Object.keys(body.leagues).sort()).toEqual(['eng.1', 'esp.1']);
    expect(fetch.calls.every((url) => url.includes('site.api.espn.com'))).toBe(true);
  });

  it('stores the whole budget of a cold request, under the connection ceiling', async () => {
    let active = 0;
    let peak = 0;
    const impl = async () => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        if (active > MAX_PARALLEL) throw new Error('too many simultaneous connections');
        await new Promise((resolve) => setTimeout(resolve, 2));
        return ok(board());
      } finally {
        active -= 1;
      }
    };
    const request = new Request(`https://betbet.example/api/feed?day=${DAY}&leagues=${many(MAX_FETCHES).join(',')}`);

    const response = await handleFeed(request, {}, { store: memoryStore(), fetchImpl: impl, now: T0 });
    const body = await response.json();

    expect(Object.keys(body.leagues)).toHaveLength(MAX_FETCHES);
    expect(body.missing).toEqual([]);
    expect(peak).toBeLessThanOrEqual(MAX_PARALLEL);
  });

  it('stays inside the subrequest budget of one invocation', async () => {
    const { ask, fetch } = harness();
    await ask({ day: DAY, leagues: many(200).join(',') });

    expect(fetch.calls).toHaveLength(MAX_FETCHES);
  });
});
