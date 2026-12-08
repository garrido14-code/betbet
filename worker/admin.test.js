import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { d1Store, handleApi, memoryStore } from './api.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const SECRET = 'segredo-de-teste';
const ADMIN = { adminToken: SECRET };

const bank = (balance) =>
  JSON.stringify({
    app: 'betbet',
    version: 1,
    at: '2026-11-26T10:00:00.000Z',
    wallet: { balance, bets: [], createdAt: 1, peak: balance },
    progress: {},
  });

function send(store, method, path, { body, token, ip, options } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (ip) headers['cf-connecting-ip'] = ip;
  if (token) headers.authorization = `Bearer ${token}`;
  return handleApi(
    new Request(`https://betbet.test/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    store,
    options,
  );
}

let ipSeq = 0;
function register(store, nickname) {
  ipSeq += 1;
  return send(store, 'POST', '/register', {
    body: { name: nickname, nickname: nickname, pin: '1234', payload: bank(100) },
    ip: `10.10.0.${ipSeq}`,
  });
}

function asAdmin(store, path, options = ADMIN) {
  return send(store, 'GET', path, { token: SECRET, options });
}

describe('admin read-only panel (memory store)', () => {
  let store;

  beforeEach(() => {
    store = memoryStore();
  });

  it('guards every read route with the admin token', async () => {
    for (const path of ['/admin/health', '/admin/players', '/admin/player?id=x']) {
      expect((await send(store, 'GET', path)).status).toBe(401);
      expect((await asAdmin(store, path, { adminToken: 'errado' })).status).toBe(401);
    }
  });

  it('reports data health, including orphan rows left by an earlier delete', async () => {
    await register(store, 'ana');
    await register(store, 'bruno');
    // A token for an account that no longer exists is an orphan.
    await store.addToken('orphan-hash', 'conta-apagada');

    const data = await (await asAdmin(store, '/admin/health')).json();

    expect(data.ok).toBe(true);
    expect(data.players).toBe(2);
    expect(data.openLegs).toBe(0);
    expect(data.subscriptions).toBe(0);
    expect(data.pendingPushes).toBe(0);
    expect(data.failedPushes).toBe(0);
    expect(data.orphans.tokens).toBe(1);
    expect(data.orphans.bet_legs).toBe(0);
  });

  it('lists, searches and paginates players without leaking secrets', async () => {
    for (const nickname of ['ana', 'bruno', 'carla']) await register(store, nickname);

    const first = await (await asAdmin(store, '/admin/players?size=2')).json();
    expect(first.total).toBe(3);
    expect(first.page).toBe(1);
    expect(first.players).toHaveLength(2);
    expect(first.players[0]).not.toHaveProperty('pinHash');
    expect(first.players[0]).not.toHaveProperty('pinSalt');
    expect(first.players[0]).not.toHaveProperty('payload');
    expect(first.players[0].balance).toBe(100);

    const second = await (await asAdmin(store, '/admin/players?size=2&page=2')).json();
    expect(second.players).toHaveLength(1);

    const search = await (await asAdmin(store, '/admin/players?q=Bru')).json();
    expect(search.total).toBe(1);
    expect(search.players[0].nickname).toBe('bruno');
  });

  it('returns one player with its counts and validates the id', async () => {
    const ana = await (await register(store, 'ana')).json();

    const detail = await (await asAdmin(store, `/admin/player?id=${ana.accountId}`)).json();
    expect(detail.player.nickname).toBe('ana');
    expect(detail.player.balance).toBe(100);
    expect(detail.player.tokens).toBe(1);
    expect(detail.player.subscriptions).toBe(0);
    expect(detail.player.pendingLegs).toBe(0);
    expect(detail.player.scoredBets).toBe(0);

    expect((await asAdmin(store, '/admin/player')).status).toBe(400);
    expect((await asAdmin(store, '/admin/player?id=nao-existe')).status).toBe(404);
  });
});

function sqliteD1(db) {
  const statement = (sql) => {
    let args = [];
    const api = {
      bind(...values) {
        args = values;
        return api;
      },
      async run() {
        const r = db.prepare(sql).run(...args);
        return { meta: { changes: Number(r.changes) } };
      },
      async all() {
        return { results: db.prepare(sql).all(...args) };
      },
      async first() {
        return db.prepare(sql).get(...args) ?? null;
      },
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
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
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
    createdAt: Date.now(),
    tokenHash: `t-${id}`,
    ...overrides,
  };
}

describe('admin read-only panel (D1 store)', () => {
  let db;
  let store;

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    store = d1Store(sqliteD1(db));
    await store.ready();
  });

  it('lists players ordered by xp, searches by nickname and paginates', async () => {
    await store.createPlayer(player('ana', { xp: 10 }));
    await store.createPlayer(player('bruno', { xp: 30 }));
    await store.createPlayer(player('carla', { xp: 20 }));

    const page = await store.adminListPlayers({ q: '', limit: 2, offset: 0 });
    expect(page.total).toBe(3);
    expect(page.rows.map((row) => row.id)).toEqual(['bruno', 'carla']);

    const next = await store.adminListPlayers({ q: '', limit: 2, offset: 2 });
    expect(next.rows.map((row) => row.id)).toEqual(['ana']);

    const search = await store.adminListPlayers({ q: 'an', limit: 10, offset: 0 });
    expect(search.rows.map((row) => row.id)).toEqual(['ana']);
  });

  it('counts one player and reports overall health with orphan rows', async () => {
    await store.createPlayer(player('ana'));
    await store.createPlayer(player('bruno'));
    // A token for a missing account is an orphan the health view must count.
    await store.addToken('ghost-token', 'ghost');

    const stats = await store.adminPlayerStats('ana');
    expect(stats).toEqual({ tokens: 1, subscriptions: 0, pendingLegs: 0, scoredBets: 0 });

    const health = await store.adminHealth();
    expect(health.players).toBe(2);
    expect(health.openLegs).toBe(0);
    expect(health.subscriptions).toBe(0);
    expect(health.pendingPushes).toBe(0);
    expect(health.failedPushes).toBe(0);
    expect(health.orphans.tokens).toBe(1);
    expect(health.orphans.bet_legs).toBe(0);
  });
});
