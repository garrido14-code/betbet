import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleApi,
  finalizeLeagues,
  finalizeWeek,
  finalizeWeekIfNeeded,
  finalizeMonth,
  finalizeMonthIfNeeded,
  creditAllPrizePoints,
  resetLeagueMigration,
  computeLeagueWarnings,
  divisionCuts,
  divisionMoves,
  weeklyOrder,
  memoryStore,
  weekKeyOf,
  monthKeyOf,
  isWarningDay,
  isInactiveWarningDay,
} from './api.js';

function reg(store, i) {
  return store.createPlayer({
    id: `u${i}`,
    name: `User ${i}`,
    nickname: `u${i}`,
    nicknameKey: `u${i}`,
    payload: null,
    revision: 0,
    updatedAt: Date.now(),
    xp: 0,
    wins: 0,
    settled: 0,
    division: 1,
    weeklyXp: 0,
    monthlyXp: 0,
    weekKey: null,
    monthKey: null,
    weeklySettled: 0,
    trophies: 0,
    prizePoints: 0,
    createdAt: Date.now(),
    tokenHash: `t${i}`,
  });
}

describe('weekKeyOf / monthKeyOf', () => {
  it('returns a Monday date for the week', () => {
    const k = weekKeyOf(Date.parse('2026-12-07T12:00:00.000Z')); // Monday
    // Monday of that week
    expect(k).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it('monthKey returns YYYY-MM', () => {
    expect(monthKeyOf(Date.parse('2026-12-07T12:00:00.000Z'))).toBe('2026-12');
  });
});

describe('finalizeWeekIfNeeded idempotency', () => {
  let store;
  beforeEach(() => { store = memoryStore(); });
  it('first call initializes marker without finalizing', async () => {
    const now = Date.now();
    const r = await finalizeWeekIfNeeded(store, now);
    expect(r.finalized).toBe(false);
    const last = await store.getLeagueState('lastFinalizedWeek');
    expect(last).toBe(weekKeyOf(now));
  });
  it('same week does not finalize', async () => {
    const now = Date.now();
    await finalizeWeekIfNeeded(store, now);
    const r = await finalizeWeekIfNeeded(store, now + 1000);
    expect(r.finalized).toBe(false);
  });
});

describe('weekly finalization promotion/demotion/prizes', () => {
  let store;
  beforeEach(async () => {
    store = memoryStore();
    // 12 users in division 1
    for (let i = 0; i < 12; i += 1) await reg(store, i);
    const past = Date.now() - 7 * 24 * 60 * 60 * 1000;
    // give weekly xp: top 3 high, bottom 2 zero, rest mid
    for (let i = 0; i < 12; i += 1) {
      const xp = i < 3 ? 100 - i * 10 : i < 10 ? 50 : 0;
      await store.recordLeagueXp(`u${i}`, xp, past, 1);
    }
    // A division below 1, so the first division is not the last one, with
    // enough active players to receive the two demoted places.
    await reg(store, 98);
    await reg(store, 99);
    await store.setDivision('u98', 2);
    await store.setDivision('u99', 2);
    await store.recordLeagueXp('u98', 10, past, 1);
    await store.recordLeagueXp('u99', 10, past, 1);
    // set marker to past week
    await store.setLeagueState('lastFinalizedWeek', weekKeyOf(past));
  });

  it('promotes top active and demotes bottom 2 when division has >=10', async () => {
    const now = Date.now();
    const r = await finalizeWeekIfNeeded(store, now);
    expect(r.finalized).toBe(true);
    // top 3 in division 1 get prizes, no promotion (already 1st)
    for (let i = 0; i < 3; i += 1) {
      const u = await store.accountById(`u${i}`);
      expect(Number(u.prizePoints)).toBeGreaterThan(0);
      expect(Number(u.trophies)).toBe(1);
      expect(Number(u.division)).toBe(1);
    }
    // bottom 2 (u10, u11) demoted to division 2
    for (const i of [10, 11]) {
      const u = await store.accountById(`u${i}`);
      expect(Number(u.division)).toBe(2);
    }
  });
});

describe('the profit week (from 21 December 2026)', () => {
  const WEEK = '2026-12-21';
  const AT = Date.parse('2026-12-23T12:00:00Z');

  it('promotes and pays the best active players even when every XP is negative', async () => {
    const store = memoryStore();
    for (let i = 0; i < 12; i += 1) {
      await reg(store, i);
      await store.setDivision(`u${i}`, 2);
      // All twelve lost: the least negative XP is the best of the week.
      await store.recordLeagueXp(`u${i}`, -(i + 1), AT, 1);
    }
    // Division 3 has two active players to receive the two demoted places.
    await reg(store, 98);
    await reg(store, 99);
    await store.setDivision('u98', 3);
    await store.setDivision('u99', 3);
    await store.recordLeagueXp('u98', 5, AT, 1);
    await store.recordLeagueXp('u99', 6, AT, 1);
    const players = (await store.allAccounts()).filter((row) => Number(row.division) === 2);
    const cuts = divisionCuts(players, 2, 3, AT);
    expect(cuts.up).toEqual({ places: 2, xp: -2 });
    expect(cuts.upIds).toEqual(['u0', 'u1']);
    expect(cuts.down).toEqual({ places: 2, xp: -10 });

    await finalizeWeek(store, WEEK);
    expect(Number((await store.accountById('u0')).division)).toBe(1);
    expect(Number((await store.accountById('u1')).division)).toBe(1);
    expect(Number((await store.accountById('u0')).prizePoints)).toBeGreaterThan(0);
    expect(Number((await store.accountById('u1')).prizePoints)).toBeGreaterThan(0);
    expect(Number((await store.accountById('u10')).division)).toBe(3);
    expect(Number((await store.accountById('u11')).division)).toBe(3);
    const recaps = JSON.parse((await store.accountById('u0')).weekRecaps);
    expect(recaps[0]).toMatchObject({ week: WEEK, weeklyXp: -1 });
  });
});

describe('promotion from lower division', () => {
  let store;
  beforeEach(async () => {
    store = memoryStore();
    for (let i = 0; i < 4; i += 1) await reg(store, i);
    // put all in division 2
    for (let i = 0; i < 4; i += 1) await store.setDivision(`u${i}`, 2);
    const past = Date.now() - 7 * 24 * 60 * 60 * 1000;
    // u0, u1 active with xp; u2, u3 inactive (0 settled) -> but recordLeagueXp with 0 settledInc? set settled 0
    await store.recordLeagueXp('u0', 50, past, 1);
    await store.recordLeagueXp('u1', 30, past, 1);
    // u2/u3 no recordLeagueXp -> weeklySettled 0, weeklyXp 0
    await store.setLeagueState('lastFinalizedWeek', weekKeyOf(past));
  });

  it('top 2 active promote to division 1 and get prizes', async () => {
    const now = Date.now();
    await finalizeWeekIfNeeded(store, now);
    const u0 = await store.accountById('u0');
    const u1 = await store.accountById('u1');
    expect(Number(u0.division)).toBe(1);
    expect(Number(u1.division)).toBe(1);
    expect(Number(u0.prizePoints)).toBeGreaterThan(0);
    expect(Number(u1.prizePoints)).toBeGreaterThan(0);
  });
});

describe('promotion requires at least one closed bet', () => {
  let store;
  beforeEach(async () => {
    store = memoryStore();
    for (let i = 0; i < 4; i += 1) await reg(store, i);
    for (let i = 0; i < 4; i += 1) await store.setDivision(`u${i}`, 2);
    const past = Date.now() - 7 * 24 * 60 * 60 * 1000;
    // high xp but no settled bet (recordLeagueXp with 0 settledInc)
    await store.recordLeagueXp('u0', 100, past, 0);
    await store.setLeagueState('lastFinalizedWeek', weekKeyOf(past));
  });

  it('does not promote without a closed bet', async () => {
    const now = Date.now();
    await finalizeWeekIfNeeded(store, now);
    const u0 = await store.accountById('u0');
    expect(Number(u0.division)).toBe(2);
  });
});

describe('new user placement', () => {
  let store;
  beforeEach(() => { store = memoryStore(); });
  it('places in last division if not full', async () => {
    for (let i = 0; i < 9; i += 1) {
      await store.createPlayer({
        id: `a${i}`, name: `A${i}`, nickname: `a${i}`, nicknameKey: `a${i}`,
        payload: null, revision: 0, updatedAt: Date.now(), xp: 0, wins: 0, settled: 0,
        division: 1, weeklyXp: 0, monthlyXp: 0, weekKey: null, monthKey: null,
        weeklySettled: 0, trophies: 0, prizePoints: 0, createdAt: Date.now(), tokenHash: `ta${i}`,
      });
    }
    const d = await store.nextPlacementDivision();
    expect(d).toBe(1);
  });
  it('creates new division when last is full', async () => {
    for (let i = 0; i < 10; i += 1) {
      await store.createPlayer({
        id: `b${i}`, name: `B${i}`, nickname: `b${i}`, nicknameKey: `b${i}`,
        payload: null, revision: 0, updatedAt: Date.now(), xp: 0, wins: 0, settled: 0,
        division: 1, weeklyXp: 0, monthlyXp: 0, weekKey: null, monthKey: null,
        weeklySettled: 0, trophies: 0, prizePoints: 0, createdAt: Date.now(), tokenHash: `tb${i}`,
      });
    }
    const d = await store.nextPlacementDivision();
    expect(d).toBe(2);
  });
});

describe('monthly weighting', () => {
  let store;
  beforeEach(async () => {
    store = memoryStore();
    await reg(store, 0);
    await store.setDivision('u0', 2); // 2nd division -> 90%
  });
  it('weights monthly XP by division at earn time', async () => {
    const now = Date.now();
    await store.recordLeagueXp('u0', 10, now, 1);
    const u = await store.accountById('u0');
    expect(Number(u.weeklyXp)).toBe(10);
    expect(Number(u.monthlyXp)).toBeCloseTo(9, 5);
  });
});

describe('creditPrizePoints', () => {
  it('moves prizePoints into wallet balance and resets', async () => {
    const store = memoryStore();
    await store.createPlayer({
      id: 'c1', name: 'C1', nickname: 'c1', nicknameKey: 'c1',
      payload: JSON.stringify({ wallet: { balance: 50, bets: [] } }),
      revision: 0, updatedAt: Date.now(), xp: 0, wins: 0, settled: 0,
      division: 1, weeklyXp: 0, monthlyXp: 0, weekKey: null, monthKey: null,
      weeklySettled: 0, trophies: 0, prizePoints: 25, createdAt: Date.now(), tokenHash: 'tc1',
    });
    await creditAllPrizePoints(store);
    const u = await store.accountById('c1');
    expect(Number(u.prizePoints)).toBe(0);
    const p = JSON.parse(u.payload);
    expect(p.wallet.balance).toBe(75);
  });
});

describe('resetLeagueMigration', () => {
  it('resets XP and balance once', async () => {
    const store = memoryStore();
    await store.createPlayer({
      id: 'r1', name: 'R1', nickname: 'r1', nicknameKey: 'r1',
      payload: JSON.stringify({ wallet: { balance: 999, bets: [] } }),
      revision: 0, updatedAt: Date.now(), xp: 42, wins: 5, settled: 5,
      division: 2, weeklyXp: 10, monthlyXp: 9, weekKey: 'x', monthKey: 'y',
      weeklySettled: 1, trophies: 2, prizePoints: 50, createdAt: Date.now(), tokenHash: 'tr1',
    });
    const first = await resetLeagueMigration(store);
    expect(first.reset).toBe(1);
    const u = await store.accountById('r1');
    expect(Number(u.xp)).toBe(0);
    expect(Number(u.weeklyXp)).toBe(0);
    expect(Number(u.trophies)).toBe(0);
    const p = JSON.parse(u.payload);
    expect(p.wallet.balance).toBe(100);
    const second = await resetLeagueMigration(store);
    expect(second.skipped).toBe(true);
  });
});

describe('finalizeLeagues lock', () => {
  it('returns locked when lock is held', async () => {
    const store = memoryStore();
    await store.setLeagueState('lock:finalize', String(Date.now()));
    const r = await finalizeLeagues(store, Date.now());
    expect(r.locked).toBe(true);
    expect(r.recaps).toEqual([]);
  });
  it('releases lock after run', async () => {
    const store = memoryStore();
    await finalizeLeagues(store, Date.now());
    const lock = await store.getLeagueState('lock:finalize');
    expect(lock).toBe('0');
  });
});

describe('finalizeWeek recaps', () => {
  it('returns recaps for settled players', async () => {
    const store = memoryStore();
    for (let i = 0; i < 12; i += 1) await reg(store, i);
    const past = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 12; i += 1) {
      const xp = i < 3 ? 100 - i * 10 : i < 10 ? 50 : 0;
      await store.recordLeagueXp(`u${i}`, xp, past, 1);
    }
    await store.setLeagueState('lastFinalizedWeek', weekKeyOf(past));
    const r = await finalizeLeagues(store, Date.now());
    expect(Array.isArray(r.recaps)).toBe(true);
    expect(r.recaps.length).toBeGreaterThan(0);
  });

  it('keeps the same close on the account, so a missed push still shows', async () => {
    const store = memoryStore();
    for (let i = 0; i < 12; i += 1) await reg(store, i);
    const past = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 12; i += 1) {
      const xp = i < 3 ? 100 - i * 10 : i < 10 ? 50 : 0;
      await store.recordLeagueXp(`u${i}`, xp, past, 1);
    }
    await store.setLeagueState('lastFinalizedWeek', weekKeyOf(past));
    const r = await finalizeLeagues(store, Date.now());
    const recap = r.recaps.find((row) => row.accountId === 'u0');
    const kept = JSON.parse((await store.accountById('u0')).weekRecaps);
    expect(kept).toEqual([
      {
        week: weekKeyOf(past),
        rank: recap.rank,
        weeklyXp: recap.weeklyXp,
        oldDivision: recap.oldDivision,
        newDivision: recap.newDivision,
        prizePoints: recap.prizePoints,
      },
    ]);
  });

  it('keeps the earlier closes too, newest first', async () => {
    const store = memoryStore();
    await reg(store, 0);
    const now = Date.now();
    const older = now - 14 * 24 * 60 * 60 * 1000;
    const newer = now - 7 * 24 * 60 * 60 * 1000;
    await store.recordLeagueXp('u0', 10, older, 1);
    await finalizeWeek(store, weekKeyOf(older));
    await store.recordLeagueXp('u0', 20, newer, 1);
    await finalizeWeek(store, weekKeyOf(newer));
    const kept = JSON.parse((await store.accountById('u0')).weekRecaps);
    expect(kept.map((row) => row.week)).toEqual([weekKeyOf(newer), weekKeyOf(older)]);
    expect(kept.map((row) => row.weeklyXp)).toEqual([20, 10]);
  });

  it('keeps only the newest closes', async () => {
    const store = memoryStore();
    await reg(store, 0);
    const start = Date.now() - 13 * 7 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 13; i += 1) {
      const at = start + i * 7 * 24 * 60 * 60 * 1000;
      await store.recordLeagueXp('u0', 10, at, 1);
      await finalizeWeek(store, weekKeyOf(at));
    }
    const kept = JSON.parse((await store.accountById('u0')).weekRecaps);
    expect(kept).toHaveLength(12);
    expect(kept[0].week).toBe(weekKeyOf(start + 12 * 7 * 24 * 60 * 60 * 1000));
  });
});

describe('finalizeMonthIfNeeded', () => {
  let store;
  beforeEach(async () => {
    store = memoryStore();
    await reg(store, 0);
    await reg(store, 1);
    const past = Date.now() - 40 * 24 * 60 * 60 * 1000;
    await store.recordLeagueXp('u0', 50, past, 1);
    await store.recordLeagueXp('u1', 10, past, 1);
    await store.setLeagueState('lastFinalizedMonth', monthKeyOf(past));
  });
  it('awards top 3 and resets monthly', async () => {
    const now = Date.now();
    const r = await finalizeMonthIfNeeded(store, now);
    expect(r.finalized).toBe(true);
    const u0 = await store.accountById('u0');
    expect(Number(u0.prizePoints)).toBeGreaterThan(0);
    expect(Number(u0.monthlyXp)).toBe(0);
  });
});

describe('Sunday warning in the tick', () => {
  const SUNDAY = Date.parse('2026-12-13T12:00:00Z');
  const SUNDAY_LATE = Date.parse('2026-12-13T21:30:00Z');

  /** Three divisions with active players, one phone each. */
  async function setup() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(SUNDAY));
    const store = memoryStore();
    const add = async (i, division, xp) => {
      await reg(store, i);
      await store.setDivision(`u${i}`, division);
      await store.recordLeagueXp(`u${i}`, xp, SUNDAY, 1);
      await store.savePushSub(
        `u${i}`,
        { endpoint: `https://push.example/${i}`, p256dh: 'p'.repeat(80), auth: 'a'.repeat(20) },
        SUNDAY,
      );
    };
    for (let i = 0; i < 12; i += 1) {
      const xp = i < 3 ? 100 - i * 10 : i < 10 ? 50 : 0;
      await add(i, 2, xp);
    }
    await add(98, 3, 5);
    await add(99, 3, 6);
    // The one-time division migration would reshuffle the board by total XP;
    // a live store has this mark already.
    await store.setLeagueState('divisionsAssignedV1', '1');
    return store;
  }

  /** Counts every delivery attempt, sent or failed, one per phone. */
  function track(store) {
    const attempts = [];
    const original = store.notePushDelivery.bind(store);
    store.notePushDelivery = async (endpoint, accountId, status, now) => {
      attempts.push({ endpoint, accountId, status });
      return original(endpoint, accountId, status, now);
    };
    return attempts;
  }

  function tick(store) {
    return handleApi(
      new Request('https://betbet.test/api/tick', {
        method: 'GET',
        headers: { authorization: 'Bearer segredo' },
      }),
      store,
      {
        tickToken: 'segredo',
        tick: async () => null,
        push: { publicKey: 'k', privateJwk: { d: 'd', x: 'x', y: 'y' }, subject: 's' },
      },
    );
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('warns the promotion and relegation places once, not twice', async () => {
    const store = await setup();
    const attempts = track(store);

    expect((await tick(store)).status).toBe(200);
    expect(attempts.length).toBe(6);
    expect(attempts.map((a) => a.accountId).sort()).toEqual([
      'u0',
      'u1',
      'u10',
      'u11',
      'u98',
      'u99',
    ]);

    // A second tick later the same Sunday finds the week already warned.
    vi.setSystemTime(new Date(SUNDAY_LATE));
    expect((await tick(store)).status).toBe(200);
    expect(attempts.length).toBe(6);
  });

  it('is not blocked by the old Wednesday mark', async () => {
    const store = await setup();
    // The mid-week pass left this mark before the Sunday warning existed.
    await store.setLeagueState('lastWarningWeek', weekKeyOf(SUNDAY));
    const attempts = track(store);

    expect((await tick(store)).status).toBe(200);
    expect(attempts.length).toBe(6);
  });
});

describe('Inactive warning in the tick', () => {
  const FRIDAY = Date.parse('2026-12-11T12:00:00Z');
  const SUNDAY = Date.parse('2026-12-13T12:00:00Z');

  async function setup({ lower = true } = {}) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(FRIDAY));
    const store = memoryStore();
    const add = async (i, division, xp, active = true) => {
      await reg(store, i);
      await store.setDivision(`u${i}`, division);
      if (active) await store.recordLeagueXp(`u${i}`, xp, FRIDAY, 1);
      await store.savePushSub(
        `u${i}`,
        { endpoint: `https://push.example/${i}`, p256dh: 'p'.repeat(80), auth: 'a'.repeat(20) },
        FRIDAY,
      );
    };
    for (let i = 0; i < 10; i += 1) await add(i, 2, 100 - i);
    await add(10, 2, 0, false);
    await add(11, 2, 0, false);
    if (lower) {
      await add(98, 3, 5);
      await add(99, 3, 6);
    }
    await store.setLeagueState('divisionsAssignedV1', '1');
    return store;
  }

  function track(store) {
    const attempts = [];
    const original = store.notePushDelivery.bind(store);
    store.notePushDelivery = async (endpoint, accountId, status, now) => {
      attempts.push({ endpoint, accountId, status });
      return original(endpoint, accountId, status, now);
    };
    return attempts;
  }

  function tick(store) {
    return handleApi(
      new Request('https://betbet.test/api/tick', {
        method: 'GET',
        headers: { authorization: 'Bearer segredo' },
      }),
      store,
      {
        tickToken: 'segredo',
        tick: async () => null,
        push: { publicKey: 'k', privateJwk: { d: 'd', x: 'x', y: 'y' }, subject: 's' },
      },
    );
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('warns only inactive players at risk, once on Friday', async () => {
    const store = await setup();
    const attempts = track(store);

    expect((await tick(store)).status).toBe(200);
    expect(attempts.map((a) => a.accountId).sort()).toEqual(['u10', 'u11']);
    expect(await store.getLeagueState('lastInactiveWarningWeek')).toBe(weekKeyOf(FRIDAY));

    vi.setSystemTime(new Date('2026-12-11T21:00:00Z'));
    expect((await tick(store)).status).toBe(200);
    expect(attempts.length).toBe(2);
  });

  it('does not block the Sunday warning', async () => {
    const store = await setup();
    const attempts = track(store);

    await tick(store);
    expect(attempts.length).toBe(2);
    vi.setSystemTime(new Date(SUNDAY));
    await tick(store);
    expect(attempts.length).toBe(8);
  });

  it('stays quiet when no descent is possible', async () => {
    const store = await setup({ lower: false });
    const attempts = track(store);

    expect((await tick(store)).status).toBe(200);
    expect(attempts.length).toBe(0);
  });
});

describe('isInactiveWarningDay', () => {
  it('warns on Friday', () => {
    expect(isInactiveWarningDay(Date.parse('2026-12-11T00:05:00Z'))).toBe(true);
    expect(isInactiveWarningDay(Date.parse('2026-12-11T22:00:00Z'))).toBe(true);
  });

  it('stays quiet on the other days', () => {
    expect(isInactiveWarningDay(Date.parse('2026-12-10T09:00:00Z'))).toBe(false); // Thursday
    expect(isInactiveWarningDay(Date.parse('2026-12-12T09:00:00Z'))).toBe(false); // Saturday
    expect(isInactiveWarningDay(Date.parse('2026-12-13T09:00:00Z'))).toBe(false); // Sunday
  });

  it('follows the Lisbon calendar, not UTC', () => {
    // Thursday 23:30 UTC is already Friday in Lisbon in summer (UTC+1).
    expect(isInactiveWarningDay(Date.parse('2026-07-09T23:30:00Z'))).toBe(true);
  });
});

describe('isWarningDay', () => {
  it('warns on the Sunday before the Monday close', () => {
    expect(isWarningDay(Date.parse('2026-12-13T00:05:00Z'))).toBe(true);
    expect(isWarningDay(Date.parse('2026-12-13T22:00:00Z'))).toBe(true);
  });

  it('stays quiet on the other days', () => {
    expect(isWarningDay(Date.parse('2026-12-12T09:00:00Z'))).toBe(false); // Saturday
    expect(isWarningDay(Date.parse('2026-12-14T09:00:00Z'))).toBe(false); // Monday
    expect(isWarningDay(Date.parse('2026-12-09T09:00:00Z'))).toBe(false); // Wednesday
  });

  it('follows the Lisbon calendar, not UTC', () => {
    // Saturday 23:30 UTC is already Sunday in Lisbon in summer (UTC+1).
    expect(isWarningDay(Date.parse('2026-07-11T23:30:00Z'))).toBe(true);
  });
});

describe('computeLeagueWarnings', () => {
  let store;
  beforeEach(async () => {
    store = memoryStore();
    for (let i = 0; i < 12; i += 1) await reg(store, i);
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 12; i += 1) {
      const xp = i < 3 ? 100 - i * 10 : i < 10 ? 50 : 0;
      await store.recordLeagueXp(`u${i}`, xp, past, 1);
    }
  });

  it('warns the top active players (promotion) in divisions above 1', async () => {
    // move everyone to division 2 so promotion applies
    for (let i = 0; i < 12; i += 1) await store.setDivision(`u${i}`, 2);
    const warnings = await computeLeagueWarnings(store, Date.now());
    const promos = warnings.filter((w) => w.kind === 'promotion' && w.division === 2);
    expect(promos.length).toBe(2);
    for (const w of promos) {
      expect(w.division).toBe(2);
    }
  });

  it('reports the XP still missing on each line', async () => {
    for (let i = 0; i < 12; i += 1) await store.setDivision(`u${i}`, 2);
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    await reg(store, 98);
    await reg(store, 99);
    await store.setDivision('u98', 3);
    await store.setDivision('u99', 3);
    await store.recordLeagueXp('u98', 5, past, 1);
    await store.recordLeagueXp('u99', 6, past, 1);
    const warnings = await computeLeagueWarnings(store, Date.now());
    const promo = warnings.filter((w) => w.kind === 'promotion' && w.division === 2);
    // u0 has 100 XP and the last place that goes up has 90: 10 above the line.
    expect(promo.find((w) => w.accountId === 'u0').gap).toBe(10);
    expect(promo.find((w) => w.accountId === 'u1').gap).toBe(0);
    // The last safe place sits at 50 XP, and both demotees have 0.
    const rel = warnings.filter((w) => w.kind === 'relegation' && w.division === 2);
    expect(rel.length).toBe(2);
    for (const w of rel) expect(w.gap).toBe(50);
  });

  it('does not warn promotion in division 1', async () => {
    const warnings = await computeLeagueWarnings(store, Date.now());
    const promos = warnings.filter((w) => w.kind === 'promotion');
    expect(promos.length).toBe(0);
  });

  it('warns bottom 2 active players of relegation when division has >= 10', async () => {
    // The last division never descends, so a division above it must exist.
    for (let i = 0; i < 12; i += 1) await store.setDivision(`u${i}`, 2);
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    await reg(store, 98);
    await reg(store, 99);
    await store.setDivision('u98', 3);
    await store.setDivision('u99', 3);
    await store.recordLeagueXp('u98', 5, past, 1);
    await store.recordLeagueXp('u99', 6, past, 1);
    const warnings = await computeLeagueWarnings(store, Date.now());
    const rels = warnings.filter((w) => w.kind === 'relegation' && w.division === 2);
    expect(rels.length).toBe(2);
    // u10, u11 are the zero-xp active players at the bottom
    const ids = rels.map((w) => w.accountId).sort();
    expect(ids).toContain('u10');
    expect(ids).toContain('u11');
  });

  it('does not warn relegation when division has fewer than 10 players', async () => {
    const s = memoryStore();
    for (let i = 0; i < 5; i += 1) await reg(s, i);
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 5; i += 1) {
      await s.setDivision(`u${i}`, 2);
      await s.recordLeagueXp(`u${i}`, 10, past, 1);
    }
    await reg(s, 99);
    await s.setDivision('u99', 3);
    const warnings = await computeLeagueWarnings(s, Date.now());
    expect(warnings.filter((w) => w.kind === 'relegation').length).toBe(0);
  });

  it('does not warn relegation in the last division', async () => {
    // Everyone sits in the only division: there is no division below it.
    const warnings = await computeLeagueWarnings(store, Date.now());
    expect(warnings.filter((w) => w.kind === 'relegation').length).toBe(0);
  });

  it('gives the same cuts the week end applies', async () => {
    // The order above is u0 100, u1 90, u2 80, then nine players, two of them
    // inactive: the second promotion place is u1, and the last safe place is the
    // highest of the five 50s.
    const players = (await store.allAccounts()).filter((row) => Number(row.division) === 1);
    const cuts = divisionCuts(players, 1, 2);
    expect(cuts.up).toBeNull();
    expect(cuts.down).toEqual({ places: 2, xp: 50 });
  });

  it('reads the weekly rank with the tie-break of the week end', () => {
    const players = ['u3', 'u1', 'u2'].map((id) => ({ id, nickname: id, weeklyXp: 10, wins: 1, weeklySettled: 1 }));
    expect(weeklyOrder(players).map((p) => p.id)).toEqual(['u1', 'u2', 'u3']);
    // The sort works on a copy: the caller's list keeps its order.
    expect(players.map((p) => p.id)).toEqual(['u3', 'u1', 'u2']);
  });

  it('sends the same tied players down as finalizeWeek', async () => {
    const tied = memoryStore();
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 10; i += 1) {
      await reg(tied, i);
      await tied.setDivision(`u${i}`, 2);
      // Same weekly XP and same wins: only the nickname decides who goes down.
      await tied.recordLeagueXp(`u${i}`, 20, past, 1);
    }
    // A division below 2, so 2 is not the last one, with two active players.
    await reg(tied, 98);
    await reg(tied, 99);
    await tied.setDivision('u98', 3);
    await tied.setDivision('u99', 3);
    await tied.recordLeagueXp('u98', 5, past, 1);
    await tied.recordLeagueXp('u99', 6, past, 1);
    const players = (await tied.allAccounts()).filter((row) => Number(row.division) === 2);
    const cuts = divisionCuts(players, 2, 3);
    expect(cuts.up).toEqual({ places: 2, xp: 20 });
    expect(cuts.upIds).toEqual(['u0', 'u1']);
    expect(cuts.down).toEqual({ places: 2, xp: 20 });
    // Nickname down: the last two names go, not the first two.
    expect(cuts.downIds).toEqual(['u9', 'u8']);

    await finalizeWeek(tied, weekKeyOf(past));
    const after = new Map((await tied.allAccounts()).map((row) => [row.id, Number(row.division)]));
    expect(after.get('u0')).toBe(1);
    expect(after.get('u1')).toBe(1);
    expect(after.get('u7')).toBe(2);
    expect(after.get('u9')).toBe(3);
    expect(after.get('u8')).toBe(3);
  });

  it('does not move anyone down in the last division', async () => {
    const last = memoryStore();
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 10; i += 1) {
      await reg(last, i);
      await last.setDivision(`u${i}`, 2);
      await last.recordLeagueXp(`u${i}`, 20, past, 1);
    }
    const players = await last.allAccounts();
    expect(divisionCuts(players, 2, 2).down).toBeNull();
    await finalizeWeek(last, weekKeyOf(past));
    // The top still goes up; the bottom of the last division has nowhere to go.
    for (const id of ['u9', 'u8']) {
      const row = await last.accountById(id);
      expect(Number(row.division)).toBe(2);
    }
  });

  it('demotes inactive players at the bottom and warns them', async () => {
    const s = memoryStore();
    for (let i = 0; i < 12; i += 1) await reg(s, i);
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 10; i += 1) {
      const xp = i < 3 ? 100 - i * 10 : 50;
      await s.setDivision(`u${i}`, 2);
      await s.recordLeagueXp(`u${i}`, xp, past, 1);
    }
    for (let i = 10; i < 12; i += 1) await s.setDivision(`u${i}`, 2);
    await reg(s, 98);
    await reg(s, 99);
    await s.setDivision('u98', 3);
    await s.setDivision('u99', 3);
    await s.recordLeagueXp('u98', 5, past, 1);
    await s.recordLeagueXp('u99', 6, past, 1);
    const warnings = await computeLeagueWarnings(s, Date.now());
    const rels = warnings.filter((w) => w.kind === 'relegation' && w.division === 2);
    expect(rels.map((w) => w.accountId).sort()).toEqual(['u10', 'u11']);
    for (const w of rels) expect(w.inactive).toBe(true);
  });

  it('sends four inactive players down and promotes four active players from below', async () => {
    const s = memoryStore();
    const past = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 12; i += 1) {
      await reg(s, i);
      await s.setDivision(`u${i}`, 2);
      if (i < 8) await s.recordLeagueXp(`u${i}`, 100 - i, past, 1);
    }
    for (let i = 20; i < 24; i += 1) {
      await reg(s, i);
      await s.setDivision(`u${i}`, 3);
      await s.recordLeagueXp(`u${i}`, 50 - i, past, 1);
    }
    const byDiv = new Map();
    for (const row of await s.allAccounts()) {
      const d = Number(row.division) || 1;
      if (!byDiv.has(d)) byDiv.set(d, []);
      byDiv.get(d).push(row);
    }
    const moves = divisionMoves(byDiv, 3, { profitWeek: true });
    const cuts = divisionCuts(byDiv.get(2), 2, 3, Date.now(), { moves, profitWeek: true });
    expect(cuts.down.places).toBe(4);
    expect(cuts.downIds.sort()).toEqual(['u10', 'u11', 'u8', 'u9']);
    expect(cuts.up.places).toBe(2);
    const upCuts = divisionCuts(byDiv.get(3), 3, 3, Date.now(), { moves, profitWeek: true });
    expect(upCuts.up.places).toBe(4);

    await finalizeWeek(s, weekKeyOf(past));
    const after = new Map((await s.allAccounts()).map((row) => [row.id, Number(row.division)]));
    for (const id of ['u8', 'u9', 'u10', 'u11']) expect(after.get(id)).toBe(3);
    for (const id of ['u20', 'u21', 'u22', 'u23']) expect(after.get(id)).toBe(2);
  });
});
