/**
 * The screens the app can show, and what belongs to each.
 *
 * The strip lives on the games page alone: it scrolls that page's list, so it
 * has a day to speak for. No other tab has one — Ao Vivo lists every live game
 * whatever the day it kicked off, and Bilhete, Ranking, Sala and Conta hold no
 * fixtures at all — and a strip there would announce a choice the screen cannot
 * show, or contradict it.
 */

export type Tab = 'jogos' | 'vivo' | 'bilhete' | 'ranking' | 'sala' | 'conta';

export const TABS: Tab[] = ['jogos', 'vivo', 'bilhete', 'ranking', 'sala', 'conta'];

/** Whether the strip belongs on that tab. */
export function showsStrip(tab: Tab): boolean {
  return tab === 'jogos';
}
