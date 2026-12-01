import { beforeEach, describe, expect, it } from 'vitest';
import { createBackup, restoreBackup } from './backup';
import { claimDailyBonus, getProgress, resetProgress } from './progress';
import type { Match } from './types';
import { START_BALANCE, getWallet, placeBets, resetWallet } from './wallet';

function match(): Match {
  return {
    id: 'm1',
    league: 'eng.1',
    leagueName: 'Premier League',
    leagueAbbr: 'ING',
    kickoff: '2026-11-24T20:00:00Z',
    day: '2026-11-24',
    state: 'pre',
    minute: 0,
    clockText: '',
    detail: '',
    home: { name: 'Arsenal', short: 'Arsenal', abbr: 'ARS', logo: null, score: null, form: null, id: '1' },
    away: { name: 'Chelsea', short: 'Chelsea', abbr: 'CHE', logo: null, score: null, form: null, id: '2' },
    venue: null,
    raw: { home: 2, draw: 3.4, away: 3.8, totalLine: 2.5, over: 1.9, under: 1.95, provider: 'test' },
  };
}

beforeEach(() => {
  localStorage.clear();
  resetWallet();
  resetProgress();
});

describe('backup', () => {
  it('restores the wallet and the progress it exported', () => {
    const fixture = match();
    placeBets('single', [{ match: fixture, market: 'home', odds: 2, label: 'Casa', stake: 25 }]);
    claimDailyBonus('2026-11-25');

    const text = createBackup(new Date('2026-11-25T18:00:00Z'));
    const before = getWallet();
    const progressBefore = getProgress();

    resetWallet();
    resetProgress();
    expect(getWallet().balance).toBe(START_BALANCE);

    const result = restoreBackup(text);
    expect(result.ok).toBe(true);
    expect(result.bets).toBe(1);
    expect(getWallet().balance).toBe(before.balance);
    expect(getWallet().bets[0].stake).toBe(25);
    expect(getProgress().lastBonus).toBe(progressBefore.lastBonus);
  });

  it('keeps the odds-por-confirmar mark through export and restore', () => {
    placeBets(
      'single',
      [{ match: match(), market: 'home', odds: 2, label: 'Casa', stake: 10 }],
      { unconfirmedOdds: true },
    );

    const text = createBackup();
    expect(text).toContain('"oddsUnconfirmed": true');

    resetWallet();
    expect(getWallet().bets).toHaveLength(0);

    expect(restoreBackup(text).ok).toBe(true);
    expect(getWallet().bets[0].oddsUnconfirmed).toBe(true);
  });

  it('rejects text that is not JSON', () => {
    const result = restoreBackup('not a backup');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('JSON');
  });

  it('rejects a backup from another app', () => {
    const result = restoreBackup(JSON.stringify({ app: 'other', wallet: getWallet() }));
    expect(result.ok).toBe(false);
  });

  it('rejects an invalid wallet without changing anything', () => {
    placeBets('single', [{ match: match(), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);
    const balance = getWallet().balance;
    const result = restoreBackup(
      JSON.stringify({ app: 'betbet', version: 1, wallet: { balance: -5, bets: [] } }),
    );
    expect(result.ok).toBe(false);
    expect(getWallet().balance).toBe(balance);
  });
});
