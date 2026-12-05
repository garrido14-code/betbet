import { beforeEach, describe, expect, it } from 'vitest';
import { merge, pruneMatches, readCache, writeCache } from './feed';
import type { Match } from './types';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const TODAY = '2026-12-05';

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

beforeEach(() => {
  localStorage.clear();
});

describe('merge', () => {
  it('never drops a fixture the feed stops sending', () => {
    const kept = merge({ m1: match() }, []);
    expect(kept.m1).toBeDefined();
  });

  it('keeps the freshest snapshot of the same fixture', () => {
    const started = match({ state: 'in', minute: 12 });
    const finished = match({ state: 'post', minute: 90 });
    expect(merge({ m1: match() }, [started]).m1.state).toBe('in');
    expect(merge({ m1: started }, [finished]).m1.state).toBe('post');
    expect(merge({ m1: started }, [finished]).m1.minute).toBe(90);
  });

  it('does not walk a fixture backwards when a stale reply says it is scheduled', () => {
    const started = match({ state: 'in', minute: 12 });
    expect(merge({ m1: started }, [match()]).m1.state).toBe('in');
    expect(merge({ m1: started }, [match({ state: 'post' })]).m1.state).toBe('post');
    expect(merge({ m1: match({ state: 'post' }) }, [match()]).m1.state).toBe('post');
  });
});

describe('pruneMatches', () => {
  it('drops the days the page cannot show', () => {
    const pruned = pruneMatches(
      {
        old: match({ id: 'old', day: '2020-12-23' }),
        far: match({ id: 'far', day: '2026-12-10' }),
        here: match(),
      },
      TODAY,
      NOW,
    );
    expect(Object.keys(pruned)).toEqual(['here']);
  });

  it('keeps yesterday and the three days ahead', () => {
    const kept = pruneMatches(
      {
        yesterday: match({ id: 'yesterday', day: '2026-12-04', state: 'post' }),
        plus3: match({ id: 'plus3', day: '2026-12-08' }),
      },
      TODAY,
      NOW,
    );
    expect(Object.keys(kept).sort()).toEqual(['plus3', 'yesterday']);
  });

  it('keeps a fixture an open ticket still needs, whatever its day', () => {
    const pruned = pruneMatches(
      { pinned: match({ id: 'pinned', day: '2027-01-07' }) },
      TODAY,
      NOW,
      new Set(['pinned']),
    );
    expect(pruned.pinned).toBeDefined();
  });

  it('keeps what is in play, even from a day already gone', () => {
    const pruned = pruneMatches({ live: match({ id: 'live', day: '2020-12-23', state: 'in' }) }, TODAY, NOW);
    expect(pruned.live).toBeDefined();
  });

  it('drops a scheduled fixture whose kick-off is long gone', () => {
    const stale = match({ kickoff: '2026-12-05T06:00:00Z' });
    expect(pruneMatches({ m1: stale }, TODAY, NOW).m1).toBeUndefined();
  });

  it('keeps one whose kick-off has only just passed', () => {
    const recent = match({ kickoff: '2026-12-05T11:00:00Z' });
    expect(pruneMatches({ m1: recent }, TODAY, NOW).m1).toBeDefined();
  });
});

describe('a whole list that no longer carries a fixture', () => {
  const truth = (keys: string[], ids: string[]) => ({
    listed: new Map(keys.map((key) => [key, new Set(ids)])),
  });
  const whole = ['2026-12-05|por.1'];

  it('takes a scheduled fixture out at once, long before its kick-off', () => {
    const pruned = pruneMatches({ m1: match() }, TODAY, NOW, new Set(), truth(whole, []));
    expect(pruned.m1).toBeUndefined();
  });

  it('drops a fixture the latest whole answer no longer carries', () => {
    const before = pruneMatches({ m1: match() }, TODAY, NOW, new Set(), truth(whole, ['m1']));
    expect(before.m1).toBeDefined();

    // A whole answer earlier had it; the one that counts is the last.
    const after = pruneMatches(before, TODAY, NOW, new Set(), truth(whole, ['m2']));
    expect(after.m1).toBeUndefined();
  });

  it('keeps the fixtures the whole list did carry', () => {
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(), truth(whole, ['m1'])).m1).toBeDefined();
  });

  it('says nothing about a league that did not answer whole', () => {
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(), truth([], [])).m1).toBeDefined();
    expect(
      pruneMatches({ m1: match() }, TODAY, NOW, new Set(), truth(['2026-12-05|eng.1'], [])).m1,
    ).toBeDefined();
  });

  it('keeps a fixture an open ticket needs and one already in play', () => {
    expect(
      pruneMatches({ m1: match() }, TODAY, NOW, new Set(['m1']), truth(whole, [])).m1,
    ).toBeDefined();
    expect(
      pruneMatches({ live: match({ id: 'live', state: 'in' }) }, TODAY, NOW, new Set(), truth(whole, []))
        .live,
    ).toBeDefined();
  });

  it('does not touch a finished fixture: a whole list is not a correction', () => {
    expect(
      pruneMatches({ m1: match({ state: 'post' }) }, TODAY, NOW, new Set(), truth(whole, [])).m1,
    ).toBeDefined();
  });
});

describe('the cache', () => {
  it('serves what was written and forgets it after the TTL', () => {
    writeCache({ m1: match() });
    expect(readCache()?.matches.m1?.id).toBe('m1');

    const raw = JSON.parse(localStorage.getItem('pulso.feed.v1') as string);
    localStorage.setItem('pulso.feed.v1', JSON.stringify({ ...raw, at: Date.now() - 13 * 60 * 1000 }));
    expect(readCache()).toBeNull();
  });
});
