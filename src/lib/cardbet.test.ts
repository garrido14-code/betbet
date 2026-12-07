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

  it('reads a closed ticket with the words the account history uses', () => {
    const labels = (['won', 'lost', 'cashed', 'void'] as const).map((status) => betLine(bet({ status })).label);
    expect(labels).toEqual(['Aposta ganha', 'Aposta perdida', 'Aposta fechada', 'Aposta devolvida']);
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

  it('leaves out every ticket that is no longer open', () => {
    const statuses = ['cashed', 'won', 'lost', 'void'] as const;
    const closed = statuses.map((status, i) => bet({ id: `c${i}`, status }));

    expect(betsByMatch(closed).size).toBe(0);
    expect(betsByMatch(closed).get('m1')).toBeUndefined();
  });

  it('keeps an open ticket next to a closed one on the same match', () => {
    const open = bet({ id: 'open' });
    const closed = bet({ id: 'closed', status: 'won' });

    expect(betsByMatch([closed, open]).get('m1')?.map((b) => b.id)).toEqual(['open']);
  });

  it('drops a match from an open multiple once its leg is decided', () => {
    const multiple = bet({
      id: 'b2',
      type: 'multiple',
      legs: [leg({ matchId: 'm1', status: 'won' }), leg({ matchId: 'm2' })],
    });
    const grouped = betsByMatch([multiple]);

    expect(grouped.get('m1')).toBeUndefined();
    expect(grouped.get('m2')?.map((b) => b.id)).toEqual(['b2']);
  });

  it('drops an annulled leg too, and keeps the rest of the ticket', () => {
    const postponed = bet({
      id: 'b2',
      type: 'multiple',
      legs: [
        leg({ matchId: 'm1', status: 'void', voidReason: 'postponed' }),
        leg({ matchId: 'm2' }),
      ],
    });
    const grouped = betsByMatch([postponed]);

    expect(grouped.get('m1')).toBeUndefined();
    expect(grouped.get('m2')?.map((b) => b.id)).toEqual(['b2']);
  });

  it('keeps a ticket on its matches while every leg is still to be decided', () => {
    const multiple = bet({
      id: 'b2',
      type: 'multiple',
      legs: [leg({ matchId: 'm1' }), leg({ matchId: 'm2' })],
    });

    expect(betsByMatch([multiple]).size).toBe(2);
  });

  it('keeps the wallet order, so the newest ticket reads first', () => {
    const older = bet({ id: 'old', placedAt: 1 });
    const newer = bet({ id: 'new', placedAt: 2 });

    expect(betsByMatch([newer, older]).get('m1')?.map((b) => b.id)).toEqual(['new', 'old']);
  });
});
