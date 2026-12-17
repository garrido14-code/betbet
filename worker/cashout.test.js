import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bonusAllowance, handleApi, memoryStore, sweep } from './api.js';
import { resetPortugalCache } from './portugal.js';
import { feedDayKey } from './feed.js';

// The profit rule is live: a cash-out pays (value - stake) / 10.
const NOW = Date.parse('2026-12-23T10:00:00Z');
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(NOW);

const KICKOFF = new Date(NOW - 30 * 60 * 1000).toISOString();

const leg = (overrides = {}) => ({
  matchId: '401',
  market: 'home',
  label: 'Casa',
  odds: 2,
  homeName: 'A',
  awayName: 'B',
  league: 'POR',
  leagueSlug: 'por.1',
  kickoff: KICKOFF,
  status: 'pending',
  ...overrides,
});

const bet = (overrides = {}) => ({
  id: 'b-1',
  type: 'single',
  legs: [leg()],
  odds: 2,
  stake: 10,
  potential: 20,
  placedAt: NOW - 60 * 60 * 1000,
  status: 'pending',
  payout: 0,
  settledAt: null,
  finalScore: null,
  ...overrides,
});

const bank = (bets = [bet()]) =>
  JSON.stringify({
    app: 'betbet',
    version: 1,
    at: new Date(NOW).toISOString(),
    wallet: { balance: 90, bets, createdAt: 1, peak: 100 },
    progress: {},
  });

function send(store, method, path, { body, token, options, ip = '198.51.100.9' } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip };
  if (token) headers.authorization = `Bearer ${token}`;
  return handleApi(
    new Request(`https://betbet.test/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    store,
    options ?? {},
  );
}

let playerNumber = 0;
async function openAccount(store, payload = bank(), options = {}) {
  playerNumber += 1;
  const response = await send(store, 'POST', '/register', {
    body: { name: 'Teste', nickname: `cash${playerNumber}`, pin: '1234', payload },
    options,
  });
  return response.json();
}

/** A live ESPN board: 0-0 at 30 minutes, with a real 1X2 quote. */
function board(home = 0, away = 0, minute = 30) {
  return {
    events: [
      {
        id: '401',
        date: KICKOFF,
        status: {
          clock: minute * 60,
          displayClock: `${minute}'`,
          period: minute > 45 ? 2 : 1,
          type: { state: 'in', completed: false, detail: '1H' },
        },
        competitions: [
          {
            competitors: [
              { homeAway: 'home', score: String(home), team: { displayName: 'A', abbreviation: 'A' } },
              { homeAway: 'away', score: String(away), team: { displayName: 'B', abbreviation: 'B' } },
            ],
            odds: [
              {
                moneyline: {
                  home: { close: { odds: '+100' } },
                  draw: { close: { odds: '+220' } },
                  away: { close: { odds: '+260' } },
                },
                total: {
                  over: { close: { odds: '-110', line: '2.5' } },
                  under: { close: { odds: '-110', line: '2.5' } },
                },
                provider: { name: 'ESPN' },
              },
            ],
          },
        ],
      },
    ],
  };
}

const feed = (body) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

/** A finished match, so the sweep can close a ticket as won or lost. */
const finished = (home, away, date = KICKOFF) => ({
  events: [
    {
      id: '401',
      date,
      competitions: [
        {
          status: { type: { completed: true, state: 'post' } },
          competitors: [
            { homeAway: 'home', score: String(home) },
            { homeAway: 'away', score: String(away) },
          ],
        },
      ],
    },
  ],
});

describe('cash-out priced by the server', () => {
  let store;
  let account;

  beforeEach(async () => {
    store = memoryStore();
    account = await openAccount(store);
    await send(store, 'PUT', '/sync', { body: { payload: bank(), baseRevision: 1 }, token: account.token });
  });

  it('quotes from a fresh board, pays the quoted value and scores its profit', async () => {
    const options = { fetch: feed(board()) };
    const quoteRes = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      store,
      options,
    );
    const quote = await quoteRes.json();
    expect(quoteRes.status).toBe(200);
    expect(quote.value).toBeGreaterThan(0);
    expect(quote.offerId).toBeTruthy();

    const confirmRes = await handleApi(
      new Request('https://betbet.test/api/cashout/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1', offerId: quote.offerId }),
      }),
      store,
      options,
    );
    const paid = await confirmRes.json();
    expect(confirmRes.status).toBe(200);
    expect(paid.value).toBe(quote.value);
    expect(paid.xp).toBe(Math.round(((quote.value - 10) / 10) * 100) / 100);
    expect((await store.claimScores(account.accountId)).get('b-1')).toBe(paid.xp);
    expect((await store.cashoutsOf(account.accountId)).get('b-1')).toBe(quote.value);
    expect((await store.accountById(account.accountId)).xp).toBe(paid.xp);

    // The same confirmation again returns the same payment, never a second one.
    const again = await handleApi(
      new Request('https://betbet.test/api/cashout/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1', offerId: quote.offerId }),
      }),
      store,
      options,
    );
    expect((await again.json()).already).toBe(true);
    expect((await store.accountById(account.accountId)).xp).toBe(paid.xp);

    // The later result cannot pay the ticket a second time.
    const result = await sweep(store, {
      now: NOW + 3 * 60 * 60 * 1000,
      fetch: feed({
        events: [
          {
            id: '401',
            date: KICKOFF,
            competitions: [
              {
                status: { type: { completed: true, state: 'post' } },
                competitors: [
                  { homeAway: 'home', score: '2' },
                  { homeAway: 'away', score: '0' },
                ],
              },
            ],
          },
        ],
      }),
    });
    expect(result.scored).toBe(0);
    expect((await store.accountById(account.accountId)).xp).toBe(paid.xp);
  });

  it('ignores stake and odds inflated after the first sync', async () => {
    const options = { fetch: feed(board()) };
    const ask = async () => {
      const response = await handleApi(
        new Request('https://betbet.test/api/cashout/quote', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
          body: JSON.stringify({ betId: 'b-1' }),
        }),
        store,
        options,
      );
      return response.json();
    };

    const original = await ask();
    expect(original.value).toBeGreaterThan(0);
    expect(original.value).toBeLessThanOrEqual(20);

    // The phone edits the same ticket to a huge stake and odd, then syncs it.
    const tampered = bet({
      odds: 50,
      stake: 1000,
      potential: 50000,
      legs: [leg({ odds: 50 })],
    });
    const pushed = await send(store, 'PUT', '/sync', {
      body: { payload: bank([tampered]), baseRevision: 2 },
      token: account.token,
    });
    expect(pushed.status).toBe(200);

    // The quote still uses the first synced stake (10) and odd (2).
    const quoted = await ask();
    expect(quoted.value).toBe(original.value);

    const confirmRes = await handleApi(
      new Request('https://betbet.test/api/cashout/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1', offerId: quoted.offerId }),
      }),
      store,
      options,
    );
    const paid = await confirmRes.json();
    expect(confirmRes.status).toBe(200);
    expect(paid.value).toBe(original.value);
    expect(paid.xp).toBe(Math.round(((original.value - 10) / 10) * 100) / 100);
    expect(paid.value).toBeLessThan(20);
  });

  it('quotes from the server records even when the phone drops the ticket', async () => {
    // The phone uploads a bank without the ticket. Its terms and its leg stay
    // on the server, so the cash-out still prices from them.
    const pushed = await send(store, 'PUT', '/sync', {
      body: { payload: bank([]), baseRevision: 2 },
      token: account.token,
    });
    expect(pushed.status).toBe(200);

    const quoteRes = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      store,
      { fetch: feed(board()) },
    );
    const quote = await quoteRes.json();
    expect(quoteRes.status).toBe(200);
    expect(quote.value).toBeGreaterThan(0);
    expect(quote.offerId).toBeTruthy();
  });

  it('does not store terms when the first sync inflates the odds', async () => {
    const fresh = memoryStore();
    // A kick-off still ahead, so no late settlement asks the feed on the sync.
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const inflated = bet({
      odds: 50,
      stake: 10,
      potential: 500,
      legs: [leg({ odds: 50, kickoff: later })],
    });
    const feedImpl = feed(board());
    const account = await openAccount(fresh, bank([inflated]), { fetch: feedImpl });

    // The feed prices the home win at 2,00; 50 is not a price it ever showed.
    expect(await fresh.betTerms(account.accountId, 'b-1')).toBeNull();
    expect(account.unregistered).toEqual(['b-1']);
    const asked = feedImpl.mock.calls.length;
    expect(asked).toBeGreaterThan(0);

    // The refused ticket is kept: the next sync does not ask the feed again and
    // does not warn the player a second time.
    const pushed = await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([inflated]), baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect((await pushed.json()).unregistered).toEqual([]);
    expect(feedImpl.mock.calls.length).toBe(asked);

    // A read-only sync also names the refused ticket, so the phone can warn
    // the player even when it sends no bank.
    const pulled = await (
      await send(fresh, 'GET', '/sync', { token: account.token, options: { fetch: feedImpl } })
    ).json();
    expect(pulled.unregistered).toEqual(['b-1']);
    expect(feedImpl.mock.calls.length).toBe(asked);

    const quoteRes = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      fresh,
      { fetch: feed(board()) },
    );
    expect(quoteRes.status).toBe(409);
    expect((await quoteRes.json()).code).toBe('closed');
  });

  it('grows the stake allowance with the age of the account', () => {
    const day = 24 * 60 * 60 * 1000;
    // A new account gets one day of bonuses, not a fixed 500.
    expect(bonusAllowance(NOW, NOW)).toBe(100);
    expect(bonusAllowance(NOW - 10 * day, NOW)).toBe(1100);
    // The allowance stops growing, so an old account cannot bet without limit.
    expect(bonusAllowance(NOW - 365 * day, NOW)).toBe(2000);
    // An account with no start date gets the smallest allowance.
    expect(bonusAllowance(0, NOW)).toBe(100);
  });

  it('does not store terms when the first sync inflates the stake', async () => {
    const fresh = memoryStore();
    // The phone says it has 500 points and a peak of 500. The server knows the
    // account started with 100 and has one day of bonuses, so 500 is not
    // affordable.
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const inflated = bet({ stake: 500, potential: 1000, legs: [leg({ kickoff: later })] });
    const payload = JSON.stringify({
      app: 'betbet',
      version: 1,
      at: new Date(NOW).toISOString(),
      wallet: { balance: 500, bets: [inflated], createdAt: 1, peak: 500 },
      progress: {},
    });
    const feedImpl = feed(board());
    const account = await openAccount(fresh, payload, { fetch: feedImpl });

    expect(await fresh.betTerms(account.accountId, 'b-1')).toBeNull();
    // The reply names the ticket, so the phone can warn the player.
    expect(account.unregistered).toEqual(['b-1']);
    // The stake alone refuses it, so the feed is never asked.
    expect(feedImpl).not.toHaveBeenCalled();

    // The next sync knows the ticket is refused: no feed call, no new warning.
    const pushed = await send(fresh, 'PUT', '/sync', {
      body: { payload, baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect((await pushed.json()).unregistered).toEqual([]);
    expect(feedImpl).not.toHaveBeenCalled();

    const quoteRes = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      fresh,
      { fetch: feed(board()) },
    );
    expect(quoteRes.status).toBe(409);
    expect((await quoteRes.json()).code).toBe('closed');
  });

  it('raises the stake limit with the money the server paid, not with the phone peak', async () => {
    const fresh = memoryStore();
    // The ticket is placed before its kick-off, so the server can close it.
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const ahead = bet({ legs: [leg({ kickoff: later })] });
    const account = await openAccount(fresh, bank([ahead]));
    await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([ahead]), baseRevision: 1 },
      token: account.token,
    });

    // The server closes the ticket as a win: 10 at 2,00 pays 20, so its bank is 110.
    const result = await sweep(fresh, {
      now: NOW + 3 * 60 * 60 * 1000,
      fetch: feed({
        events: [
          {
            id: '401',
            date: later,
            competitions: [
              {
                status: { type: { completed: true, state: 'post' } },
                competitors: [
                  { homeAway: 'home', score: '2' },
                  { homeAway: 'away', score: '0' },
                ],
              },
            ],
          },
        ],
      }),
    });
    expect(result.closed.some((ticket) => ticket.betId === 'b-1' && ticket.status === 'won')).toBe(true);
    expect(await fresh.bankOf(account.accountId)).toBe(110);
  });

  it('asks the feed again after a failure instead of refusing the ticket', async () => {
    const fresh = memoryStore();
    const down = vi.fn(async () => {
      throw new Error('offline');
    });
    const account = await openAccount(fresh, bank(), { fetch: down });
    // Nothing is decided while the feed is down: no terms and no refusal.
    expect(account.unregistered).toEqual([]);
    expect(await fresh.betTerms(account.accountId, 'b-1')).toBeNull();

    const pushed = await send(fresh, 'PUT', '/sync', {
      body: { payload: bank(), baseRevision: 1 },
      token: account.token,
      options: { fetch: feed(board()) },
    });
    expect((await pushed.json()).unregistered).toEqual([]);
    expect(await fresh.betTerms(account.accountId, 'b-1')).toMatchObject({ stake: 10, odds: 2 });
    const pulled = await (await send(fresh, 'GET', '/sync', { token: account.token })).json();
    expect(pulled.unregistered).toEqual([]);
  });

  it('stores terms when the first sync matches the feed', async () => {
    const fresh = memoryStore();
    const account = await openAccount(fresh, bank(), { fetch: feed(board()) });
    const terms = await fresh.betTerms(account.accountId, 'b-1');
    expect(terms).toMatchObject({ stake: 10, odds: 2 });
  });

  it('refuses the confirmation when the score changed after the quote', async () => {
    const quoted = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      store,
      { fetch: feed(board(0, 0)) },
    );
    const quote = await quoted.json();

    const changed = await handleApi(
      new Request('https://betbet.test/api/cashout/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1', offerId: quote.offerId }),
      }),
      store,
      { fetch: feed(board(1, 0)) },
    );
    expect(changed.status).toBe(409);
    expect((await changed.json()).code).toBe('changed');
    expect((await store.claimScores(account.accountId)).has('b-1')).toBe(false);
  });

  it('reads the scoreboard again on confirmation, even inside the quote cache', async () => {
    const boardNow = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(board(0, 0)), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(board(1, 0)), { status: 200 }));
    const options = { fetch: boardNow };
    const quote = await (
      await send(store, 'POST', '/cashout/quote', { body: { betId: 'b-1' }, token: account.token, options })
    ).json();
    expect(boardNow).toHaveBeenCalledTimes(1);

    const confirm = await send(store, 'POST', '/cashout/confirm', {
      body: { betId: 'b-1', offerId: quote.offerId },
      token: account.token,
      options,
    });
    expect(boardNow).toHaveBeenCalledTimes(2);
    expect(confirm.status).toBe(409);
    expect((await confirm.json()).code).toBe('changed');
  });

  it('validates a deferred ticket in the background sweep without waiting for another sync', async () => {
    const fresh = memoryStore();
    const future = new Date(NOW + 60 * 60 * 1000).toISOString();
    const futureBet = bet({ legs: [leg({ kickoff: future })] });
    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const deferred = await openAccount(fresh, bank([futureBet]), { fetch: down });
    expect(await fresh.betTerms(deferred.accountId, 'b-1')).toBeNull();

    const result = await sweep(fresh, { now: NOW + 1000, fetch: feed(board()) });
    expect(result.deferredValidated).toBeGreaterThanOrEqual(1);
    expect(await fresh.betTerms(deferred.accountId, 'b-1')).not.toBeNull();
  });

  it('gives no quote when the feed does not answer', async () => {
    const down = vi.fn(async () => {
      throw new Error('offline');
    });
    const response = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      store,
      { fetch: down },
    );
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('feed');
    expect((await store.claimScores(account.accountId)).has('b-1')).toBe(false);
  });

  it('gives no quote once a selection has lost', async () => {
    await store.settleLeg({
      accountId: account.accountId,
      betId: 'b-1',
      matchId: '401',
      status: 'lost',
      score: '0-1',
      now: NOW,
      realKickoff: null,
      reason: null,
    });
    const response = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      store,
      { fetch: feed(board(0, 1)) },
    );
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('lost');
  });

  it('refuses a ticket whose only selection was annulled', async () => {
    await store.settleLeg({
      accountId: account.accountId,
      betId: 'b-1',
      matchId: '401',
      status: 'void',
      score: null,
      now: NOW,
      realKickoff: null,
      reason: 'postponed',
    });
    const response = await handleApi(
      new Request('https://betbet.test/api/cashout/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ betId: 'b-1' }),
      }),
      store,
      { fetch: feed(board()) },
    );
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('closed');
  });

  it('refuses a quote for a ticket that was already cashed when the server first saw it', async () => {
    const cashed = bet({ status: 'cashed', payout: 14, settledAt: NOW - 60 * 1000 });
    const local = await openAccount(store, bank([cashed]));
    expect(await store.localCashout(local.accountId, 'b-1')).toBe(true);

    const response = await send(store, 'POST', '/cashout/quote', {
      body: { betId: 'b-1' },
      token: local.token,
      options: { fetch: feed(board()) },
    });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('closed');
    expect((await store.claimScores(local.accountId)).has('b-1')).toBe(false);
  });

  it('pays nothing for a cash-out an older phone made without the server', async () => {
    const cashed = bet({ status: 'cashed', payout: 14, settledAt: NOW - 60 * 1000 });
    const old = await openAccount(store, bank([cashed]));
    expect(await store.localCashout(old.accountId, 'b-1')).toBe(true);

    // The phone changes its backup back to a pending ticket. The server record
    // stays, so the close still counts nothing.
    await send(store, 'PUT', '/sync', {
      body: { payload: bank([bet({ status: 'pending', payout: 0, settledAt: null })]), baseRevision: 1 },
      token: old.token,
    });
    expect(await store.localCashout(old.accountId, 'b-1')).toBe(true);
    const result = await sweep(store, {
      now: NOW + 3 * 60 * 60 * 1000,
      fetch: feed({
        events: [
          {
            id: '401',
            date: KICKOFF,
            competitions: [
              {
                status: { type: { completed: true, state: 'post' } },
                competitors: [
                  { homeAway: 'home', score: '2' },
                  { homeAway: 'away', score: '0' },
                ],
              },
            ],
          },
        ],
      }),
    });
    expect(result.closed.some((ticket) => ticket.accountId === old.accountId)).toBe(true);
    expect((await store.claimScores(old.accountId)).get('b-1')).toBe(0);
    expect((await store.accountById(old.accountId)).xp).toBe(0);
  });

  it('pays no XP for a locally cashed ticket that won', async () => {
    const fresh = memoryStore();
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const cashed = bet({
      status: 'cashed',
      payout: 14,
      settledAt: NOW - 60 * 1000,
      legs: [leg({ kickoff: later })],
    });
    const old = await openAccount(fresh, bank([cashed]));
    await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([cashed]), baseRevision: 1 },
      token: old.token,
    });
    expect(await fresh.localCashout(old.accountId, 'b-1')).toBe(true);

    const result = await sweep(fresh, {
      now: NOW + 3 * 60 * 60 * 1000,
      fetch: feed(finished(2, 0, later)),
    });
    expect(result.closed).toEqual([
      expect.objectContaining({ accountId: old.accountId, betId: 'b-1', status: 'won', xp: 0 }),
    ]);
    expect((await fresh.claimScores(old.accountId)).get('b-1')).toBe(0);
    expect(await fresh.accountById(old.accountId)).toMatchObject({ xp: 0, wins: 0, settled: 0 });
    // A local cash-out has no server payout, so its win cannot raise the bank.
    expect(await fresh.bankOf(old.accountId)).toBe(90);
  });

  it('charges the loss XP for a locally cashed ticket', async () => {
    const fresh = memoryStore();
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const cashed = bet({
      status: 'cashed',
      payout: 14,
      settledAt: NOW - 60 * 1000,
      legs: [leg({ kickoff: later })],
    });
    const old = await openAccount(fresh, bank([cashed]));
    await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([cashed]), baseRevision: 1 },
      token: old.token,
    });
    expect(await fresh.localCashout(old.accountId, 'b-1')).toBe(true);

    const result = await sweep(fresh, {
      now: NOW + 3 * 60 * 60 * 1000,
      fetch: feed(finished(0, 1, later)),
    });
    expect(result.closed).toEqual([
      expect.objectContaining({ accountId: old.accountId, betId: 'b-1', status: 'lost', xp: -1 }),
    ]);
    expect((await fresh.claimScores(old.accountId)).get('b-1')).toBe(-1);
    expect(await fresh.accountById(old.accountId)).toMatchObject({ xp: -1, wins: 0, settled: 1 });
  });

  it('ignores a later phone cash-out and still charges the loss XP', async () => {
    const fresh = memoryStore();
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const open = bet({ legs: [leg({ kickoff: later })] });
    const account = await openAccount(fresh, bank([open]));
    await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([open]), baseRevision: 1 },
      token: account.token,
    });
    await send(fresh, 'PUT', '/sync', {
      body: {
        payload: bank([
          bet({
            legs: [leg({ kickoff: later })],
            status: 'cashed',
            payout: 14,
            settledAt: NOW - 60 * 1000,
          }),
        ]),
        baseRevision: 2,
      },
      token: account.token,
    });
    // The ticket was seen pending first, so the later cashed state is ignored.
    expect(await fresh.localCashout(account.accountId, 'b-1')).toBe(false);

    const result = await sweep(fresh, {
      now: NOW + 3 * 60 * 60 * 1000,
      fetch: feed(finished(0, 1, later)),
    });
    expect(result.closed).toEqual([
      expect.objectContaining({ accountId: account.accountId, betId: 'b-1', status: 'lost', xp: -1 }),
    ]);
    expect((await fresh.claimScores(account.accountId)).get('b-1')).toBe(-1);
    expect(await fresh.accountById(account.accountId)).toMatchObject({ xp: -1, wins: 0, settled: 1 });
  });

  it('limits cash-out quotes per account even when the client address changes', async () => {
    const feedImpl = feed(board());
    let allowed = 0;
    let blocked = null;
    for (let i = 0; i < 60; i += 1) {
      const response = await send(store, 'POST', '/cashout/quote', {
        body: { betId: 'b-1' },
        token: account.token,
        ip: `198.51.100.${10 + i}`,
        options: { fetch: feedImpl },
      });
      if (response.status === 429) {
        blocked = response;
        break;
      }
      expect(response.status).toBe(200);
      allowed += 1;
    }
    expect(allowed).toBeGreaterThan(0);
    expect(blocked).not.toBeNull();
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('limits cash-out quotes per address even when the account changes', async () => {
    const fresh = memoryStore();
    const feedImpl = feed(board());
    const accounts = [];
    for (let i = 0; i < 3; i += 1) accounts.push(await openAccount(fresh));
    let allowed = 0;
    let blocked = 0;
    outer: for (const account of accounts) {
      for (let i = 0; i < 15; i += 1) {
        const response = await send(fresh, 'POST', '/cashout/quote', {
          body: { betId: 'b-1' },
          token: account.token,
          ip: '203.0.113.77',
          options: { fetch: feedImpl },
        });
        if (response.status === 429) {
          blocked += 1;
          expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
          break outer;
        }
        expect(response.status).toBe(200);
        allowed += 1;
      }
    }
    expect(blocked).toBe(1);
    expect(allowed).toBeGreaterThan(0);
    expect(allowed).toBeLessThan(45);
  });

  it('reuses a recent scoreboard for cash-out quotes and refreshes it after the cache', async () => {
    const feedImpl = feed(board());
    const ask = () =>
      send(store, 'POST', '/cashout/quote', {
        body: { betId: 'b-1' },
        token: account.token,
        options: { fetch: feedImpl },
      });
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    expect(feedImpl).toHaveBeenCalledTimes(1);
    try {
      vi.setSystemTime(NOW + 16 * 1000);
      expect((await ask()).status).toBe(200);
      expect(feedImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.setSystemTime(NOW);
    }
  });

  it('joins concurrent feed reads for the same match into one HTTP request', async () => {
    const day = feedDayKey(NOW);
    const before = (await store.feedTraffic(day)) ?? { httpCalls: 0, coalesced: 0 };
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const feedImpl = vi.fn(async () => {
      await gate;
      return new Response(JSON.stringify(board()), { status: 200 });
    });
    const ask = () =>
      send(store, 'POST', '/cashout/quote', {
        body: { betId: 'b-1' },
        token: account.token,
        options: { fetch: feedImpl },
      });
    const firstPromise = ask();
    const secondPromise = ask();
    while (feedImpl.mock.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    // Let the second request reach the in-flight map before the first answers.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(feedImpl).toHaveBeenCalledTimes(1);
    // The counters leave the request in the shared daily row, not only in memory.
    const after = await store.feedTraffic(day);
    expect(after.httpCalls - before.httpCalls).toBe(1);
    expect(after.coalesced - before.coalesced).toBe(1);
  });

  it('reuses a scoreboard from the shared edge cache across isolates', async () => {
    const originalFetch = globalThis.fetch;
    const originalCaches = globalThis.caches;
    const entries = new Map();
    const edge = {
      async match(url) {
        const body = entries.get(String(url));
        return body === undefined ? undefined : new Response(body, { status: 200 });
      },
      async put(url, response) {
        entries.set(String(url), await response.text());
      },
    };
    globalThis.caches = { default: edge };
    const firstFeed = feed(board());
    const secondFeed = feed(board());
    const quote = () =>
      handleApi(
        new Request('https://betbet.test/api/cashout/quote', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${account.token}`,
          },
          body: JSON.stringify({ betId: 'b-1' }),
        }),
        store,
        { fetch: globalThis.fetch },
      );
    try {
      globalThis.fetch = firstFeed;
      expect((await quote()).status).toBe(200);
      expect(firstFeed).toHaveBeenCalledTimes(1);
      globalThis.fetch = secondFeed;
      expect((await quote()).status).toBe(200);
      expect(secondFeed).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
      if (originalCaches === undefined) delete globalThis.caches;
      else globalThis.caches = originalCaches;
    }
  });

  it('limits new-bet validation per account and reuses the feed cache on sync', async () => {
    const fresh = memoryStore();
    const later = new Date(NOW + 30 * 60 * 1000).toISOString();
    const feedImpl = feed(board());
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });
    expect(feedImpl).not.toHaveBeenCalled();

    let blockedAt = 0;
    for (let i = 1; i <= 40; i += 1) {
      const response = await send(fresh, 'PUT', '/sync', {
        body: {
          payload: bank([bet({ id: `b-${i}`, legs: [leg({ kickoff: later })] })]),
          baseRevision: i,
        },
        token: account.token,
        options: { fetch: feedImpl },
      });
      expect(response.status).toBe(200);
      if (!(await fresh.betTerms(account.accountId, `b-${i}`))) {
        blockedAt = i;
        break;
      }
    }
    expect(blockedAt).toBeGreaterThan(1);
    expect(blockedAt).toBeLessThanOrEqual(40);
    expect(feedImpl).toHaveBeenCalledTimes(1);
    expect(await fresh.refusedBetIds(account.accountId)).toEqual([]);
  });

  it('caps new-ticket feed reads in one sync and finishes them on the next sync', async () => {
    const fresh = memoryStore();
    const feedImpl = feed(board());
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });
    const day = 24 * 60 * 60 * 1000;
    const tickets = Array.from({ length: 15 }, (_, index) =>
      bet({
        id: `b-${index + 1}`,
        legs: [leg({ kickoff: new Date(NOW + (index + 1) * day).toISOString() })],
      }),
    );
    const payload = bank(tickets);

    const first = await send(fresh, 'PUT', '/sync', {
      body: { payload, baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.unregistered).toEqual([]);
    expect(firstBody.deferred).toEqual([
      'b-11',
      'b-12',
      'b-13',
      'b-14',
      'b-15',
    ]);
    expect(feedImpl).toHaveBeenCalledTimes(10);
    for (let i = 1; i <= 10; i += 1) {
      expect(await fresh.betTerms(account.accountId, `b-${i}`)).not.toBeNull();
    }
    expect(await fresh.betTerms(account.accountId, 'b-11')).toBeNull();
    expect(await fresh.refusedBetIds(account.accountId)).toEqual([]);

    const second = await send(fresh, 'PUT', '/sync', {
      body: { payload, baseRevision: 2 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(second.status).toBe(200);
    expect(feedImpl).toHaveBeenCalledTimes(15);
    for (let i = 11; i <= 15; i += 1) {
      expect(await fresh.betTerms(account.accountId, `b-${i}`)).not.toBeNull();
    }
  });

  it('leaves a ticket with 12 legs in different days for the next sync when the groups run out', async () => {
    const fresh = memoryStore();
    const day = 24 * 60 * 60 * 1000;
    const base = board().events[0];
    const simple = bet({
      id: 'b-one',
      legs: [leg({ kickoff: new Date(NOW + day).toISOString() })],
    });
    const manyLegs = Array.from({ length: 12 }, (_, index) =>
      leg({
        matchId: `5${String(index + 1).padStart(2, '0')}`,
        kickoff: new Date(NOW + (index + 2) * day).toISOString(),
      }),
    );
    const many = bet({
      id: 'b-many',
      odds: 2 ** 12,
      potential: 10 * 2 ** 12,
      legs: manyLegs,
    });
    const feedImpl = feed({
      events: [base, ...manyLegs.map((legItem) => ({ ...base, id: legItem.matchId }))],
    });
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });
    const payload = bank([simple, many]);

    const first = await send(fresh, 'PUT', '/sync', {
      body: { payload, baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(first.status).toBe(200);
    expect(feedImpl.mock.calls.length).toBeGreaterThan(0);
    expect(feedImpl.mock.calls.length).toBeLessThanOrEqual(12);
    expect(await fresh.betTerms(account.accountId, 'b-one')).not.toBeNull();
    expect(await fresh.betTerms(account.accountId, 'b-many')).toBeNull();
    expect(await fresh.refusedBetIds(account.accountId)).toEqual([]);

    const asked = feedImpl.mock.calls.length;
    try {
      vi.setSystemTime(NOW + 20 * 1000);
      const second = await send(fresh, 'PUT', '/sync', {
        body: { payload, baseRevision: 2 },
        token: account.token,
        options: { fetch: feedImpl },
      });
      expect(second.status).toBe(200);
      expect(feedImpl.mock.calls.length - asked).toBeLessThanOrEqual(12);
      expect(feedImpl.mock.calls.length - asked).toBe(12);
      expect(await fresh.betTerms(account.accountId, 'b-many')).not.toBeNull();
    } finally {
      vi.setSystemTime(NOW);
    }
  });

  it('validates a single ticket with more than 12 feed groups', async () => {
    const fresh = memoryStore();
    const day = 24 * 60 * 60 * 1000;
    const base = board().events[0];
    const manyLegs = Array.from({ length: 14 }, (_, index) =>
      leg({
        matchId: `6${String(index + 1).padStart(2, '0')}`,
        kickoff: new Date(NOW + (index + 1) * day).toISOString(),
      }),
    );
    const many = bet({
      id: 'b-alone',
      odds: 2 ** 14,
      potential: 10 * 2 ** 14,
      legs: manyLegs,
    });
    const feedImpl = feed({
      events: manyLegs.map((legItem) => ({ ...base, id: legItem.matchId })),
    });
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });

    const response = await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([many]), baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).unregistered).toEqual([]);
    expect(feedImpl).toHaveBeenCalledTimes(14);
    expect(await fresh.betTerms(account.accountId, 'b-alone')).not.toBeNull();
    expect(await fresh.refusedBetIds(account.accountId)).toEqual([]);
  });

  it('validates a single ticket with exactly 24 feed groups', async () => {
    const fresh = memoryStore();
    const day = 24 * 60 * 60 * 1000;
    const base = board().events[0];
    const manyLegs = Array.from({ length: 24 }, (_, index) =>
      leg({
        matchId: `8${String(index + 1).padStart(2, '0')}`,
        kickoff: new Date(NOW + (index + 1) * day).toISOString(),
      }),
    );
    const many = bet({
      id: 'b-limit',
      odds: 2 ** 24,
      potential: 10 * 2 ** 24,
      legs: manyLegs,
    });
    const feedImpl = feed({
      events: manyLegs.map((legItem) => ({ ...base, id: legItem.matchId })),
    });
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });

    const response = await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([many]), baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).unregistered).toEqual([]);
    expect(feedImpl).toHaveBeenCalledTimes(24);
    expect(await fresh.betTerms(account.accountId, 'b-limit')).not.toBeNull();
    expect(await fresh.refusedBetIds(account.accountId)).toEqual([]);
  });

  it('shares the 24 HTTP feed calls between validation and late arrivals in one sync', async () => {
    const fresh = memoryStore();
    const day = 24 * 60 * 60 * 1000;
    const baseEvent = board().events[0];
    const futureLegs = Array.from({ length: 20 }, (_, index) =>
      leg({
        matchId: `3${String(index + 1).padStart(2, '0')}`,
        kickoff: new Date(NOW + (index + 1) * day).toISOString(),
      }),
    );
    const futureEvents = futureLegs.map((item) => ({ ...baseEvent, id: item.matchId }));
    const lateLegs = Array.from({ length: 6 }, (_, index) =>
      leg({
        matchId: `2${String(index + 1).padStart(2, '0')}`,
        kickoff: new Date(NOW - (index + 2) * 24 * 60 * 60 * 1000).toISOString(),
      }),
    );
    const future = bet({
      id: 'b-future',
      odds: Math.round(2 ** futureLegs.length * 100) / 100,
      potential: 10 * 2 ** futureLegs.length,
      legs: futureLegs,
    });
    const late = bet({
      id: 'b-late',
      odds: Math.round(2 ** lateLegs.length * 100) / 100,
      potential: 10 * 2 ** lateLegs.length,
      legs: lateLegs,
    });
    const feedImpl = feed({ events: futureEvents });
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });

    const response = await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([future, late]), baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).deferred).toContain('b-late');
    // 20 calls validate the future ticket; the 6 late groups share only the 4 left.
    expect(feedImpl).toHaveBeenCalledTimes(24);
  });

  it('refuses a single ticket above the maximum feed groups without asking the feed', async () => {
    const fresh = memoryStore();
    const day = 24 * 60 * 60 * 1000;
    const base = board().events[0];
    const tooManyLegs = Array.from({ length: 25 }, (_, index) =>
      leg({
        matchId: `7${String(index + 1).padStart(2, '0')}`,
        kickoff: new Date(NOW + (index + 1) * day).toISOString(),
      }),
    );
    const tooMany = bet({
      id: 'b-too-many',
      odds: 2 ** 25,
      potential: 10 * 2 ** 25,
      legs: tooManyLegs,
    });
    const feedImpl = feed({
      events: tooManyLegs.map((legItem) => ({ ...base, id: legItem.matchId })),
    });
    const account = await openAccount(fresh, bank([]), { fetch: feedImpl });

    const response = await send(fresh, 'PUT', '/sync', {
      body: { payload: bank([tooMany]), baseRevision: 1 },
      token: account.token,
      options: { fetch: feedImpl },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).unregistered).toEqual(['b-too-many']);
    expect(feedImpl).not.toHaveBeenCalled();
    expect(await fresh.betTerms(account.accountId, 'b-too-many')).toBeNull();
    expect(await fresh.refusedBetIds(account.accountId)).toEqual(['b-too-many']);
  });

  it('counts every HTTP request from a Portuguese group in the sync budget', async () => {
    resetPortugalCache();
    try {
      const fresh = memoryStore();
      const day = 24 * 60 * 60 * 1000;
      const ptKickoff = new Date(NOW + 2 * day).toISOString();
      const fixture = {
        fixtureCode: '99001',
        matchweekNumber: 10,
        fixtureNumber: 1,
        matchDate: ptKickoff,
        fixtureStateTypeId: 0,
        fixtureSubStateTypeId: 0,
        homeTeam: { id: 1, external_id: '10', name: 'Casa', fullName: 'Casa FC', abbreviation: 'CAS' },
        awayTeam: { id: 2, external_id: '20', name: 'Fora', fullName: 'Fora FC', abbreviation: 'FOR' },
        homeTeamGoals: 0,
        awayTeamGoals: 0,
      };
      const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
      const boardEvents = Array.from({ length: 6 }, (_, index) => ({
        ...board().events[0],
        id: `9${String(index + 1).padStart(2, '0')}`,
      }));
      const feedImpl = vi.fn(async (url) => {
        const href = String(url);
        if (href.includes('ligaportugal.pt')) {
          if (href.includes('/v1/calendar/matches/month/')) {
            return ok([{ date: '2026-12-25', fixtures: [fixture] }]);
          }
          if (href.includes('/v2/competition/standings')) return ok({ standingsTable: [] });
          return ok({ EventsGroupDate: {} });
        }
        return ok({ events: boardEvents });
      });
      const ptTicket = bet({
        id: 'b-pt',
        odds: 1.01,
        potential: 10.1,
        legs: [
          leg({
            matchId: 'pt-99001',
            league: 'PTL',
            leagueSlug: 'por.taca.liga',
            odds: 1.01,
            kickoff: ptKickoff,
          }),
        ],
      });
      const manyLegs = Array.from({ length: 6 }, (_, index) =>
        leg({
          matchId: `9${String(index + 1).padStart(2, '0')}`,
          kickoff: new Date(NOW + (index + 3) * day).toISOString(),
          odds: 1.01,
        }),
      );
      const many = bet({ id: 'b-many', odds: 1.06, potential: 10.6, legs: manyLegs });
      const account = await openAccount(fresh, bank([]), { fetch: feedImpl });
      const payload = bank([ptTicket, many]);

      const first = await send(fresh, 'PUT', '/sync', {
        body: { payload, baseRevision: 1 },
        token: account.token,
        options: { fetch: feedImpl },
      });
      expect(first.status).toBe(200);
      expect((await first.json()).unregistered).toEqual([]);
      // One Portuguese group made 7 HTTP calls, so the 6-group ticket waits.
      expect(feedImpl).toHaveBeenCalledTimes(7);
      expect(await fresh.betTerms(account.accountId, 'b-pt')).not.toBeNull();
      expect(await fresh.betTerms(account.accountId, 'b-many')).toBeNull();
      expect(await fresh.refusedBetIds(account.accountId)).toEqual([]);

      const second = await send(fresh, 'PUT', '/sync', {
        body: { payload, baseRevision: 2 },
        token: account.token,
        options: { fetch: feedImpl },
      });
      expect(second.status).toBe(200);
      expect(feedImpl).toHaveBeenCalledTimes(13);
      expect(await fresh.betTerms(account.accountId, 'b-many')).not.toBeNull();
    } finally {
      resetPortugalCache();
    }
  });

  it('caps real HTTP feed calls in one cash-out quote', async () => {
    resetPortugalCache();
    try {
      const fresh = memoryStore();
      const day = 24 * 60 * 60 * 1000;
      const ptKickoff = new Date(NOW + 2 * day).toISOString();
      const fixture = {
        fixtureCode: '99001',
        matchweekNumber: 10,
        fixtureNumber: 1,
        matchDate: ptKickoff,
        fixtureStateTypeId: 0,
        fixtureSubStateTypeId: 0,
        homeTeam: { id: 1, external_id: '10', name: 'Casa', fullName: 'Casa FC', abbreviation: 'CAS' },
        awayTeam: { id: 2, external_id: '20', name: 'Fora', fullName: 'Fora FC', abbreviation: 'FOR' },
        homeTeamGoals: 0,
        awayTeamGoals: 0,
      };
      const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
      const boardEvents = Array.from({ length: 18 }, (_, index) => ({
        ...board().events[0],
        id: `4${String(index + 10).padStart(2, '0')}`,
      }));
      const feedImpl = vi.fn(async (url) => {
        const href = String(url);
        if (href.includes('ligaportugal.pt')) {
          if (href.includes('/v1/calendar/matches/month/')) {
            return ok([{ date: '2026-12-25', fixtures: [fixture] }]);
          }
          if (href.includes('/v2/competition/standings')) return ok({ standingsTable: [] });
          return ok({ EventsGroupDate: {} });
        }
        return ok({ events: boardEvents });
      });
      const legs = [
        leg({
          matchId: 'pt-99001',
          league: 'PTL',
          leagueSlug: 'por.taca.liga',
          odds: 1.01,
          kickoff: ptKickoff,
        }),
        ...Array.from({ length: 18 }, (_, index) =>
          leg({
            matchId: `4${String(index + 10).padStart(2, '0')}`,
            kickoff: new Date(NOW + (index + 3) * day).toISOString(),
            odds: 1.01,
          }),
        ),
      ];
      const odds = Math.round(1.01 ** legs.length * 100) / 100;
      const ticket = bet({ id: 'b-1', odds, potential: 10 * odds, legs });
      const account = await openAccount(fresh, bank([ticket]));
      expect(await fresh.betTerms(account.accountId, 'b-1')).not.toBeNull();

      const response = await send(fresh, 'POST', '/cashout/quote', {
        body: { betId: 'b-1' },
        token: account.token,
        options: { fetch: feedImpl },
      });
      expect(response.status).toBe(503);
      expect((await response.json()).code).toBe('feed');
      // 7 calls for the Portuguese group plus 17 single-call days reach the cap.
      expect(feedImpl).toHaveBeenCalledTimes(24);
    } finally {
      resetPortugalCache();
    }
  });

  it('caps real HTTP feed calls in one cash-out confirmation', async () => {
    resetPortugalCache();
    try {
      const fresh = memoryStore();
      const day = 24 * 60 * 60 * 1000;
      const ptKickoff = new Date(NOW + 2 * day).toISOString();
      const fixture = {
        fixtureCode: '99001',
        matchweekNumber: 10,
        fixtureNumber: 1,
        matchDate: ptKickoff,
        fixtureStateTypeId: 0,
        fixtureSubStateTypeId: 0,
        homeTeam: { id: 1, external_id: '10', name: 'Casa', fullName: 'Casa FC', abbreviation: 'CAS' },
        awayTeam: { id: 2, external_id: '20', name: 'Fora', fullName: 'Fora FC', abbreviation: 'FOR' },
        homeTeamGoals: 0,
        awayTeamGoals: 0,
      };
      const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
      const boardEvents = Array.from({ length: 18 }, (_, index) => ({
        ...board().events[0],
        id: `4${String(index + 10).padStart(2, '0')}`,
      }));
      const feedImpl = vi.fn(async (url) => {
        const href = String(url);
        if (href.includes('ligaportugal.pt')) {
          if (href.includes('/v1/calendar/matches/month/')) {
            return ok([{ date: '2026-12-25', fixtures: [fixture] }]);
          }
          if (href.includes('/v2/competition/standings')) return ok({ standingsTable: [] });
          return ok({ EventsGroupDate: {} });
        }
        return ok({ events: boardEvents });
      });
      const legs = [
        leg({
          matchId: 'pt-99001',
          league: 'PTL',
          leagueSlug: 'por.taca.liga',
          odds: 1.01,
          kickoff: ptKickoff,
        }),
        ...Array.from({ length: 18 }, (_, index) =>
          leg({
            matchId: `4${String(index + 10).padStart(2, '0')}`,
            kickoff: new Date(NOW + (index + 3) * day).toISOString(),
            odds: 1.01,
          }),
        ),
      ];
      const odds = Math.round(1.01 ** legs.length * 100) / 100;
      const ticket = bet({ id: 'b-1', odds, potential: 10 * odds, legs });
      const account = await openAccount(fresh, bank([ticket]));
      expect(await fresh.betTerms(account.accountId, 'b-1')).not.toBeNull();
      await fresh.setQuote(account.accountId, 'b-1', {
        offerId: 'offer-1',
        value: 5,
        stake: 10,
        stateKey: '',
        at: NOW,
        expiresAt: NOW + 30 * 1000,
      });

      const response = await send(fresh, 'POST', '/cashout/confirm', {
        body: { betId: 'b-1', offerId: 'offer-1' },
        token: account.token,
        options: { fetch: feedImpl },
      });
      expect(response.status).toBe(503);
      expect((await response.json()).code).toBe('feed');
      expect(feedImpl).toHaveBeenCalledTimes(24);
      expect((await fresh.claimScores(account.accountId)).has('b-1')).toBe(false);
    } finally {
      resetPortugalCache();
    }
  });
});
