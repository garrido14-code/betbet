import { beforeEach, describe, expect, it } from 'vitest';
import { closeStaleLive, merge, pruneMatches, readCache, writeCache } from './feed';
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
    const live = match({ id: 'live', day: '2020-12-23', state: 'in', kickoff: '2026-12-05T11:30:00Z' });
    expect(pruneMatches({ live }, TODAY, NOW).live).toBeDefined();
  });

  it('closes a match the feed left in play long after kick-off', () => {
    const stuck = match({ id: 'stuck', state: 'in', kickoff: '2026-12-05T08:00:00Z' });
    const pruned = pruneMatches({ stuck }, TODAY, NOW);
    expect(pruned.stuck.state).toBe('post');
    expect(pruned.stuck.clockText).toBe('FT');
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

describe('a whole day that no longer carries a fixture', () => {
  const whole = (ids: string[]) => new Map([[TODAY, new Set(ids)]]);

  it('takes a scheduled fixture out at once, long before its kick-off', () => {
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(), whole([])).m1).toBeUndefined();
  });

  it('drops a fixture the latest whole day no longer carries', () => {
    const before = pruneMatches({ m1: match() }, TODAY, NOW, new Set(), whole(['m1']));
    expect(before.m1).toBeDefined();

    expect(pruneMatches(before, TODAY, NOW, new Set(), whole(['m2'])).m1).toBeUndefined();
  });

  it('keeps the fixtures the whole day did carry', () => {
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(), whole(['m1'])).m1).toBeDefined();
  });

  it('says nothing about a day that did not come whole', () => {
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(), new Map()).m1).toBeDefined();

    const otherDay = new Map([['2026-12-06', new Set<string>()]]);
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(), otherDay).m1).toBeDefined();
  });

  it('keeps a fixture an open ticket needs and one already in play', () => {
    expect(pruneMatches({ m1: match() }, TODAY, NOW, new Set(['m1']), whole([])).m1).toBeDefined();
    expect(
      pruneMatches({ live: match({ id: 'live', state: 'in' }) }, TODAY, NOW, new Set(), whole([])).live,
    ).toBeDefined();
  });

  it('does not touch a finished fixture: a whole list is not a correction', () => {
    expect(
      pruneMatches({ m1: match({ state: 'post' }) }, TODAY, NOW, new Set(), whole([])).m1,
    ).toBeDefined();
  });
});

describe('closeStaleLive', () => {
  it('leaves a match that is still playing alone', () => {
    const live = match({ state: 'in', minute: 67, kickoff: '2026-12-05T11:00:00Z' });
    expect(closeStaleLive(live, NOW)).toBe(live);
  });

  it('closes a match three hours after kick-off, whatever the feed still says', () => {
    const stuck = match({ state: 'in', minute: 63, kickoff: '2026-12-05T08:00:00Z' });
    const closed = closeStaleLive(stuck, NOW);
    expect(closed.state).toBe('post');
    expect(closed.minute).toBe(90);
  });

  it('does not touch a match that already ended or has not started', () => {
    const post = match({ state: 'post', kickoff: '2026-12-05T08:00:00Z' });
    const pre = match({ state: 'pre', kickoff: '2026-12-05T08:00:00Z' });
    expect(closeStaleLive(post, NOW)).toBe(post);
    expect(closeStaleLive(pre, NOW)).toBe(pre);
  });

  it('keeps a match whose kick-off the feed did not give', () => {
    const live = match({ state: 'in', kickoff: '' });
    expect(closeStaleLive(live, NOW)).toBe(live);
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
