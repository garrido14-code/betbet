import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApi, memoryStore, repairLeague, sweep, weekKeyOf, monthKeyOf } from './api.js';

const SECRET = 'segredo-de-teste';
const ADMIN = { adminToken: SECRET };
// A Wednesday in the middle of a week and a month, so both windows are known.
const NOW = Date.parse('2026-12-09T12:00:00Z');
const WEEK_START = Date.parse(`${weekKeyOf(NOW)}T00:00:00Z`);
const MONTH_START = Date.parse(`${monthKeyOf(NOW)}-01T00:00:00Z`);
const OLD = Date.parse('2026-10-01T00:00:00Z');

function send(store, method, path, { options } = {}) {
  const headers = { 'content-type': 'application/json', 'x-admin-token': SECRET };
  return handleApi(
    new Request(`https://betbet.test/api${path}`, { method, headers }),
    store,
    options ?? ADMIN,
  );
}

function player(id, overrides = {}) {
  return {
    id,
    name: id,
    nickname: id,
    nicknameKey: id,
    payload: JSON.stringify({ wallet: { balance: 50, peak: 50, bets: [] } }),
    revision: 0,
    updatedAt: NOW,
    pinHash: 'h',
    pinSalt: 's',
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
    finalizedWeek: null,
    finalizedMonth: null,
    createdAt: OLD,
    tokenHash: `t-${id}`,
    ...overrides,
  };
}

/**
 * A ticket the referee closed at `at`, worth `xp` to the league. The total XP
 * grows with it, as closeTicket does, so the repair accepts the ticket.
 */
async function closed(id, betId, xp, at = NOW) {
  await store.claimTicket(id, betId, at);
  await store.setClaimScore(id, betId, xp);
  if (xp > 0) await store.addScore(id, { xp, wins: 0, settled: 0 });
}

/** A pending leg the referee can decide. */
const indexedLeg = () => ({
  betId: 'b1',
  matchId: 'm1',
  league: 'por.1',
  market: 'home',
  kickoff: WEEK_START + 60_000,
  day: weekKeyOf(NOW),
  placedAt: WEEK_START,
});

let store;
beforeEach(() => {
  store = memoryStore();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('/admin/repair-league', () => {
  it('requires the admin token', async () => {
    const noToken = await handleApi(
      new Request('https://betbet.test/api/admin/repair-league', { method: 'POST' }),
      store,
      ADMIN,
    );
    expect(noToken.status).toBe(401);

    const wrong = await handleApi(
      new Request('https://betbet.test/api/admin/repair-league', {
        method: 'POST',
        headers: { 'x-admin-token': 'errado' },
      }),
      store,
      ADMIN,
    );
    expect(wrong.status).toBe(401);
  });

  it('skips finalized accounts', async () => {
    const wk = weekKeyOf(NOW);
    const mk = monthKeyOf(NOW);
    await store.createPlayer(player('p1', { finalizedWeek: wk, finalizedMonth: mk }));
    await closed('p1', 'b1', 4);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect(res.status).toBe(200);
    expect((await res.json()).repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
  });

  it('skips a week that is already written under this week key', async () => {
    await store.createPlayer(
      player('p1', {
        weeklyXp: 4,
        monthlyXp: 4,
        weeklySettled: 1,
        weekKey: weekKeyOf(NOW),
        monthKey: monthKeyOf(NOW),
      }),
    );
    await closed('p1', 'b1', 4);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(4);
    expect(Number(row.monthlyXp)).toBe(4);
  });

  // A player who only lost still played: the activity gate must see the ticket,
  // even though it paid no XP.
  it('keeps the activity of a week that only lost', async () => {
    await store.createPlayer(player('p1'));
    await store.syncLegs('p1', [indexedLeg()], NOW);
    await store.settleLeg({
      accountId: 'p1',
      betId: 'b1',
      matchId: 'm1',
      status: 'lost',
      score: '0-1',
      now: NOW,
      realKickoff: WEEK_START + 60_000,
    });
    await store.claimTicket('p1', 'b1', NOW);
    await store.setClaimScore('p1', 'b1', 0);

    const res = await send(store, 'POST', '/admin/repair-league');
    const body = await res.json();
    expect(body.changes).toEqual([
      {
        id: 'p1',
        nickname: 'p1',
        before: { weeklyXp: 0, monthlyXp: 0, weeklySettled: 0 },
        weeklyXp: 0,
        monthlyXp: 0,
        weeklySettled: 1,
      },
    ]);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(1);
    // Nothing left to do on a second call.
    expect((await (await send(store, 'POST', '/admin/repair-league')).json()).repaired).toBe(0);
  });

  // A refund is not a week of play: every leg of it was annulled.
  it('does not count a refunded ticket as activity', async () => {
    await store.createPlayer(player('p1'));
    await store.syncLegs('p1', [indexedLeg()], NOW);
    await store.settleLeg({
      accountId: 'p1',
      betId: 'b1',
      matchId: 'm1',
      status: 'void',
      score: null,
      now: NOW,
      realKickoff: WEEK_START + 60_000,
    });
    await store.claimTicket('p1', 'b1', NOW);
    await store.setClaimScore('p1', 'b1', 0);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(0);
  });

  // The lifetime XP is not used: an account that joined long ago still gets its
  // week rebuilt from the tickets that closed since Monday.
  it('repairs an account from an earlier week from the close date of its bets', async () => {
    await store.createPlayer(player('old', { xp: 40, settled: 9 }));
    await closed('old', 'b-old', 5, WEEK_START - 2 * 24 * 60 * 60 * 1000);
    await closed('old', 'b-new', 1.8, WEEK_START + 60 * 60 * 1000);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repaired).toBe(1);
    expect(body.changes).toEqual([
      {
        id: 'old',
        nickname: 'old',
        before: { weeklyXp: 0, monthlyXp: 0, weeklySettled: 0 },
        weeklyXp: 1.8,
        monthlyXp: 6.8,
        weeklySettled: 1,
      },
    ]);
    const row = await store.accountById('old');
    expect(Number(row.weeklyXp)).toBe(1.8);
    expect(row.weekKey).toBe(weekKeyOf(NOW));
    // The older ticket is inside this month, so the month adds it too.
    expect(Number(row.monthlyXp)).toBe(6.8);
    expect(row.monthKey).toBe(monthKeyOf(NOW));
    // One ticket closed and paid this week, not its lifetime settled count.
    expect(Number(row.weeklySettled)).toBe(1);
  });

  // A player whose last closed ticket is from an earlier week may be idle
  // today. Giving it a week of play would win it a prize it did not play for.
  it('does not invent a week for an account with no ticket closed this week', async () => {
    await store.createPlayer(player('idle', { xp: 40, settled: 9 }));
    await closed('idle', 'b-old', 5, MONTH_START + 60 * 60 * 1000);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(0);
    const row = await store.accountById('idle');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.monthlyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(0);
  });

  // A loss, a refund or a bet placed after its match closed keeps a row but
  // paid nothing, so it is not a week of play.
  it('does not count a ticket that paid nothing', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b1', 0);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(0);
  });

  it('adds an earlier ticket of this month to the month only', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b-month', 2, MONTH_START + 60 * 60 * 1000);
    await closed('p1', 'b-week', 3, WEEK_START + 60 * 60 * 1000);
    await send(store, 'POST', '/admin/repair-league');
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(3);
    expect(Number(row.monthlyXp)).toBe(5);
    expect(Number(row.weeklySettled)).toBe(1);
  });

  // Tuesday 1 December: the week started on Monday 30 November, so the week
  // holds a ticket from the old month and the month must not.
  it('counts the week from Monday and the month from the 1st', async () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    vi.setSystemTime(now);
    await store.createPlayer(player('p1'));
    await closed('p1', 'b-nov', 2, Date.parse('2026-11-30T22:00:00Z'));
    await closed('p1', 'b-dec', 3, Date.parse('2026-12-01T09:00:00Z'));
    await send(store, 'POST', '/admin/repair-league');
    const row = await store.accountById('p1');
    expect(row.weekKey).toBe(weekKeyOf(now));
    expect(Number(row.weeklyXp)).toBe(5);
    expect(Number(row.monthlyXp)).toBe(3);
    expect(Number(row.weeklySettled)).toBe(2);
  });

  it('weights the monthly counter by the current division', async () => {
    await store.createPlayer(player('p1', { division: 3 }));
    await closed('p1', 'b1', 2);
    await send(store, 'POST', '/admin/repair-league');
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(2);
    // Division 3: 1 - 0.2 = 0.8 of the raw XP.
    expect(Number(row.monthlyXp)).toBe(1.6);
  });

  it('dry=1 lists the values it would write and saves nothing', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b1', 2);
    const res = await send(store, 'POST', '/admin/repair-league?dry=1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dry).toBe(true);
    expect(body.repaired).toBe(1);
    expect(body.changes).toEqual([
      {
        id: 'p1',
        nickname: 'p1',
        before: { weeklyXp: 0, monthlyXp: 0, weeklySettled: 0 },
        weeklyXp: 2,
        monthlyXp: 2,
        weeklySettled: 1,
      },
    ]);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.monthlyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(0);
    expect(row.weekKey).toBe(null);
  });

  // A month already counted keeps its value when this month's tickets add up to
  // less, so a repair cannot take XP away without force=1.
  it('never lowers the month without force=1', async () => {
    await store.createPlayer(
      player('p1', { monthlyXp: 40, monthKey: monthKeyOf(NOW), weekKey: weekKeyOf(NOW) }),
    );
    await closed('p1', 'b1', 2);
    await send(store, 'POST', '/admin/repair-league');
    let row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(2);
    expect(Number(row.monthlyXp)).toBe(40);

    const forced = await send(store, 'POST', '/admin/repair-league?force=1');
    expect((await forced.json()).changes[0].monthlyXp).toBe(2);
    row = await store.accountById('p1');
    expect(Number(row.monthlyXp)).toBe(2);
  });

  it('shows the stored counters beside the ones it would write', async () => {
    await store.createPlayer(
      player('p1', {
        weekKey: weekKeyOf(NOW),
        monthKey: monthKeyOf(NOW),
        weeklyXp: 9,
        monthlyXp: 40,
        weeklySettled: 4,
      }),
    );
    await closed('p1', 'b1', 2);
    const res = await send(store, 'POST', '/admin/repair-league?dry=1&force=1');
    const body = await res.json();
    expect(body.changes).toEqual([
      {
        id: 'p1',
        nickname: 'p1',
        before: { weeklyXp: 9, monthlyXp: 40, weeklySettled: 4 },
        weeklyXp: 2,
        monthlyXp: 2,
        weeklySettled: 1,
      },
    ]);
  });

  // The tickets of the week can be gone (pruned, or a reset). A lower sum must
  // not take away XP the player earned, so only force=1 clears it.
  it('never lowers the week without force=1', async () => {
    await store.createPlayer(
      player('p1', { weekKey: weekKeyOf(NOW), monthKey: monthKeyOf(NOW), weeklyXp: 12.22, weeklySettled: 9 }),
    );
    // No ticket rows this week: the stored counters stand alone.
    const dry = await (await send(store, 'POST', '/admin/repair-league?dry=1')).json();
    expect(dry).toMatchObject({ repaired: 0, changes: [] });
    await send(store, 'POST', '/admin/repair-league');
    let row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(12.22);
    expect(Number(row.weeklySettled)).toBe(9);

    // force=1 is the tool for a counter nothing backs.
    await send(store, 'POST', '/admin/repair-league?force=1');
    row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(0);
  });

  // A reset puts the total back to zero. The old tickets keep their rows, but
  // the week must not pay them again.
  it('clears XP that a reset took away, only with force=1', async () => {
    await store.createPlayer(
      player('p1', {
        weekKey: weekKeyOf(NOW),
        monthKey: monthKeyOf(NOW),
        weeklyXp: 3.38,
        monthlyXp: 343.38,
        weeklySettled: 1,
      }),
    );
    // Paid before the reset: the rows are there, the total is still 0.
    await store.claimTicket('p1', 'b-old', WEEK_START + 60_000);
    await store.setClaimScore('p1', 'b-old', 340);
    await store.claimTicket('p1', 'b-week', WEEK_START + 120_000);
    await store.setClaimScore('p1', 'b-week', 3.38);

    // Without force nothing goes down, so there is nothing to write.
    const dry = await (await send(store, 'POST', '/admin/repair-league?dry=1')).json();
    expect(dry).toMatchObject({ repaired: 0, changes: [] });
    await send(store, 'POST', '/admin/repair-league');
    const kept = await store.accountById('p1');
    expect(Number(kept.weeklyXp)).toBe(3.38);
    expect(Number(kept.monthlyXp)).toBe(343.38);

    const forced = await (await send(store, 'POST', '/admin/repair-league?dry=1&force=1')).json();
    expect(forced.changes).toEqual([
      {
        id: 'p1',
        nickname: 'p1',
        before: { weeklyXp: 3.38, monthlyXp: 343.38, weeklySettled: 1 },
        weeklyXp: 0,
        monthlyXp: 0,
        weeklySettled: 0,
      },
    ]);
    expect(forced.changes[0]).toMatchObject({ weeklyXp: 0, monthlyXp: 0, weeklySettled: 0 });

    await send(store, 'POST', '/admin/repair-league?force=1');
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.monthlyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(0);
  });

  it('counts only the tickets the total XP still backs', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b-week', 2);
    // Older than the reset: the row is there, the total of 2 does not hold it.
    await store.claimTicket('p1', 'b-old', MONTH_START + 60_000);
    await store.setClaimScore('p1', 'b-old', 40);
    await send(store, 'POST', '/admin/repair-league');
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(2);
    expect(Number(row.monthlyXp)).toBe(2);
  });

  it('is idempotent on repeated calls', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b1', 5);
    const first = await send(store, 'POST', '/admin/repair-league');
    expect((await first.json()).repaired).toBe(1);
    const second = await send(store, 'POST', '/admin/repair-league');
    expect((await second.json()).repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(5);
  });

  // A repair that changes something must not pass unseen: one audit row keeps
  // what each account held before and after.
  it('audits every account a repair changed', async () => {
    for (let i = 1; i <= 12; i += 1) {
      await store.createPlayer(player(`p${i}`));
      await closed(`p${i}`, `b${i}`, 1);
    }
    await send(store, 'POST', '/admin/repair-league');

    const audit = await store.adminListActions({ limit: 10, offset: 0 });
    expect(audit.total).toBe(1);
    const row = audit.rows[0];
    expect(row).toMatchObject({ action: 'repair-league', ok: true, targetId: null });
    const detail = JSON.parse(row.detail);
    expect(detail).toMatchObject({ force: false, repaired: 12 });
    expect(detail.accounts).toHaveLength(12);
    expect(detail.accounts[0]).toEqual({
      nickname: 'p1',
      before: { weeklyXp: 0, monthlyXp: 0, weeklySettled: 0 },
      after: { weeklyXp: 1, monthlyXp: 1, weeklySettled: 1 },
    });

    // A dry run changes nothing, so it writes nothing.
    await send(store, 'POST', '/admin/repair-league?dry=1');
    expect((await store.adminListActions({ limit: 10, offset: 0 })).total).toBe(1);
  });

  // The floor keeps a counter nothing backs. This is where that value is seen.
  it('lists the accounts above what the week justifies', async () => {
    await store.createPlayer(
      player('p1', { weekKey: weekKeyOf(NOW), monthKey: monthKeyOf(NOW), weeklyXp: 5, weeklySettled: 2 }),
    );
    // p2 is right: one ticket this week paid the 2 XP it holds.
    await store.createPlayer(player('p2', { weekKey: weekKeyOf(NOW), weeklyXp: 2, weeklySettled: 1 }));
    await closed('p2', 'b1', 2);
    // p3 belongs to last week, so its counter is not this week's.
    await store.createPlayer(player('p3', { weeklyXp: 9 }));

    const res = await send(store, 'GET', '/admin/league-over');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      weekKey: weekKeyOf(NOW),
      accounts: [
        { id: 'p1', nickname: 'p1', weeklyXp: 5, justifiedXp: 0, extraXp: 5, weeklySettled: 2 },
      ],
    });
  });

  // A week left behind by a failed write keeps the old key. Its XP is not this
  // week's, so it must not block the repair.
  it('repairs a week that still carries the key of the previous week', async () => {
    const before = new Date(WEEK_START - 24 * 60 * 60 * 1000).toISOString();
    await store.createPlayer(
      player('p1', { weeklyXp: 4, weeklySettled: 2, weekKey: weekKeyOf(Date.parse(before)) }),
    );
    await closed('p1', 'b1', 1.5);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(1);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(1.5);
    expect(Number(row.weeklySettled)).toBe(1);
    expect(row.weekKey).toBe(weekKeyOf(NOW));
  });

  it('force=1 re-repairs even with non-zero counters', async () => {
    await store.createPlayer(
      player('p1', { weeklyXp: 3, monthlyXp: 2, weekKey: weekKeyOf(NOW), monthKey: monthKeyOf(NOW) }),
    );
    await closed('p1', 'b1', 4);
    const res = await send(store, 'POST', '/admin/repair-league?force=1');
    expect(res.status).toBe(200);
    expect((await res.json()).repaired).toBe(1);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(4);
  });

  it('skips accounts with no closed ticket', async () => {
    await store.createPlayer(player('p1', { xp: 10, settled: 3 }));
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(0);
  });

  // Nobody has to call the admin route: every sweep repairs the counters, once
  // an hour, so an account made later is covered the same way.
  it('repairs every account on the sweep, at most once an hour', async () => {
    await store.createPlayer(player('p1'));
    await store.claimTicket('p1', 'b1', WEEK_START + 60_000);
    await store.setClaimScore('p1', 'b1', 2);
    await store.addScore('p1', { xp: 2, wins: 0, settled: 0 });

    const first = await sweep(store, { now: NOW, fetch: vi.fn() });
    expect(first.repaired).toBe(1);
    expect(Number((await store.accountById('p1')).weeklyXp)).toBe(2);

    // A week lost again is left alone inside the hour, then healed by the next.
    await store.repairLeagueCounters('p1', {
      weeklyXp: 0,
      monthlyXp: 0,
      weekKey: weekKeyOf(NOW),
      monthKey: monthKeyOf(NOW),
      weeklySettled: 0,
    });
    expect((await sweep(store, { now: NOW + 30 * 60 * 1000, fetch: vi.fn() })).repaired).toBe(0);
    expect(Number((await store.accountById('p1')).weeklyXp)).toBe(0);
    expect((await sweep(store, { now: NOW + 61 * 60 * 1000, fetch: vi.fn() })).repaired).toBe(1);
    expect(Number((await store.accountById('p1')).weeklyXp)).toBe(2);
  });

  // A phone that synced inside the window makes its account worth reading, even
  // when the ticket that needs repairing closed before it. An account that
  // neither synced nor played in the window is left alone, and the admin call
  // still reaches it.
  it('walks an account whose phone synced inside the window', async () => {
    const HOUR = 60 * 60 * 1000;
    const EARLIER = NOW - 10 * HOUR; // same week, before the window
    await store.createPlayer(player('recent', { updatedAt: NOW - HOUR }));
    await closed('recent', 'b1', 2, EARLIER);
    await store.createPlayer(player('idle', { updatedAt: NOW - 8 * HOUR }));
    await closed('idle', 'b2', 3, EARLIER);

    const walk = await repairLeague(store, { now: NOW, touchedSince: NOW - 6 * HOUR });
    expect(walk.repaired).toBe(1);
    expect(walk.changes.map((c) => c.nickname)).toEqual(['recent']);
    expect(Number((await store.accountById('idle')).weeklyXp)).toBe(0);

    const all = await repairLeague(store, { now: NOW });
    expect(all.repaired).toBe(1);
    expect(Number((await store.accountById('idle')).weeklyXp)).toBe(3);
  });

  // A ticket the server closed inside the window is a touch on its own, so a
  // counter whose write failed heals even when the phone never comes back.
  it('walks an account whose ticket closed inside the window, without a sync', async () => {
    const HOUR = 60 * 60 * 1000;
    const SILENT = NOW - 24 * HOUR;
    await store.createPlayer(player('quiet', { updatedAt: SILENT }));
    await closed('quiet', 'b1', 2, NOW - 2 * HOUR);
    // The same silence, but its last ticket is older than the window.
    await store.createPlayer(player('cold', { updatedAt: SILENT }));
    await closed('cold', 'b2', 3, NOW - 8 * HOUR);

    const walk = await repairLeague(store, { now: NOW, touchedSince: NOW - 6 * HOUR });
    expect(walk.changes.map((c) => c.nickname)).toEqual(['quiet']);
    expect(Number((await store.accountById('quiet')).weeklyXp)).toBe(2);
    expect(Number((await store.accountById('cold')).weeklyXp)).toBe(0);
  });

  // The sweep and the admin call share one lock, so the counters are never read
  // and written twice; a lock left behind expires on its own.
  it('answers busy while another repair holds the lock', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b1', 2);
    await store.setLeagueState('lock:repair-league', String(NOW));

    const busy = await (await send(store, 'POST', '/admin/repair-league')).json();
    expect(busy).toMatchObject({ ok: true, skipped: 'busy', repaired: 0 });
    expect(Number((await store.accountById('p1')).weeklyXp)).toBe(0);

    // Five minutes later the lock is stale and the next call walks again.
    vi.setSystemTime(NOW + 6 * 60 * 1000);
    const after = await (await send(store, 'POST', '/admin/repair-league')).json();
    expect(after).toMatchObject({ skipped: null, repaired: 1 });
    expect(Number((await store.accountById('p1')).weeklyXp)).toBe(2);

    // A dry run writes nothing, so it needs no lock and never answers busy.
    await store.setLeagueState('lock:repair-league', String(NOW + 6 * 60 * 1000));
    const dry = await (await send(store, 'POST', '/admin/repair-league?dry=1')).json();
    expect(dry).toMatchObject({ dry: true, skipped: null, repaired: 0 });
  });
});

describe('/admin/repair-league under the profit rule', () => {
  const PROFIT_NOW = Date.parse('2026-12-23T12:00:00Z');
  const P_WEEK = Date.parse(`${weekKeyOf(PROFIT_NOW)}T00:00:00Z`);

  beforeEach(() => {
    vi.setSystemTime(PROFIT_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sums the wins and the losses of the week from the claims', async () => {
    await store.createPlayer(player('p1'));
    await closed('p1', 'b-win', 1.5, P_WEEK + 60_000);
    await closed('p1', 'b-loss', -2, P_WEEK + 120_000);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect(res.status).toBe(200);
    expect((await res.json()).changes).toEqual([
      {
        id: 'p1',
        nickname: 'p1',
        before: { weeklyXp: 0, monthlyXp: 0, weeklySettled: 0 },
        weeklyXp: -0.5,
        monthlyXp: -0.5,
        weeklySettled: 2,
      },
    ]);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(-0.5);
    expect(Number(row.monthlyXp)).toBe(-0.5);
    expect(Number(row.weeklySettled)).toBe(2);
  });

  it('heals a negative week whose counter was lost', async () => {
    await store.createPlayer(
      player('p1', {
        weekKey: weekKeyOf(PROFIT_NOW),
        monthKey: monthKeyOf(PROFIT_NOW),
        weeklyXp: 0,
        monthlyXp: 0,
        weeklySettled: 0,
      }),
    );
    await closed('p1', 'b1', -1.2, P_WEEK + 60_000);
    const res = await send(store, 'POST', '/admin/repair-league');
    expect((await res.json()).repaired).toBe(1);
    expect(Number((await store.accountById('p1')).weeklyXp)).toBe(-1.2);
  });
});
