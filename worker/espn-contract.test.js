import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFinalScores } from './api.js';
import { fetchLeagueDay, LEAGUES } from '../src/lib/espn';

/**
 * A real ESPN scoreboard, saved verbatim from
 * https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=20261127
 * on 2026-12-01. Both readers of that payload are pinned here: the Worker's
 * referee (`fetchFinalScores`) and the app's feed (`fetchLeagueDay`). If ESPN
 * renames a field (competitors, homeAway, status.type.completed, score), these
 * tests fail instead of the app quietly showing a match that never settles.
 */
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/espn/eng.1-20261127-scoreboard.json', import.meta.url), 'utf8'),
);
const eng1 = LEAGUES.find((league) => league.slug === 'eng.1');
const MATCH = '401879225';
const KICKOFF = Date.parse('2026-11-27T20:00Z');

const respondWithFixture = () =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(fixture), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ESPN scoreboard contract', () => {
  it('is a finished Premier League match the app and the referee both recognise', () => {
    expect(fixture.events).toHaveLength(1);
    expect(fixture.events[0].id).toBe(MATCH);
    expect(fixture.events[0].status.type.completed).toBe(true);
    expect(fixture.events[0].competitions[0].competitors).toHaveLength(2);
  });

  it('reads the final score and kick-off the referee settles with', async () => {
    const fetchImpl = respondWithFixture();
    const sheet = await fetchFinalScores(fetchImpl, 'eng.1', '2026-11-27');

    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=20261127',
    );
    expect(sheet.scores.get(MATCH)).toEqual({ gh: 3, ga: 2 });
    expect(sheet.starts.get(MATCH)).toBe(KICKOFF);
    expect(sheet.voids.size).toBe(0);
  });

  it('turns the same payload into a finished match for the feed', async () => {
    vi.stubGlobal('fetch', respondWithFixture());
    const matches = await fetchLeagueDay(eng1, '2026-11-27');
    const match = matches.find((m) => m.id === MATCH);

    expect(match).toMatchObject({
      state: 'post',
      minute: 90,
      clockText: 'FT',
      day: '2026-11-27',
      league: 'eng.1',
      home: { name: 'Nottingham Forest', score: 3 },
      away: { name: 'Chelsea', score: 2 },
    });
    // Feed and referee must agree on the result, or a bet never closes.
    const sheet = await fetchFinalScores(respondWithFixture(), 'eng.1', '2026-11-27');
    expect(sheet.scores.get(MATCH)).toEqual({ gh: match.home.score, ga: match.away.score });
  });
});
