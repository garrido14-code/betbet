import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Match } from './types';
import { observeServerNow, resetClock } from './clock';
import {
  START_BALANCE,
  adoptWallet,
  applyVoidCorrections,
  awaitingResult,
  cashOut,
  cashOutOffer,
  combinedOdds,
  getWallet,
  placeBets,
  resetWallet,
  settleMatches,
  validateWallet,
  walletSnapshot,
  wins,
  type Bet,
} from './wallet';

function team(abbr: string) {
  return { name: abbr, short: abbr, abbr, logo: null, score: null, form: null, id: abbr };
}

function makeMatch(id: string, overrides: Partial<Match> = {}): Match {
  return {
    id,
    league: 'eng.1',
    leagueName: 'Premier League',
    leagueAbbr: 'ING',
    kickoff: '2030-06-01T20:00:00Z',
    day: '2026-11-24',
    state: 'pre',
    minute: 0,
    clockText: '',
    detail: '',
    home: team('ARS'),
    away: team('CHE'),
    venue: null,
    raw: { home: 2, draw: 3.4, away: 3.8, totalLine: 2.5, over: 1.9, under: 1.95, provider: 'test' },
    ...overrides,
  };
}

function finalMatch(id: string, goalsHome: number, goalsAway: number): Match {
  const match = makeMatch(id, { state: 'post', minute: 90 });
  return {
    ...match,
    home: { ...match.home, score: goalsHome },
    away: { ...match.away, score: goalsAway },
  };
}

const pick = (match: Match, stake = 10, market: 'home' | 'away' = 'home') => ({
  match,
  market,
  odds: 2,
  label: market,
  stake,
});

beforeEach(() => {
  localStorage.clear();
  resetWallet();
});

describe('wins', () => {
  it.each([
    ['home', 2, 1, true],
    ['home', 1, 1, false],
    ['draw', 1, 1, true],
    ['draw', 2, 1, false],
    ['away', 0, 3, true],
    ['away', 2, 2, false],
    ['over25', 2, 1, true],
    ['over25', 1, 1, false],
    ['under25', 1, 1, true],
    ['under25', 2, 1, false],
    ['btts', 1, 1, true],
    ['btts', 2, 0, false],
    ['bttsNo', 2, 0, true],
    ['bttsNo', 1, 1, false],
    ['dc1x', 2, 1, true],
    ['dc1x', 0, 1, false],
    ['dcx2', 1, 1, true],
    ['dcx2', 2, 1, false],
    ['dc12', 2, 1, true],
    ['dc12', 1, 1, false],
    ['hcpHome', 2, 0, true],
    ['hcpHome', 2, 1, false],
    ['hcpAway', 2, 1, true],
    ['hcpAway', 3, 0, false],
    ['homeOver15', 2, 0, true],
    ['homeOver15', 1, 0, false],
    ['awayOver15', 0, 2, true],
    ['awayOver15', 0, 1, false],
  ] as const)('%s %i-%i → %s', (market, goalsHome, goalsAway, expected) => {
    expect(wins(market, goalsHome, goalsAway)).toBe(expected);
  });
});

describe('placeBets', () => {
  afterEach(() => {
    resetClock();
    vi.useRealTimers();
  });

  it('rejects an empty slip', () => {
    expect(placeBets('single', []).ok).toBe(false);
  });

  it('rejects a zero stake', () => {
    const result = placeBets('single', [pick(makeMatch('m1'), 0)]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Define um valor por aposta');
  });

  it('rejects a multiple with one selection', () => {
    expect(placeBets('multiple', [pick(makeMatch('m1'))]).ok).toBe(false);
  });

  it('rejects two selections from the same match', () => {
    const match = makeMatch('m1');
    const result = placeBets('multiple', [pick(match), pick(match, 10, 'away')]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Seleções do mesmo jogo não podem combinar');
  });

  it('refuses a pick on a match that has already kicked off', () => {
    const started = makeMatch('m1', { kickoff: '2020-02-01T20:00:00Z' });
    const result = placeBets('single', [pick(started, 10)]);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/já começou/);
    expect(getWallet().bets).toHaveLength(0);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('refuses a multiple with any leg that has already started', () => {
    const result = placeBets('multiple', [
      pick(makeMatch('m1')),
      pick(makeMatch('m2', { kickoff: '2020-02-01T20:00:00Z' })),
    ]);
    expect(result.ok).toBe(false);
    expect(getWallet().bets).toHaveLength(0);
  });

  it('refuses a pick by the referee clock when this phone is running behind', () => {
    vi.useFakeTimers();
    // The phone still has two minutes to go; the referee says the match is on.
    vi.setSystemTime(new Date('2030-06-01T19:58:00Z'));
    observeServerNow(Date.parse('2030-06-01T20:01:00Z'));

    const result = placeBets('single', [pick(makeMatch('m1'), 10)]);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/já começou/);
    expect(getWallet().bets).toHaveLength(0);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('rejects a stake above the balance', () => {
    const result = placeBets('single', [pick(makeMatch('m1'), START_BALANCE + 1)]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Pontos insuficientes');
  });

  it('takes the stake out of the balance and keeps the bet pending', () => {
    const result = placeBets('single', [pick(makeMatch('m1'), 10)]);
    expect(result.ok).toBe(true);
    const wallet = getWallet();
    expect(wallet.balance).toBe(START_BALANCE - 10);
    expect(wallet.bets).toHaveLength(1);
    expect(wallet.bets[0].status).toBe('pending');
    expect(wallet.bets[0].potential).toBe(20);
  });

  it('remembers a bet accepted with unconfirmed odds', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)], { unconfirmedOdds: true });
    expect(getWallet().bets[0].oddsUnconfirmed).toBe(true);
  });

  it('leaves the flag off a bet the feed confirmed', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    expect(getWallet().bets[0].oddsUnconfirmed).toBeUndefined();
  });

  it('multiplies the odds of a multiple', () => {
    expect(combinedOdds([pick(makeMatch('m1')), pick(makeMatch('m2')), pick(makeMatch('m3'))])).toBe(8);
    const result = placeBets('multiple', [pick(makeMatch('m1')), pick(makeMatch('m2'))]);
    expect(result.combined).toBe(4);
    expect(getWallet().balance).toBe(START_BALANCE - 10);
  });
});

describe('settleMatches', () => {
  it('pays a winning single', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const settled = settleMatches([finalMatch('m1', 2, 1)]);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('won');
    expect(settled[0].payout).toBe(20);
    expect(settled[0].finalScore).toBe('2–1');
    expect(getWallet().balance).toBe(START_BALANCE + 10);
  });

  it('voids a losing single without paying', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const settled = settleMatches([finalMatch('m1', 0, 2)]);
    expect(settled[0].status).toBe('lost');
    expect(settled[0].payout).toBe(0);
    expect(getWallet().balance).toBe(START_BALANCE - 10);
  });

  it('keeps the reason the server gave for an annulled leg', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const settled = settleMatches([], ['m1'], new Map([['m1', 'late' as const]]));
    expect(settled[0].status).toBe('void');
    expect(settled[0].payout).toBe(10);
    expect(settled[0].legs[0].voidReason).toBe('late');
    // Without a reason nothing is invented: the leg is annulled all the same.
    expect(settleMatches([], ['m1'])).toHaveLength(0);
  });

  it('keeps the odd before and after when a selection is annulled', () => {
    placeBets('multiple', [pick(makeMatch('m1')), pick(makeMatch('m2'))]);

    // Still open: the ticket already says what it will pay now.
    settleMatches([], ['m2'], new Map([['m2', 'postponed' as const]]));
    const open = getWallet().bets[0];
    expect(open.status).toBe('pending');
    expect(open.reprice).toMatchObject({ before: 4, after: 2, count: 1, causes: ['postponed'] });

    const settled = settleMatches([finalMatch('m1', 2, 0)]);
    expect(settled[0].status).toBe('won');
    expect(settled[0].payout).toBe(20);
    // The accepted odd never moves; the record keeps both numbers.
    expect(settled[0].odds).toBe(4);
    expect(settled[0].reprice).toMatchObject({ before: 4, after: 2, causes: ['postponed'] });

    // Stored with the ticket, so opening the app days later still explains it.
    const stored = JSON.parse(localStorage.getItem('betbet.wallet.v1') ?? '{}');
    expect(stored.bets[0].reprice).toMatchObject({ before: 4, after: 2, causes: ['postponed'] });
  });

  it('leaves bets alone while the match is still playing', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const live = makeMatch('m1', { state: 'in', minute: 60 });
    expect(settleMatches([live])).toHaveLength(0);
    expect(getWallet().bets[0].status).toBe('pending');
  });

  it('ignores a match that is not loaded at all', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    expect(settleMatches([finalMatch('other', 2, 1)])).toHaveLength(0);
    expect(getWallet().bets[0].status).toBe('pending');
  });

  it('loses a multiple as soon as one leg fails', () => {
    placeBets('multiple', [pick(makeMatch('m1')), pick(makeMatch('m2'))]);
    const settled = settleMatches([finalMatch('m1', 0, 1)]);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('lost');
    expect(getWallet().balance).toBe(START_BALANCE - 10);
  });

  it('pays a multiple when every leg wins', () => {
    placeBets('multiple', [pick(makeMatch('m1')), pick(makeMatch('m2'))]);
    settleMatches([finalMatch('m1', 2, 0)]);
    expect(getWallet().bets[0].status).toBe('pending');
    const settled = settleMatches([finalMatch('m1', 2, 0), finalMatch('m2', 3, 1)]);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('won');
    expect(settled[0].payout).toBe(40);
    expect(getWallet().balance).toBe(START_BALANCE + 30);
  });
});

describe('bets placed after kick-off', () => {
  const started = '2020-02-01T20:00:00Z';
  const startedAt = Date.parse(started);
  const later = '2030-06-01T20:00:00Z';

  /** A pending ticket the old build accepted while the match was on. */
  function staleBet(legs: Array<[string, string]>, placedAt = startedAt + 10 * 60 * 1000): Bet {
    const odds = 2 ** legs.length;
    return {
      id: 'b-late',
      type: legs.length === 1 ? 'single' : 'multiple',
      legs: legs.map(([matchId, kickoff]) => ({
        matchId,
        market: 'home',
        label: 'Casa',
        odds: 2,
        homeName: 'ARS',
        awayName: 'CHE',
        league: 'ING',
        kickoff,
        day: '2026-11-24',
        status: 'pending',
      })),
      odds,
      stake: 10,
      potential: 10 * odds,
      placedAt,
      status: 'pending',
      payout: 0,
      settledAt: null,
      finalScore: null,
    };
  }

  const hold = (bet: Bet) => adoptWallet({ ...walletSnapshot(), balance: START_BALANCE - 10, bets: [bet] });

  it('refunds a single placed while its match was already on, and pays nothing', () => {
    hold(staleBet([['m1', started]]));
    const settled = settleMatches([finalMatch('m1', 2, 1)]);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('void');
    expect(settled[0].payout).toBe(10);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('refunds the whole multiple when only one leg had started', () => {
    hold(staleBet([['m1', started], ['m2', later]]));
    const settled = settleMatches([finalMatch('m1', 2, 1)]);
    expect(settled).toHaveLength(1);
    expect(settled[0].status).toBe('void');
    expect(settled[0].payout).toBe(10);
    expect(settled[0].legs.map((leg) => leg.status)).toEqual(['void', 'void']);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('still pays a bet placed minutes before kick-off', () => {
    hold(staleBet([['m1', started]], startedAt - 60_000));
    const settled = settleMatches([finalMatch('m1', 2, 1)]);
    expect(settled[0].status).toBe('won');
    expect(getWallet().balance).toBe(START_BALANCE + 10);
  });

  it('never quotes a cash-out for one of these tickets', () => {
    const match = finalMatch('m1', 2, 1);
    expect(cashOutOffer(staleBet([['m1', started]]), new Map([[match.id, match]]))).toBeNull();
  });
});

describe('cash out', () => {
  const offers = (match: Match) => new Map([[match.id, match]]);

  it('offers 90% of the fair value before kick-off', () => {
    const match = makeMatch('m1');
    placeBets('single', [pick(match, 10)]);
    const bet = getWallet().bets[0];
    expect(cashOutOffer(bet, offers(match))).toBe(9);
  });

  it('credits the offer and closes the bet', () => {
    const match = makeMatch('m1');
    placeBets('single', [pick(match, 10)]);
    const bet = getWallet().bets[0];
    const result = cashOut(bet.id, offers(match));
    expect(result.ok).toBe(true);
    expect(result.value).toBe(9);
    const wallet = getWallet();
    expect(wallet.balance).toBe(START_BALANCE - 1);
    expect(wallet.bets[0].status).toBe('cashed');
    expect(wallet.bets[0].payout).toBe(9);
    expect(wallet.bets[0].settledAt).not.toBeNull();
  });

  it('has no offer for a bet that already lost', () => {
    const match = makeMatch('m1');
    placeBets('single', [pick(match, 10)]);
    settleMatches([finalMatch('m1', 0, 1)]);
    expect(cashOutOffer(getWallet().bets[0], offers(match))).toBeNull();
  });

  it('has no offer once the bet is already closed', () => {
    const match = makeMatch('m1');
    placeBets('single', [pick(match, 10)]);
    const bet = getWallet().bets[0];
    cashOut(bet.id, offers(match));
    expect(cashOutOffer(getWallet().bets[0], offers(match))).toBeNull();
  });

  it('still prices a multiple whose first leg already won', () => {
    const first = makeMatch('m1');
    const second = makeMatch('m2');
    placeBets('multiple', [pick(first), pick(second)]);
    settleMatches([finalMatch('m1', 2, 1)]);

    const inPlay: Match = {
      ...makeMatch('m2', { state: 'in', minute: 10 }),
      home: { ...second.home, score: 1 },
      away: { ...second.away, score: 0 },
    };
    const bet = getWallet().bets[0];
    expect(bet.status).toBe('pending');
    expect(bet.legs[0].status).toBe('won');

    const offer = cashOutOffer(bet, new Map([
      ['m1', finalMatch('m1', 2, 1)],
      ['m2', inPlay],
    ]));
    expect(offer).not.toBeNull();
    expect(offer as number).toBeGreaterThan(0);
  });

  it('has no offer once the outcome is decided on the pitch', () => {
    // The ticket is placed before the whistle; the offer is asked for with the
    // match's in-play version, which is when the outcome is already settled.
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const decided: Match = {
      ...makeMatch('m1', { state: 'in', minute: 70 }),
      home: { ...makeMatch('m1').home, score: 3 },
      away: { ...makeMatch('m1').away, score: 0 },
    };
    expect(cashOutOffer(getWallet().bets[0], offers(decided))).toBeNull();
  });
});

describe('awaitingResult', () => {
  it('flags a bet whose match should already be over', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const bet = getWallet().bets[0];
    expect(awaitingResult(bet, Date.parse('2030-06-01T23:30:00Z'))).toBe(true);
  });

  it('does not flag a bet that kicked off recently', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const bet = getWallet().bets[0];
    expect(awaitingResult(bet, Date.parse('2030-06-01T20:30:00Z'))).toBe(false);
  });

  it('does not flag a settled bet', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    settleMatches([finalMatch('m1', 1, 0)]);
    expect(awaitingResult(getWallet().bets[0], Date.parse('2027-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('validateWallet', () => {
  it('accepts a wallet taken from the app', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    const copy = validateWallet(JSON.parse(JSON.stringify(walletSnapshot())));
    expect(copy).not.toBeNull();
    expect(copy!.balance).toBe(START_BALANCE - 10);
    expect(copy!.bets).toHaveLength(1);
  });

  it('rejects impossible balances and shapes', () => {
    expect(validateWallet({ balance: -1, bets: [] })).toBeNull();
    expect(validateWallet({ balance: 100, bets: 'nope' })).toBeNull();
    expect(validateWallet({ balance: 100, bets: [{}] })).toBeNull();
    expect(validateWallet(null)).toBeNull();
  });
});

describe('server corrections', () => {
  it('turns a ticket the phone had paid into a refund and takes the payout back', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    settleMatches([finalMatch('m1', 2, 1)]);
    expect(getWallet().balance).toBe(START_BALANCE + 10);

    const corrected = applyVoidCorrections(['m1']);
    expect(corrected).toHaveLength(1);

    const bet = getWallet().bets[0];
    expect(bet.status).toBe('void');
    expect(bet.payout).toBe(10);
    expect(bet.legs.map((leg) => leg.status)).toEqual(['void']);
    expect(bet.adjustment).toBe(-10);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('changes nothing the second time the same verdict arrives', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    settleMatches([finalMatch('m1', 2, 1)]);
    applyVoidCorrections(['m1']);

    expect(applyVoidCorrections(['m1'])).toHaveLength(0);
    expect(getWallet().balance).toBe(START_BALANCE);
    expect(getWallet().bets[0].adjustment).toBe(-10);
  });

  it('credits the refund of a ticket that had lost, so card and balance agree', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    settleMatches([finalMatch('m1', 0, 1)]);
    expect(getWallet().balance).toBe(START_BALANCE - 10);

    const corrected = applyVoidCorrections(['m1']);
    expect(corrected[0].status).toBe('void');
    expect(corrected[0].payout).toBe(10);
    expect(corrected[0].adjustment).toBe(10);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('re-prices a multiple at the legs that survived the annulment', () => {
    placeBets('multiple', [pick(makeMatch('m1')), pick(makeMatch('m2'))]);
    settleMatches([finalMatch('m1', 2, 0), finalMatch('m2', 1, 0)]);
    expect(getWallet().bets[0].payout).toBe(40);
    expect(getWallet().balance).toBe(START_BALANCE + 30);

    const corrected = applyVoidCorrections(['m2']);
    expect(corrected[0].status).toBe('won');
    expect(corrected[0].payout).toBe(20);
    expect(corrected[0].adjustment).toBe(-20);
    expect(getWallet().bets[0].legs.map((leg) => leg.status)).toEqual(['won', 'void']);
    expect(getWallet().balance).toBe(START_BALANCE + 10);
  });

  it('keeps the annulment on the ticket after a server correction', () => {
    placeBets('multiple', [pick(makeMatch('m1')), pick(makeMatch('m2'))]);
    settleMatches([finalMatch('m1', 2, 0), finalMatch('m2', 1, 0)]);

    applyVoidCorrections(['m2'], new Map([['m2', 'late' as const]]));
    const bet = getWallet().bets[0];
    expect(bet.reprice).toMatchObject({ before: 4, after: 2, count: 1, causes: ['late'] });
    expect(bet.odds).toBe(4);

    // The same verdict again changes nothing, and never loses the cause.
    applyVoidCorrections(['m2']);
    expect(getWallet().bets[0].reprice).toMatchObject({ before: 4, after: 2, causes: ['late'] });
  });

  it('leaves a pending ticket for the normal settlement', () => {
    placeBets('single', [pick(makeMatch('m1'), 10)]);
    expect(applyVoidCorrections(['m1'])).toHaveLength(0);
    expect(getWallet().bets[0].status).toBe('pending');
  });
});
