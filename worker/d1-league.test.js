import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { d1Store, resetLeagueMigration, creditAllPrizePoints, weekKeyOf, monthKeyOf } from './api.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

function sqliteD1(db) {
  const statement = (sql) => {
    let args = [];
    const api = {
      bind(...values) { args = values; return api; },
      async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
    };
    return api;
  };
  return {
    prepare: statement,
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const item of statements) results.push(await item.run());
        db.exec('COMMIT');
        return results;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

let db; let store;
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  store = d1Store(sqliteD1(db));
  await store.ready();
});

function player(id, overrides = {}) {
  return {
    id, name: id, nickname: id, nicknameKey: id,
    payload: JSON.stringify({ wallet: { balance: 50, bets: [] } }),
    revision: 0, updatedAt: Date.now(), pinHash: 'h', pinSalt: 's', xp: 0, wins: 0, settled: 0,
    division: 1, weeklyXp: 0, monthlyXp: 0, weekKey: null, monthKey: null,
    weeklySettled: 0, trophies: 0, prizePoints: 0, createdAt: Date.now(),
    tokenHash: `t-${id}`, ...overrides,
  };
}

describe('d1 store: recordLeagueXp', () => {
  it('persists weekly and weighted monthly xp', async () => {
    await store.createPlayer(player('a', { division: 2 }));
    await store.recordLeagueXp('a', 10, Date.now(), 1);
    const u = await store.accountById('a');
    expect(Number(u.weeklyXp)).toBe(10);
    expect(Number(u.monthlyXp)).toBeCloseTo(9, 5);
    expect(Number(u.weeklySettled)).toBe(1);
  });
});

describe('d1 store: creditPrizePoints', () => {
  it('moves prizePoints into wallet balance and resets', async () => {
    await store.createPlayer(player('b', { prizePoints: 25 }));
    await store.creditPrizePoints('b', 25);
    const u = await store.accountById('b');
    expect(Number(u.prizePoints)).toBe(0);
    const p = JSON.parse(u.payload);
    expect(p.wallet.balance).toBe(75);
  });
});

describe('d1 store: resetLeagueAccount', () => {
  it('resets xp and sets balance to 100', async () => {
    await store.createPlayer(player('c', { xp: 42, prizePoints: 50 }));
    await store.resetLeagueAccount('c');
    const u = await store.accountById('c');
    expect(Number(u.xp)).toBe(0);
    expect(Number(u.weeklyXp)).toBe(0);
    expect(Number(u.trophies)).toBe(0);
    const p = JSON.parse(u.payload);
    expect(p.wallet.balance).toBe(100);
  });
  it('also forgets the closed-ticket claims', async () => {
    await store.createPlayer(player('d'));
    db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)').run('d', 'b1', 1000, 2);
    await store.resetLeagueAccount('d');
    expect(db.prepare('SELECT COUNT(*) AS n FROM scored_bets WHERE account_id = ?').get('d').n).toBe(0);
  });
});

describe('d1 store: nextPlacementDivision', () => {
  it('places in last division if not full', async () => {
    for (let i = 0; i < 9; i += 1) await store.createPlayer(player(`p${i}`));
    expect(await store.nextPlacementDivision()).toBe(1);
  });
  it('creates new division when full', async () => {
    for (let i = 0; i < 10; i += 1) await store.createPlayer(player(`q${i}`));
    expect(await store.nextPlacementDivision()).toBe(2);
  });
});

describe('d1 tryAcquireLock', () => {
  it('acquires when free', async () => {
    expect(await store.tryAcquireLock('lock:finalize', '100', 1000)).toBe(true);
    expect(await store.getLeagueState('lock:finalize')).toBe('100');
  });
  it('does not acquire when held', async () => {
    await store.tryAcquireLock('lock:finalize', String(Date.now()), 60000);
    expect(await store.tryAcquireLock('lock:finalize', '999', 60000)).toBe(false);
    expect(await store.getLeagueState('lock:finalize')).not.toBe('999');
  });
  it('acquires when expired', async () => {
    await store.setLeagueState('lock:finalize', '1');
    expect(await store.tryAcquireLock('lock:finalize', '200', 60000)).toBe(true);
    expect(await store.getLeagueState('lock:finalize')).toBe('200');
  });
});

describe('d1 resetLeagueMigration', () => {
  it('runs once and is idempotent', async () => {
    await store.createPlayer(player('r', { xp: 10, prizePoints: 5 }));
    db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)').run('r', 'b1', 1000, 2);
    const first = await resetLeagueMigration(store);
    expect(first.reset).toBe(1);
    const u = await store.accountById('r');
    expect(Number(u.xp)).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM scored_bets WHERE account_id = ?').get('r').n).toBe(0);
    const second = await resetLeagueMigration(store);
    expect(second.skipped).toBe(true);
  });
});

describe('d1 week/month keys', () => {
  it('returns strings', () => {
    expect(typeof weekKeyOf(Date.now())).toBe('string');
    expect(monthKeyOf(Date.now())).toMatch(/^\d{4}-\d{2}$/);
  });
});