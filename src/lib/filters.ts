/**
 * What the games page shows for a date and for a league.
 *
 * The two chips are one filter, not two. A league chosen on one day and kept
 * while the date changes points at fixtures that are not there — a blank screen
 * with no chip lit — so the choice only stands while the league plays the day
 * on screen. A match still running after midnight belongs to today as much as
 * to the day it kicked off.
 */

import { hasMarket } from './espn';
import { LEAGUES } from './leagues';
import type { League, Match } from './types';

/**
 * Whether the feed's list carries a fixture.
 *
 * Only a fixture still to start needs a market: it is what can be picked. Once
 * it is under way or over, the odds stop being the point — the feed drops them
 * at the final whistle and they may never have come for a competition it does
 * not price, and the live screen and the result are still worth showing.
 */
export function listed(match: Match): boolean {
  return match.state !== 'pre' || hasMarket(match);
}

/**
 * A day's list in the order it reads: what is still to come first, then the
 * fixtures that were never played, then what has finished. A match being played
 * belongs to none of them — it is the live screen's, and it never sits in the
 * games list.
 *
 * A postponed fixture arrives `post` from the feed but has no result: it keeps
 * its own bucket, or it would read as a final whistle that never happened.
 */
export function splitFixtures(matches: Match[]): {
  upcoming: Match[];
  unplayed: Match[];
  finished: Match[];
} {
  return {
    upcoming: matches.filter((match) => match.state === 'pre' && !match.postponed),
    unplayed: matches.filter((match) => match.postponed),
    finished: matches.filter((match) => match.state === 'post' && !match.postponed),
  };
}

/**
 * The results as they read: the latest first, and only as many as were asked
 * for. A day can end with eighty of them, which is a tail to skim, not a page
 * to walk — the caller asks for a handful and opens the rest on request.
 */
export function latestResults(matches: Match[], limit?: number): Match[] {
  const list = [...matches].sort((a, b) => Date.parse(b.kickoff) - Date.parse(a.kickoff));
  return limit === undefined ? list : list.slice(0, limit);
}

/** The fixtures of one calendar day (Lisbon days, as the feed labels them). */
export function fixturesOn(matches: Match[], day: string): Match[] {
  if (!day) return [];
  return matches.filter((match) => match.day === day);
}

/** The competitions playing that day, in the order the chips list them. */
export function leaguesOn(dayFixtures: Match[]): League[] {
  const playing = new Set(dayFixtures.map((match) => match.league));
  return LEAGUES.filter((league) => playing.has(league.slug));
}

/**
 * The league filter, kept only while that league plays the day on screen.
 *
 * `pending` is for the moment the chosen day is still being fetched: the choice
 * is kept until the fixtures arrive, otherwise it would be dropped by a day
 * that has simply not answered yet.
 */
export function leagueFor(
  league: string | null,
  dayFixtures: Match[],
  pending = false,
): string | null {
  if (!league) return null;
  if (dayFixtures.some((match) => match.league === league)) return league;
  return pending ? league : null;
}

/** How the day on screen is loading, as the app knows it. */
export interface DayLoad {
  day: string;
  loading: boolean;
  failed: boolean;
}

export type DayView = 'loading' | 'failed' | 'empty' | 'ready';

/**
 * What to draw for the day on screen.
 *
 * Fixtures win: a list already on screen stays while the day is refreshed, and
 * a refresh that failed does not hide it. With nothing to draw, a failure is
 * named as such, a day still being fetched is a skeleton, and only a day that
 * answered with nothing is "no games". The three must never be confused: the
 * empty screen reads as "there is nothing to bet on here".
 *
 * `loaded` — the day answered at least once — is what decides, not the loading
 * flag: a fetch abandoned when the player tapped another day leaves its flag
 * behind, and it must not hold a day that already has its answer on a skeleton.
 */
export function dayState(
  day: string,
  load: DayLoad,
  loaded: boolean,
  shown: number,
  busy = false,
): DayView {
  if (shown > 0) return 'ready';
  if (load.day === day && load.failed && !load.loading) return 'failed';
  if (busy || !loaded) return 'loading';
  return 'empty';
}
