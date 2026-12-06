import { describe, expect, it } from 'vitest';
import {
  dayState,
  fixturesOn,
  latestResults,
  leagueFor,
  leaguesOn,
  listed,
  splitFixtures,
} from './filters';
import type { Match } from './types';

const TODAY = '2026-12-05';
const TOMORROW = '2026-12-06';

function match(over: Partial<Match> = {}): Match {
  return {
    id: 'm1',
    league: 'por.1',
    leagueName: 'Liga Portugal',
    leagueAbbr: 'POR',
    kickoff: '2026-12-05T20:00:00Z',
    day: TODAY,
    state: 'pre',
    minute: 0,
    clockText: '',
    detail: '',
    home: { name: 'A', short: 'A', abbr: 'A', logo: null, score: null, form: null, id: 'a' },
    away: { name: 'B', short: 'B', abbr: 'B', logo: null, score: null, form: null, id: 'b' },
    venue: null,
    raw: null,
    ...over,
  };
}

describe('listed', () => {
  const priced = {
    home: 2.1,
    draw: 3.2,
    away: 3.4,
    totalLine: 2.5,
    over: 1.9,
    under: 1.9,
    provider: 'ESPN BET',
  };

  it('keeps a finished fixture after the feed drops its prices', () => {
    expect(listed(match({ state: 'post', raw: null }))).toBe(true);
  });

  it('keeps a priced fixture before kick-off', () => {
    expect(listed(match({ raw: priced }))).toBe(true);
  });

  it('keeps a match being played even when the feed has no prices for it', () => {
    expect(listed(match({ state: 'in', raw: null }))).toBe(true);
  });

  it('leaves out a fixture still to start that has no market', () => {
    expect(listed(match({ state: 'pre', raw: null }))).toBe(false);
  });
});

describe('latestResults', () => {
  const early = match({ id: 'early', state: 'post', kickoff: '2026-12-05T13:00:00Z' });
  const late = match({ id: 'late', state: 'post', kickoff: '2026-12-05T21:00:00Z' });
  const mid = match({ id: 'mid', state: 'post', kickoff: '2026-12-05T17:00:00Z' });

  it('puts the most recent result first', () => {
    expect(latestResults([early, late, mid]).map((m) => m.id)).toEqual(['late', 'mid', 'early']);
  });

  it('shows only as many as asked, keeping the latest', () => {
    expect(latestResults([early, late, mid], 2).map((m) => m.id)).toEqual(['late', 'mid']);
  });

  it('leaves the list it was given untouched', () => {
    const list = [early, late];
    latestResults(list);
    expect(list.map((m) => m.id)).toEqual(['early', 'late']);
  });
});

describe('splitFixtures', () => {
  it('puts what has not started above what has finished', () => {
    const list = [
      match({ id: 'done', state: 'post' }),
      match({ id: 'later', state: 'pre' }),
      match({ id: 'now', state: 'in' }),
    ];
    const { upcoming, unplayed, finished } = splitFixtures(list);
    expect(upcoming.map((m) => m.id)).toEqual(['later']);
    expect(finished.map((m) => m.id)).toEqual(['done']);
    expect(unplayed).toHaveLength(0);
  });

  it('leaves a match being played out of every list', () => {
    const { upcoming, unplayed, finished } = splitFixtures([match({ state: 'in' })]);
    expect(upcoming).toHaveLength(0);
    expect(unplayed).toHaveLength(0);
    expect(finished).toHaveLength(0);
  });

  it('keeps a fixture that was never played out of the results', () => {
    const postponed = match({ id: 'pp', state: 'post', postponed: true, detail: 'Postponed' });
    const { upcoming, unplayed, finished } = splitFixtures([postponed, match({ id: 'done', state: 'post' })]);
    expect(unplayed.map((m) => m.id)).toEqual(['pp']);
    expect(finished.map((m) => m.id)).toEqual(['done']);
    expect(upcoming).toHaveLength(0);
  });
});

describe('fixturesOn', () => {
  it('keeps only the fixtures of the day on screen', () => {
    const list = [match(), match({ id: 'm2', day: TOMORROW })];
    expect(fixturesOn(list, TODAY).map((m) => m.id)).toEqual(['m1']);
  });

  it('shows nothing while the day is unknown', () => {
    expect(fixturesOn([match()], '')).toEqual([]);
  });
});

describe('leaguesOn', () => {
  it('lists only the competitions playing that day, in chip order', () => {
    const list = [match({ league: 'eng.1' }), match({ id: 'm2', league: 'por.1' })];
    expect(leaguesOn(list).map((l) => l.slug)).toEqual(['por.1', 'eng.1']);
  });

  it('ignores a competition the chips cannot name', () => {
    expect(leaguesOn([match({ league: 'x.y' })])).toEqual([]);
  });
});

describe('leagueFor', () => {
  it('keeps a league that plays the day', () => {
    expect(leagueFor('eng.1', [match({ league: 'eng.1' })])).toBe('eng.1');
  });

  it('drops a league chosen on another day', () => {
    expect(leagueFor('eng.1', [match({ league: 'por.1' })])).toBeNull();
  });

  it('keeps the choice while the day is still arriving', () => {
    expect(leagueFor('eng.1', [], true)).toBe('eng.1');
    expect(leagueFor('eng.1', [], false)).toBeNull();
  });

  it('has no filter when nothing is chosen', () => {
    expect(leagueFor(null, [match({ league: 'eng.1' })])).toBeNull();
  });
});

describe('dayState', () => {
  const idle = { day: '', loading: false, failed: false };

  it('is loading before the day has ever answered', () => {
    expect(dayState(TODAY, idle, false, 0)).toBe('loading');
  });

  it('is loading while the app is still booting', () => {
    expect(dayState(TODAY, idle, true, 0, true)).toBe('loading');
  });

  it('stays loading while a retry is in flight, even after a failure', () => {
    expect(dayState(TODAY, { day: TODAY, loading: true, failed: true }, false, 0)).toBe('loading');
  });

  it('ignores a loading left behind by an abandoned fetch once the day answered', () => {
    expect(dayState(TODAY, { day: TODAY, loading: true, failed: false }, true, 0)).toBe('empty');
  });

  it('names a failure that left nothing to show', () => {
    expect(dayState(TODAY, { day: TODAY, loading: false, failed: true }, true, 0)).toBe('failed');
  });

  it('only says empty when the day answered with nothing', () => {
    expect(dayState(TODAY, { day: TODAY, loading: false, failed: false }, true, 0)).toBe('empty');
  });

  it('shows fixtures over both the skeleton and the failure', () => {
    expect(dayState(TODAY, { day: TODAY, loading: true, failed: false }, true, 3)).toBe('ready');
    expect(dayState(TODAY, { day: TODAY, loading: false, failed: true }, true, 1)).toBe('ready');
  });
});
