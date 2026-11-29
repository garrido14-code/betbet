/**
 * The "while you were away" summary.
 *
 * A single local mark says when the summary was last closed. Everything settled
 * after it is still unread, so the card survives being closed without a glance
 * and only goes away when the user dismisses it. The mark lives in its own key —
 * not in the synced bank — so pulling another device's bank never hides it.
 */

import type { Bet } from './wallet';

const KEY = 'betbet.away.v1';

export interface AwaySummary {
  bets: Bet[];
  net: number;
  count: number;
}

/**
 * When the summary was last dismissed. On a first run there is nothing to show,
 * so the mark starts at now instead of listing the whole history.
 */
export function awayReadAt(): number {
  try {
    const raw = localStorage.getItem(KEY);
    const at = Number(raw ? (JSON.parse(raw) as { at?: number })?.at : 0);
    if (isFinite(at) && at > 0) return at;
    const now = Date.now();
    localStorage.setItem(KEY, JSON.stringify({ at: now }));
    return now;
  } catch {
    return Date.now();
  }
}

/** Marks the summary as read; returns the mark so the caller can store it. */
export function markAwayRead(at = Date.now()): number {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at }));
  } catch {
    /* storage unavailable: the card returns on the next launch */
  }
  return at;
}

/** Bets settled after the mark, with the points they added or removed. */
export function awaySummary(bets: Bet[], since: number): AwaySummary | null {
  const settled = bets
    .filter((b) => b.settledAt !== null && b.settledAt > since)
    .sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0));
  if (settled.length === 0) return null;
  const net = settled.reduce((sum, b) => sum + (b.status === 'lost' ? -b.stake : b.payout - b.stake), 0);
  return { bets: settled, net, count: settled.length };
}
