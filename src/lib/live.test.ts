import { describe, expect, it } from 'vitest';
import type { Match } from './types';
import { clearMarks, scoreKey, scoredSince } from './live';

function match(over: Partial<Match> = {}): Match {
  return {
    id: 'm1',
    league: 'por.1',
    leagueName: 'Liga Portugal',
    leagueAbbr: 'POR',
    kickoff: '2026-12-05T20:00:00Z',
    day: '2026-12-05',
    state: 'in',
    minute: 63,
    clockText: "63'",
    detail: '',
    home: { name: 'A', short: 'A', abbr: 'A', logo: null, score: 1, form: null, id: 'a' },
    away: { name: 'B', short: 'B', abbr: 'B', logo: null, score: 1, form: null, id: 'b' },
    venue: null,
    raw: null,
    ...over,
  };
}

const withScore = (home: number | null, away: number | null, over: Partial<Match> = {}) =>
  match({
    home: { name: 'A', short: 'A', abbr: 'A', logo: null, score: home, form: null, id: 'a' },
    away: { name: 'B', short: 'B', abbr: 'B', logo: null, score: away, form: null, id: 'b' },
    ...over,
  });

describe('scoreKey', () => {
  it('reads a missing score as nil', () => {
    expect(scoreKey(withScore(null, null))).toBe('0:0');
    expect(scoreKey(withScore(2, null))).toBe('2:0');
  });
});

describe('scoredSince', () => {
  it('announces a goal when a side’s score goes up', () => {
    expect(scoredSince('0:0', withScore(1, 0))).toBe(true);
    expect(scoredSince('1:0', withScore(1, 1))).toBe(true);
    expect(scoredSince('1:1', withScore(3, 1))).toBe(true);
  });

  it('stays quiet when nothing changed', () => {
    expect(scoredSince('1:1', withScore(1, 1))).toBe(false);
  });

  it('is not a goal when the feed corrects a score downwards', () => {
    expect(scoredSince('2:1', withScore(2, 0))).toBe(false);
  });

  it('is not a goal on a first sighting or outside play', () => {
    expect(scoredSince(undefined, withScore(2, 0))).toBe(false);
    expect(scoredSince('0:0', withScore(1, 0, { state: 'post' }))).toBe(false);
    expect(scoredSince('0:0', withScore(1, 0, { state: 'pre' }))).toBe(false);
  });
});

describe('clearMarks', () => {
  const first = { label: "GOLO 12'", at: 1000 };
  const second = { label: "GOLO 48'", at: 2000 };

  it('takes the mark its timer was set for', () => {
    expect(clearMarks({ a: first }, { a: first })).toEqual({});
  });

  it('leaves a newer mark on the same card alone', () => {
    expect(clearMarks({ a: second }, { a: first })).toEqual({ a: second });
  });

  it('ignores a card that no longer has a mark', () => {
    expect(clearMarks({}, { a: first })).toEqual({});
  });

  it('does not change the map it was given', () => {
    const marks = { a: first, b: second };
    clearMarks(marks, { a: first });
    expect(marks).toEqual({ a: first, b: second });
  });
});
