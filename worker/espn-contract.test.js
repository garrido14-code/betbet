import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFinalScores } from './api.js';
import { fetchLeagueDay, LEAGUES, parseEvent } from '../src/lib/espn';
import { placeBets, resetWallet, settleMatches, walletSnapshot } from '../src/lib/wallet';

/**
 * The same fixture as it looked before kick-off. These tests are about what the
 * referee settles, and the app only takes a bet before a match starts.
 */
const beforeKickoff = (match) => ({
  ...match,
  state: 'pre',
  postponed: false,
  kickoff: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  home: { ...match.home, score: null },
  away: { ...match.away, score: null },
});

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

/** eng.3 on 2026-11-14: five of the ten fixtures were postponed. */
const postponedFixture = JSON.parse(
  readFileSync(new URL('../fixtures/espn/eng.3-20261114-scoreboard.json', import.meta.url), 'utf8'),
);

/** FA Cup on 2026-11-09: 2–1 after extra time. */
const extraTimeFixture = JSON.parse(
  readFileSync(new URL('../fixtures/espn/eng.fa-20261109-scoreboard.json', import.meta.url), 'utf8'),
);

const leagueOf = (slug, name, abbr) => ({ slug, name, abbr });
const eventOf = (board, id) => board.events.find((event) => String(event.id) === id);
const eng1 = LEAGUES.find((league) => league.slug === 'eng.1');
const MATCH = '401879225';
const KICKOFF = Date.parse('2026-11-27T20:00Z');

const respondWith = (board) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(board), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  );
const respondWithFixture = () => respondWith(fixture);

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

describe('ESPN postponed fixtures', () => {
  const league = leagueOf('eng.3', 'League One', 'ING3');
  const postponedId = '401880753';
  const playedId = '401880754';

  it('annuls the postponed events instead of reading their 0–0 as a result', async () => {
    const sheet = await fetchFinalScores(respondWith(postponedFixture), 'eng.3', '2026-11-14');

    // Five of the ten fixtures were postponed on this day.
    expect(sheet.voids.size).toBe(5);
    expect(sheet.voids.has(postponedId)).toBe(true);
    expect(sheet.scores.has(postponedId)).toBe(false);
    // The played fixtures on the same sheet are still read normally.
    expect(sheet.scores.get(playedId)).toEqual({ gh: 1, ga: 0 });
  });

  it('keeps the placeholder score out of the app feed', () => {
    const match = parseEvent(eventOf(postponedFixture, postponedId), league);

    expect(match).toMatchObject({
      state: 'post',
      postponed: true,
      detail: 'Postponed',
      home: { name: 'Bromley', score: null },
      away: { name: 'Notts County', score: null },
    });
  });

  it('does not settle a bet on a postponed match', () => {
    const match = parseEvent(eventOf(postponedFixture, postponedId), league);
    resetWallet();
    placeBets('single', [{ match: beforeKickoff(match), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);

    expect(settleMatches([match])).toHaveLength(0);
    expect(walletSnapshot().bets[0].status).toBe('pending');
  });

  it('settles a played fixture from the same scoreboard', () => {
    const match = parseEvent(eventOf(postponedFixture, playedId), league);
    resetWallet();
    placeBets('single', [{ match: beforeKickoff(match), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);

    const settled = settleMatches([match]);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ status: 'won', payout: 20, finalScore: '1–0' });
  });
});

describe('ESPN extra time', () => {
  const league = leagueOf('eng.fa', 'FA Cup', 'FAC');
  const matchId = '401931098';

  it('reads the after-extra-time score the referee settles with', async () => {
    const sheet = await fetchFinalScores(respondWith(extraTimeFixture), 'eng.fa', '2026-11-09');

    expect(sheet.scores.get(matchId)).toEqual({ gh: 2, ga: 1 });
    expect(sheet.voids.size).toBe(0);
  });

  it('keeps the AET state in the app feed and settles with that score', () => {
    const match = parseEvent(eventOf(extraTimeFixture, matchId), league);

    expect(match).toMatchObject({
      state: 'post',
      postponed: false,
      detail: 'AET',
      clockText: 'AET',
      home: { name: 'Plymouth Parkway', score: 2 },
      away: { name: 'Berkhamsted', score: 1 },
    });

    resetWallet();
    placeBets('single', [{ match: beforeKickoff(match), market: 'home', odds: 2, label: 'Casa', stake: 10 }]);
    const settled = settleMatches([match]);
    expect(settled[0]).toMatchObject({ status: 'won', payout: 20, finalScore: '2–1' });
  });
});
