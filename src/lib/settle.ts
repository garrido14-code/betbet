/**
 * Applies the verdicts the server already reached.
 *
 * The server is only a referee: it decides each leg and this module hands the
 * final scores to the same settleMatches() the app uses on its own, so money,
 * achievements and the away summary behave exactly as when the client settles
 * by itself. Applying the same verdict twice is a no-op because settlement only
 * touches pending legs and pays a bet once.
 *
 * A verdict can also land on a ticket this phone closed by itself, when the
 * feed graded it before the referee knew the leg had arrived too late: that one
 * is corrected back to a refund instead of being ignored.
 *
 * A device that updates after a verdict was consumed reads the whole history once
 * (see recheckVerdicts), so a ticket corrected on the server is corrected here too.
 */

import { account, settlements } from './account';
import type { Match } from './types';
import { applyVoidCorrections, isVoidReason, settleMatches, type Bet, type VoidReason } from './wallet';

const CURSOR_KEY = 'betbet.settled.v1';

/** Once per device and build: the verdicts kept by the server are read again. */
const REVIEW_KEY = 'betbet.verdicts.review';
const REVIEW_VERSION = '2';

/**
 * How long the whole re-read may take. It runs beside the ordinary pull, and a
 * slow network must not keep the app waiting on it: whatever is left unread is
 * picked up on the next open.
 */
export const RECHECK_TIMEOUT_MS = 15000;

/** One verdict, as the server hands it over. */
interface Verdict {
  betId: string;
  matchId: string;
  status: string;
  score?: string | number | null;
  settledAt: number;
  /** Why an annulled leg was annulled, so the refund can be explained. */
  reason?: string | null;
}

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

  const settled = applyVerdicts(legs);
  writeCursor(Math.max(cursor, after));
  return settled;
}

/** Settles a batch of verdicts, on pending tickets and on ones already paid. */
function applyVerdicts(legs: Verdict[]): Bet[] {
  const byId = new Map<string, Match>();
  const voidIds = new Set<string>();
  const reasons = new Map<string, VoidReason>();
  for (const leg of legs) {
    // A postponed or cancelled match carries no score, only a verdict: annul it
    // so the bet closes instead of waiting for a result that will never come.
    if (leg.status === 'void') {
      voidIds.add(leg.matchId);
      if (isVoidReason(leg.reason)) reasons.set(leg.matchId, leg.reason);
      continue;
    }
    if (byId.has(leg.matchId)) continue;
    const match = finishedMatch(leg.matchId, String(leg.score ?? ''));
    if (match) byId.set(leg.matchId, match);
  }

  const settled = settleMatches([...byId.values()], voidIds, reasons);
  // Verdicts for bets the phone had already closed: annul them and take back
  // whatever this phone paid for them.
  const corrected = applyVoidCorrections(voidIds, reasons);
  return [...settled, ...corrected];
}

/**
 * Re-reads every verdict the server still keeps for this account, once per
 * device and build.
 *
 * A verdict can arrive while the phone still runs an older bundle: it is
 * consumed, the ticket stays paid, and the cursor means it is never asked for
 * again. This pass walks the whole history once so those tickets are corrected.
 * It pays no XP: the ranking is only ever written by the server, and a ticket it
 * already claimed cannot be claimed twice.
 */
export async function recheckVerdicts(timeoutMs = RECHECK_TIMEOUT_MS): Promise<Bet[]> {
  if (!account()) return [];
  try {
    if (localStorage.getItem(REVIEW_KEY) === REVIEW_VERSION) return [];
  } catch {
    return [];
  }

  const corrected: Bet[] = [];
  // One deadline for the whole walk: whichever page it interrupts is the last
  // one this open reads, and the next open asks for the rest.
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), timeoutMs);
  let after = 0;
  let complete = false;

  try {
    while (!complete) {
      const { legs, cursor } = await settlements(after, controller.signal);
      corrected.push(...applyVerdicts(legs));
      const next = Math.max(after, Number(cursor) || 0);
      // An empty page is the end of the history, and so is a cursor that will
      // not move. How many verdicts fit in a page is the server's business.
      complete = legs.length === 0 || next <= after;
      after = next;
    }
  } catch {
    // Slow or missing network: the pages already applied stay applied, and the
    // next open picks the history up again.
  } finally {
    clearTimeout(deadline);
  }

  // The re-check only ever moves the cursor forward, and only marks itself done
  // when it read the whole history.
  writeCursor(Math.max(readCursor(), after));
  if (complete) {
    try {
      localStorage.setItem(REVIEW_KEY, REVIEW_VERSION);
    } catch {
      /* storage may be full; the next open tries again */
    }
  }
  return corrected;
}
