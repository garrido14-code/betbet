import { beforeEach, describe, expect, it } from 'vitest';
import type { Match } from './types';
import { isUnlistedLeg, retireUnlistedBets } from './retire';
import { getWallet, placeBets, resetWallet, START_BALANCE, type Leg } from './wallet';

function team(abbr: string) {
  return { name: abbr, short: abbr, abbr, logo: null, score: null, form: null, id: abbr };
}

function makeMatch(id: string, league: string, abbr: string): Match {
  return {
    id,
    league,
    leagueName: league,
    leagueAbbr: abbr,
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
  };
}

const pick = (match: Match) => ({
  match,
  market: 'home' as const,
  odds: 2,
  label: 'Casa',
  stake: 10,
});

const listed = makeMatch('m1', 'eng.1', 'ING');
const listed2 = makeMatch('m4', 'esp.1', 'ESP');
const removed = makeMatch('m2', 'sco.1', 'ESC');
const alsoRemoved = makeMatch('m3', 'wal.1', 'GAL');

beforeEach(() => {
  localStorage.clear();
  resetWallet();
});

describe('isUnlistedLeg', () => {
  const leg = (overrides: Partial<Leg>): Leg => ({
    matchId: 'm1',
    market: 'home',
    label: 'Casa',
    odds: 2,
    homeName: 'ARS',
    awayName: 'CHE',
    league: 'ING',
    kickoff: '2030-06-01T20:00:00Z',
    day: '2026-11-24',
    status: 'pending',
    ...overrides,
  });

  it('keeps a listed competition', () => {
    expect(isUnlistedLeg(leg({ leagueSlug: 'eng.1' }))).toBe(false);
  });

  it('keeps a Portuguese competition served by the second provider', () => {
    expect(isUnlistedLeg(leg({ league: 'POR2', leagueSlug: 'por.2' }))).toBe(false);
  });

  it('retires a competition that left the list', () => {
    expect(isUnlistedLeg(leg({ league: 'ESC', leagueSlug: 'sco.1' }))).toBe(true);
  });

  it('falls back to the abbreviation on a leg saved without a slug', () => {
    expect(isUnlistedLeg(leg({ league: 'ESC', leagueSlug: undefined }))).toBe(true);
    expect(isUnlistedLeg(leg({ league: 'ING', leagueSlug: undefined }))).toBe(false);
  });

  it('does not retire a leg with neither a slug nor an abbreviation', () => {
    expect(isUnlistedLeg(leg({ league: '', leagueSlug: undefined }))).toBe(false);
  });
});

describe('retireUnlistedBets', () => {
  it('annuls a single and returns its stake', () => {
    placeBets('single', [pick(removed)]);
    expect(getWallet().balance).toBe(START_BALANCE - 10);

    const changed = retireUnlistedBets();

    expect(changed).toHaveLength(1);
    expect(changed[0].status).toBe('void');
    expect(changed[0].payout).toBe(10);
    expect(changed[0].legs[0].voidReason).toBe('removed');
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('drops the removed leg from a multiple and keeps the rest', () => {
    placeBets('multiple', [pick(listed), pick(listed2), pick(removed)]);
    const before = getWallet().balance;

    const changed = retireUnlistedBets();

    expect(changed).toHaveLength(1);
    expect(changed[0].type).toBe('multiple');
    expect(changed[0].legs.filter((leg) => leg.status !== 'void')).toHaveLength(2);
    expect(changed[0].legs.find((leg) => leg.matchId === 'm2')?.voidReason).toBe('removed');
    expect(changed[0].odds).toBe(4);
    expect(changed[0].potential).toBe(40);
    expect(getWallet().balance).toBe(before);
  });

  it('turns a multiple with one surviving leg into a single', () => {
    placeBets('multiple', [pick(listed), pick(removed)]);
    const before = getWallet().balance;

    const changed = retireUnlistedBets();

    expect(changed).toHaveLength(1);
    expect(changed[0].type).toBe('single');
    expect(changed[0].legs).toHaveLength(1);
    expect(changed[0].legs[0].matchId).toBe('m1');
    expect(changed[0].odds).toBe(2);
    expect(changed[0].potential).toBe(20);
    expect(changed[0].reprice?.count).toBe(1);
    expect(getWallet().balance).toBe(before);
  });

  it('annuls a multiple when every leg left the list', () => {
    placeBets('multiple', [pick(removed), pick(alsoRemoved)]);

    const changed = retireUnlistedBets();

    expect(changed).toHaveLength(1);
    expect(changed[0].status).toBe('void');
    expect(changed[0].payout).toBe(10);
    expect(getWallet().balance).toBe(START_BALANCE);
  });

  it('leaves a ticket inside the list untouched and is idempotent', () => {
    placeBets('single', [pick(listed)]);
    expect(retireUnlistedBets()).toHaveLength(0);

    placeBets('single', [pick(removed)]);
    expect(retireUnlistedBets()).toHaveLength(1);
    expect(retireUnlistedBets()).toHaveLength(0);
  });
});
