import { beforeEach, describe, expect, it } from 'vitest';
import {
  RESCUE_POINTS,
  claimRescue,
  missionCount,
  noteMatchSeen,
  noteOddsRefresh,
  resetProgress,
} from './progress';
import type { Bet } from './wallet';

const TODAY = '2026-11-25';

function bet(overrides: Partial<Bet> = {}): Bet {
  return {
    id: 'b1',
    type: 'single',
    odds: 2,
    stake: 10,
    potential: 20,
    placedAt: Date.parse('2026-11-25T12:00:00Z'),
    status: 'pending',
    payout: 0,
    settledAt: null,
    finalScore: null,
    legs: [
      {
        matchId: 'm1',
        market: 'home',
        label: 'Casa',
        odds: 2,
        homeName: 'Arsenal',
        awayName: 'Chelsea',
        league: 'ING',
        kickoff: '2026-11-30T20:00:00Z',
        day: '2026-11-30',
        status: 'pending',
      },
    ],
    ...overrides,
  };
}

describe('missionCount', () => {
  it('counts bets placed today even when the match is on another day', () => {
    expect(missionCount('bets', [bet()], TODAY)).toBe(1);
  });

  it('ignores bets placed yesterday', () => {
    const yesterday = bet({ placedAt: Date.parse('2026-11-24T22:00:00Z') });
    expect(missionCount('bets', [yesterday, bet()], TODAY)).toBe(1);
  });

  it('counts wins settled today, not wins from other days', () => {
    const settledToday = bet({ status: 'won', settledAt: Date.parse('2026-11-25T21:00:00Z') });
    const settledYesterday = bet({ id: 'b2', status: 'won', settledAt: Date.parse('2026-11-24T21:00:00Z') });
    expect(missionCount('win', [settledToday, settledYesterday], TODAY)).toBe(1);
  });

  it('counts the leagues of the bets placed today only', () => {
    const other = bet({
      id: 'b2',
      legs: [
        {
          matchId: 'm2',
          market: 'away',
          label: 'Fora',
          odds: 2,
          homeName: 'Porto',
          awayName: 'Benfica',
          league: 'POR',
          kickoff: '2026-11-26T20:00:00Z',
          day: '2026-11-26',
          status: 'pending',
        },
      ],
    });
    const old = bet({ id: 'b3', placedAt: Date.parse('2026-11-20T12:00:00Z'), legs: [] });
    expect(missionCount('leagues', [bet(), other, old], TODAY)).toBe(2);
  });
});

describe('missions that need no stake', () => {
  beforeEach(() => resetProgress());

  it('counts distinct matches opened today', () => {
    noteMatchSeen('m1', TODAY);
    noteMatchSeen('m1', TODAY);
    noteMatchSeen('m2', TODAY);
    expect(missionCount('explore', [], TODAY)).toBe(2);
  });

  it('counts a manual odds refresh once', () => {
    noteOddsRefresh(TODAY);
    noteOddsRefresh(TODAY);
    expect(missionCount('refresh', [], TODAY)).toBe(1);
  });

  it('starts empty on a new day', () => {
    noteMatchSeen('m1', '2026-11-24');
    noteOddsRefresh('2026-11-24');
    expect(missionCount('explore', [], TODAY)).toBe(0);
    expect(missionCount('refresh', [], TODAY)).toBe(0);
  });
});

describe('rescue bankroll', () => {
  beforeEach(() => resetProgress());

  it('pays an empty bank once a day', () => {
    expect(claimRescue(0, TODAY)).toBe(RESCUE_POINTS);
    expect(claimRescue(0, TODAY)).toBeNull();
    expect(claimRescue(0, '2026-11-26')).toBe(RESCUE_POINTS);
  });

  it('leaves a bank that still has points alone', () => {
    expect(claimRescue(10, TODAY)).toBeNull();
    expect(claimRescue(0.5, TODAY)).toBeNull();
  });
});
