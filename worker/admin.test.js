import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { d1Store, handleApi, memoryStore, monthKeyOf, weekKeyOf } from './api.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const SECRET = 'segredo-de-teste';
const ADMIN = { adminToken: SECRET };
const ADMIN_READ_ROUTES = [
  '/admin/health',
  '/admin/players',
  '/admin/player?id=x',
  '/admin/actions',
  '/admin/action?id=x',
  '/admin/late-settled',
  '/admin/arrival-paid',
];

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

async function recentActions(store, limit = 10) {
  return (await store.adminListActions({ limit, offset: 0 })).rows;
}

describe('admin read-only panel (memory store)', () => {
  let store;

  beforeEach(() => {
    store = memoryStore();
  });

  it('guards every read route with the admin token', async () => {
    for (const path of ADMIN_READ_ROUTES) {
      expect((await send(store, 'GET', path)).status).toBe(401);
      expect((await asAdmin(store, path, { adminToken: 'errado' })).status).toBe(401);
    }
  });

  it('takes the token only in a header on every admin read route', async () => {
    for (const path of ADMIN_READ_ROUTES) {
      const separator = path.includes('?') ? '&' : '?';
      const viaQuery = await handleApi(
        new Request(`https://betbet.test/api${path}${separator}token=${SECRET}`),
        store,
        ADMIN,
      );
      expect(viaQuery.status).toBe(401);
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

  it('reports the sweep age and warns when the scheduler has gone quiet', async () => {
    const now = Date.now();
    await store.markSweep(now - 60_000, { ok: true, trigger: 'request', groups: 0, fetched: 0, failed: 0, repaired: 3 });
    await store.markSchedulerPing(now - 60_000);
    await store.setLeagueState('leagueRepairAt', String(now - 90_000));

    const fresh = await (await asAdmin(store, '/admin/health')).json();
    expect(fresh.lastSweepAt).toBe(now - 60_000);
    expect(fresh.lastSweepAgeMs).toBeGreaterThanOrEqual(60_000);
    // The automatic repair is visible without opening the worker's JSON.
    expect(fresh.lastSweepRepaired).toBe(3);
    expect(fresh.lastRepairAgeMs).toBeGreaterThanOrEqual(90_000);
    expect(fresh.repairStale).toBe(false);
    expect(fresh.repairAlert).toBeNull();

    // A repair that changed counters stays visible for a day, then fades.
    const alert = { at: now - 60 * 60_000, force: false, repaired: 2, accounts: [{ nickname: 'ana' }] };
    await store.setLeagueState('leagueRepairAlert', JSON.stringify(alert));
    const warned = await (await asAdmin(store, '/admin/health')).json();
    expect(warned.repairAlert).toMatchObject({ repaired: 2, force: false });
    await store.setLeagueState(
      'leagueRepairAlert',
      JSON.stringify({ ...alert, at: now - 25 * 60 * 60_000 }),
    );
    const old = await (await asAdmin(store, '/admin/health')).json();
    expect(old.repairAlert).toBeNull();
    expect(fresh.lastSchedulerAt).toBe(now - 60_000);
    expect(fresh.schedulerAgeMs).toBeGreaterThanOrEqual(60_000);
    expect(fresh.schedulerStale).toBe(false);
    expect(fresh.cronAgeMs).toBeNull();
    expect(fresh.cronStale).toBe(true);

    // The GitHub window is three hours: GitHub runs a five-minute cron far less
    // often than it asks for, so twenty minutes without a ping is normal.
    await store.markSchedulerPing(now - 20 * 60_000);
    const thin = await (await asAdmin(store, '/admin/health')).json();
    expect(thin.schedulerStale).toBe(false);

    await store.markSchedulerPing(now - 200 * 60_000);
    const stale = await (await asAdmin(store, '/admin/health')).json();
    expect(stale.schedulerStale).toBe(true);

    // A live external cron is reported apart and never masks the GitHub gap.
    await store.markSchedulerPing(now - 2 * 60_000, 'cron');
    const split = await (await asAdmin(store, '/admin/health')).json();
    expect(split.schedulerStale).toBe(true);
    expect(split.cronStale).toBe(false);
    expect(split.cronAgeMs).toBeGreaterThanOrEqual(2 * 60_000);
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

function registerBank(store, nickname, balance, peak = balance) {
  ipSeq += 1;
  return send(store, 'POST', '/register', {
    body: {
      name: nickname,
      nickname,
      pin: '1234',
      payload: JSON.stringify({
        app: 'betbet',
        version: 1,
        at: '2026-11-26T10:00:00.000Z',
        wallet: { balance, peak, bets: [], createdAt: 1 },
        progress: {},
      }),
    },
    ip: `10.11.0.${ipSeq}`,
  });
}

describe('admin writes: confirmation, audit and header-only token', () => {
  let store;

  beforeEach(() => {
    store = memoryStore();
  });

  const post = (path, body, options = ADMIN, token = SECRET) =>
    send(store, 'POST', path, { body, token, options });

  it('rejects the token in the query string on write routes', async () => {
    const ana = await (await register(store, 'ana')).json();
    const response = await handleApi(
      new Request(`https://betbet.test/api/admin/player/reset?token=${SECRET}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: ana.accountId, field: 'bank', confirm: 'ana' }),
      }),
      store,
      ADMIN,
    );
    expect(response.status).toBe(401);
  });

  it('refuses a wrong or missing confirmation and writes no audit entry', async () => {
    const ana = await (await registerBank(store, 'ana', 42, 80)).json();

    expect((await post('/admin/player/reset', { id: ana.accountId, field: 'bank', confirm: 'outro' })).status).toBe(
      400,
    );
    expect((await post('/admin/player/reset', { id: ana.accountId, field: 'bank' })).status).toBe(400);
    expect((await post('/admin/player/delete', { nickname: 'ana', confirm: 'outro' })).status).toBe(400);

    const detail = await (await asAdmin(store, `/admin/player?id=${ana.accountId}`)).json();
    expect(detail.player.balance).toBe(42);
    expect(await recentActions(store)).toEqual([]);
  });

  it('resets the bank and the peak separately, recording each action', async () => {
    const ana = await (await registerBank(store, 'ana', 42, 80)).json();

    const bank = await post('/admin/player/reset', { id: ana.accountId, field: 'bank', confirm: 'ANA' });
    expect(bank.status).toBe(200);

    let detail = await (await asAdmin(store, `/admin/player?id=${ana.accountId}`)).json();
    expect(detail.player.balance).toBe(100);
    expect(detail.player.peak).toBe(80);

    const peak = await post('/admin/player/reset', { id: ana.accountId, field: 'peak', confirm: 'ana' });
    expect(peak.status).toBe(200);

    detail = await (await asAdmin(store, `/admin/player?id=${ana.accountId}`)).json();
    expect(detail.player.balance).toBe(100);
    expect(detail.player.peak).toBe(100);

    const audit = await recentActions(store);
    expect(audit.map((row) => row.action)).toEqual(['reset-peak', 'reset-bank']);
    expect(audit.every((row) => row.targetNickname === 'ana' && row.ok === true)).toBe(true);
    // Ids and timestamps are not secrets and can contain the PIN by chance.
    const safe = audit.map(({ id, at, targetId, ...rest }) => rest);
    expect(JSON.stringify(safe)).not.toContain('1234');
  });

  it('deletes a player only with the matching nickname, and audits it', async () => {
    await register(store, 'lixo');
    const ok = await post('/admin/player/delete', { nickname: 'LIXO', confirm: 'lixo' });
    expect(ok.status).toBe(200);
    expect(await store.playerByNickname('lixo')).toBeNull();

    const audit = await recentActions(store);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'delete-player', targetNickname: 'lixo', ok: true });
  });

  it('refuses writes without a valid header token', async () => {
    const ana = await (await register(store, 'ana')).json();
    expect((await post('/admin/player/reset', { id: ana.accountId, field: 'bank', confirm: 'ana' }, {}, '')).status).toBe(
      401,
    );
    expect(
      (await post('/admin/player/reset', { id: ana.accountId, field: 'bank', confirm: 'ana' }, ADMIN, 'errado')).status,
    ).toBe(401);
  });

  it('assigns divisions and writes one audit row', async () => {
    for (let i = 0; i < 11; i += 1) {
      await store.createPlayer(player(`p${i}`, { xp: 100 - i }));
    }

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/assign-divisions', {
        method: 'POST',
        headers: { 'x-admin-token': SECRET },
      }),
      store,
      ADMIN,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).assigned).toBe(11);
    expect(Number((await store.accountById('p10')).division)).toBe(2);
    expect((await recentActions(store))[0]).toMatchObject({ action: 'assign-divisions', ok: true });
  });

  it('resets the league and writes one audit row', async () => {
    await store.createPlayer(
      player('r1', {
        xp: 42,
        wins: 5,
        settled: 5,
        weeklyXp: 10,
        monthlyXp: 9,
        weekKey: '2026-W01',
        monthKey: '2026-01',
        weeklySettled: 1,
        trophies: 2,
        prizePoints: 50,
        payload: JSON.stringify({ wallet: { balance: 999, bets: [] } }),
      }),
    );

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/reset-league', {
        method: 'POST',
        headers: { 'x-admin-token': SECRET },
      }),
      store,
      ADMIN,
    );
    expect(response.status).toBe(200);
    const row = await store.accountById('r1');
    expect(Number(row.xp)).toBe(0);
    expect(JSON.parse(row.payload).wallet.balance).toBe(100);
    expect(await store.getLeagueState('resetV2Done')).toBe('1');
    expect((await recentActions(store))[0]).toMatchObject({ action: 'reset-league', ok: true });
  });

  it('orders reset divisions by code unit to match D1 collation', async () => {
    for (let i = 0; i < 10; i += 1) await store.createPlayer(player(`a${i}`));
    await store.createPlayer(player('z', { nickname: 'Zé' }));
    await store.createPlayer(player('acc', { nickname: 'Álvaro' }));

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/reset-league', {
        method: 'POST',
        headers: { 'x-admin-token': SECRET },
      }),
      store,
      ADMIN,
    );
    expect(response.status).toBe(200);
    // Binary order puts "Zé" first and "Álvaro" last, unlike localeCompare.
    expect(Number((await store.accountById('z')).division)).toBe(1);
    expect(Number((await store.accountById('a9')).division)).toBe(2);
  });

  it('audits a finalize that actually closes a week', async () => {
    const past = Date.now() - 8 * 86400000;
    const week = weekKeyOf(past);
    await store.createPlayer(
      player('f1', { weeklyXp: 10, weeklySettled: 1, weekKey: week, division: 1 }),
    );
    await store.setLeagueState('lastFinalizedWeek', week);

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/finalize', {
        method: 'POST',
        headers: { 'x-admin-token': SECRET },
      }),
      store,
      ADMIN,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).week.finalized).toBe(true);

    const entry = (await recentActions(store)).find((row) => row.action === 'finalize-league');
    expect(entry).toBeTruthy();
    expect(JSON.parse(entry.detail).weeks).toContain(week);
  });

  it('records the week and releases the lock when the month step fails', async () => {
    const past = Date.now() - 8 * 86400000;
    const week = weekKeyOf(past);
    await store.createPlayer(
      player('f1', { weeklyXp: 10, weeklySettled: 1, weekKey: week, division: 1 }),
    );
    await store.setLeagueState('lastFinalizedWeek', week);

    const original = store.getLeagueState.bind(store);
    store.getLeagueState = async (key) => {
      if (key === 'lastFinalizedMonth') throw new Error('month unavailable');
      return original(key);
    };

    await expect(
      handleApi(
        new Request('https://betbet.test/api/admin/finalize', {
          method: 'POST',
          headers: { 'x-admin-token': SECRET },
        }),
        store,
        ADMIN,
      ),
    ).rejects.toThrow('month unavailable');

    expect(await original('lock:finalize')).toBe('0');
    const entry = (await recentActions(store)).find((row) => row.action === 'finalize-league');
    expect(entry).toBeTruthy();
    const detail = JSON.parse(entry.detail);
    expect(detail.weeks).toContain(week);
    expect(detail.months).toEqual([]);
  });

  it('shows the tickets counted for the week on the list and the detail', async () => {
    const ana = await (await register(store, 'ana')).json();
    await store.repairLeagueCounters(ana.accountId, {
      weeklyXp: 2,
      monthlyXp: 2,
      weekKey: weekKeyOf(Date.now()),
      monthKey: monthKeyOf(Date.now()),
      weeklySettled: 3,
    });

    const detail = await (await asAdmin(store, `/admin/player?id=${ana.accountId}`)).json();
    expect(detail.player.weeklySettled).toBe(3);
    const list = await (await asAdmin(store, '/admin/players?q=ana')).json();
    expect(list.players[0].weeklySettled).toBe(3);
  });

  it('lists audit actions newest first and serves one detail', async () => {
    for (const [id, at, action] of [
      ['a1', 100, 'reset-bank'],
      ['a2', 200, 'delete-player'],
      ['a3', 300, 'reset-league'],
    ]) {
      await store.adminRecordAction({
        id,
        at,
        action,
        targetId: id === 'a2' ? 'bruno' : null,
        targetNickname: id === 'a2' ? 'bruno' : null,
        detail: '{"x":1}',
        ok: id !== 'a3',
      });
    }

    const page = await asAdmin(store, '/admin/actions?page=1&size=2');
    expect(page.status).toBe(200);
    const data = await page.json();
    expect(data.total).toBe(3);
    expect(data.actions.map((a) => a.action)).toEqual(['reset-league', 'delete-player']);
    expect(data.actions[0].detail).toBeUndefined();
    expect(data.actions[0].ok).toBe(false);

    const next = await asAdmin(store, '/admin/actions?page=2&size=2');
    const nextData = await next.json();
    expect(nextData.actions.map((a) => a.action)).toEqual(['reset-bank']);

    const detail = await asAdmin(store, '/admin/action?id=a2');
    expect(detail.status).toBe(200);
    expect((await detail.json()).action).toMatchObject({
      id: 'a2',
      action: 'delete-player',
      targetNickname: 'bruno',
      ok: true,
      detail: '{"x":1}',
    });

    expect((await asAdmin(store, '/admin/action?id=missing')).status).toBe(404);
    expect((await asAdmin(store, '/admin/action')).status).toBe(400);
  });

  it('filters audit actions by exact target, action and state', async () => {
    await store.adminRecordAction({
      id: 'a1', at: 100, action: 'reset-bank', targetId: 'id-ana', targetNickname: 'ana', detail: null, ok: true,
    });
    await store.adminRecordAction({
      id: 'a2', at: 200, action: 'delete-player', targetId: 'id-bruno', targetNickname: 'bruno', detail: null, ok: false,
    });
    await store.adminRecordAction({
      id: 'a3', at: 300, action: 'reset-league', targetId: null, targetNickname: null, detail: null, ok: true,
    });
    await store.adminRecordAction({
      id: 'a4', at: 400, action: 'reset-bank', targetId: 'id-anabela', targetNickname: 'anabela', detail: null, ok: true,
    });

    const byTarget = await asAdmin(store, '/admin/actions?target=ana');
    expect((await byTarget.json()).actions.map((a) => a.id)).toEqual(['a1']);

    const byId = await asAdmin(store, '/admin/actions?target=id-ana');
    expect((await byId.json()).actions.map((a) => a.id)).toEqual(['a1']);

    const byAction = await asAdmin(store, '/admin/actions?action=reset');
    expect((await byAction.json()).actions.map((a) => a.id)).toEqual(['a4', 'a3', 'a1']);

    const byState = await asAdmin(store, '/admin/actions?ok=0');
    expect((await byState.json()).actions.map((a) => a.id)).toEqual(['a2']);

    const combined = await asAdmin(store, '/admin/actions?target=ana&action=reset&ok=1');
    expect((await combined.json()).actions.map((a) => a.id)).toEqual(['a1']);
  });

  it('takes the token only in a header on finalize, reset-league and assign-divisions', async () => {
    for (const route of ['/admin/finalize', '/admin/reset-league', '/admin/assign-divisions']) {
      const viaQuery = await handleApi(
        new Request(`https://betbet.test/api${route}?token=${SECRET}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        }),
        store,
        ADMIN,
      );
      expect(viaQuery.status).toBe(401);

      const viaHeader = await handleApi(
        new Request(`https://betbet.test/api${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-admin-token': SECRET },
        }),
        store,
        ADMIN,
      );
      expect(viaHeader.status).toBe(200);
    }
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

  it('deletes the account and writes the audit row in the same batch', async () => {
    await store.createPlayer(player('ana'));
    const audit = {
      id: 'd1',
      at: 100,
      action: 'delete-player',
      targetId: 'ana',
      targetNickname: 'ana',
      detail: '{"nickname":"ana"}',
      ok: true,
    };

    expect(await store.adminDeleteAccount('ana', audit)).toBe(true);
    expect(await store.accountById('ana')).toBeNull();
    expect((await recentActions(store)).map((row) => row.action)).toEqual(['delete-player']);

    // The account is already gone: nothing is deleted and no new row lands.
    expect(await store.adminDeleteAccount('ana', { ...audit, id: 'd2' })).toBe(false);
    expect(await recentActions(store)).toHaveLength(1);
  });

  it('rewrites the wallet and audits only when the revision matches', async () => {
    await store.createPlayer(player('ana'));
    const before = await store.accountById('ana');
    const payload = JSON.stringify({ wallet: { balance: 100, peak: 50, bets: [] } });
    const audit = {
      id: 'r1',
      at: 100,
      action: 'reset-bank',
      targetId: 'ana',
      targetNickname: 'ana',
      detail: '{"field":"balance"}',
      ok: true,
    };

    expect(await store.adminResetWallet('ana', payload, before.revision, 999, audit)).toBe(true);
    const after = await store.accountById('ana');
    expect(after.revision).toBe(before.revision + 1);
    expect(JSON.parse(after.payload).wallet.balance).toBe(100);
    expect(await recentActions(store)).toHaveLength(1);

    // A stale revision changes nothing and writes no audit row.
    expect(await store.adminResetWallet('ana', payload, before.revision, 1000, { ...audit, id: 'r2' })).toBe(false);
    expect(await recentActions(store)).toHaveLength(1);
  });

  it('applies every division and the audit row in one batch', async () => {
    await store.createPlayer(player('a'));
    await store.createPlayer(player('b'));
    const audit = {
      id: 'ad',
      at: 100,
      action: 'assign-divisions',
      targetId: null,
      targetNickname: null,
      detail: '{"assigned":2}',
      ok: true,
    };

    expect(
      await store.adminAssignDivisions(
        [
          { id: 'a', division: 2 },
          { id: 'b', division: 3 },
        ],
        audit,
      ),
    ).toBe(2);
    expect(Number((await store.accountById('a')).division)).toBe(2);
    expect(Number((await store.accountById('b')).division)).toBe(3);
    expect((await recentActions(store)).map((row) => row.action)).toEqual(['assign-divisions']);
  });

  it('resets the accounts, markers and audit row in one batch', async () => {
    await store.createPlayer(player('a', { xp: 5, weeklyXp: 3, weekKey: 'x', trophies: 2 }));
    const audit = {
      id: 'rl',
      at: 100,
      action: 'reset-league',
      targetId: null,
      targetNickname: null,
      detail: '{"accounts":1}',
      ok: true,
    };
    const updates = [
      {
        id: 'a',
        division: 1,
        payload: JSON.stringify({ wallet: { balance: 100, peak: 50, bets: [] } }),
        updatedAt: 999,
      },
    ];

    expect(
      await store.adminResetLeague(updates, { resetV2Done: '1', divisionsAssignedV1: '1' }, audit),
    ).toBe(1);
    const row = await store.accountById('a');
    expect(Number(row.xp)).toBe(0);
    expect(Number(row.weeklyXp)).toBe(0);
    expect(JSON.parse(row.payload).wallet.balance).toBe(100);
    expect(await store.getLeagueState('resetV2Done')).toBe('1');
    expect(await store.getLeagueState('divisionsAssignedV1')).toBe('1');
    expect((await recentActions(store)).map((row) => row.action)).toEqual(['reset-league']);
  });

  it('releases the lock and audits the week when the month step fails', async () => {
    const past = Date.now() - 8 * 86400000;
    const week = weekKeyOf(past);
    await store.createPlayer(
      player('f1', { weeklyXp: 10, weeklySettled: 1, weekKey: week, division: 1 }),
    );
    await store.setLeagueState('lastFinalizedWeek', week);

    const original = store.getLeagueState.bind(store);
    store.getLeagueState = async (key) => {
      if (key === 'lastFinalizedMonth') throw new Error('month unavailable');
      return original(key);
    };

    await expect(
      handleApi(
        new Request('https://betbet.test/api/admin/finalize', {
          method: 'POST',
          headers: { 'x-admin-token': SECRET },
        }),
        store,
        ADMIN,
      ),
    ).rejects.toThrow('month unavailable');

    expect(await original('lock:finalize')).toBe('0');
    const entry = (await recentActions(store)).find((row) => row.action === 'finalize-league');
    expect(entry).toBeTruthy();
    const detail = JSON.parse(entry.detail);
    expect(detail.weeks).toContain(week);
    expect(detail.months).toEqual([]);
  });

  it('lists audit actions with pagination and reads one by id', async () => {
    for (const [id, at] of [
      ['a1', 100],
      ['a2', 200],
      ['a3', 300],
    ]) {
      await store.adminRecordAction({
        id,
        at,
        action: 'reset-bank',
        targetId: null,
        targetNickname: null,
        detail: null,
        ok: true,
      });
    }

    const page = await store.adminListActions({ limit: 2, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.rows.map((row) => row.id)).toEqual(['a2', 'a1']);

    expect(await store.adminActionById('a3')).toMatchObject({ id: 'a3', action: 'reset-bank' });
    expect(await store.adminActionById('missing')).toBeNull();
  });

  it('filters audit actions by exact target, action and state', async () => {
    for (const [id, at, action, targetId, targetNickname, ok] of [
      ['a1', 100, 'reset-bank', 'id-ana', 'ana', true],
      ['a2', 200, 'delete-player', 'id-bruno', 'bruno', false],
      ['a3', 300, 'reset-league', null, null, true],
      ['a4', 400, 'reset-bank', 'id-anabela', 'anabela', true],
    ]) {
      await store.adminRecordAction({
        id,
        at,
        action,
        targetId,
        targetNickname,
        detail: null,
        ok,
      });
    }

    const byTarget = await store.adminListActions({ limit: 10, offset: 0, target: 'ana' });
    expect(byTarget.rows.map((row) => row.id)).toEqual(['a1']);

    const byId = await store.adminListActions({ limit: 10, offset: 0, target: 'id-ana' });
    expect(byId.rows.map((row) => row.id)).toEqual(['a1']);

    const byAction = await store.adminListActions({ limit: 10, offset: 0, action: 'reset' });
    expect(byAction.rows.map((row) => row.id)).toEqual(['a4', 'a3', 'a1']);

    const byState = await store.adminListActions({ limit: 10, offset: 0, ok: false });
    expect(byState.rows.map((row) => row.id)).toEqual(['a2']);
    expect(byState.total).toBe(1);
  });

  it('records and reads admin audit entries, newest first', async () => {
    await store.adminRecordAction({
      id: 'a1',
      at: 100,
      action: 'reset-bank',
      targetId: 'ana',
      targetNickname: 'ana',
      detail: '{"field":"balance"}',
      ok: true,
    });
    await store.adminRecordAction({
      id: 'a2',
      at: 200,
      action: 'delete-player',
      targetId: 'bruno',
      targetNickname: 'bruno',
      detail: null,
      ok: false,
    });

    const rows = await recentActions(store);
    expect(rows.map((row) => [row.action, row.targetNickname, Number(row.ok)])).toEqual([
      ['delete-player', 'bruno', 0],
      ['reset-bank', 'ana', 1],
    ]);
  });
});
