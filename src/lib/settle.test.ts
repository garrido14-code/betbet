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

  it('re-reads the whole history and corrects a ticket paid under an old build', async () => {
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
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      const legs = calls === 1 ? [{ betId: 'b', matchId: '401', status: 'void', score: null, settledAt: 7 }] : [];
      return new Response(JSON.stringify({ legs, cursor: 7 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const wallet = await import('./wallet');
      const settle = await import('./settle');
      wallet.resetWallet();
      const start = wallet.walletSnapshot().balance;
      wallet.placeBets('single', [{ match: match('401'), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);
      wallet.settleMatches([finishedMatch('401', '2-1')!]);
      expect(wallet.walletSnapshot().balance).toBe(start + 10);
      // The device had already consumed this verdict on an older bundle.
      localStorage.setItem('betbet.settled.v1', '99');

      const fixed = await settle.recheckVerdicts();
      expect(fixed).toHaveLength(1);
      expect(fixed[0]).toMatchObject({ status: 'void', payout: 10, adjustment: -10 });
      expect(wallet.walletSnapshot().balance).toBe(start);
      // The re-check never pulls the cursor back, and marks the device as done.
      expect(localStorage.getItem('betbet.settled.v1')).toBe('99');
      expect(localStorage.getItem('betbet.verdicts.review')).toBe('2');

      expect(await settle.recheckVerdicts()).toEqual([]);
      expect(calls).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
      localStorage.removeItem('betbet.settled.v1');
      localStorage.removeItem('betbet.verdicts.review');
    }
  });

  it('reads every full page and stops on the empty one, whatever the page size', async () => {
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
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      // Two pages that are both full: the size of a page says nothing about
      // whether more verdicts are waiting.
      const legs =
        calls <= 2
          ? Array.from({ length: 300 }, () => ({ betId: 'b-x', matchId: '402', status: 'won', score: '1-0', settledAt: calls * 100 }))
          : [];
      // Like the server, an empty page repeats the cursor it was asked from.
      return new Response(JSON.stringify({ legs, cursor: calls <= 2 ? calls * 100 : 200 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const settle = await import('./settle');
      const fixed = await settle.recheckVerdicts();
      expect(fixed).toEqual([]);
      expect(calls).toBe(3);
      expect(localStorage.getItem('betbet.settled.v1')).toBe('200');
      expect(localStorage.getItem('betbet.verdicts.review')).toBe('2');
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
      localStorage.removeItem('betbet.settled.v1');
      localStorage.removeItem('betbet.verdicts.review');
    }
  });

  it('stops when the cursor will not move instead of asking again', async () => {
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
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      // The server keeps handing back the same page: reading it again would
      // change nothing.
      return new Response(
        JSON.stringify({ legs: [{ betId: 'b', matchId: '402', status: 'won', score: '1-0', settledAt: 5 }], cursor: 5 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const settle = await import('./settle');
      expect(await settle.recheckVerdicts()).toEqual([]);
      expect(calls).toBe(2);
      expect(localStorage.getItem('betbet.settled.v1')).toBe('5');
      expect(localStorage.getItem('betbet.verdicts.review')).toBe('2');
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
      localStorage.removeItem('betbet.settled.v1');
      localStorage.removeItem('betbet.verdicts.review');
    }
  });

  it('gives the re-check a deadline instead of a slow network', async () => {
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
    let calls = 0;
    let aborted = false;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('tempo esgotado'));
        });
      });
    }) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const settle = await import('./settle');
      const started = Date.now();
      // It gives up quietly: the caller is never left waiting for the history.
      expect(await settle.recheckVerdicts(120)).toEqual([]);
      expect(Date.now() - started).toBeLessThan(1500);
      expect(aborted).toBe(true);
      // Interrupted is not done: the next open reads it again.
      expect(localStorage.getItem('betbet.verdicts.review')).toBeNull();
      await settle.recheckVerdicts(120);
      expect(calls).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem('betbet.account.v2');
      localStorage.removeItem('betbet.settled.v1');
      localStorage.removeItem('betbet.verdicts.review');
    }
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
        JSON.stringify({
          legs: [{ betId: 'b', matchId: '401', status: 'void', score: null, settledAt: 7, reason: 'late' }],
          cursor: 7,
        }),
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
      // The cause travels with the verdict, so the toast can name it.
      expect(settled[0].legs[0].voidReason).toBe('late');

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

  it('takes back the payout of a ticket the phone had already paid', async () => {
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
        JSON.stringify({
          legs: [{ betId: 'b', matchId: '401', status: 'void', score: null, settledAt: 7, reason: 'late' }],
          cursor: 7,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    try {
      vi.resetModules();
      const wallet = await import('./wallet');
      const settle = await import('./settle');
      wallet.resetWallet();
      const start = wallet.walletSnapshot().balance;
      wallet.placeBets('single', [{ match: match('401'), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);
      wallet.settleMatches([finishedMatch('401', '2-1')!]);
      // 10 staked, 20 paid: the phone is 10 up on the ticket.
      expect(wallet.walletSnapshot().balance).toBe(start + 10);

      const corrected = await settle.applyServerSettlements();
      expect(corrected).toHaveLength(1);
      expect(corrected[0].status).toBe('void');
      expect(corrected[0].payout).toBe(10);
      expect(corrected[0].legs[0].voidReason).toBe('late');

      const bet = wallet.walletSnapshot().bets[0];
      expect(bet.status).toBe('void');
      expect(bet.adjustment).toBe(-10);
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
