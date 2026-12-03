/**
 * How the app explains a ticket that came back.
 *
 * The server says why it annulled a leg — the ten-minute arrival rule, a bet
 * placed after the whistle, a postponed match, a scoreboard that never listed
 * it, a result that never came — and this module turns that into the sentence
 * the player reads. The same words are used in the toast and in the history, so
 * the two never disagree.
 */

import { VOID_CAUSE_FALLBACK, VOID_CAUSE_TEXT } from '../../shared/void-reasons.js';
import type { Bet, VoidReason } from './wallet';

/** The causes in the player's words, shared with the push (worker/push.js). */
export const VOID_REASON_TEXT: Record<VoidReason, string> = VOID_CAUSE_TEXT;

/** The reason of the first annulled leg, or null when the server did not say. */
export function voidReasonOf(bet: Bet): VoidReason | null {
  for (const leg of bet.legs) {
    if (leg.status === 'void' && leg.voidReason) return leg.voidReason;
  }
  return null;
}

function causeOf(bet: Bet): string {
  const reason = voidReasonOf(bet);
  return (reason ? VOID_REASON_TEXT[reason] : null) ?? VOID_CAUSE_FALLBACK;
}

/** The line under a refunded ticket: what happened and how much came back. */
export function refundDetail(bet: Bet): string | null {
  if (bet.status !== 'void') return null;
  return `${causeOf(bet)} · ${bet.payout} pts devolvidos`;
}

/**
 * The toast for tickets that closed as refunds. One ticket names its cause; a
 * batch only does when they all share it, so the message never guesses.
 */
export function refundToast(voided: Bet[]): string {
  const refund = voided.reduce((sum, bet) => sum + bet.payout, 0);
  const causes = new Set(voided.map(causeOf));
  if (voided.length === 1) return `Devolvida: ${causeOf(voided[0])} · +${refund} pts`;
  if (causes.size === 1) return `Devolvidas: ${[...causes][0]} · +${refund} pts`;
  return `${voided.length} apostas devolvidas · +${refund} pts`;
}

/**
 * The toast for a verdict that lands on a ticket this phone had already paid:
 * the payout is restated, so the points move in either direction.
 */
export function correctionToast(bet: Bet, moved: number): string {
  const cause = causeOf(bet);
  if (moved > 0) return `Devolvida: ${cause} · +${moved} pts`;
  if (moved < 0) return `${cause[0].toUpperCase()}${cause.slice(1)} · −${-moved} pts`;
  return `Devolvida: ${cause}`;
}
