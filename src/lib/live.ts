/**
 * A goal that lands between two updates of the live board.
 *
 * The feed is asked every half minute, so a card can sit for a while with a
 * score that is already old. The app keeps the last score it saw for each match
 * and, when a number goes up, says so on the card for a few seconds — the only
 * cue a reader gets that something happened while they were looking elsewhere.
 */

import type { Match } from './types';

/** The score as a comparable snapshot: `home:away`, nulls read as zero. */
export function scoreKey(match: Match): string {
  return `${match.home.score ?? 0}:${match.away.score ?? 0}`;
}

/**
 * Whether a match scored since the snapshot was taken.
 *
 * Only a number going up counts. A correction downwards, a replay that arrives
 * out of order, or a first sight of the match (no snapshot) is not a goal, and a
 * fixture that is no longer in play has nothing to announce.
 */
export function scoredSince(previous: string | undefined, match: Match): boolean {
  if (!previous || match.state !== 'in') return false;
  const [wasHome, wasAway] = previous.split(':').map(Number);
  if (!Number.isFinite(wasHome) || !Number.isFinite(wasAway)) return false;
  return (match.home.score ?? 0) > wasHome || (match.away.score ?? 0) > wasAway;
}
