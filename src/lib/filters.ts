/**
 * What the games page shows for a date and for a league.
 *
 * The two chips are one filter, not two. A league chosen on one day and kept
 * while the date changes points at fixtures that are not there — a blank screen
 * with no chip lit — so the choice only stands while the league plays the day
 * on screen. And the live strip is part of the page: it obeys the date too,
 * except for a match still running after midnight, which belongs to today as
 * much as to the day it kicked off.
 */

import { LEAGUES } from './leagues';
import type { League, Match } from './types';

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

/**
 * Live games to show under the selected date.
 *
 * A match that is still in play belongs to the day it kicked off; on today it
 * stays visible even when it kicked off before midnight, so it never vanishes
 * from the list while it is being played. `live` is expected to hold in-play
 * matches already.
 */
export function liveOn(
  live: Match[],
  day: string,
  today: string,
  league: string | null,
): Match[] {
  return live.filter((match) => {
    if (league && match.league !== league) return false;
    // Still in play after midnight: it belongs to today as well as to the day
    // it kicked off. A live match cannot be tomorrow's, so nothing future slips in.
    return match.day === day || (day === today && match.day < today);
  });
}
