import { oddText, pts } from './format';
import type { Bet, BetStatus } from './wallet';

export interface BetLine {
  /** The ticket's state in the words the account history already uses. */
  label: string;
  /** What was staked, with the odd it was taken at. */
  money: string;
}

const NAMES: Record<BetStatus, [string, string]> = {
  pending: ['Aposta em aberto', 'Múltipla em aberto'],
  won: ['Aposta ganha', 'Múltipla ganha'],
  lost: ['Aposta perdida', 'Múltipla perdida'],
  cashed: ['Aposta fechada', 'Múltipla fechada'],
  void: ['Aposta devolvida', 'Múltipla devolvida'],
};

/** One line for a match card: what the ticket is, its stake and its odd. */
export function betLine(bet: Bet): BetLine {
  const [single, multiple] = NAMES[bet.status];
  return {
    label: bet.type === 'multiple' ? multiple : single,
    money: `${pts(bet.stake)} pts a ${oddText(bet.odds)}`,
  };
}

/**
 * The player's open tickets per match, in the wallet's order (newest first).
 * A ticket leaves the card as soon as it closes or is settled, and a multiple
 * stops showing on a match once that leg is decided even while the ticket still
 * runs on its other legs, so a card only ever shows stakes that can still move.
 */
export function betsByMatch(bets: Bet[]): Map<string, Bet[]> {
  const map = new Map<string, Bet[]>();
  for (const bet of bets) {
    if (bet.status !== 'pending') continue;
    for (const leg of bet.legs) {
      if (leg.status !== 'pending') continue;
      const list = map.get(leg.matchId);
      if (list) list.push(bet);
      else map.set(leg.matchId, [bet]);
    }
  }
  return map;
}
