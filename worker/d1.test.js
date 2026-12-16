import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { d1Store, handleApi, monthKeyOf, weekKeyOf } from './api.js';

// Loaded through require so the Vite module resolver never has to know
// `node:sqlite`: it is a builtin this test only needs at run time.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

/**
 * The deployed store talks to D1, so its SQL never runs under vitest. This
 * shim gives it a real SQLite engine instead (node:sqlite), which is the same
 * dialect D1 uses: the statements are parsed and executed for real, not faked.
 */
function sqliteD1(db) {
  const statement = (sql) => {
    let args = [];
    const api = {
      bind(...values) {
        args = values;
        return api;
      },
      async run() {
        const result = db.prepare(sql).run(...args);
        return { meta: { changes: Number(result.changes) } };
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
    // D1 runs a batch in one transaction, so a failure leaves nothing behind.
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const item of statements) results.push(await item.run());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

const HOUR = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR;
const KICKOFF = Date.parse('2026-11-25T18:00:00.000Z');
const NOW = KICKOFF + 3 * HOUR;
const DAY = '2026-11-25';
const ACCOUNT = 'acc-1';
/** A kick-off old enough to be annulled, and the cutoff the store derives from it. */
const STALE = KICKOFF - 4 * DAY_MS;
const EXPIRE_CUTOFF = KICKOFF - 3 * DAY_MS;

const indexed = (betId, matchId, kickoff = KICKOFF) => ({
  betId,
  matchId,
  league: 'por.1',
  market: 'home',
  kickoff,
  day: DAY,
});

let db;
let store;

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  store = d1Store(sqliteD1(db));
  await store.ready();
});

/** A leg the referee has already decided, so the ticket can be claimed. */
const decide = (matchId, betId = 'b-1', status = 'won') =>
  store.settleLeg({
    accountId: ACCOUNT,
    betId,
    matchId,
    status,
    score: '2-0',
    now: NOW,
    realKickoff: KICKOFF,
  });

const statuses = async (betId = 'b-1') =>
  (await store.legsOfBet(ACCOUNT, betId)).map((leg) => leg.status).sort();

/** An accounts row, for the routes that only read the profile and the ranking. */
const addAccount = (
  id,
  { nickname = null, revision = 0, xp = 0, wins = 0, settled = 0, createdAt = null } = {},
) =>
  db
    .prepare(
      `INSERT INTO accounts (id, revision, updated_at, name, nickname, nickname_key, xp, wins, settled, created_at)
       VALUES (?, ?, ?, 'Nome', ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, revision, NOW, nickname, nickname?.toLowerCase() ?? null, xp, wins, settled, createdAt);

describe('D1 chat messages', () => {
  it('keeps the newest page, oldest first, and drops what was deleted', async () => {
    for (const [id, at] of [
      ['m1', NOW - 3000],
      ['m2', NOW - 2000],
      ['m3', NOW - 1000],
    ]) {
      await store.chatAdd({ id, accountId: ACCOUNT, nickname: 'ana', body: id, at });
    }

    const page = await store.chatSince(0, 2);
    expect(page.map((message) => message.id)).toEqual(['m2', 'm3']);
    expect(page[0]).toMatchObject({ nickname: 'ana', body: 'm2', at: NOW - 2000 });

    // Only what is newer than the mark: the poll of a quiet room.
    expect((await store.chatSince(NOW - 2000, 10)).map((message) => message.id)).toEqual(['m3']);

    await store.chatDelete('m3');
    expect((await store.chatSince(0, 10)).map((message) => message.id)).toEqual(['m1', 'm2']);
  });

  it('keeps only the newest window, however many are posted', async () => {
    for (let index = 0; index < 205; index += 1) {
      await store.chatAdd({
        id: `m${String(index).padStart(3, '0')}`,
        accountId: ACCOUNT,
        nickname: 'ana',
        body: `msg ${index}`,
        at: NOW + index,
      });
    }

    expect(db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n).toBe(200);
    const kept = await store.chatSince(0, 500);
    expect(kept).toHaveLength(200);
    // The five oldest fell out; the newest is still at the end.
    expect(kept[0].body).toBe('msg 5');
    expect(kept.at(-1).body).toBe('msg 204');
  });

  it('takes an account\'s messages with the account', async () => {
    addAccount(ACCOUNT, { nickname: 'ana' });
    await store.chatAdd({ id: 'm1', accountId: ACCOUNT, nickname: 'ana', body: 'olá', at: NOW });

    await store.deleteAccount(ACCOUNT);

    expect(await store.chatSince(0, 10)).toHaveLength(0);
  });
});

describe('D1 claimTicket', () => {
  it('claims a closed ticket once and refuses a replay', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401'), indexed('b-1', '402')], NOW);
    await decide('401');
    await decide('402');

    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(true);
    // A second sweep, a cron overlap or a re-upload must not pay twice.
    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW + 60_000)).toBe(false);
    const rows = db.prepare('SELECT account_id, bet_id, at FROM scored_bets').all();
    expect(rows).toHaveLength(1);
  });

  it('refuses a ticket that still has an open leg, then accepts it', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401'), indexed('b-1', '402')], NOW);
    await decide('401');

    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(false);

    await decide('402');
    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(true);
  });

  it('keeps tickets of different accounts and different bets apart', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401'), indexed('b-2', '401')], NOW);
    // The very same match feeds two different bets: each is its own ticket.
    await decide('401', 'b-1');
    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(true);
    expect(await store.claimTicket(ACCOUNT, 'b-2', NOW)).toBe(false);

    await decide('401', 'b-2');
    expect(await store.claimTicket(ACCOUNT, 'b-2', NOW)).toBe(true);
    // A claim never leaks to another account with the same bet id.
    expect(await store.claimTicket('acc-2', 'b-1', NOW)).toBe(true);
  });
});

describe('D1 expireLegs', () => {
  it('annuls only the pending legs older than the cutoff', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401', STALE), indexed('b-1', '402', KICKOFF)], NOW);
    await store.syncLegs(ACCOUNT, [indexed('b-2', '403', STALE)], NOW);
    expect(await decide('403', 'b-2')).toBe(true);

    // Only the stale bet is announced; the decided leg of b-2 is left alone.
    expect(await store.expireLegs(EXPIRE_CUTOFF, NOW)).toEqual([{ accountId: ACCOUNT, betId: 'b-1' }]);
    // The leg still inside its window stays pending.
    expect(await statuses()).toEqual(['pending', 'void']);
    // An annulled leg carries no score, so it can never look like a result.
    const row = db
      .prepare("SELECT status, score, real_kickoff FROM bet_legs WHERE match_id = '401'")
      .get();
    expect(row).toEqual({ status: 'void', score: null, real_kickoff: null });
  });

  it('returns nothing when every leg is still inside its window', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401', KICKOFF)], NOW);
    expect(await store.expireLegs(EXPIRE_CUTOFF, NOW)).toEqual([]);
    expect(await statuses()).toEqual(['pending']);
  });

  it('releases the ticket once its last pending leg expires', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401', STALE), indexed('b-1', '402', STALE)], NOW);
    expect(await decide('401')).toBe(true);

    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(false);

    // The decided leg is left alone; only the stale pending one is annulled.
    expect(await store.expireLegs(EXPIRE_CUTOFF, NOW)).toEqual([{ accountId: ACCOUNT, betId: 'b-1' }]);
    expect(await statuses()).toEqual(['void', 'won']);
    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(true);
    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(false);
  });
});

describe('D1 settleLeg', () => {
  it('decides a pending leg once and refuses every later write', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401')], NOW);
    expect(await decide('401')).toBe(true);

    // A cron overlap or a later, different score cannot rewrite a decided leg.
    expect(await decide('401', 'b-1', 'lost')).toBe(false);

    const row = db
      .prepare('SELECT status, score, settled_at, real_kickoff FROM bet_legs WHERE match_id = ?')
      .get('401');
    expect(row).toEqual({ status: 'won', score: '2-0', settled_at: NOW, real_kickoff: KICKOFF });
  });

  it('refuses a leg it never indexed', async () => {
    expect(await decide('999')).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM bet_legs').get().n).toBe(0);
  });
});

describe('D1 dueLegGroups', () => {
  it('one group per league and day, oldest kick-off first', async () => {
    await store.syncLegs(
      ACCOUNT,
      [
        indexed('b-1', '401', KICKOFF),
        // Same league and day as the leg above: one group, keyed by the earliest.
        indexed('b-2', '402', KICKOFF - HOUR),
        { ...indexed('b-3', '501', KICKOFF - 2 * HOUR), league: 'esp.1', day: '2026-11-24' },
        { ...indexed('b-4', '601', KICKOFF - DAY_MS), league: 'ing.1', day: '2026-11-24' },
      ],
      NOW,
    );

    expect(await store.dueLegGroups(NOW, 10)).toEqual([
      { league: 'ing.1', day: '2026-11-24' },
      { league: 'esp.1', day: '2026-11-24' },
      { league: 'por.1', day: '2026-11-25' },
    ]);
  });

  it('ignores legs still ahead and legs already decided', async () => {
    await store.syncLegs(
      ACCOUNT,
      [
        { ...indexed('b-1', '401', NOW + HOUR), league: 'esp.1' },
        indexed('b-2', '402', KICKOFF),
        { ...indexed('b-3', '403', KICKOFF), league: 'ita.1' },
      ],
      NOW,
    );
    expect(await decide('402', 'b-2')).toBe(true);

    expect(await store.dueLegGroups(NOW, 10)).toEqual([{ league: 'ita.1', day: DAY }]);
  });

  it('caps how many groups one sweep may fetch', async () => {
    await store.syncLegs(
      ACCOUNT,
      [
        { ...indexed('b-1', '401', KICKOFF - 3 * HOUR), league: 'ing.1' },
        { ...indexed('b-2', '402', KICKOFF - 2 * HOUR), league: 'esp.1' },
        { ...indexed('b-3', '403', KICKOFF - HOUR), league: 'ita.1' },
      ],
      NOW,
    );

    expect(await store.dueLegGroups(NOW, 2)).toEqual([
      { league: 'ing.1', day: DAY },
      { league: 'esp.1', day: DAY },
    ]);
  });
});

describe('D1 syncLegs', () => {
  it('keeps the first arrival of a leg and never rewrites it', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401', KICKOFF)], NOW);
    // The same leg comes back later with another kick-off: the first wins, so
    // indexed_at keeps pointing at the moment that leg really reached us.
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401', KICKOFF + 24 * 60 * 60 * 1000)], NOW + 60_000);

    const rows = db
      .prepare('SELECT market, kickoff, indexed_at, status FROM bet_legs WHERE match_id = ?')
      .all('401');
    expect(rows).toEqual([{ market: 'home', kickoff: KICKOFF, indexed_at: NOW, status: 'pending' }]);
  });

  it('keeps when the app recorded the bet, and annuls a whole ticket', async () => {
    const placedAt = KICKOFF + 20 * 60 * 1000;
    await store.syncLegs(
      ACCOUNT,
      [
        { ...indexed('b-1', '401'), placedAt },
        { ...indexed('b-1', '402', KICKOFF + DAY_MS), placedAt },
      ],
      NOW,
    );
    expect(
      db.prepare('SELECT match_id, placed_at FROM bet_legs ORDER BY match_id').all(),
    ).toEqual([
      { match_id: '401', placed_at: placedAt },
      { match_id: '402', placed_at: placedAt },
    ]);

    // One late leg takes the whole ticket with it, and only once.
    expect(await store.voidBet(ACCOUNT, 'b-1', NOW)).toBe(2);
    expect(await statuses()).toEqual(['void', 'void']);
    expect(await store.voidBet(ACCOUNT, 'b-1', NOW + 60_000)).toBe(0);
  });

  it('does not reopen a decided leg', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401')], NOW);
    expect(await decide('401')).toBe(true);

    await store.syncLegs(ACCOUNT, [indexed('b-1', '401')], NOW + 60_000);
    // Still decided: a re-upload cannot put the leg back in the sweep's queue.
    expect(await statuses()).toEqual(['won']);
  });
});

describe('D1 reasons', () => {
  it('keeps why a leg was annulled and hands it to the phone', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401'), indexed('b-2', '402')], NOW);
    expect(
      await store.settleLeg({
        accountId: ACCOUNT,
        betId: 'b-1',
        matchId: '401',
        status: 'void',
        score: null,
        now: NOW,
        realKickoff: null,
        reason: 'late',
      }),
    ).toBe(true);
    expect(await store.voidBet(ACCOUNT, 'b-2', NOW + 1000, 'placed')).toBe(1);

    expect(await store.settledLegs(ACCOUNT, 0, 10)).toEqual([
      { betId: 'b-1', matchId: '401', status: 'void', score: null, settledAt: NOW, reason: 'late' },
      { betId: 'b-2', matchId: '402', status: 'void', score: null, settledAt: NOW + 1000, reason: 'placed' },
    ]);
    // A decided win carries no reason: the column is only for annulments.
    await store.syncLegs(ACCOUNT, [indexed('b-3', '403')], NOW);
    await store.settleLeg({
      accountId: ACCOUNT,
      betId: 'b-3',
      matchId: '403',
      status: 'won',
      score: '2-0',
      now: NOW + 2000,
      realKickoff: KICKOFF,
    });
    expect((await store.settledLegs(ACCOUNT, 0, 10)).at(-1)).toMatchObject({ betId: 'b-3', reason: null });
  });

  it('marks a leg it had to expire', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-1', '401', STALE)], NOW - 4 * DAY_MS);

    expect(await store.expireLegs(STALE, NOW)).toEqual([{ accountId: ACCOUNT, betId: 'b-1' }]);
    expect((await store.settledLegs(ACCOUNT, 0, 10))[0]).toMatchObject({ status: 'void', reason: 'expired' });
  });
});

describe('D1 lateArrivals', () => {
  it('finds only the pending legs that arrived after their kick-off', async () => {
    const grace = 10 * 60 * 1000;
    // On time: indexed a minute before the whistle.
    await store.syncLegs(ACCOUNT, [indexed('b-on-time', '401')], KICKOFF - 60_000);
    // Late, and still open: the leg whose scoreboard the sweep has to ask for.
    await store.syncLegs('acc-2', [indexed('b-late', '402')], KICKOFF + 20 * 60 * 1000);
    // Late as well, but the referee already decided it, so it is not fetched again.
    await store.syncLegs(ACCOUNT, [indexed('b-decided', '403')], KICKOFF + 30 * 60 * 1000);
    expect(await decide('403', 'b-decided')).toBe(true);

    expect(await store.lateArrivals(grace, 10)).toEqual([
      {
        accountId: 'acc-2',
        betId: 'b-late',
        matchId: '402',
        league: 'por.1',
        day: DAY,
        kickoff: KICKOFF,
        indexedAt: KICKOFF + 20 * 60 * 1000,
        placedAt: 0,
      },
    ]);

    // A later arrival comes first, so a sweep with a smaller budget still looks
    // at the matches that are being played now.
    await store.syncLegs(ACCOUNT, [indexed('b-later', '404')], KICKOFF + 40 * 60 * 1000);
    expect((await store.lateArrivals(grace, 1)).map((row) => row.betId)).toEqual(['b-later']);
  });
});

describe('D1 lateTickets', () => {
  it('finds the tickets placed after their kick-off, the old rows included', async () => {
    await store.syncLegs(
      ACCOUNT,
      [
        { ...indexed('b-late', '401'), placedAt: KICKOFF + 20 * 60 * 1000 },
        { ...indexed('b-before', '402'), placedAt: KICKOFF - 10 * 60 * 1000 },
      ],
      NOW,
    );
    // Rows indexed before the bet's own record was kept: the arrival is the clock.
    await store.syncLegs('acc-2', [{ ...indexed('b-old', '403'), placedAt: 0 }], KICKOFF + HOUR);
    await store.syncLegs('acc-3', [{ ...indexed('b-early', '404'), placedAt: 0 }], KICKOFF - HOUR);

    const found = await store.lateTickets(5 * 60 * 1000, 10);
    expect(found.map((row) => `${row.accountId}:${row.betId}`).sort()).toEqual([
      `${ACCOUNT}:b-late`,
      'acc-2:b-old',
    ]);
  });
});

describe('D1 addScore', () => {
  const insertAccount = (id) =>
    db
      .prepare(
        'INSERT INTO accounts (id, nickname, nickname_key, updated_at, xp, wins, settled) VALUES (?, ?, ?, ?, 0, 0, 0)',
      )
      .run(id, id, id, NOW);
  const score = (id) => db.prepare('SELECT xp, wins, settled FROM accounts WHERE id = ?').get(id);

  it('adds the XP a closed ticket is worth', async () => {
    insertAccount(ACCOUNT);
    await store.addScore(ACCOUNT, { xp: 35, wins: 1, settled: 1 });
    // The three counters are added independently, so they must not be swapped.
    await store.addScore(ACCOUNT, { xp: 10, wins: 1, settled: 0 });

    expect(score(ACCOUNT)).toEqual({ xp: 45, wins: 2, settled: 1 });
  });

  it('only touches the account it was given', async () => {
    insertAccount(ACCOUNT);
    insertAccount('acc-2');

    await store.addScore(ACCOUNT, { xp: 35, wins: 1, settled: 1 });
    expect(score('acc-2')).toEqual({ xp: 0, wins: 0, settled: 0 });
  });

  it('does nothing for an account that no longer exists', async () => {
    await expect(store.addScore('gone', { xp: 10, wins: 1, settled: 1 })).resolves.toBeUndefined();
  });
});

describe('D1 pruneLegs', () => {
  it('drops decided legs past the retention window and nothing else', async () => {
    const longAgo = NOW - 40 * DAY_MS;
    await store.syncLegs(
      ACCOUNT,
      [indexed('b-1', '401'), indexed('b-2', '402'), indexed('b-3', '403')],
      NOW,
    );
    // 401 stays pending, 402 was decided long ago, 403 was decided just now.
    expect(
      await store.settleLeg({
        accountId: ACCOUNT,
        betId: 'b-2',
        matchId: '402',
        status: 'won',
        score: '2-0',
        now: longAgo,
        realKickoff: KICKOFF,
      }),
    ).toBe(true);
    expect(await decide('403', 'b-3')).toBe(true);

    await store.pruneLegs(NOW - 30 * DAY_MS);

    const left = db
      .prepare('SELECT match_id FROM bet_legs ORDER BY match_id')
      .all()
      .map((row) => row.match_id);
    expect(left).toEqual(['401', '403']);
  });
});

describe('D1 replacePayload', () => {
  it('only replaces the revision the device based its upload on', async () => {
    addAccount(ACCOUNT);
    expect(await store.replacePayload(ACCOUNT, 'first', 0, NOW)).toBe(true);
    // Another device already wrote: the stale base revision is refused.
    expect(await store.replacePayload(ACCOUNT, 'stale', 0, NOW + 1_000)).toBe(false);

    expect(db.prepare('SELECT payload, revision, updated_at FROM accounts WHERE id = ?').get(ACCOUNT)).toEqual({
      payload: 'first',
      revision: 1,
      updated_at: NOW,
    });

    expect(await store.replacePayload(ACCOUNT, 'second', 1, NOW + 2_000)).toBe(true);
    expect(db.prepare('SELECT payload, revision FROM accounts WHERE id = ?').get(ACCOUNT)).toEqual({
      payload: 'second',
      revision: 2,
    });
  });

  it('refuses an account that does not exist', async () => {
    expect(await store.replacePayload('gone', 'x', 0, NOW)).toBe(false);
  });
});

describe('D1 bumpAttempt', () => {
  const WINDOW = 60_000;

  it('counts attempts inside one fixed window', async () => {
    expect(await store.bumpAttempt('login:abc', WINDOW, NOW)).toEqual({ count: 1, expiresAt: NOW + WINDOW });
    // A later attempt does not push the window back: that would make the limit
    // impossible to reach for a client that keeps trying.
    expect(await store.bumpAttempt('login:abc', WINDOW, NOW + 1_000)).toEqual({
      count: 2,
      expiresAt: NOW + WINDOW,
    });
  });

  it('starts over once the window has expired', async () => {
    await store.bumpAttempt('login:abc', WINDOW, NOW);
    // The window ends exactly at NOW + WINDOW, so that instant is already a new one.
    expect(await store.bumpAttempt('login:abc', WINDOW, NOW + WINDOW)).toEqual({
      count: 1,
      expiresAt: NOW + 2 * WINDOW,
    });
  });

  it('keeps one counter per bucket', async () => {
    await store.bumpAttempt('login:abc', WINDOW, NOW);
    await store.bumpAttempt('login:abc', WINDOW, NOW + 1);
    expect(await store.bumpAttempt('login:def', WINDOW, NOW + 2)).toEqual({
      count: 1,
      expiresAt: NOW + 2 + WINDOW,
    });
  });
});

describe('D1 leaderboard', () => {
  it('ranks by xp, then wins, then nickname, without unregistered rows', async () => {
    addAccount('a1', { nickname: 'ana', xp: 30, wins: 1 });
    addAccount('a2', { nickname: 'bia', xp: 30, wins: 2 });
    addAccount('a3', { nickname: 'caio', xp: 40 });
    addAccount('a4', { nickname: 'zulu', xp: 30, wins: 1 });
    // A row that never finished registering has no nickname to show.
    addAccount('a5', { xp: 99 });

    const rows = await store.leaderboard(10);
    expect(rows.map((row) => row.nickname)).toEqual(['caio', 'bia', 'ana', 'zulu']);
  });

  it('honours the limit', async () => {
    addAccount('a1', { nickname: 'ana', xp: 30 });
    addAccount('a2', { nickname: 'bia', xp: 20 });
    addAccount('a3', { nickname: 'caio', xp: 10 });

    expect((await store.leaderboard(2)).map((row) => row.nickname)).toEqual(['ana', 'bia']);
  });

  // Regression: the D1 leaderboard query must expose weekly/monthly XP, or the
  // ranking screen shows 0 for every player in production.
  it('exposes weeklyXp and monthlyXp (regression)', async () => {
    db.prepare(
      `INSERT INTO accounts (id, revision, updated_at, name, nickname, nickname_key, xp, wins, settled, weekly_xp, monthly_xp)
       VALUES (?, 0, ?, 'Nome', ?, ?, ?, ?, ?, ?, ?)`,
    ).run('w1', NOW, 'wendy', 'wendy', 10, 1, 1, 7.5, 4.2);

    const rows = await store.leaderboard(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].weeklyXp).toBe(7.5);
    expect(rows[0].monthlyXp).toBe(4.2);
  });
});

describe('D1 divisionAccounts', () => {
  /** One row with a division and, when given, a finished profile. */
  const add = (id, nickname, division) =>
    db
      .prepare(
        `INSERT INTO accounts (id, revision, updated_at, name, nickname, nickname_key, xp, wins, settled, division)
         VALUES (?, 0, ?, 'Nome', ?, ?, 0, 0, 0, ?)`,
      )
      .run(id, NOW, nickname, nickname?.toLowerCase() ?? null, division);

  it('returns only the named accounts of the requested division', async () => {
    add('d2a', 'ana', 2);
    add('d2b', 'bia', 2);
    add('d1a', 'caio', 1);
    add('d3a', 'zulu', 3);
    // A row that never finished registering has no nickname to show.
    add('d2x', null, 2);

    const rows = await store.divisionAccounts(2);
    expect(rows.map((row) => row.id).sort()).toEqual(['d2a', 'd2b']);
    expect(rows.map((row) => row.nickname).sort()).toEqual(['ana', 'bia']);
  });

  it('reads another division on its own', async () => {
    add('d2a', 'ana', 2);
    add('d1a', 'caio', 1);

    expect((await store.divisionAccounts(1)).map((row) => row.nickname)).toEqual(['caio']);
    expect(await store.divisionAccounts(9)).toEqual([]);
  });
});

describe('D1 playerCount', () => {
  it('counts only players with a profile', async () => {
    expect(await store.playerCount()).toBe(0);
    addAccount('a1', { nickname: 'ana' });
    addAccount('a2', { nickname: 'bia' });
    addAccount('a3');

    expect(await store.playerCount()).toBe(2);
  });
});

describe('D1 settledLegs', () => {
  const at = (hoursAgo) => NOW - hoursAgo * HOUR;
  const settle = (matchId, betId, status, now, accountId = ACCOUNT) =>
    store.settleLeg({
      accountId,
      betId,
      matchId,
      status,
      score: status === 'void' ? null : '2-0',
      now,
      realKickoff: KICKOFF,
    });

  beforeEach(async () => {
    await store.syncLegs(
      ACCOUNT,
      [indexed('b-1', '401'), indexed('b-2', '402'), indexed('b-3', '403'), indexed('b-4', '404')],
      NOW,
    );
    await store.syncLegs('acc-2', [indexed('b-9', '409')], NOW);
    expect(await settle('401', 'b-1', 'won', at(3))).toBe(true);
    expect(await settle('402', 'b-2', 'lost', at(2))).toBe(true);
    expect(await settle('403', 'b-3', 'void', at(1))).toBe(true);
    // Same instant as 403, but another account: it belongs to that player only.
    expect(await settle('409', 'b-9', 'won', at(1), 'acc-2')).toBe(true);
    // 404 stays pending and is never delivered.
  });

  it('delivers what was decided after the cursor, for this account only', async () => {
    expect(await store.settledLegs(ACCOUNT, at(2), 10)).toEqual([
      { betId: 'b-3', matchId: '403', status: 'void', score: null, settledAt: at(1), reason: null },
    ]);
  });

  it('delivers oldest first up to the limit', async () => {
    const rows = await store.settledLegs(ACCOUNT, 0, 2);
    expect(rows.map((row) => [row.betId, row.settledAt])).toEqual([
      ['b-1', at(3)],
      ['b-2', at(2)],
    ]);
  });
});

describe('D1 attempts cleanup', () => {
  it('sweeps expired buckets on the five-hundredth bump, keeping the live ones', async () => {
    const insert = db.prepare('INSERT INTO attempts (bucket, count, expires_at) VALUES (?, ?, ?)');
    insert.run('login:past', 5, NOW - 1);
    insert.run('login:boundary', 5, NOW);
    insert.run('login:live', 5, NOW + 1);

    const buckets = () =>
      db
        .prepare('SELECT bucket FROM attempts ORDER BY bucket')
        .all()
        .map((row) => row.bucket);

    // The cleanup only runs every 500 bumps, so the 499th must not touch a thing.
    for (let i = 0; i < 499; i += 1) await store.bumpAttempt('clean:abc', 60_000, NOW);
    expect(buckets()).toEqual(['clean:abc', 'login:boundary', 'login:live', 'login:past']);

    await store.bumpAttempt('clean:abc', 60_000, NOW);
    // Expired at this instant (`<= now`) goes, one second later stays.
    expect(buckets()).toEqual(['clean:abc', 'login:live']);
  });
});

describe('D1 kick-off warnings', () => {
  it('finds each ticket once inside the window, and marks every leg', async () => {
    const soon = NOW + 10 * 60 * 1000;
    const later = NOW + 40 * 60 * 1000;
    // One ticket with two matches: the earliest one is the moment it matters.
    await store.syncLegs(
      ACCOUNT,
      [indexed('b-soon', 'm1', soon), indexed('b-soon', 'm2', soon + 5 * 60 * 1000)],
      NOW,
    );
    await store.syncLegs('acc-2', [indexed('b-later', 'm3', later)], NOW);

    expect(await store.dueKickoffs(NOW, NOW + 20 * 60 * 1000, 10)).toEqual([
      { accountId: ACCOUNT, betId: 'b-soon', kickoff: soon },
    ]);

    expect(await store.markKickoffWarned(ACCOUNT, 'b-soon', NOW)).toBe(true);
    expect(await store.markKickoffWarned(ACCOUNT, 'b-soon', NOW + 1)).toBe(false);
    expect(await store.dueKickoffs(NOW, NOW + 20 * 60 * 1000, 10)).toEqual([]);
  });
});

describe('D1 matchInterest', () => {
  it('counts people only on games that have not kicked off', async () => {
    const soon = NOW + HOUR;
    const past = NOW - HOUR;
    await store.syncLegs(ACCOUNT, [indexed('b-1', 'soon', soon), indexed('b-2', 'past', past)], NOW);
    await store.syncLegs('acc-2', [indexed('b-1', 'soon', soon), indexed('b-2', 'past', past)], NOW);
    await store.syncLegs('acc-3', [indexed('b-3', 'soon', soon), indexed('b-3', 'past', past)], NOW);

    // The same three people on both; only the game still to come is reported.
    expect(await store.matchInterest(['soon', 'past'], NOW)).toEqual([{ matchId: 'soon', people: 3 }]);
  });
});

describe('D1 deleteAccount', () => {
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;

  it('removes the legs, claims, tokens and row of that account only', async () => {
    const insert = db.prepare(
      'INSERT INTO accounts (id, nickname, nickname_key, updated_at) VALUES (?, ?, ?, ?)',
    );
    insert.run(ACCOUNT, 'Teste', 'teste', NOW);
    insert.run('acc-2', 'Outro', 'outro', NOW);
    db.prepare('INSERT INTO tokens (token_hash, account_id) VALUES (?, ?)').run('h1', ACCOUNT);
    db.prepare('INSERT INTO tokens (token_hash, account_id) VALUES (?, ?)').run('h2', 'acc-2');

    await store.syncLegs(ACCOUNT, [indexed('b-1', '401'), indexed('b-2', '402')], NOW);
    await store.syncLegs('acc-2', [indexed('b-1', '401')], NOW);
    await store.rememberLocalCashouts(ACCOUNT, ['b-1'], NOW);
    await store.rememberLocalCashouts('acc-2', ['b-1'], NOW);
    expect(await decide('401')).toBe(true);
    expect(await decide('402', 'b-2')).toBe(true);
    expect(await store.claimTicket(ACCOUNT, 'b-1', NOW)).toBe(true);
    expect(await store.claimTicket(ACCOUNT, 'b-2', NOW)).toBe(true);

    await store.deleteAccount(ACCOUNT);

    expect(count('SELECT COUNT(*) AS n FROM accounts WHERE id = ?', ACCOUNT)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM tokens WHERE account_id = ?', ACCOUNT)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM bet_legs WHERE account_id = ?', ACCOUNT)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM scored_bets WHERE account_id = ?', ACCOUNT)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM local_cashouts WHERE account_id = ?', ACCOUNT)).toBe(0);

    // The other player keeps every row, including the very same match.
    expect(count('SELECT COUNT(*) AS n FROM accounts WHERE id = ?', 'acc-2')).toBe(1);
    expect(count('SELECT COUNT(*) AS n FROM tokens WHERE account_id = ?', 'acc-2')).toBe(1);
    expect(count('SELECT COUNT(*) AS n FROM bet_legs WHERE account_id = ?', 'acc-2')).toBe(1);
  });

  it('is safe to repeat, since the API also deletes on request', async () => {
    db.prepare('INSERT INTO accounts (id, nickname, nickname_key, updated_at) VALUES (?, ?, ?, ?)').run(
      ACCOUNT,
      'Teste',
      'teste',
      NOW,
    );
    await store.deleteAccount(ACCOUNT);
    await expect(store.deleteAccount(ACCOUNT)).resolves.toBeUndefined();
  });
});

/**
 * The news a quiet night keeps: rows in a real table, so a restart or a second
 * isolate still finds them in the morning.
 */
describe('push queue', () => {
  it('keeps the night oldest first and forgets only what was sent', async () => {
    await store.queuePush(ACCOUNT, 'settled', JSON.stringify({ betId: 'b1', status: 'won' }), NOW);
    await store.queuePush('acc-2', 'open-void', JSON.stringify({ betId: 'm-1', odds: 3.4 }), NOW + 1000);
    await store.queuePush(ACCOUNT, 'settled', JSON.stringify({ betId: 'b2', status: 'lost' }), NOW + 2000);

    const rows = await store.queuedPushes(10);
    expect(rows.map((row) => [row.accountId, row.kind, row.at])).toEqual([
      [ACCOUNT, 'settled', NOW],
      ['acc-2', 'open-void', NOW + 1000],
      [ACCOUNT, 'settled', NOW + 2000],
    ]);
    expect(JSON.parse(rows[1].data)).toEqual({ betId: 'm-1', odds: 3.4 });

    await store.clearQueuedPushes([rows[0].id, rows[2].id]);
    expect((await store.queuedPushes(10)).map((row) => row.accountId)).toEqual(['acc-2']);
  });

  it('drops the kept news with the account that was deleted', async () => {
    await store.queuePush(ACCOUNT, 'settled', JSON.stringify({ betId: 'b1', status: 'won' }), NOW);
    await store.queuePush('acc-2', 'settled', JSON.stringify({ betId: 'b2', status: 'lost' }), NOW);

    await store.deleteAccount(ACCOUNT);

    expect((await store.queuedPushes(10)).map((row) => row.accountId)).toEqual(['acc-2']);
  });

  it('counts the one retry a row is allowed', async () => {
    await store.queuePush(ACCOUNT, 'settled', JSON.stringify({ betId: 'b1', status: 'won' }), NOW);
    const [row] = await store.queuedPushes(10);
    expect(row.attempts).toBe(0);

    await store.bumpQueuedPushes([row.id]);
    expect((await store.queuedPushes(10))[0].attempts).toBe(1);
  });

  it('remembers how the last send to a browser went', async () => {
    await store.savePushSub(
      ACCOUNT,
      { endpoint: 'https://push.example/one', p256dh: 'K'.repeat(87), auth: 'S'.repeat(22) },
      NOW,
    );
    expect(await store.pushSubStats(ACCOUNT)).toEqual({
      devices: 1,
      lastAttemptAt: null,
      lastStatus: null,
      failures: 0,
    });

    await store.notePushDelivery('https://push.example/one', ACCOUNT, 'failed', NOW + 1000);
    expect(await store.pushSubStats(ACCOUNT)).toEqual({
      devices: 1,
      lastAttemptAt: NOW + 1000,
      lastStatus: 'failed',
      failures: 1,
    });

    // A delivery resets the run; another account never sees this phone.
    await store.notePushDelivery('https://push.example/one', ACCOUNT, 'sent', NOW + 2000);
    expect(await store.pushSubStats(ACCOUNT)).toEqual({
      devices: 1,
      lastAttemptAt: NOW + 2000,
      lastStatus: 'sent',
      failures: 0,
    });
    expect((await store.pushSubStats('acc-2')).devices).toBe(0);
  });
});

/**
 * The deployed database already has push tables from an earlier deploy: the
 * store must add the delivery columns to them without losing a subscription.
 */
describe('push tables that already existed', () => {
  it('gains the new columns and keeps the rows', async () => {
    const old = new DatabaseSync(':memory:');
    old.exec(
      'CREATE TABLE push_subs (endpoint TEXT PRIMARY KEY, account_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL)',
    );
    old.exec(
      'CREATE TABLE push_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL)',
    );
    old.prepare(
      'INSERT INTO push_subs (endpoint, account_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('https://push.example/old', ACCOUNT, 'K'.repeat(87), 'S'.repeat(22), NOW);
    old.prepare('INSERT INTO push_queue (account_id, kind, data, at) VALUES (?, ?, ?, ?)').run(
      ACCOUNT,
      'settled',
      JSON.stringify({ betId: 'b1', status: 'won' }),
      NOW,
    );

    const legacy = d1Store(sqliteD1(old));
    await legacy.ready();

    expect(await legacy.pushSubStats(ACCOUNT)).toEqual({
      devices: 1,
      lastAttemptAt: null,
      lastStatus: null,
      failures: 0,
    });
    expect((await legacy.queuedPushes(10)).map((row) => row.attempts)).toEqual([0]);

    await legacy.notePushDelivery('https://push.example/old', ACCOUNT, 'sent', NOW + 500);
    expect((await legacy.pushSubStats(ACCOUNT)).lastStatus).toBe('sent');
  });
});

describe('sweep state', () => {
  it('keeps the feed confirmation when a later sweep records a failure', async () => {
    await store.markConfirmed(NOW);
    await store.markSweep(NOW + HOUR, { ok: true, groups: 2, fetched: 1, failed: 1 });
    expect(await store.lastConfirmed()).toBe(NOW);
    expect((await store.lastSweep()).at).toBe(NOW + HOUR);
  });

  it('keeps the external cron ping in its own row', async () => {
    await store.markSchedulerPing(NOW);
    await store.markSchedulerPing(NOW + 60_000, 'cron');

    expect(await store.lastSchedulerPing()).toBe(NOW);
    expect(await store.lastSchedulerPing('primary')).toBe(NOW);
    expect(await store.lastSchedulerPing('cron')).toBe(NOW + 60_000);
  });

  it('keeps the scheduler ping when a later sweep runs', async () => {
    await store.markSchedulerPing(NOW);
    await store.markSweep(NOW + HOUR, { ok: true, groups: 0, fetched: 0, failed: 0 });
    expect(await store.lastSchedulerPing()).toBe(NOW);
    expect((await store.lastSweep()).at).toBe(NOW + HOUR);
  });

  it('does not let a sweep overwrite the confirmation row', async () => {
    await store.markSweep(NOW, { ok: true, groups: 0, fetched: 0, failed: 0 });
    await store.markConfirmed(NOW - HOUR);
    expect(await store.lastConfirmed()).toBe(NOW - HOUR);
  });
});

describe('/admin/repair-league over D1', () => {
  // Pin the clock before the profit week (21 December 2026): these tests check
  // the running-total rule, and must not change with the calendar.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-09T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The repair rebuilds the counters from the close dates of the tickets the
  // referee paid, so the aggregate must run in D1 and reach an account that
  // joined long before this week.
  it('rebuilds an older account from the close dates in scored_bets', async () => {
    const now = Date.now();
    const weekStart = Date.parse(`${weekKeyOf(now)}T00:00:00Z`);
    // The total of 2 backs the newest ticket only: the older one was paid
    // before a reset, and the window sum must drop it.
    addAccount('a1', { nickname: 'ana', xp: 2, settled: 9, createdAt: weekStart - 60 * DAY_MS });
    const claim = db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)');
    claim.run('a1', 'b-old', weekStart - DAY_MS, 5);
    claim.run('a1', 'b-new', weekStart + HOUR, 2);

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/repair-league', {
        method: 'POST',
        headers: { 'x-admin-token': 'segredo' },
      }),
      store,
      { adminToken: 'segredo' },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      repaired: 1,
      changes: [{ id: 'a1', weeklyXp: 2, weeklySettled: 1 }],
    });

    const row = db
      .prepare(
        `SELECT weekly_xp AS weeklyXp, monthly_xp AS monthlyXp, weekly_settled AS weeklySettled,
                week_key AS weekKey, month_key AS monthKey
         FROM accounts WHERE id = ?`,
      )
      .get('a1');
    // Only the paid ticket that fits the total, not the older 5 or a total of 40.
    expect(row.weeklyXp).toBe(2);
    expect(row.monthlyXp).toBe(2);
    expect(row.weeklySettled).toBe(1);
    expect(row.weekKey).toBe(weekKeyOf(now));
    expect(row.monthKey).toBe(monthKeyOf(now));
  });

  // A lost ticket paid no XP but the referee decided it, so it still counts as
  // activity in the week.
  it('counts a decided loss as activity', async () => {
    const now = Date.now();
    const weekStart = Date.parse(`${weekKeyOf(now)}T00:00:00Z`);
    const kickoff = weekStart + HOUR;
    addAccount('a1', { nickname: 'ana', xp: 0, settled: 1, createdAt: weekStart - 60 * DAY_MS });
    db.prepare(
      `INSERT INTO bet_legs
        (account_id, bet_id, match_id, league, day, market, kickoff, indexed_at, placed_at, status, score, settled_at)
       VALUES (?, ?, ?, 'por.1', ?, 'home', ?, ?, ?, 'lost', '0-1', ?)`,
    ).run('a1', 'b1', 'm1', new Date(kickoff).toISOString().slice(0, 10), kickoff, now - HOUR, weekStart, now);
    db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, 0)').run('a1', 'b1', now);

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/repair-league', {
        method: 'POST',
        headers: { 'x-admin-token': 'segredo' },
      }),
      store,
      { adminToken: 'segredo' },
    );
    expect(await response.json()).toMatchObject({
      repaired: 1,
      changes: [{ id: 'a1', weeklyXp: 0, weeklySettled: 1 }],
    });
    const row = db
      .prepare('SELECT weekly_xp AS weeklyXp, weekly_settled AS weeklySettled FROM accounts WHERE id = ?')
      .get('a1');
    expect(row.weeklyXp).toBe(0);
    expect(row.weeklySettled).toBe(1);
  });

  // From the profit week the claims of the window add up, losses included, and
  // a ticket that cost XP counts as a ticket played.
  it('sums wins and losses from the claims under the profit rule', async () => {
    vi.setSystemTime(Date.parse('2026-12-23T12:00:00Z'));
    const now = Date.now();
    const weekStart = Date.parse(`${weekKeyOf(now)}T00:00:00Z`);
    addAccount('a1', { nickname: 'ana', xp: 0 });
    const insert = db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)');
    insert.run('a1', 'b-win', weekStart + HOUR, 1.5);
    insert.run('a1', 'b-loss', weekStart + 2 * HOUR, -2);

    const response = await handleApi(
      new Request('https://betbet.test/api/admin/repair-league', {
        method: 'POST',
        headers: { 'x-admin-token': 'segredo' },
      }),
      store,
      { adminToken: 'segredo' },
    );
    expect(await response.json()).toMatchObject({
      repaired: 1,
      changes: [{ id: 'a1', weeklyXp: -0.5, monthlyXp: -0.5, weeklySettled: 2 }],
    });
    const row = db
      .prepare(
        'SELECT weekly_xp AS weeklyXp, monthly_xp AS monthlyXp, weekly_settled AS weeklySettled FROM accounts WHERE id = ?',
      )
      .get('a1');
    expect(row.weeklyXp).toBe(-0.5);
    expect(row.monthlyXp).toBe(-0.5);
    expect(row.weeklySettled).toBe(2);
  });

  // The ledger reads the closed tickets of the week from D1, newest first.
  it('lists the week claims of one account', async () => {
    addAccount('a1', { nickname: 'ana', xp: 2 });
    db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)').run('a1', 'b-old', 1_000, 5);
    db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)').run('a1', 'b-new', 3_000, 2);

    expect(await store.claimsSince('a1', 2_000)).toEqual([{ betId: 'b-new', at: 3_000, xp: 2 }]);
    expect(await store.claimsSince('a1', 0)).toEqual([
      { betId: 'b-new', at: 3_000, xp: 2 },
      { betId: 'b-old', at: 1_000, xp: 5 },
    ]);
  });

  // The hourly repair asks this one query which accounts played in the window.
  it('lists the accounts with a claim since a moment', async () => {
    addAccount('a1', { nickname: 'ana' });
    addAccount('a2', { nickname: 'bruno' });
    const insert = db.prepare('INSERT INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)');
    insert.run('a1', 'b-new', 3_000, 2);
    insert.run('a1', 'b-old', 1_000, 5);
    insert.run('a2', 'b-older', 500, 1);

    expect(await store.claimedAccountsSince(2_000)).toEqual(['a1']);
    expect((await store.claimedAccountsSince(0)).sort()).toEqual(['a1', 'a2']);
  });
});

describe('D1 refused tickets', () => {
  it('keeps a refused ticket once and reads it back', async () => {
    await store.refuseBetTerms(ACCOUNT, ['b-1', 'b-2'], NOW);
    await store.refuseBetTerms(ACCOUNT, ['b-1'], NOW + 1000);
    expect((await store.refusedBetIds(ACCOUNT)).sort()).toEqual(['b-1', 'b-2']);
  });
});

describe('D1 local cash-outs', () => {
  it('keeps a phone cash-out once and ignores a ticket with a server cash-out', async () => {
    await store.rememberLocalCashouts(ACCOUNT, ['b-1', 'b-2'], NOW);
    await store.rememberLocalCashouts(ACCOUNT, ['b-1'], NOW + 1000);
    expect(await store.localCashout(ACCOUNT, 'b-1')).toBe(true);
    expect(await store.localCashout(ACCOUNT, 'b-3')).toBe(false);

    await store.recordCashout(ACCOUNT, 'b-3', { value: 12, stake: 10, xp: 0 }, NOW);
    await store.rememberLocalCashouts(ACCOUNT, ['b-3'], NOW);
    expect(await store.localCashout(ACCOUNT, 'b-3')).toBe(false);
  });
});

describe('D1 bank ledger', () => {
  it('reads the bank from the stored terms and the legs, not from the phone', async () => {
    await store.syncLegs(
      ACCOUNT,
      [indexed('b-open', '401'), indexed('b-won', '402'), indexed('b-lost', '403')],
      NOW,
    );
    await store.rememberBetTerms(
      ACCOUNT,
      [
        { betId: 'b-open', stake: 10, odds: 2, placedAt: NOW, legs: [indexed('b-open', '401')] },
        { betId: 'b-won', stake: 10, odds: 2, placedAt: NOW, legs: [indexed('b-won', '402')] },
        { betId: 'b-lost', stake: 20, odds: 3, placedAt: NOW, legs: [indexed('b-lost', '403')] },
      ],
      NOW,
    );
    await decide('402', 'b-won', 'won');
    await decide('403', 'b-lost', 'lost');

    // 100 − 10 (open) − 10 (won stake) + 20 (won payout) − 20 (lost) = 80.
    expect(await store.bankOf(ACCOUNT)).toBe(80);
  });

  it('treats a local cash-out as a spent stake, never as a win', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-won', '402')], NOW);
    await store.rememberBetTerms(
      ACCOUNT,
      [{ betId: 'b-won', stake: 10, odds: 2, placedAt: NOW, legs: [indexed('b-won', '402')] }],
      NOW,
    );
    await decide('402', 'b-won', 'won');
    await store.rememberLocalCashouts(ACCOUNT, ['b-won'], NOW);
    expect(await store.bankOf(ACCOUNT)).toBe(90);
  });
});

describe('D1 public card reads', () => {
  it('reads the terms, legs, cash-outs and local cash-outs the card uses', async () => {
    await store.syncLegs(ACCOUNT, [indexed('b-won', '402')], NOW);
    await store.rememberBetTerms(
      ACCOUNT,
      [
        {
          betId: 'b-won',
          stake: 10,
          odds: 2,
          placedAt: NOW,
          legs: [{ ...indexed('b-won', '402'), label: 'Casa', homeName: 'A', awayName: 'B' }],
        },
      ],
      NOW,
    );
    await decide('402', 'b-won', 'won');
    expect((await store.betTermsList(ACCOUNT))[0].legs[0]).toMatchObject({ label: 'Casa', homeName: 'A' });
    expect((await store.legsOfAccount(ACCOUNT))[0]).toMatchObject({ betId: 'b-won', status: 'won', score: '2-0' });
    expect(await store.cashoutRecords(ACCOUNT)).toEqual([]);
    await store.rememberLocalCashouts(ACCOUNT, ['b-won'], NOW);
    expect(await store.localCashoutIds(ACCOUNT)).toEqual(['b-won']);
  });
});

describe('D1 legacy card snapshots', () => {
  it('saves legacy tickets once and ignores a later rewrite', async () => {
    expect(await store.cardSnapshotsSaved(ACCOUNT)).toBe(false);
    await store.saveCardSnapshots(
      ACCOUNT,
      [{ id: 'b-old', stake: 10, odds: 2, status: 'won', payout: 20, legs: [] }],
      NOW,
    );
    await store.saveCardSnapshots(
      ACCOUNT,
      [{ id: 'b-old', stake: 999, odds: 50, status: 'lost', payout: 0, legs: [] }],
      NOW + 1000,
    );
    expect(await store.cardSnapshotsSaved(ACCOUNT)).toBe(true);
    expect(await store.cardSnapshots(ACCOUNT)).toEqual([
      expect.objectContaining({ id: 'b-old', stake: 10, status: 'won', payout: 20 }),
    ]);
  });
});

describe('D1 feed traffic counters', () => {
  it('adds deltas from separate requests into one shared daily row', async () => {
    expect(await store.feedTraffic(DAY)).toBeNull();
    await store.addFeedTraffic(DAY, { httpCalls: 2, cacheHits: 3 });
    await store.addFeedTraffic(DAY, { httpCalls: 1, unavailable: 1 });
    expect(await store.feedTraffic(DAY)).toMatchObject({
      day: DAY,
      httpCalls: 3,
      cacheHits: 3,
      cacheMisses: 0,
      coalesced: 0,
      rateLimited: 0,
      unavailable: 1,
      budgetStops: 0,
    });
  });
});

describe('the feed writes a day', () => {
  it('counts the live board only since the day opened, in one read', async () => {
    // Before the feed has ever written, there is nothing to count.
    expect(await store.feedSpend(DAY)).toBeNull();

    db.exec(
      'CREATE TABLE feed_league (day TEXT, slug TEXT, writes INTEGER, PRIMARY KEY (day, slug));' +
        'CREATE TABLE feed_budget (day TEXT PRIMARY KEY, live_base INTEGER, at INTEGER);',
    );
    db.exec(
      `INSERT INTO feed_league (day, slug, writes) VALUES ('${DAY}', 'eng.1', 10);` +
        "INSERT INTO feed_league (day, slug, writes) VALUES ('live', 'eng.1', 7);" +
        `INSERT INTO feed_budget (day, live_base, at) VALUES ('${DAY}', 4, 0);`,
    );

    expect(await store.feedSpend(DAY)).toEqual({ dayTotal: 10, liveTotal: 7, liveBase: 4 });
  });
});
