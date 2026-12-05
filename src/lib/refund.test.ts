import { describe, expect, it } from 'vitest';
import {
  correctionToast,
  openRepriceDetail,
  partialVoidDetail,
  refundDetail,
  refundToast,
  voidReasonOf,
} from './refund';
import type { Bet, Leg, VoidReason } from './wallet';

function leg(overrides: Partial<Leg> = {}): Leg {
  return {
    matchId: '401',
    market: 'home',
    label: 'Casa',
    odds: 2,
    homeName: 'A',
    awayName: 'B',
    league: 'POR',
    kickoff: '2026-12-03T20:00:00.000Z',
    day: '2026-12-03',
    status: 'void',
    ...overrides,
  };
}

function bet(status: Bet['status'], payout: number, legs: Leg[] = [leg({ voidReason: 'late' })]): Bet {
  return {
    id: `b-${payout}`,
    type: 'single',
    legs,
    odds: 2,
    stake: 10,
    potential: 20,
    placedAt: 1,
    status,
    payout,
    settledAt: 2,
    finalScore: null,
  };
}

describe('refund wording', () => {
  it('names the ten-minute rule and the points that came back', () => {
    const late = bet('void', 10);
    expect(voidReasonOf(late)).toBe('late');
    expect(refundDetail(late)).toBe('chegou depois do apito · 10 pts devolvidos');
    expect(refundToast([late])).toBe('Devolvida: chegou depois do apito · +10 pts');
  });

  it('gives every cause its own words', () => {
    const causes: VoidReason[] = ['late', 'placed', 'postponed', 'missing', 'expired'];
    for (const cause of causes) {
      const ticket = bet('void', 10, [leg({ voidReason: cause })]);
      expect(refundToast([ticket])).toMatch(/^Devolvida: .+ · \+10 pts$/);
      expect(refundDetail(ticket)).toContain('10 pts devolvidos');
    }
    expect(refundToast([bet('void', 10, [leg({ voidReason: 'postponed' })])])).toBe(
      'Devolvida: o jogo foi adiado · +10 pts',
    );
    expect(refundToast([bet('void', 10, [leg({ voidReason: 'placed' })])])).toBe(
      'Devolvida: foi feita com o jogo a começar · +10 pts',
    );
  });

  it('only names a cause for a batch when every ticket shares it', () => {
    const late = bet('void', 10);
    const postponed = { ...bet('void', 5, [leg({ voidReason: 'postponed' })]), id: 'b-2' };
    expect(refundToast([late, late])).toBe('Devolvidas: chegou depois do apito · +20 pts');
    expect(refundToast([late, postponed])).toBe('2 apostas devolvidas · +15 pts');
  });

  it('keeps the cause when the server took a payout back', () => {
    const paid = bet('won', 18);
    expect(correctionToast(paid, -8)).toBe('Chegou depois do apito · −8 pts');
    expect(correctionToast(paid, 2)).toBe('Devolvida: chegou depois do apito · +2 pts');
    expect(correctionToast(paid, 0)).toBe('Devolvida: chegou depois do apito');
  });

  it('does not invent a cause the server never sent', () => {
    const unknown = bet('void', 10, [leg({ voidReason: undefined })]);
    expect(voidReasonOf(unknown)).toBeNull();
    expect(refundToast([unknown])).toBe('Devolvida: a perna não contou · +10 pts');
    expect(refundDetail(bet('won', 18))).toBeNull();
  });

  it('says which selection annulled a multiple and the odd it fell to', () => {
    const multiple: Bet = {
      ...bet('won', 30, [
        leg({ status: 'won', odds: 3 }),
        leg({ matchId: '402', status: 'void', voidReason: 'late', odds: 2 }),
      ]),
      type: 'multiple',
      odds: 6,
    };
    expect(partialVoidDetail(multiple)).toBe(
      '1 perna anulada · chegou depois do apito · odd 6,00 → 3,00',
    );

    // Two annulled selections keep their own wording, and both causes are named.
    const twoGone: Bet = {
      ...multiple,
      odds: 12,
      legs: [
        leg({ status: 'won', odds: 3 }),
        leg({ matchId: '402', status: 'void', voidReason: 'late', odds: 2 }),
        leg({ matchId: '403', status: 'void', voidReason: 'postponed', odds: 2 }),
      ],
    };
    expect(partialVoidDetail(twoGone)).toBe(
      '2 pernas anuladas · chegou depois do apito, o jogo foi adiado · odd 12,00 → 3,00',
    );
  });

  it('reads the re-pricing from the ticket when the legs no longer say why', () => {
    const repriced: Bet = {
      ...bet('won', 30, [
        leg({ status: 'won', odds: 3 }),
        leg({ matchId: '402', status: 'won', odds: 2 }),
      ]),
      type: 'multiple',
      odds: 6,
      reprice: { before: 6, after: 3, count: 1, causes: ['postponed'], at: 5 },
    };
    expect(partialVoidDetail(repriced)).toBe(
      '1 perna anulada · o jogo foi adiado · odd 6,00 → 3,00',
    );

    // While it is still open the card already says what it will pay.
    expect(openRepriceDetail({ ...repriced, status: 'pending' })).toBe(
      '1 perna anulada · o jogo foi adiado · odd 6,00 → 3,00',
    );
    expect(openRepriceDetail(repriced)).toBeNull();
  });

  it('has nothing to explain when the whole ticket was refunded or is still open', () => {
    expect(partialVoidDetail({ ...bet('void', 10), type: 'multiple' })).toBeNull();
    expect(
      partialVoidDetail({
        ...bet('pending', 0, [leg({ status: 'pending', odds: 2 }), leg({ status: 'void' })]),
        type: 'multiple',
      }),
    ).toBeNull();
    // A single has no combined odd to restate.
    expect(partialVoidDetail(bet('won', 18))).toBeNull();
  });
});
