import { oddText, pts } from './format';
import type { Bet } from './wallet';

export interface BetLine {
  /** The ticket in the words the card uses. */
  label: string;
  /** What was staked, with the odd it was taken at. */
  money: string;
}

/** One line for a match card: what the ticket is, its stake and its odd. */
export function betLine(bet: Bet): BetLine {
  return {
    label: bet.type === 'multiple' ? 'Múltipla em aberto' : 'Aposta em aberto',
    money: `${pts(bet.stake)} pts a ${oddText(bet.odds)}`,
  };
}

/**
 * The player's open tickets per match, in the wallet's order (newest first).
 * Only tickets and legs still to be decided are grouped, so a card never shows
 * a stake that can no longer move — including a decided leg of an open multiple.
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
