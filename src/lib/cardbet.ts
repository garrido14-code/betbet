import { oddText, pts } from './format';
import { t } from './i18n';
import type { Bet } from './wallet';

/** One line for a match card: what the ticket is, its stake and its odd. */
export function betLine(bet: Bet): { label: string; money: string } {
  return {
    label: bet.type === 'multiple' ? t('Múltipla em aberto') : t('Aposta em aberto'),
    money: t('{stake} pts a {odd}', { stake: pts(bet.stake), odd: oddText(bet.odds) }),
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
