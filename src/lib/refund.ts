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
import { oddText } from './format';
import { t } from './i18n';
import type { Bet, Leg, VoidReason } from './wallet';

/** The causes in the player's words, shared with the push (worker/push.js). */
export const VOID_REASON_TEXT: Record<VoidReason, string> = VOID_CAUSE_TEXT;

/** The reason of the first annulled leg, or null when the server did not say. */
export function voidReasonOf(bet: Bet): VoidReason | null {
  return bet.legs.find((leg) => leg.status === 'void' && leg.voidReason)?.voidReason ?? null;
}

function causeKey(reason: VoidReason | null | undefined): string {
  return (reason ? VOID_REASON_TEXT[reason] : null) ?? VOID_CAUSE_FALLBACK;
}

function causeOfLeg(leg: Leg): string {
  return t(causeKey(leg.voidReason));
}

function causeOf(bet: Bet): string {
  return t(causeKey(voidReasonOf(bet)));
}

/** The line under a refunded ticket: what happened and how much came back. */
export function refundDetail(bet: Bet): string | null {
  if (bet.status !== 'void') return null;
  return t('{cause} · {n} pts devolvidos', { cause: causeOf(bet), n: bet.payout });
}

/** The causes of the annulment, from the ticket when it kept them. */
function causesOf(bet: Bet): string[] {
  const stored = bet.reprice?.causes ?? [];
  if (stored.length > 0) {
    return stored.map((reason) => t(VOID_REASON_TEXT[reason] ?? VOID_CAUSE_FALLBACK));
  }
  return [...new Set(bet.legs.filter((leg) => leg.status === 'void').map(causeOfLeg))];
}

/** Which selection went, why, and the odd it fell from and to. */
function repriceLine(bet: Bet): string {
  const voided = bet.legs.filter((leg) => leg.status === 'void');
  const live = bet.legs.filter((leg) => leg.status !== 'void');
  const count = bet.reprice?.count || voided.length;
  const label = count === 1 ? t('1 perna anulada') : t('{n} pernas anuladas', { n: count });
  const causes = causesOf(bet);
  const before = bet.reprice?.before ?? bet.odds;
  const after =
    bet.reprice?.after ?? Math.round(live.reduce((acc, leg) => acc * leg.odds, 1) * 100) / 100;
  const named = causes.length > 0 ? causes : [t(VOID_CAUSE_FALLBACK)];
  return `${label} · ${named.join(', ')} · odd ${oddText(before)} → ${oddText(after)}`;
}

/**
 * A multiple whose annulment left it alive: one selection came back, so the
 * ticket pays at the odd of the selections that survived. Says which selection
 * was annulled, why, and the odd it fell from and to — otherwise the player only
 * sees a payout smaller than the combined odd promised, with no explanation. A
 * ticket that lost pays nothing, so restating its odd would explain nothing.
 *
 * The re-pricing is read from the ticket first: a bet whose legs were rewritten
 * or synced without the annulment still explains the odd it actually paid.
 */
export function partialVoidDetail(bet: Bet): string | null {
  if (bet.type !== 'multiple' || bet.status !== 'won') return null;
  if (bet.legs.filter((leg) => leg.status !== 'void').length === 0) return null;
  if (!bet.reprice && bet.legs.every((leg) => leg.status !== 'void')) return null;
  return repriceLine(bet);
}

/**
 * A multiple still open after losing a selection: the odd it would pay is no
 * longer the one it was accepted at, and the card says so before it settles.
 */
export function openRepriceDetail(bet: Bet): string | null {
  if (bet.type !== 'multiple' || bet.status !== 'pending' || !bet.reprice) return null;
  return repriceLine(bet);
}

/**
 * The toast for tickets that closed as refunds. One ticket names its cause; a
 * batch only does when they all share it, so the message never guesses.
 */
export function refundToast(voided: Bet[]): string {
  const refund = voided.reduce((sum, bet) => sum + bet.payout, 0);
  const causes = new Set(voided.map(causeOf));
  if (voided.length === 1)
    return t('Devolvida: {cause} · +{n} pts', { cause: causeOf(voided[0]), n: refund });
  if (causes.size === 1) {
    const only = voided.map((bet) => causeOf(bet))[0];
    return t('Devolvidas: {cause} · +{n} pts', { cause: only, n: refund });
  }
  return t('{n} apostas devolvidas · +{pts} pts', { n: voided.length, pts: refund });
}

/**
 * The toast for a verdict that lands on a ticket this phone had already paid:
 * the payout is restated, so the points move in either direction.
 */
export function correctionToast(bet: Bet, moved: number): string {
  const cause = causeOf(bet);
  if (moved > 0) return t('Devolvida: {cause} · +{n} pts', { cause, n: moved });
  if (moved < 0) return `${cause[0].toUpperCase()}${cause.slice(1)} · −${-moved} pts`;
  return t('Devolvida: {cause}', { cause });
}
