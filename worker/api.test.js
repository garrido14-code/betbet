import { beforeEach, describe, expect, it } from 'vitest';
import { handleApi, memoryStore, ticketScore } from './api.js';

const AT = '2026-11-26T10:00:00.000Z';

const settledBet = (status, stake, payout) => ({
  id: `b-${status}-${stake}`,
  type: 'single',
  legs: [],
  odds: 2,
  stake,
  potential: stake * 2,
  placedAt: 1,
  status,
  payout,
  settledAt: 2,
  finalScore: '1-0',
});

const bank = (balance, bets = []) =>
  JSON.stringify({
    app: 'betbet',
    version: 1,
    at: AT,
    wallet: { balance, bets, createdAt: 1, peak: balance },
    progress: {},
  });

function send(store, method, path, { body, token, ip = '198.51.100.7', options } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip };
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

function register(store, { name = 'Ana', nickname = 'ana', pin = '1234', payload = bank(100), ip } = {}) {
  return send(store, 'POST', '/register', { body: { name, nickname, pin, payload }, ip });
}

async function openAccount(store, balance = 100) {
  const response = await register(store, { payload: bank(balance) });
  return response.json();
}

describe('a player card', () => {
  const openBet = {
    id: 'b-open',
    type: 'single',
    legs: [
      {
        matchId: '401',
        market: 'home',
        label: 'Casa',
        odds: 2,
        homeName: 'Arsenal',
        awayName: 'Chelsea',
        league: 'ING',
        kickoff: '2026-11-26T20:00:00Z',
        status: 'pending',
      },
    ],
    odds: 2,
    stake: 10,
    potential: 20,
    placedAt: 5,
    status: 'pending',
    payout: 0,
    settledAt: null,
    finalScore: null,
  };

  it('needs a session, and answers 404 for a nickname nobody uses', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);

    expect((await send(store, 'GET', '/players/ana')).status).toBe(401);
    expect((await send(store, 'GET', '/players/ninguem', { token: ana.token })).status).toBe(404);
  });

  it('ignores a changed backup when showing stakes, odds and results', async () => {
    const store = memoryStore();
    const ana = await register(store, { nickname: 'ana', payload: bank(228, [openBet]) });
    const account = await ana.json();
    const tampered = {
      ...openBet,
      stake: 1000,
      odds: 50,
      status: 'won',
      payout: 50000,
      legs: [{ ...openBet.legs[0], odds: 50, status: 'won' }],
    };
    const pushed = await send(store, 'PUT', '/sync', {
      token: account.token,
      body: { payload: bank(0, [tampered]), baseRevision: account.revision },
    });
    expect(pushed.status).toBe(200);
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();

    const body = await (await send(store, 'GET', '/players/ana', { token: bia.token })).json();

    expect(body.open).toEqual([
      expect.objectContaining({ id: 'b-open', stake: 10, odds: 2, status: 'pending', payout: 0 }),
    ]);
    expect(body.settled).toEqual([]);
  });

  it('keeps legacy tickets with no server terms on the public card', async () => {
    const store = memoryStore();
    const legacy = { ...settledBet('won', 20, 40), id: 'b-legacy' };
    await register(store, { nickname: 'ana', payload: bank(228, [openBet, legacy]) });
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();

    const body = await (await send(store, 'GET', '/players/ana', { token: bia.token })).json();

    expect(body.open).toHaveLength(1);
    expect(body.settled).toEqual([
      expect.objectContaining({ id: 'b-legacy', status: 'won', stake: 20, payout: 40, finalScore: '1-0' }),
    ]);
  });

  it('keeps an old account visible before its first sync and freezes its tickets after it', async () => {
    const store = memoryStore();
    const saveSnapshots = store.saveCardSnapshots;
    // Simulate an account created before snapshots existed.
    store.saveCardSnapshots = undefined;
    const legacy = { ...settledBet('won', 20, 40), id: 'b-legacy' };
    let registered;
    try {
      registered = await register(store, { nickname: 'ana', payload: bank(228, [openBet, legacy]) });
    } finally {
      store.saveCardSnapshots = saveSnapshots;
    }
    const account = await registered.json();
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();

    expect(await store.cardSnapshotsSaved(account.accountId)).toBe(false);
    const before = await (await send(store, 'GET', '/players/ana', { token: bia.token })).json();
    expect(before.settled).toEqual([
      expect.objectContaining({ id: 'b-legacy', status: 'won', stake: 20, payout: 40 }),
    ]);

    // The first sync saves the snapshot.
    const firstSync = await send(store, 'GET', '/sync', { token: account.token });
    expect(firstSync.status).toBe(200);
    expect(await store.cardSnapshotsSaved(account.accountId)).toBe(true);

    // After the first sync, a changed backup cannot alter the frozen ticket.
    const tampered = { ...legacy, stake: 999, odds: 50, status: 'lost', payout: 0 };
    const pushed = await send(store, 'PUT', '/sync', {
      token: account.token,
      body: { payload: bank(0, [openBet, tampered]), baseRevision: account.revision },
    });
    expect(pushed.status).toBe(200);
    const after = await (await send(store, 'GET', '/players/ana', { token: bia.token })).json();
    expect(after.settled).toEqual([
      expect.objectContaining({ id: 'b-legacy', status: 'won', stake: 20, odds: 2, payout: 40 }),
    ]);
  });

  it('updates a pending legacy snapshot once the server ledger has a final result', async () => {
    const store = memoryStore();
    const saveTerms = store.rememberBetTerms;
    const saveSnapshots = store.saveCardSnapshots;
    store.rememberBetTerms = undefined;
    store.saveCardSnapshots = undefined;
    let registered;
    try {
      registered = await register(store, { nickname: 'ana', payload: bank(228, [openBet]) });
    } finally {
      store.rememberBetTerms = saveTerms;
      store.saveCardSnapshots = saveSnapshots;
    }
    const account = await registered.json();
    expect((await send(store, 'GET', '/sync', { token: account.token })).status).toBe(200);
    expect((await store.cardSnapshots(account.accountId))[0]).toMatchObject({ status: 'pending' });

    const kickoff = Date.parse('2026-11-26T20:00:00Z');
    await store.syncLegs(
      account.accountId,
      [
        {
          betId: openBet.id,
          matchId: '401',
          league: 'eng.1',
          day: '20261126',
          market: 'home',
          kickoff,
        },
      ],
      kickoff,
    );
    await store.settleLeg({
      accountId: account.accountId,
      betId: openBet.id,
      matchId: '401',
      status: 'won',
      score: '2-0',
      now: kickoff + 3 * 60 * 60 * 1000,
      realKickoff: kickoff,
    });

    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();
    const body = await (await send(store, 'GET', '/players/ana', { token: bia.token })).json();
    expect(body.settled).toEqual([
      expect.objectContaining({ id: openBet.id, status: 'won', stake: 10, odds: 2, payout: 20, finalScore: '2-0' }),
    ]);
    expect((await store.cardSnapshots(account.accountId))[0]).toMatchObject({ status: 'won', payout: 20 });
  });

  it('freezes legacy tickets on the first sync so a changed backup cannot alter them', async () => {
    const store = memoryStore();
    const legacy = { ...settledBet('won', 20, 40), id: 'b-legacy' };
    const registered = await register(store, { nickname: 'ana', payload: bank(228, [openBet, legacy]) });
    const account = await registered.json();
    // The first sync already saved the snapshot; later edits must be ignored.
    const tampered = { ...legacy, stake: 999, odds: 50, status: 'lost', payout: 0 };
    const pushed = await send(store, 'PUT', '/sync', {
      token: account.token,
      body: { payload: bank(0, [openBet, tampered]), baseRevision: account.revision },
    });
    expect(pushed.status).toBe(200);
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();

    const body = await (await send(store, 'GET', '/players/ana', { token: bia.token })).json();

    expect(body.settled).toEqual([
      expect.objectContaining({ id: 'b-legacy', status: 'won', stake: 20, odds: 2, payout: 40 }),
    ]);
    expect(body.open).toEqual([
      expect.objectContaining({ id: 'b-open', stake: 10, odds: 2, status: 'pending' }),
    ]);
  });

  it('shows the open and the closed tickets, and never the bank behind them', async () => {
    const store = memoryStore();
    await register(store, { nickname: 'ana', payload: bank(228, [openBet]) });
    const ana = await store.playerByNickname('ana');
    const kickoff = Date.parse('2026-11-25T20:00:00Z');
    await store.rememberBetTerms(
      ana.id,
      [
        {
          betId: 'b-settled',
          stake: 20,
          odds: 2,
          placedAt: 6,
          status: 'pending',
          legs: [
            {
              matchId: '402',
              market: 'home',
              label: 'Casa',
              odds: 2,
              homeName: 'Arsenal',
              awayName: 'Chelsea',
              league: 'ING',
              kickoff: new Date(kickoff).toISOString(),
            },
          ],
        },
      ],
      Date.now(),
    );
    await store.syncLegs(
      ana.id,
      [
        {
          betId: 'b-settled',
          matchId: '402',
          league: 'eng.1',
          market: 'home',
          kickoff,
          day: '20261125',
          placedAt: 6,
          indexedAt: 6,
        },
      ],
      Date.now(),
    );
    await store.settleLeg({
      accountId: ana.id,
      betId: 'b-settled',
      matchId: '402',
      status: 'won',
      score: '1-0',
      now: Date.now(),
      realKickoff: kickoff,
      reason: null,
    });
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();

    const body = await (await send(store, 'GET', '/players/ANA', { token: bia.token })).json();

    expect(body.player).toMatchObject({ nickname: 'ana', xp: 0 });
    expect(body.open).toHaveLength(1);
    expect(body.open[0]).toMatchObject({ id: 'b-open', status: 'pending', stake: 10, odds: 2 });
    expect(body.open[0].legs[0]).toMatchObject({ market: 'home', homeName: 'Arsenal' });
    expect(body.settled).toHaveLength(1);
    expect(body.settled[0]).toMatchObject({ id: 'b-settled', status: 'won', payout: 40, finalScore: '1-0' });
    // What belongs to the account stays there: no balance, no backup.
    expect(body.balance).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('balance');
  });
});

describe('the room', () => {
  it('posts a message and hands it back to everyone', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.44' })).json();

    const posted = await send(store, 'POST', '/chat', { token: ana.token, body: { text: '  Boa   sorte  ' } });
    expect(posted.status).toBe(201);
    const body = await posted.json();
    expect(body.message).toMatchObject({ nickname: 'ana', body: 'Boa sorte' });
    expect(body.total).toBeGreaterThan(0);

    const list = await (await send(store, 'GET', '/chat', { token: bia.token })).json();
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]).toMatchObject({ nickname: 'ana', body: 'Boa sorte' });
    expect(typeof list.at).toBe('number');
  });

  it('reports the depth only when asked, so an ordinary poll stays cheap', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    await send(store, 'POST', '/chat', { token: ana.token, body: { text: 'uma' } });

    const quiet = await (await send(store, 'GET', '/chat', { token: ana.token })).json();
    expect(quiet.total).toBeNull();
    expect(quiet.messages).toHaveLength(1);

    const counted = await (await send(store, 'GET', '/chat?count=1', { token: ana.token })).json();
    expect(counted.total).toBe(1);
  });

  it('trims the room when a message pushes it past the window', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    for (let index = 0; index < 205; index += 1) {
      await store.chatAdd({
        id: `m${String(index).padStart(3, '0')}`,
        accountId: 'outra',
        nickname: 'bia',
        body: `msg ${index}`,
        at: 1000 + index,
      });
    }

    const posted = await send(store, 'POST', '/chat', { token: ana.token, body: { text: 'a mais recente' } });
    expect(posted.status).toBe(201);
    // The reply says how deep the room is, so the poster sees the window at work.
    expect((await posted.json()).total).toBe(200);

    const kept = await store.chatSince(0, 500);
    expect(kept).toHaveLength(200);
    expect(kept.at(-1).body).toBe('a mais recente');
    // The oldest five fell out of the window.
    expect(kept.some((message) => message.body === 'msg 5')).toBe(false);
  });

  it('refuses a message without a session, empty, or past the cap', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);

    expect((await send(store, 'POST', '/chat', { body: { text: 'oi' } })).status).toBe(401);
    expect((await send(store, 'POST', '/chat', { token: ana.token, body: { text: '   ' } })).status).toBe(400);
    expect(
      (await send(store, 'POST', '/chat', { token: ana.token, body: { text: 'x'.repeat(201) } })).status,
    ).toBe(400);
  });

  it('tells an account to slow down after six messages in a minute', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);

    for (let index = 0; index < 6; index += 1) {
      expect((await send(store, 'POST', '/chat', { token: ana.token, body: { text: `msg ${index}` } })).status).toBe(
        201,
      );
    }
    expect((await send(store, 'POST', '/chat', { token: ana.token, body: { text: 'mais uma' } })).status).toBe(429);
  });

  it('takes a message down with the admin token, and only with it', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    const { message } = await (
      await send(store, 'POST', '/chat', { token: ana.token, body: { text: 'olá' } })
    ).json();
    const admin = (token) =>
      handleApi(
        new Request(`https://betbet.test/api/chat/${message.id}`, {
          method: 'DELETE',
          headers: token ? { 'x-admin-token': token } : {},
        }),
        store,
        { adminToken: 'segredo' },
      );
    const viaQuery = (token) =>
      handleApi(
        new Request(`https://betbet.test/api/chat/${message.id}?token=${token}`, { method: 'DELETE' }),
        store,
        { adminToken: 'segredo' },
      );

    expect((await admin('')).status).toBe(401);
    expect((await admin('errado')).status).toBe(401);
    expect((await viaQuery('segredo')).status).toBe(401);
    // The rejected query attempt left the message in place.
    const stillThere = await (await send(store, 'GET', '/chat', { token: ana.token })).json();
    expect(stillThere.messages).toHaveLength(1);
    expect((await admin('segredo')).status).toBe(204);
    const left = await (await send(store, 'GET', '/chat', { token: ana.token })).json();
    expect(left.messages).toHaveLength(0);
  });
});

describe('registration and login', () => {
  let store;

  beforeEach(() => {
    store = memoryStore();
  });

  it('creates a player holding the bank this device had', async () => {
    const response = await register(store, { payload: bank(228) });
    expect(response.status).toBe(201);
    const account = await response.json();
    expect(typeof account.accountId).toBe('string');
    expect(account.revision).toBe(1);
    expect(account.player).toMatchObject({ name: 'Ana', nickname: 'ana', xp: 0, wins: 0 });

    const pulled = await (await send(store, 'GET', '/sync', { token: account.token })).json();
    expect(pulled.revision).toBe(1);
    expect(JSON.parse(pulled.payload).wallet.balance).toBe(228);
  });

  it('refuses a malformed name, nickname or PIN', async () => {
    expect((await register(store, { name: 'A' })).status).toBe(400);
    expect((await register(store, { nickname: 'ab' })).status).toBe(400);
    expect((await register(store, { nickname: 'com espaço' })).status).toBe(400);
    expect((await register(store, { pin: '12' })).status).toBe(400);
    expect((await register(store, { pin: 'abcd' })).status).toBe(400);
  });

  it('refuses a nickname another player already uses, whatever its case', async () => {
    expect((await register(store, { nickname: 'Rafa' })).status).toBe(201);
    const duplicate = await register(store, { nickname: 'rafa', ip: '203.0.113.5' });
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error).toMatch(/nickname/i);
  });

  it('logs in with nickname and PIN and brings the bank back', async () => {
    await register(store, { nickname: 'rafa', pin: '4321', payload: bank(175) });

    const response = await send(store, 'POST', '/login', { body: { nickname: 'RAFA', pin: '4321' } });
    expect(response.status).toBe(200);
    const session = await response.json();
    expect(session.player.nickname).toBe('rafa');

    const pulled = await (await send(store, 'GET', '/sync', { token: session.token })).json();
    expect(JSON.parse(pulled.payload).wallet.balance).toBe(175);
  });

  it('refuses a wrong PIN and an unknown nickname the same way', async () => {
    await register(store, { nickname: 'rafa', pin: '4321' });
    expect((await send(store, 'POST', '/login', { body: { nickname: 'rafa', pin: '0000' } })).status).toBe(401);
    expect((await send(store, 'POST', '/login', { body: { nickname: 'ninguem', pin: '4321' } })).status).toBe(401);
  });

  it('refuses a payload that is not a BetBet backup', async () => {
    const response = await register(store, { payload: JSON.stringify({ app: 'other' }) });
    expect(response.status).toBe(400);
  });

  it('caps registrations and logins per address', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await register(store, { nickname: `jogador${attempt}`, ip: '203.0.113.9' })).status).toBe(201);
    }
    const blocked = await register(store, { nickname: 'jogador99', ip: '203.0.113.9' });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await register(store, { nickname: 'jogador99', ip: '203.0.113.10' })).status).toBe(201);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect(
        (await send(store, 'POST', '/login', { body: { nickname: 'jogador0', pin: '0000' }, ip: '203.0.113.20' }))
          .status,
      ).toBe(401);
    }
    expect(
      (await send(store, 'POST', '/login', { body: { nickname: 'jogador0', pin: '0000' }, ip: '203.0.113.20' })).status,
    ).toBe(429);
  });

  it('deletes the account and signs out every device', async () => {
    const account = await openAccount(store, 140);
    const second = await (
      await send(store, 'POST', '/login', { body: { nickname: 'ana', pin: '1234' }, ip: '203.0.113.30' })
    ).json();

    expect((await send(store, 'DELETE', '/account')).status).toBe(401);
    expect((await send(store, 'DELETE', '/account', { token: account.token })).status).toBe(204);

    expect((await send(store, 'GET', '/sync', { token: account.token })).status).toBe(401);
    expect((await send(store, 'GET', '/sync', { token: second.token })).status).toBe(401);
  });
});

describe('sync API', () => {
  let store;

  beforeEach(() => {
    store = memoryStore();
  });

  it('rejects a token it did not issue', async () => {
    expect((await send(store, 'GET', '/sync', { token: 'nope' })).status).toBe(401);
  });

  it('advances the revision and answers a stale write with the server copy', async () => {
    const account = await openAccount(store, 100);

    const first = await send(store, 'PUT', '/sync', {
      body: { payload: bank(150), baseRevision: 1 },
      token: account.token,
    });
    expect(first.status).toBe(200);
    expect((await first.json()).revision).toBe(2);

    const stale = await send(store, 'PUT', '/sync', {
      body: { payload: bank(90), baseRevision: 1 },
      token: account.token,
    });
    expect(stale.status).toBe(409);
    const conflict = await stale.json();
    expect(conflict.revision).toBe(2);
    expect(JSON.parse(conflict.payload).wallet.balance).toBe(150);
  });

  it('refuses a payload above the sync ceiling', async () => {
    const account = await openAccount(store, 100);
    const huge = 'a'.repeat(256 * 1024 + 1);

    const pushed = await send(store, 'PUT', '/sync', { body: { payload: huge, baseRevision: 1 }, token: account.token });
    expect(pushed.status).toBe(413);

    const created = await register(store, { nickname: 'bia', payload: huge, ip: '203.0.113.4' });
    expect(created.status).toBe(413);

    const pulled = await (await send(store, 'GET', '/sync', { token: account.token })).json();
    expect(pulled.revision).toBe(1);
  });

  it('refuses a body above the ceiling before parsing it', async () => {
    const account = await openAccount(store, 100);
    const response = await send(store, 'PUT', '/sync', { body: { payload: 'x'.repeat(300 * 1024) }, token: account.token });
    expect(response.status).toBe(413);
  });

  it('does not expose a maintenance route', async () => {
    expect((await send(store, 'POST', '/admin/purge', { body: { before: Date.now() } })).status).toBe(404);
  });
});

describe('admin account removal', () => {
  let store;
  const secret = 'segredo-de-teste';
  const admin = { adminToken: secret };
  const asAdmin = { token: secret, options: admin };

  beforeEach(() => {
    store = memoryStore();
  });

  it('deletes a player by nickname, taking it out of the ranking', async () => {
    await register(store, { nickname: 'lixo1', ip: '203.0.113.41' });
    await register(store, { nickname: 'lixo2', ip: '203.0.113.42' });
    const keep = await (await register(store, { nickname: 'fica', ip: '203.0.113.43' })).json();

    for (const nickname of ['LIXO1', 'lixo2']) {
      const removed = await send(store, 'POST', '/admin/player/delete', {
        body: { nickname, confirm: nickname },
        ...asAdmin,
      });
      expect(removed.status).toBe(200);
      expect((await removed.json()).nickname).toBe(nickname.toLowerCase());
    }

    const board = await (await send(store, 'GET', '/leaderboard', { token: keep.token })).json();
    expect(board.total).toBe(1);
    expect(board.players.map((p) => p.nickname)).toEqual(['fica']);

    expect((await send(store, 'POST', '/login', { body: { nickname: 'lixo1', pin: '1234' } })).status).toBe(401);
  });

  it('refuses without the admin token or with the wrong one', async () => {
    await register(store, { nickname: 'lixo1', ip: '203.0.113.41' });
    expect((await send(store, 'POST', '/admin/player/delete', { body: { nickname: 'lixo1' } })).status).toBe(401);
    expect(
      (await send(store, 'POST', '/admin/player/delete', { body: { nickname: 'lixo1' }, options: {} })).status,
    ).toBe(401);
    expect(
      (
        await send(store, 'POST', '/admin/player/delete', {
          body: { nickname: 'lixo1' },
          options: { adminToken: 'errado' },
        })
      ).status,
    ).toBe(401);
  });

  it('answers 404 for a nickname nobody uses and 400 without one', async () => {
    const missing = await send(store, 'POST', '/admin/player/delete', {
      body: { nickname: 'ninguem' },
      ...asAdmin,
    });
    expect(missing.status).toBe(404);
    expect(
      (await send(store, 'POST', '/admin/player/delete', { body: {}, ...asAdmin })).status,
    ).toBe(400);
  });
});

describe('XP and ranking', () => {
  let store;

  beforeEach(() => {
    store = memoryStore();
  });

  const BEFORE = Date.parse('2026-12-20T23:59:59Z');
  const AFTER = Date.parse('2026-12-21T00:00:00Z');

  it('pays a closed ticket stake*odd/10, only when every leg won, before the profit week', () => {
    // stake 10, odds 2 -> 10*2/10 = 2
    expect(ticketScore(['won'], 10, 2, BEFORE)).toEqual({ xp: 2, wins: 1, settled: 1 });
    expect(ticketScore(['won', 'won'], 10, 4, BEFORE)).toEqual({ xp: 4, wins: 1, settled: 1 });
    expect(ticketScore(['won', 'lost'], 10, 2, BEFORE)).toEqual({ xp: 0, wins: 0, settled: 1 });
    // An annulled leg is worth odds 1: the rest of the multiple still counts.
    expect(ticketScore(['won', 'void'], 10, 2, BEFORE)).toEqual({ xp: 2, wins: 1, settled: 1 });
    expect(ticketScore(['lost', 'void'], 10, 2, BEFORE)).toEqual({ xp: 0, wins: 0, settled: 1 });
    expect(ticketScore([], 10, 2, BEFORE)).toEqual({ xp: 0, wins: 0, settled: 0 });
    // No cap, no rounding: decimals are kept.
    expect(ticketScore(['won'], 10, 1.5, BEFORE)).toEqual({ xp: 1.5, wins: 1, settled: 1 });
    expect(ticketScore(['lost'], 10, 2, BEFORE)).toEqual({ xp: 0, wins: 0, settled: 1 });
  });

  it('pays the profit divided by 10 from Monday 21 December, losses included', () => {
    // Win 10 at odd 2 pays 20: profit 10 -> +1 XP.
    expect(ticketScore(['won'], 10, 2, AFTER)).toEqual({ xp: 1, wins: 1, settled: 1 });
    // Two won legs at odd 4 pay 40: profit 30 -> +3 XP.
    expect(ticketScore(['won', 'won'], 10, 4, AFTER)).toEqual({ xp: 3, wins: 1, settled: 1 });
    // A lost ticket costs its stake / 10, whether it is a single or a multiple.
    expect(ticketScore(['lost'], 10, 2, AFTER)).toEqual({ xp: -1, wins: 0, settled: 1 });
    expect(ticketScore(['won', 'lost'], 10, 2, AFTER)).toEqual({ xp: -1, wins: 0, settled: 1 });
    // An annulled ticket counts nothing; an annulled leg is worth odd 1.
    expect(ticketScore(['void'], 10, 2, AFTER)).toEqual({ xp: 0, wins: 0, settled: 1 });
    expect(ticketScore(['won', 'void'], 10, 2, AFTER)).toEqual({ xp: 1, wins: 1, settled: 1 });
    expect(ticketScore(['lost', 'void'], 10, 2, AFTER)).toEqual({ xp: -1, wins: 0, settled: 1 });
    // No cap, no rounding: decimals are kept; odd 1 wins nothing and costs nothing.
    expect(ticketScore(['won'], 10, 1.5, AFTER)).toEqual({ xp: 0.5, wins: 1, settled: 1 });
    expect(ticketScore(['won'], 10, 1, AFTER)).toEqual({ xp: 0, wins: 1, settled: 1 });
    expect(ticketScore([], 10, 2, AFTER)).toEqual({ xp: 0, wins: 0, settled: 0 });
  });

  it('ignores the XP a hand-edited bank claims', async () => {
    const account = await openAccount(store, 100);
    const pushed = await send(store, 'PUT', '/sync', {
      body: { payload: bank(99999, [settledBet('won', 10, 99999)]), baseRevision: 1 },
      token: account.token,
    });
    expect(pushed.status).toBe(200);
    expect((await pushed.json()).player).toMatchObject({ xp: 0, wins: 0, settled: 0 });

    const board = await (await send(store, 'GET', '/leaderboard', { token: account.token })).json();
    expect(board.you).toMatchObject({ rank: 1, nickname: 'ana', xp: 0, wins: 0, settled: 0 });
  });

  it('ranks the players by XP and marks the caller', async () => {
    const ana = await (await register(store, { name: 'Ana', nickname: 'ana' })).json();
    const rafa = await (await register(store, { name: 'Rafa', nickname: 'rafa', ip: '203.0.113.11' })).json();
    const bia = await (await register(store, { nickname: 'bia', ip: '203.0.113.12' })).json();
    await store.addScore(rafa.accountId, { xp: 36, wins: 1, settled: 1 });
    await store.addScore(ana.accountId, { xp: 10, wins: 0, settled: 1 });

    const board = await (await send(store, 'GET', '/leaderboard', { token: bia.token })).json();
    expect(board.total).toBe(3);
    expect(board.players.map((p) => p.nickname)).toEqual(['rafa', 'ana', 'bia']);
    expect(board.players.map((p) => p.rank)).toEqual([1, 2, 3]);
    expect(board.players[2]).toMatchObject({ nickname: 'bia', you: true });
    expect(board.you).toMatchObject({ rank: 3, xp: 0 });
  });

  it('sends the whole ladder, not only the top hundred', async () => {
    const ana = await (await register(store, { name: 'Ana', nickname: 'ana' })).json();
    // 150 players: the hundredth row would be the last of a capped list, and a
    // division below it would lose rows and draw its cut lines in the wrong
    // place.
    const rows = Array.from({ length: 150 }, (_, i) => ({
      id: i === 0 ? ana.accountId : `id-${i}`,
      name: `Jogador ${i}`,
      nickname: i === 0 ? 'ana' : `jogador${i}`,
      xp: 1000 - i,
      wins: 0,
      settled: 0,
      division: Math.floor(i / 10) + 1,
      weeklyXp: 10,
      weeklySettled: 1,
      monthlyXp: 5,
      trophies: 0,
      prizePoints: 0,
    }));
    store.leaderboard = async (limit) => rows.slice(0, limit);
    // The same read feeds the divisions: a second read of the accounts is a
    // wasted query, so the route must not make one.
    store.allAccounts = async () => {
      throw new Error('a tabela de contas foi lida outra vez');
    };
    store.playerCount = async () => rows.length;

    const board = await (await send(store, 'GET', '/leaderboard', { token: ana.token })).json();
    expect(board.total).toBe(150);
    expect(board.players).toHaveLength(150);
    expect(board.players[149]).toMatchObject({ nickname: 'jogador149', rank: 150 });
  });

  it('keeps the ladder behind a session', async () => {
    expect((await send(store, 'GET', '/leaderboard')).status).toBe(401);
  });
});

describe('the week ends on the account', () => {
  const close = (week, rank, weeklyXp, prizePoints) => ({
    week,
    rank,
    weeklyXp,
    oldDivision: 2,
    newDivision: 1,
    prizePoints,
  });

  it('come back with the session, newest first, for a player who missed the push', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    const closes = [close('2026-12-07', 2, 120, 25), close('2026-11-30', 4, 80, 0)];
    await store.saveWeekRecaps(ana.accountId, JSON.stringify(closes));
    const body = await (await send(store, 'GET', '/sync', { token: ana.token })).json();
    expect(body.player.weekRecaps).toEqual(closes);
  });

  it('are empty when the account never closed a week', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    const body = await (await send(store, 'GET', '/sync', { token: ana.token })).json();
    expect(body.player.weekRecaps).toEqual([]);
  });

  it('never break the profile on a broken row', async () => {
    const store = memoryStore();
    const ana = await openAccount(store);
    await store.saveWeekRecaps(ana.accountId, 'nao e json');
    const body = await (await send(store, 'GET', '/sync', { token: ana.token })).json();
    expect(body.player.weekRecaps).toEqual([]);
  });
});
