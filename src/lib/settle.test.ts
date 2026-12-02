import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Match } from './types';
import { applyServerSettlements, finishedMatch } from './settle';
import { placeBets, resetWallet, settleMatches, walletSnapshot } from './wallet';

function match(id = '401'): Match {
  const team = (name: string) => ({
    name,
    short: name,
    abbr: name.slice(0, 3),
    logo: null,
    score: null,
    form: null,
    id: null,
  });
  return {
    id,
    league: 'por.1',
    leagueName: 'Liga Portugal',
    leagueAbbr: 'POR',
    kickoff: '2030-06-01T20:00:00.000Z',
    day: '2026-11-25',
    state: 'pre',
    minute: 0,
    clockText: '',
    detail: '',
    home: team('Casa'),
    away: team('Fora'),
    venue: null,
    raw: null,
  };
}

function placeSingle(id = '401', stake = 10, odds = 2) {
  const result = placeBets('single', [{ match: match(id), market: 'home', odds, label: 'Casa', stake }]);
  expect(result.ok).toBe(true);
}

describe('server verdicts applied on the client', () => {
  beforeEach(() => {
    resetWallet();
  });

  it('pays a winning bet once, exactly like a local settlement', () => {
    placeSingle();
    const before = walletSnapshot().balance;

    const settled = settleMatches([finishedMatch('401', '2-1')!]);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('won');
    expect(settled[0].payout).toBe(20);
    expect(walletSnapshot().balance).toBe(before + 20);

    const again = settleMatches([finishedMatch('401', '2-1')!]);
    expect(again).toHaveLength(0);
    expect(walletSnapshot().balance).toBe(before + 20);
  });

  it('loses a bet whose market did not come in', () => {
    placeSingle();
    const settled = settleMatches([finishedMatch('401', '0-1')!]);
    expect(settled[0].status).toBe('lost');
    expect(settled[0].payout).toBe(0);
  });

  it('refunds a single whose match was annulled, once', () => {
    placeSingle();
    const before = walletSnapshot().balance;

    const settled = settleMatches([], ['401']);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('void');
    expect(settled[0].payout).toBe(10);
    expect(walletSnapshot().balance).toBe(before + 10);

    expect(settleMatches([], ['401'])).toHaveLength(0);
    expect(walletSnapshot().balance).toBe(before + 10);
  });

  it('pays a multiple at the odds of the legs that survived an annulment', () => {
    const result = placeBets('multiple', [
      { match: match('401'), market: 'home', odds: 2, label: 'Casa', stake: 10 },
      { match: match('402'), market: 'away', odds: 3, label: 'Fora', stake: 10 },
    ]);
    expect(result.ok).toBe(true);
    const before = walletSnapshot().balance;

    const settled = settleMatches([finishedMatch('402', '0-2')!], ['401']);
    expect(settled[0].status).toBe('won');
    expect(settled[0].payout).toBe(30);
    expect(walletSnapshot().balance).toBe(before + 30);
  });

  it('still loses a multiple when another leg lost', () => {
    placeBets('multiple', [
      { match: match('401'), market: 'home', odds: 2, label: 'Casa', stake: 10 },
      { match: match('402'), market: 'away', odds: 3, label: 'Fora', stake: 10 },
    ]);

    const settled = settleMatches([finishedMatch('402', '2-0')!], ['401']);
    expect(settled[0].status).toBe('lost');
    expect(settled[0].payout).toBe(0);
  });

  it('builds a finished match from the score the server sent', () => {
    const finished = finishedMatch('401', '3-2');
    expect(finished?.state).toBe('post');
    expect(finished?.home.score).toBe(3);
    expect(finished?.away.score).toBe(2);
    expect(finishedMatch('401', 'sem resultado')).toBeNull();
  });

  it('does nothing without an account on this device', async () => {
    expect(await applyServerSettlements()).toEqual([]);
  });

  it('gives up on a slow referee instead of holding up the refresh', async () => {
    localStorage.setItem(
      'betbet.account.v2',
      JSON.stringify({
        accountId: 'acc',
        token: 'tok',
        player: { name: 'Teste', nickname: 'teste', xp: 0, wins: 0, settled: 0 },
        revision: 1,
        synced: null,
      }),
    );
    const realFetch = globalThis.fetch;
    let aborted = false;
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('tempo esgotado'));
        });
      })) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const settle = await import('./settle');
      const started = Date.now();
      await expect(settle.applyServerSettlements(120)).rejects.toThrow();
      expect(aborted).toBe(true);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
    }
  });

  it('applies a void verdict from the server as a refund', async () => {
    localStorage.setItem(
      'betbet.account.v2',
      JSON.stringify({
        accountId: 'acc',
        token: 'tok',
        player: { name: 'Teste', nickname: 'teste', xp: 0, wins: 0, settled: 0 },
        revision: 1,
        synced: null,
      }),
    );
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ legs: [{ betId: 'b', matchId: '401', status: 'void', score: null, settledAt: 7 }], cursor: 7 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const wallet = await import('./wallet');
      const settle = await import('./settle');
      wallet.resetWallet();
      const start = wallet.walletSnapshot().balance;
      wallet.placeBets('single', [{ match: match('401'), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);

      const settled = await settle.applyServerSettlements();
      expect(settled).toHaveLength(1);
      expect(settled[0].status).toBe('void');
      expect(settled[0].payout).toBe(10);

      const bet = wallet.walletSnapshot().bets[0];
      expect(bet.status).toBe('void');
      expect(bet.payout).toBe(10);
      expect(wallet.walletSnapshot().balance).toBe(start);
      expect(localStorage.getItem('betbet.settled.v1')).toBe('7');
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
      localStorage.removeItem('betbet.settled.v1');
    }
  });

  it('keeps the odds-por-confirmar mark when the server closes the bet', async () => {
    localStorage.setItem(
      'betbet.account.v2',
      JSON.stringify({
        accountId: 'acc',
        token: 'tok',
        player: { name: 'Teste', nickname: 'teste', xp: 0, wins: 0, settled: 0 },
        revision: 1,
        synced: null,
      }),
    );
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ legs: [{ betId: 'b', matchId: '401', status: 'won', score: '2-1', settledAt: 9 }], cursor: 9 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const wallet = await import('./wallet');
      const settle = await import('./settle');
      wallet.resetWallet();
      wallet.placeBets(
        'single',
        [{ match: match('401'), market: 'home', odds: 2, label: 'Casa', stake: 10 }],
        { unconfirmedOdds: true },
      );

      const settled = await settle.applyServerSettlements();
      expect(settled).toHaveLength(1);
      expect(settled[0].status).toBe('won');
      expect(settled[0].oddsUnconfirmed).toBe(true);

      // What the next sync uploads, and what the other phone restores.
      const banked = wallet.walletSnapshot();
      expect(banked.bets[0].oddsUnconfirmed).toBe(true);
      expect(wallet.validateWallet(banked)?.bets[0].oddsUnconfirmed).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
      localStorage.removeItem('betbet.settled.v1');
    }
  });
});
