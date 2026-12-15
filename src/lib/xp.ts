/**
 * The XP a ticket will give to the ranking, previewed on the slip.
 *
 * The server is the judge: it closes the ticket and computes the XP then. Here
 * the same rule is repeated so the player sees it before confirming.
 * From the week of 21 December 2026 the XP is the profit divided by 10: a win
 * adds (stake × odd − stake) / 10 and a loss takes away the stake / 10. Earlier
 * weeks keep the old rule: only a win pays, and it pays (stake × odd) / 10.
 */

import { dayOf } from './format';

export const XP_PROFIT_FROM_WEEK = '2026-12-21';

/** Monday (Lisbon) of the week a moment falls in, as yyyy-mm-dd. */
export function weekKeyOf(ms: number): string {
  const d = new Date(`${dayOf(ms)}T00:00:00Z`);
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  return d.toISOString().slice(0, 10);
}

/** True when a ticket closed at this moment scores under the profit rule. */
export function usesProfitRule(ms: number): boolean {
  return weekKeyOf(ms) >= XP_PROFIT_FROM_WEEK;
}

/** XP of a ticket with every leg won or lost, closed at `at`. */
export function ticketXp(outcome: 'won' | 'lost', stake: number, odds: number, at: number): number {
  const s = Number(stake) || 0;
  const o = Number(odds) || 0;
  if (s <= 0) return 0;
  let raw = 0;
  if (usesProfitRule(at)) {
    raw = outcome === 'won' ? (o > 0 ? (s * o - s) / 10 : 0) : -s / 10;
  } else if (outcome === 'won' && o > 0) {
    raw = (s * o) / 10;
  }
  return Math.round(raw * 100) / 100 || 0;
}

/** A match settles a few hours after kick-off; the last one closes the ticket. */
const CLOSE_DELAY_MS = 3 * 60 * 60 * 1000;

/** Approximate moment a ticket closes, from the kick-offs of its legs. */
export function closeEstimate(kickoffs: Array<string | number>, fallback = Date.now()): number {
  const times = kickoffs
    .map((k) => (typeof k === 'number' ? k : Date.parse(k)))
    .filter((ms) => Number.isFinite(ms));
  if (times.length === 0) return fallback;
  return Math.max(...times) + CLOSE_DELAY_MS;
}
