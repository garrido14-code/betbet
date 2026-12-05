import { describe, expect, it } from 'vitest';
import {
  dayState,
  fixturesOn,
  leagueFor,
  leaguesOn,
  liveOn,
  stripOn,
  tickerIdle,
  tickerTrack,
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

describe('liveOn', () => {
  const live = [
    match({ id: 'now', state: 'in', day: TODAY }),
    match({ id: 'overnight', state: 'in', day: '2026-12-04' }),
    match({ id: 'later', state: 'in', day: TOMORROW }),
    match({ id: 'esp', state: 'in', day: TODAY, league: 'esp.1' }),
  ];

  it('shows the live games of the day on screen only', () => {
    expect(liveOn(live, TOMORROW, TODAY, null).map((m) => m.id)).toEqual(['later']);
  });

  it('keeps a match still running after midnight on today', () => {
    expect(liveOn(live, TODAY, TODAY, null).map((m) => m.id)).toEqual(['now', 'overnight', 'esp']);
  });

  it('only shows an overnight game on its own day once today has moved on', () => {
    expect(liveOn(live, '2026-12-04', TODAY, null).map((m) => m.id)).toEqual(['overnight']);
  });

  it('applies the league to the live strip too', () => {
    expect(liveOn(live, TODAY, TODAY, 'esp.1').map((m) => m.id)).toEqual(['esp']);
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

describe('stripOn', () => {
  const YESTERDAY = '2026-12-04';
  const early = match({ id: 'y1', day: YESTERDAY, kickoff: '2026-12-04T19:00:00Z', state: 'post' });
  const late = match({ id: 'y2', day: YESTERDAY, kickoff: '2026-12-04T21:00:00Z', state: 'post' });
  const liveToday = match({ id: 'l1', day: TODAY, kickoff: '2026-12-05T18:00:00Z', state: 'in' });
    const liveFromYesterday = match({
    id: 'l0',
    day: YESTERDAY,
    kickoff: '2026-12-04T22:00:00Z',
    state: 'in',
  });

  const liveNow = [liveToday, liveFromYesterday];

  it('scrolls the day on screen and never the live games of another day', () => {
    expect(stripOn([early, late], liveOn(liveNow, YESTERDAY, TODAY, null)).map((m) => m.id)).toEqual([
      'y1',
      'y2',
      'l0',
    ]);
  });

  it('keeps a match still running from before midnight on today', () => {
    expect(stripOn([liveToday], liveOn(liveNow, TODAY, TODAY, null)).map((m) => m.id)).toEqual(['l0', 'l1']);
  });

  it('lists a match in both lists once', () => {
    expect(stripOn([liveToday], [liveToday])).toHaveLength(1);
  });

  it('orders by kick-off', () => {
    expect(stripOn([late, early], []).map((m) => m.id)).toEqual(['y1', 'y2']);
  });
});

describe('tickerTrack', () => {
  it('scrolls a full day once, at the pace it always had', () => {
    expect(tickerTrack(14)).toEqual({ copies: 1, seconds: 59 });
  });

  it('repeats a day with a couple of fixtures until a pass fills the bar', () => {
    expect(tickerTrack(1)).toEqual({ copies: 8, seconds: 34 });
    expect(tickerTrack(2)).toEqual({ copies: 4, seconds: 34 });
    expect(tickerTrack(3)).toEqual({ copies: 3, seconds: 38 });
  });

  it('gives every pass at least eight entries, whatever the day holds', () => {
    for (const items of [1, 2, 3, 4, 5, 6, 7, 8, 14, 30]) {
      expect(items * tickerTrack(items).copies).toBeGreaterThanOrEqual(8);
      expect(tickerTrack(items).copies).toBeLessThanOrEqual(8);
    }
  });

  it('never takes longer than the fixed minute it used to take', () => {
    expect(tickerTrack(20)).toEqual({ copies: 1, seconds: 60 });
    expect(tickerTrack(60)).toEqual({ copies: 1, seconds: 60 });
    for (const items of [1, 2, 4, 7, 8, 14, 20, 60]) {
      expect(tickerTrack(items).seconds).toBeGreaterThan(0);
      expect(tickerTrack(items).seconds).toBeLessThanOrEqual(60);
    }
  });

  it('does not scroll the line that stands in for the day', () => {
    expect(tickerTrack(0)).toEqual({ copies: 0, seconds: 0 });
  });
});

describe('tickerIdle', () => {
  it('says the day has no games instead of pretending to load', () => {
    expect(tickerIdle('empty', 0)).toBe('sem partidas neste dia');
  });

  it('names a feed that did not answer for the day', () => {
    expect(tickerIdle('failed', 0)).toBe('sem resposta do feed para este dia');
  });

  it('keeps the loading line while the day is still being fetched', () => {
    expect(tickerIdle('loading', 0)).toBe('a carregar mercados da ESPN…');
  });

  it('says the day is over when the strip has fixtures and nothing left to scroll', () => {
    expect(tickerIdle('ready', 3)).toBe('todos os jogos terminaram');
  });

  it('does not call a day over while it is still loading', () => {
    expect(tickerIdle('loading', 3)).toBe('a carregar mercados da ESPN…');
  });
});
