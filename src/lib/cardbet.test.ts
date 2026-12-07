import { describe, expect, it } from 'vitest';
import { betLine, betsByMatch } from './cardbet';
import type { Bet, Leg } from './wallet';

function leg(overrides: Partial<Leg> = {}): Leg {
  return {
    matchId: 'm1',
    market: 'home',
    label: 'Casa',
    odds: 2.1,
    homeName: 'Benfica',
    awayName: 'Porto',
    league: 'POR',
    kickoff: '2026-12-07T20:00:00Z',
    day: '20261207',
    status: 'pending',
    ...overrides,
  };
}

function bet(overrides: Partial<Bet> = {}): Bet {
  return {
    id: 'b1',
    type: 'single',
    legs: [leg()],
    odds: 2.1,
    stake: 10,
    potential: 21,
    placedAt: Date.parse('2026-12-07T12:00:00Z'),
    status: 'pending',
    payout: 0,
    settledAt: null,
    finalScore: null,
    ...overrides,
  };
}

describe('betLine', () => {
  it('names an open single with its stake and odd', () => {
    expect(betLine(bet())).toEqual({ label: 'Aposta em aberto', money: '10 pts a 2,10' });
  });

  it('names a multiple and its combined odd', () => {
    const line = betLine(bet({ type: 'multiple', odds: 5.28, potential: 53 }));
    expect(line).toEqual({ label: 'Múltipla em aberto', money: '10 pts a 5,28' });
  });
});

describe('betsByMatch', () => {
  it('groups the wallet by every leg of a ticket', () => {
    const multiple = bet({
      id: 'b2',
      type: 'multiple',
      legs: [leg({ matchId: 'm1', market: 'home' }), leg({ matchId: 'm2' })],
    });
    const grouped = betsByMatch([multiple, bet()]);

    expect(grouped.get('m1')?.map((b) => b.id)).toEqual(['b2', 'b1']);
    expect(grouped.get('m2')?.map((b) => b.id)).toEqual(['b2']);
    expect(grouped.get('m3')).toBeUndefined();
  });

  it('leaves out every closed ticket, keeping the open one on the same match', () => {
    const statuses = ['cashed', 'won', 'lost', 'void'] as const;
    const closed = statuses.map((status, i) => bet({ id: `c${i}`, status }));
    const open = bet({ id: 'open' });

    const grouped = betsByMatch([...closed, open]);

    expect(grouped.size).toBe(1);
    expect(grouped.get('m1')?.map((b) => b.id)).toEqual(['open']);
  });

  it('shows an open multiple only on the matches whose leg is still undecided', () => {
    const multiple = bet({
      id: 'b2',
      type: 'multiple',
      legs: [
        leg({ matchId: 'done', status: 'won' }),
        leg({ matchId: 'void', status: 'void', voidReason: 'postponed' }),
        leg({ matchId: 'open' }),
      ],
    });
    const grouped = betsByMatch([multiple]);

    expect([...grouped.keys()]).toEqual(['open']);
  });

  it('leaves out an open ticket whose legs are all decided', () => {
    const allVoid = bet({
      id: 'b2',
      type: 'multiple',
      legs: [
        leg({ matchId: 'm1', status: 'void', voidReason: 'postponed' }),
        leg({ matchId: 'm2', status: 'void', voidReason: 'postponed' }),
      ],
    });

    expect(betsByMatch([allVoid]).size).toBe(0);
  });

  it('keeps the wallet order, so the newest ticket reads first', () => {
    const older = bet({ id: 'old', placedAt: 1 });
    const newer = bet({ id: 'new', placedAt: 2 });

    expect(betsByMatch([newer, older]).get('m1')?.map((b) => b.id)).toEqual(['new', 'old']);
  });
});
