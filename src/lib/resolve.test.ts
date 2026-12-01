import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAGUES } from './espn';
import { awaitingTargets, pendingTargets, resolveTargets } from './resolve';
import type { Match } from './types';
import type { Bet } from './wallet';

const { fetchLeagueDay } = vi.hoisted(() => ({ fetchLeagueDay: vi.fn() }));

vi.mock('./espn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./espn')>();
  return { ...actual, fetchLeagueDay };
});

const NOW = Date.parse('2026-11-25T12:00:00Z');

function match(state: Match['state'], id = 'm1'): Match {
  return {
    id,
    league: 'eng.1',
    leagueName: 'Premier League',
    leagueAbbr: 'ING',
    kickoff: '2026-11-24T20:00:00Z',
    day: '2026-11-24',
    state,
    minute: 0,
    clockText: '',
    detail: '',
    home: { name: 'Arsenal', short: 'Arsenal', abbr: 'ARS', logo: null, score: null, form: null, id: '1' },
    away: { name: 'Chelsea', short: 'Chelsea', abbr: 'CHE', logo: null, score: null, form: null, id: '2' },
    venue: null,
    raw: { home: 2, draw: 3.4, away: 3.8, totalLine: 2.5, over: 1.9, under: 1.95, provider: 'test' },
  };
}

function bet(overrides: Partial<Bet> = {}, legOverrides: Partial<Bet['legs'][number]> = {}): Bet {
  return {
    id: 'b1',
    type: 'single',
    odds: 2,
    stake: 10,
    potential: 20,
    placedAt: NOW,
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
        leagueSlug: 'eng.1',
        kickoff: '2026-11-24T20:00:00Z',
        day: '2026-11-24',
        status: 'pending',
        ...legOverrides,
      },
    ],
    ...overrides,
  };
}

describe('awaitingTargets', () => {
  it('targets a pending leg whose match is no longer in the feed', () => {
    const targets = awaitingTargets([bet()], new Map(), NOW);
    expect(targets).toEqual([{ id: 'm1', slug: 'eng.1', date: '2026-11-24' }]);
  });

  it('skips legs covered by a finished match', () => {
    expect(awaitingTargets([bet()], new Map([['m1', match('post')]]), NOW)).toHaveLength(0);
  });

  it('still targets legs whose loaded match is only scheduled', () => {
    expect(awaitingTargets([bet()], new Map([['m1', match('pre')]]), NOW)).toHaveLength(1);
  });

  it('uses the same finish window as the "A confirmar" badge', () => {
    const at = (minutes: number) => Date.parse('2026-11-24T20:00:00Z') + minutes * 60 * 1000;
    expect(awaitingTargets([bet()], new Map(), at(140))).toHaveLength(0);
    expect(awaitingTargets([bet()], new Map(), at(160))).toHaveLength(1);
  });

  it('waits until the match could have finished', () => {
    const early = Date.parse('2026-11-24T21:00:00Z');
    expect(awaitingTargets([bet()], new Map(), early)).toHaveLength(0);
  });

  it('falls back to the league abbreviation when the slug is missing', () => {
    const targets = awaitingTargets([bet({}, { leagueSlug: undefined })], new Map(), NOW);
    expect(targets[0].slug).toBe('eng.1');
  });

  it('ignores settled bets, settled legs and unknown leagues', () => {
    expect(awaitingTargets([bet({ status: 'won' })], new Map(), NOW)).toHaveLength(0);
    expect(awaitingTargets([bet({}, { status: 'won' })], new Map(), NOW)).toHaveLength(0);
    expect(awaitingTargets([bet({}, { league: 'XXX', leagueSlug: undefined })], new Map(), NOW)).toHaveLength(0);
  });

  it('asks for each match only once', () => {
    const duplicate = bet({ id: 'b2' });
    expect(awaitingTargets([bet(), duplicate], new Map(), NOW)).toHaveLength(1);
  });
});

describe('pendingTargets', () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

  it('catches a match that ended minutes ago, which the background pass waits on', () => {
    const kickoff = minutesAgo(30);
    const fresh = bet({}, { kickoff, day: kickoff.slice(0, 10) });

    expect(awaitingTargets([fresh], new Map())).toHaveLength(0);
    expect(pendingTargets([fresh], new Map())).toEqual([{ id: 'm1', slug: 'eng.1', date: kickoff.slice(0, 10) }]);
  });

  it('still asks for old legs the window no longer covers', () => {
    expect(pendingTargets([bet()], new Map())).toEqual([{ id: 'm1', slug: 'eng.1', date: '2026-11-24' }]);
  });

  it('leaves out legs the feed already closed and anything settled', () => {
    expect(pendingTargets([bet()], new Map([['m1', match('post')]]))).toHaveLength(0);
    expect(pendingTargets([bet({ status: 'won' })], new Map())).toHaveLength(0);
    expect(pendingTargets([bet({}, { status: 'won' })], new Map())).toHaveLength(0);
  });

  it('fetches one scoreboard for a leg that ended minutes ago and returns its result', async () => {
    fetchLeagueDay.mockReset();
    fetchLeagueDay.mockResolvedValue([match('post', 'm1')]);
    const kickoff = minutesAgo(30);
    const fresh = bet({}, { kickoff, day: kickoff.slice(0, 10) });

    const out = await resolveTargets(pendingTargets([fresh], new Map()), undefined, 40);

    expect(fetchLeagueDay).toHaveBeenCalledTimes(1);
    expect(fetchLeagueDay.mock.calls[0][0].slug).toBe('eng.1');
    expect(out.map((m) => m.id)).toEqual(['m1']);
  });
});

describe('resolveTargets', () => {
  const found = (id: string) => match('post', id);

  beforeEach(() => {
    fetchLeagueDay.mockReset();
  });

  it('asks once per league/day and returns only the matches it was looking for', async () => {
    fetchLeagueDay.mockImplementation((league: { slug: string }) =>
      Promise.resolve(
        league.slug === 'eng.1' ? [found('m1'), found('m2'), found('other')] : [found('m3')],
      ),
    );

    const out = await resolveTargets([
      { id: 'm1', slug: 'eng.1', date: '2026-11-24' },
      { id: 'm2', slug: 'eng.1', date: '2026-11-24' },
      { id: 'm3', slug: 'esp.1', date: '2026-11-24' },
    ]);

    expect(fetchLeagueDay).toHaveBeenCalledTimes(2);
    expect(fetchLeagueDay.mock.calls.map((call) => [call[0].slug, call[1]])).toEqual([
      ['eng.1', '20261124'],
      ['esp.1', '20261124'],
    ]);
    expect(out.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('keeps the same league apart on different days', async () => {
    fetchLeagueDay.mockResolvedValue([]);

    await resolveTargets([
      { id: 'm1', slug: 'eng.1', date: '2026-11-24' },
      { id: 'm2', slug: 'eng.1', date: '2026-11-25' },
    ]);

    expect(fetchLeagueDay.mock.calls.map((call) => call[1])).toEqual(['20261124', '20261125']);
  });

  it('caps a pass at 8 scoreboards', async () => {
    fetchLeagueDay.mockResolvedValue([]);

    const targets = LEAGUES.slice(0, 10).map((league, index) => ({
      id: `m${index}`,
      slug: league.slug,
      date: '2026-11-24',
    }));
    expect(targets).toHaveLength(10);

    await resolveTargets(targets);

    expect(fetchLeagueDay).toHaveBeenCalledTimes(8);
  });

  it('follows as many scoreboards as a manual check allows', async () => {
    fetchLeagueDay.mockResolvedValue([]);

    const targets = LEAGUES.slice(0, 10).map((league, index) => ({
      id: `m${index}`,
      slug: league.slug,
      date: '2026-11-24',
    }));

    await resolveTargets(targets, undefined, 3);

    expect(fetchLeagueDay).toHaveBeenCalledTimes(3);
  });

  it('keeps the results of the scoreboards that answered when one fails', async () => {
    const ids: Record<string, string> = { 'eng.1': 'm1', 'ita.1': 'm3' };
    fetchLeagueDay.mockImplementation((league: { slug: string }) =>
      league.slug === 'esp.1' ? Promise.reject(new Error('offline')) : Promise.resolve([found(ids[league.slug])]),
    );

    const out = await resolveTargets([
      { id: 'm1', slug: 'eng.1', date: '2026-11-24' },
      { id: 'm2', slug: 'esp.1', date: '2026-11-24' },
      { id: 'm3', slug: 'ita.1', date: '2026-11-24' },
    ]);

    expect(fetchLeagueDay).toHaveBeenCalledTimes(3);
    expect(out.map((m) => m.id)).toEqual(['m1', 'm3']);
  });

  it('returns nothing when every scoreboard fails', async () => {
    fetchLeagueDay.mockRejectedValue(new Error('offline'));

    await expect(
      resolveTargets([
        { id: 'm1', slug: 'eng.1', date: '2026-11-24' },
        { id: 'm2', slug: 'esp.1', date: '2026-11-24' },
      ]),
    ).resolves.toEqual([]);
  });

  it('does not spend a request on a league it does not know', async () => {
    fetchLeagueDay.mockResolvedValue([]);

    await resolveTargets([{ id: 'm1', slug: 'unknown.9', date: '2026-11-24' }]);

    expect(fetchLeagueDay).not.toHaveBeenCalled();
  });
});
