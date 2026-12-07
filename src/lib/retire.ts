import { LEAGUES } from './leagues';
import { retireLegs, type Bet, type Leg } from './wallet';

const SLUGS = new Set(LEAGUES.map((league) => league.slug));
const ABBRS = new Set(LEAGUES.map((league) => league.abbr));

/** Whether a saved selection belongs to a competition the app no longer lists. */
export function isUnlistedLeg(leg: Leg): boolean {
  if (leg.leagueSlug) return !SLUGS.has(leg.leagueSlug);
  // A leg saved before slugs were stored is matched by the abbreviation the
  // ticket carries; an empty one is not evidence of a removed competition.
  if (!leg.league) return false;
  return !ABBRS.has(leg.league);
}

/**
 * Annuls or trims pending bets whose competition left the approved list.
 *
 * Runs on every load: a ticket is only retired while its competition is out,
 * so once a competition comes back the remaining legs of a converted multiple
 * stay as they are. Returns the bets that changed, voided ones included, for
 * the screen to announce the refund.
 */
export function retireUnlistedBets(): Bet[] {
  return retireLegs(isUnlistedLeg);
}
