import { describe, expect, it } from 'vitest';
import { sweepIfDue, warmAfterSweep, warmBothDays } from './index.js';

const MINUTE = 60 * 1000;
const T0 = 1_800_000_000_000;

/** A store with nothing to settle: sweep() then only records the run. */
function fakeStore() {
  const state = { last: null, writes: [], pings: 0, pingSources: [] };
  return {
    state,
    async lastSweep() {
      return state.last;
    },
    async markSweep(at, detail) {
      state.writes.push({ at, detail });
      state.last = { at, detail };
    },
    async markSchedulerPing(at, source = 'primary') {
      state.pings += 1;
      state.pingSources.push(source);
    },
    async dueLegGroups() {
      return [];
    },
    async lateTickets() {
      return [];
    },
    async lateArrivals() {
      return [];
    },
    async expireLegs() {
      return [];
    },
    async pruneLegs() {},
    async accountsWithPayload() {
      return [];
    },
  };
}

/** The feed store, in memory: one row per day and competition. */
function feedStore() {
  const days = new Map();
  const reads = [];
  /** The guard's one row a day: where the live counter stood when it opened. */
  const state = { budget: null };
  return {
    days,
    reads,
    state,
    async budget(day) {
      return state.budget;
    },
    async openBudget(day, liveBase, at) {
      if (!state.budget) state.budget = { liveBase, at };
    },
    async read(day) {
      reads.push(day);
      const rows = days.get(day) ?? {};
      let at = 0;
      for (const entry of Object.values(rows)) at = Math.max(at, entry.at);
      return { at, leagues: { ...rows } };
    },
    async write(day, entries) {
      days.set(day, { ...(days.get(day) ?? {}), ...entries });
    },
  };
}

/** An ESPN that always answers; only `eng.1` has a match today. */
function espn() {
  const calls = [];
  return {
    calls,
    impl: async (url) => {
      const href = String(url);
      calls.push(href);
      const events = href.includes('/eng.1/') ? [{ id: 'm1', competitions: [{ competitors: [] }] }] : [];
      return { ok: true, status: 200, json: async () => ({ events }) };
    },
  };
}

describe('the day write guard', () => {
  const kickoff = (id) => ({
    id,
    date: new Date(T0 + 240 * MINUTE).toISOString(),
    status: { type: { state: 'pre' } },
  });

  it('stops the discovery attempts once the day has written 50% of its share', async () => {
    const store = feedStore();
    const espn$ = espn();
    const rows = {};
    for (let i = 0; i < 20; i += 1) {
      rows[`play.${i}`] = { at: T0 - 25 * MINUTE, tried: 0, writes: 0, events: [kickoff(`p${i}`)] };
    }
    // Eight empties, so the quarter of twenty is five held back, not four.
    for (let i = 0; i < 8; i += 1) rows[`empty.${i}`] = { at: T0 - 25 * MINUTE, tried: 0, writes: 0, events: [] };
    // 2 300 of the day's 3 200 is past the first step.
    rows['play.0'].writes = 2300;
    store.days.set('20261202', rows);

    const result = await warmBothDays(store, {
      fetchImpl: espn$.impl,
      leagues: Object.keys(rows),
      day: '20261202',
      now: T0,
    });

    expect(result.budget).toEqual({ writes: 2300, mode: 'tight' });
    // Twenty fetches, five held back for discovery: the fifteen plays still go,
    // and not one attempt is recorded.
    expect(result.day.fetched).toBe(15);
    expect(result.day.attempted).toBe(0);
  });

  it('stretches the day TTL to twenty minutes once the day has written 50%', async () => {
    // Fifteen minutes old: past the usual ten, short of the twenty the first
    // step buys, so this only stays unfetched if the guard really moved the TTL.
    const run = async (writes) => {
      const store = feedStore();
      store.days.set('20261202', {
        'eng.1': { at: T0 - 15 * MINUTE, tried: 0, writes, events: [kickoff('m1')] },
      });
      const espn$ = espn();
      const result = await warmBothDays(store, {
        fetchImpl: espn$.impl,
        leagues: ['eng.1'],
        day: '20261202',
        now: T0,
      });
      return { result, calls: espn$.calls.length };
    };

    const normal = await run(0);
    expect(normal.result.budget.mode).toBe('normal');
    expect(normal.result.day.fetched).toBe(1);

    const tight = await run(1700);
    expect(tight.result.budget.mode).toBe('tight');
    expect(tight.result.day.fetched).toBe(0);
    expect(tight.calls).toBe(0);
  });

  it('stretches the day TTL once the day has written 85% of its share', async () => {
    // Twenty minutes old: past the usual ten, short of the relaxed thirty, so
    // this only stays unfetched if the guard really moved the TTL.
    const board = { at: T0 - 20 * MINUTE, tried: 0, writes: 0, events: [kickoff('m1')] };
    const run = async (writes) => {
      const store = feedStore();
      store.days.set('20261202', { 'eng.1': { ...board, writes } });
      const espn$ = espn();
      const result = await warmBothDays(store, {
        fetchImpl: espn$.impl,
        leagues: ['eng.1'],
        day: '20261202',
        now: T0,
      });
      return { result, calls: espn$.calls.length };
    };

    // The same board without the guard's count is fetched as usual.
    const normal = await run(0);
    expect(normal.result.budget.mode).toBe('normal');
    expect(normal.result.day.fetched).toBe(1);

    const throttled = await run(2800);
    expect(throttled.result.budget.mode).toBe('throttle');
    expect(throttled.result.day.fetched).toBe(0);
    expect(throttled.calls).toBe(0);
  });
});

describe('warmBothDays', () => {
  it('fills the day, then the live boards of the competitions that play', async () => {
    const store = feedStore();
    const espn$ = espn();

    const result = await warmBothDays(store, {
      fetchImpl: espn$.impl,
      leagues: ['eng.1', 'esp.1', 'ita.1'],
      dayFetches: 3,
      liveFetches: 2,
      now: T0,
    });

    expect(result?.day).toMatchObject({ fetched: 3, saved: 3, failed: 0, leagues: 3 });
    expect(result?.day?.busy).toEqual(['eng.1']);
    // Only the competition with a match is asked for live: two scoreboards of a
    // competition with nothing on would spend the live budget on nothing.
    const live = espn$.calls.filter((url) => !url.includes('dates='));
    expect(live).toHaveLength(1);
    expect(live[0]).toContain('/eng.1/scoreboard');
    expect(result?.live).toMatchObject({ day: 'live', fetched: 1, saved: 1, failed: 0 });
    expect(Object.keys(store.days.get('live'))).toEqual(['eng.1']);
  });

  it('asks the whole table for live when the day has nothing on', async () => {
    const store = feedStore();
    const espn$ = espn();

    const result = await warmBothDays(store, {
      fetchImpl: espn$.impl,
      leagues: ['esp.1', 'ita.1'],
      dayFetches: 2,
      liveFetches: 2,
      now: T0,
    });

    expect(result?.day?.busy).toEqual([]);
    expect(result?.live?.fetched).toBe(2);
    expect(espn$.calls.filter((url) => !url.includes('dates='))).toHaveLength(2);
  });

  it('sends the live budget to the competition playing now, not the stalest', async () => {
    const store = feedStore();
    const at = (minutes) => new Date(T0 + minutes * MINUTE).toISOString();
    // Both play today, but only eng.1 is on the pitch — and it is the fresher
    // row, so a plain staleness order would refresh esp.1's quiet board first.
    await store.write('20261202', {
      'esp.1': { at: T0 - 120 * MINUTE, events: [{ id: 'a', date: at(240), status: { type: { state: 'pre' } } }] },
      'eng.1': { at: T0 - 60 * MINUTE, events: [{ id: 'b', date: at(-20), status: { type: { state: 'in' } } }] },
    });
    const espn$ = espn();

    const result = await warmBothDays(store, {
      fetchImpl: espn$.impl,
      day: '20261202',
      leagues: ['eng.1', 'esp.1'],
      dayFetches: 0,
      liveFetches: 1,
      now: T0,
    });

    expect(result?.day?.playing).toEqual(['eng.1']);
    const live = espn$.calls.filter((url) => !url.includes('dates='));
    expect(live).toHaveLength(1);
    expect(live[0]).toContain('/eng.1/scoreboard');
  });

  it('reads the day once per tick and hands the snapshot to the warm', async () => {
    const store = feedStore();
    const at = (minutes) => new Date(T0 + minutes * MINUTE).toISOString();
    await store.write('20261202', {
      'eng.1': { at: T0 - 120 * MINUTE, events: [{ id: 'live', date: at(-20), status: { type: { state: 'in' } } }] },
      'esp.1': { at: T0 - 120 * MINUTE, events: [{ id: 'late', date: at(240), status: { type: { state: 'pre' } } }] },
    });
    const espn$ = espn();

    await warmBothDays(store, {
      fetchImpl: espn$.impl,
      day: '20261202',
      leagues: ['eng.1', 'esp.1'],
      budget: 6,
      now: T0,
    });

    // One read to decide the split, none inside the warm: the day is not read
    // twice in the same tick.
    expect(store.reads.filter((day) => day === '20261202')).toHaveLength(1);
  });

  it('hands the live reserve its window does not need back to the day', async () => {
    const store = feedStore();
    const at = (minutes) => new Date(T0 + minutes * MINUTE).toISOString();
    const event = (id, minutes, state) => ({ id, date: at(minutes), status: { type: { state } } });
    const leagues = Array.from({ length: 25 }, (_, index) => `liga.${index + 1}`);
    const rows = {};
    for (const slug of leagues) rows[slug] = { at: T0 - 120 * MINUTE, events: [event(slug, 240, 'pre')] };
    // One competition is on the pitch, so one live scoreboard is enough.
    rows['eng.1'] = { at: T0 - 120 * MINUTE, events: [event('live', -20, 'in')] };
    await store.write('20261202', rows);

    const calls = [];
    const impl = async (url) => {
      const href = String(url);
      calls.push(href);
      const slug = href.match(/soccer\/([^/]+)\/scoreboard/)[1];
      // The very same events come back, so nothing is rewritten and `at` stays
      // old: exactly the answer that made a top-up pass ask for the same boards
      // twice.
      return { ok: true, status: 200, json: async () => ({ events: rows[slug].events }) };
    };

    const result = await warmBothDays(store, {
      fetchImpl: impl,
      day: '20261202',
      leagues: [...leagues, 'eng.1'],
      budget: 10,
      now: T0,
    });

    // Seven for the day, one for the one live competition, and the two the
    // window did not need go back to the day: nine and one in one budget.
    expect(result?.day?.fetched).toBe(9);
    expect(result?.live?.fetched).toBe(1);
    expect(result?.day?.playing).toEqual(['eng.1']);
    expect(result?.live?.playing).toEqual(['eng.1']);
    const dated = calls.filter((url) => url.includes('dates='));
    expect(dated).toHaveLength(9);
    expect(calls.filter((url) => !url.includes('dates='))).toHaveLength(1);
    // Nine different competitions: the day never asks twice for a scoreboard it
    // has already fetched in this tick.
    const fetched = dated.map((url) => url.match(/soccer\/([^/]+)\/scoreboard/)[1]);
    expect(new Set(fetched).size).toBe(9);
  });

  it('does nothing without a store', async () => {
    expect(await warmBothDays(null)).toBeNull();
  });
});

describe('warmAfterSweep', () => {
  // The whole table is cold: thirty competitions nothing has stored yet.
  const cold = Array.from({ length: 30 }, (_, index) => `lg.${index}`);

  it('keeps the live reservation while the day is cold', async () => {
    const store = feedStore();
    const espn$ = espn();

    const result = await warmAfterSweep({ fetched: 0 }, store, {
      fetchImpl: espn$.impl,
      leagues: cold,
      now: T0,
    });

    // Nothing is stored, so the day knows no window at all: the live board keeps
    // its six, because a table nobody has read yet may be full of matches.
    expect(result?.day?.fetched).toBe(14);
    expect(result?.day?.saved).toBe(14);
    expect(result?.live?.fetched).toBe(6);
    // Fourteen for the day, six for the live boards: exactly the twenty an
    // invocation may fetch.
    expect(espn$.calls).toHaveLength(20);
    expect(espn$.calls.filter((url) => url.includes('dates='))).toHaveLength(14);
  });

  it('spends only what the sweep left', async () => {
    const store = feedStore();
    const espn$ = espn();

    const result = await warmAfterSweep({ fetched: 17 }, store, {
      fetchImpl: espn$.impl,
      leagues: cold,
      now: T0,
    });

    // Three left, and the live board's reservation holds them all.
    expect(result?.day?.fetched).toBe(0);
    expect(result?.live?.fetched).toBe(3);
    expect(espn$.calls).toHaveLength(3);
  });

  it('asks for nothing when the sweep spent the whole invocation', async () => {
    const store = feedStore();
    const espn$ = espn();

    const result = await warmAfterSweep({ fetched: 20 }, store, {
      fetchImpl: espn$.impl,
      leagues: cold,
      now: T0,
    });

    // No budget, no work — and no read of the day to discover there is none.
    expect(result).toEqual({ day: null, live: null });
    expect(store.reads).toHaveLength(0);
    expect(espn$.calls).toHaveLength(0);
  });
});

describe('sweepIfDue', () => {
  it('sweeps when the referee never ran', async () => {
    const store = fakeStore();
    const result = await sweepIfDue(store, 'request');

    expect(result).toEqual({
      groups: 0,
      fetched: 0,
      failed: 0,
      settled: 0,
      voided: 0,
      scored: 0,
      closed: [],
      // This store cannot repair, and the sweep still ends clean.
      repaired: 0,
    });
    // The claim comes before the sweep, so a second request cannot start one.
    expect(store.state.writes[0].detail).toMatchObject({ trigger: 'request', running: true });
    expect(store.state.writes.at(-1).detail).toMatchObject({ trigger: 'request', settled: 0 });
  });

  it('records the scheduler ping even when the sweep is throttled', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now(), detail: null };

    expect(await sweepIfDue(store, 'scheduler')).toBeNull();
    expect(store.state.pings).toBe(1);
    expect(store.state.pingSources).toEqual(['primary']);

    // The external cron's ping is recorded apart from the GitHub schedule.
    expect(await sweepIfDue(store, 'scheduler-cron')).toBeNull();
    expect(store.state.pingSources).toEqual(['primary', 'cron']);
  });

  it('keeps the ten-minute rhythm for ordinary requests', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now() - MINUTE, detail: null };

    expect(await sweepIfDue(store, 'request')).toBeNull();
    expect(store.state.writes).toHaveLength(0);
  });

  it('runs a minute after the last sweep when someone asks for verdicts', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now() - 61 * 1000, detail: null };

    const result = await sweepIfDue(store, 'settlement-poll', { every: MINUTE, maxGroups: 2 });

    expect(result?.settled).toBe(0);
    expect(store.state.writes.at(-1).detail).toMatchObject({ trigger: 'settlement-poll' });
  });

  it('still throttles the verdict poll to that minute', async () => {
    const store = fakeStore();
    store.state.last = { at: Date.now() - 30 * 1000, detail: null };

    expect(await sweepIfDue(store, 'settlement-poll', { every: MINUTE })).toBeNull();
    expect(store.state.writes).toHaveLength(0);
  });
});
