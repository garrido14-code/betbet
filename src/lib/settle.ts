/**
 * Applies the verdicts the server already reached.
 *
 * The server is only a referee: it decides each leg and this module hands the
 * final scores to the same settleMatches() the app uses on its own, so money,
 * achievements and the away summary behave exactly as when the client settles
 * by itself. Applying the same verdict twice is a no-op because settlement only
 * touches pending legs and pays a bet once.
 */

import { account, settlements } from './account';
import type { Match } from './types';
import { settleMatches, type Bet } from './wallet';

const CURSOR_KEY = 'betbet.settled.v1';

/**
 * How long a verdict poll waits. The server sweeps before answering and holds
 * that reply for at most 4 s, so the client waits past that deadline (with a
 * margin for the round trip) instead of aborting just as the sweep finishes.
 * A slow referee still never holds up the screen: the app settles locally and
 * tries again on the next tick.
 */
export const SETTLE_TIMEOUT_MS = 6000;

function readCursor(): number {
  try {
    const raw = Number(localStorage.getItem(CURSOR_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

function writeCursor(value: number) {
  try {
    localStorage.setItem(CURSOR_KEY, String(Math.max(0, Math.floor(value))));
  } catch {
    /* storage may be unavailable; the next pull re-sends the verdicts */
  }
}

/** A finished match carrying nothing but what settlement reads. */
export function finishedMatch(id: string, score: string): Match | null {
  const [gh, ga] = score.split('-').map((part) => Number(part));
  if (!Number.isFinite(gh) || !Number.isFinite(ga)) return null;
  const team = (scoreValue: number) => ({
    name: '',
    short: '',
    abbr: '',
    logo: null,
    score: scoreValue,
    form: null,
    id: null,
  });
  return {
    id,
    league: '',
    leagueName: '',
    leagueAbbr: '',
    kickoff: '',
    day: '',
    state: 'post',
    minute: 90,
    clockText: 'FT',
    detail: '',
    home: team(gh),
    away: team(ga),
    venue: null,
    raw: null,
  };
}

/**
 * Pulls the verdicts for this account and settles them locally.
 * Returns the bets those verdicts closed, so the caller can tell the player
 * what happened; throws when the server is unreachable or slower than the
 * timeout, so callers can carry on with the feed.
 */
export async function applyServerSettlements(timeoutMs = SETTLE_TIMEOUT_MS): Promise<Bet[]> {
  if (!account()) return [];

  const after = readCursor();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, timeoutMs));

  let legs, cursor;
  try {
    ({ legs, cursor } = await settlements(after, controller.signal));
  } finally {
    clearTimeout(timer);
  }

  if (!Array.isArray(legs) || legs.length === 0) {
    if (cursor > after) writeCursor(cursor);
    return [];
  }

  const byId = new Map<string, Match>();
  const voidIds = new Set<string>();
  for (const leg of legs) {
    // A postponed or cancelled match carries no score, only a verdict: annul it
    // so the bet closes instead of waiting for a result that will never come.
    if (leg.status === 'void') {
      voidIds.add(leg.matchId);
      continue;
    }
    if (byId.has(leg.matchId)) continue;
    const match = finishedMatch(leg.matchId, String(leg.score ?? ''));
    if (match) byId.set(leg.matchId, match);
  }

  const settled = settleMatches([...byId.values()], voidIds);
  writeCursor(Math.max(cursor, after));
  return settled;
}
