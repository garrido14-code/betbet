import { beforeEach, describe, expect, it } from 'vitest';
import { handleApi, memoryStore, weekKeyOf, monthKeyOf } from './api.js';

const SECRET = 'segredo-de-teste';
const ADMIN = { adminToken: SECRET };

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
    updatedAt: Date.now(),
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
    createdAt: Date.now(),
    tokenHash: `t-${id}`,
    ...overrides,
  };
}

let store;
beforeEach(() => {
  store = memoryStore();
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
    const now = Date.now();
    const wk = weekKeyOf(now);
    const mk = monthKeyOf(now);
    await store.createPlayer(player('p1', { xp: 10, finalizedWeek: wk, finalizedMonth: mk }));
    const res = await send(store, 'POST', '/admin/repair-league');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(0);
  });

  it('skips accounts whose counters are already non-zero (without force)', async () => {
    await store.createPlayer(player('p1', { xp: 10, weeklyXp: 3, monthlyXp: 2 }));
    const res = await send(store, 'POST', '/admin/repair-league');
    const body = await res.json();
    expect(body.repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(3);
    expect(Number(row.monthlyXp)).toBe(2);
  });

  it('repairs the counters of an account created this week', async () => {
    // Joined inside both this week and this month, so its whole total is this
    // week's XP: the only case where the split is known.
    const weekStart = Date.parse(`${weekKeyOf(Date.now())}T00:00:00Z`);
    const monthStart = Date.parse(`${monthKeyOf(Date.now())}-01T00:00:00Z`);
    const createdAt = Math.max(weekStart, monthStart) + 1;
    await store.createPlayer(player('p1', { xp: 1.31, settled: 2, division: 1, createdAt }));
    const res = await send(store, 'POST', '/admin/repair-league');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repaired).toBe(1);
    expect(body.ids).toEqual(['p1']);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(1.31);
    expect(Number(row.monthlyXp)).toBe(1.31);
    expect(row.weekKey).toBe(weekKeyOf(Date.now()));
    expect(row.monthKey).toBe(monthKeyOf(Date.now()));
    // Its own settled count, not an invented 1.
    expect(Number(row.weeklySettled)).toBe(2);
  });

  // A player from an earlier week may be idle today. Giving it its lifetime XP
  // as this week's XP (and a settled count) would win it a prize it did not
  // play for.
  it('leaves an account from an earlier week alone', async () => {
    const weekStart = Date.parse(`${weekKeyOf(Date.now())}T00:00:00Z`);
    await store.createPlayer(player('old', { xp: 40, settled: 9, createdAt: weekStart - 1 }));
    const res = await send(store, 'POST', '/admin/repair-league');
    const body = await res.json();
    expect(body.repaired).toBe(0);
    const row = await store.accountById('old');
    expect(Number(row.weeklyXp)).toBe(0);
    expect(Number(row.monthlyXp)).toBe(0);
    expect(Number(row.weeklySettled)).toBe(0);
  });

  it('never invents weeklySettled', async () => {
    const weekStart = Date.parse(`${weekKeyOf(Date.now())}T00:00:00Z`);
    const monthStart = Date.parse(`${monthKeyOf(Date.now())}-01T00:00:00Z`);
    const createdAt = Math.max(weekStart, monthStart) + 1;
    await store.createPlayer(player('idle', { xp: 5, settled: 0, weeklySettled: 0, createdAt }));
    await send(store, 'POST', '/admin/repair-league');
    const row = await store.accountById('idle');
    expect(Number(row.weeklyXp)).toBe(5);
    expect(Number(row.weeklySettled)).toBe(0);
  });

  it('is idempotent on repeated calls', async () => {
    await store.createPlayer(player('p1', { xp: 5 }));
    const first = await send(store, 'POST', '/admin/repair-league');
    expect((await first.json()).repaired).toBe(1);
    const second = await send(store, 'POST', '/admin/repair-league');
    expect((await second.json()).repaired).toBe(0);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(5);
  });

  it('force=1 re-repairs even with non-zero counters', async () => {
    await store.createPlayer(player('p1', { xp: 10, weeklyXp: 3, monthlyXp: 2 }));
    const res = await send(store, 'POST', '/admin/repair-league?force=1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repaired).toBe(1);
    const row = await store.accountById('p1');
    expect(Number(row.weeklyXp)).toBe(10);
  });

  it('skips accounts with zero XP', async () => {
    await store.createPlayer(player('p1', { xp: 0 }));
    const res = await send(store, 'POST', '/admin/repair-league');
    const body = await res.json();
    expect(body.repaired).toBe(0);
  });
});
