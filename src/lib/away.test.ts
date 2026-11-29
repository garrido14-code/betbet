import { describe, expect, it } from 'vitest';
import { awaySummary } from './away';
import type { Bet } from './wallet';

const READ_AT = Date.parse('2026-11-25T22:00:00Z');
const SETTLED_AT = Date.parse('2026-11-26T09:00:00Z');

function bet(overrides: Partial<Bet> = {}): Bet {
  return {
    id: 'b1',
    type: 'single',
    legs: [],
    odds: 2,
    stake: 20,
    potential: 40,
    placedAt: READ_AT - 1000,
    status: 'won',
    payout: 40,
    settledAt: SETTLED_AT,
    finalScore: '2-1',
    ...overrides,
  };
}

describe('awaySummary', () => {
  it('adds wins and losses resolved after the last read', () => {
    const summary = awaySummary(
      [
        bet(),
        bet({ id: 'b2', status: 'lost', payout: 0, stake: 30 }),
        bet({ id: 'b3', status: 'cashed', payout: 15, stake: 10 }),
      ],
      READ_AT,
    );
    expect(summary?.count).toBe(3);
    // +20 (win), -30 (loss), +5 (cash out)
    expect(summary?.net).toBe(-5);
  });

  it('ignores bets settled before the read and bets still open', () => {
    const summary = awaySummary(
      [
        bet({ id: 'old', settledAt: READ_AT - 1 }),
        bet({ id: 'pending', status: 'pending', settledAt: null, payout: 0 }),
      ],
      READ_AT,
    );
    expect(summary).toBeNull();
  });

  it('stops listing once the read mark reaches the settlement', () => {
    expect(awaySummary([bet()], SETTLED_AT - 1)?.count).toBe(1);
    expect(awaySummary([bet()], SETTLED_AT)).toBeNull();
  });
});
