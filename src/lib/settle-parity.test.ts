import { describe, expect, it } from 'vitest';
import { payoutOfBet, wins as workerWins } from '../../worker/api.js';
import { payment, wins as clientWins } from './wallet';
import type { Bet, Leg, LegStatus } from './wallet';

const MARKETS = [
  'home',
  'draw',
  'away',
  'over25',
  'under25',
  'btts',
  'bttsNo',
  'dc1x',
  'dc12',
  'dcx2',
  'hcpHome',
  'hcpAway',
  'homeOver15',
  'awayOver15',
] as const;

/**
 * The server decides legs and the client pays them, so the two rules must never
 * drift apart: the same final score has to mean the same thing on both sides.
 */
describe('market rule parity', () => {
  it('agrees on every market for every plausible score', () => {
    const mismatches = [];
    for (const market of MARKETS) {
      for (let gh = 0; gh <= 6; gh += 1) {
        for (let ga = 0; ga <= 6; ga += 1) {
          if (clientWins(market, gh, ga) !== workerWins(market, gh, ga)) {
            mismatches.push(`${market} ${gh}-${ga}`);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('treats an unknown market as a loss on both sides', () => {
    expect(workerWins('estranho', 1, 0)).toBe(false);
    expect(clientWins('estranho' as never, 1, 0)).toBe(false);
  });
});

/** One selection of a ticket, as the phone stores it in its bank. */
function leg(matchId: string, odds: number, status: LegStatus): Leg {
  return {
    matchId,
    market: 'home',
    label: 'Casa',
    odds,
    homeName: 'A',
    awayName: 'B',
    league: 'POR',
    leagueSlug: 'por.1',
    kickoff: '2026-12-03T20:00:00.000Z',
    day: '2026-12-03',
    status,
  };
}

/** A ticket exactly as placeBets() writes it: `odds` already combined and rounded. */
function ticket(legs: Leg[], stake: number): Bet {
  const odds =
    legs.length === 1 ? legs[0].odds : Math.round(legs.reduce((acc, l) => acc * l.odds, 1) * 100) / 100;
  return {
    id: 'm-1',
    type: legs.length === 1 ? 'single' : 'multiple',
    legs,
    odds,
    stake,
    potential: Math.round(stake * odds),
    placedAt: 1,
    status: 'pending',
    payout: 0,
    settledAt: null,
    finalScore: null,
  };
}

const ODDS = [1.35, 1.8, 2.05, 3.4, 11];
const STAKES = [1, 7, 10, 12.5, 100];

/**
 * The push names what a win paid, and the app credits its own payment(): if the
 * two ever disagree the notification promises points the bank never sees.
 */
describe('payout parity', () => {
  it('pays on the push exactly what payment() pays, voids included', () => {
    const mismatches = [];
    for (let size = 1; size <= 4; size += 1) {
      const odds = ODDS.slice(0, size);
      for (let mask = 1; mask < 1 << size; mask += 1) {
        // Every mix of won and annulled legs that still has a winning one;
        // all-void is a refund, not a win, and the push says so with the stake.
        const statuses = odds.map((_, index) => (mask & (1 << index) ? 'won' : 'void')) as LegStatus[];
        if (!statuses.includes('won')) continue;
        for (const stake of STAKES) {
          const bet = ticket(
            odds.map((value, index) => leg(`m${index}`, value, statuses[index])),
            stake,
          );
          const client = payment(bet, bet.legs);
          const worker = payoutOfBet(
            bet,
            bet.legs.map((l) => ({ matchId: l.matchId, status: l.status })),
          );
          if (client.status !== 'won' || worker !== client.payout) {
            mismatches.push(`${size} legs ${statuses.join('-')} @${stake}: ${worker} vs ${client.payout}`);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('keeps the ticket odds when no leg was annulled', () => {
    const bet = ticket([leg('a', 1.7, 'won'), leg('b', 2.3, 'won')], 10);
    expect(payoutOfBet(bet, bet.legs.map((l) => ({ matchId: l.matchId, status: l.status })))).toBe(
      payment(bet, bet.legs).payout,
    );
  });

  it('never asks about a lost or a refunded ticket', () => {
    // closeTicket returns no amount for either: a loss says nothing and a refund
    // is told with the stake that came back, so only a win reaches this.
    const lost = ticket([leg('a', 1.8, 'won'), leg('b', 2.1, 'lost')], 10);
    expect(payment(lost, lost.legs)).toEqual({ status: 'lost', payout: 0 });
    const allVoid = ticket([leg('a', 1.8, 'void'), leg('b', 2.1, 'void')], 10);
    expect(payment(allVoid, allVoid.legs)).toEqual({ status: 'void', payout: 10 });
  });

  it('leaves the amount out when the bank no longer holds the stake', () => {
    const bet = { ...ticket([leg('a', 1.8, 'won')], 10), stake: 0 };
    expect(payoutOfBet(bet, bet.legs.map((l) => ({ matchId: l.matchId, status: l.status })))).toBeNull();
    expect(payoutOfBet(null, [])).toBeNull();
  });
});
