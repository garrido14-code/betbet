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

/**
 * How the bar under the header appears on a tab.
 *
 * `strip` scrolls the day's fixtures. The other tabs get `gap`: the same bar,
 * held empty, so the content below starts at the same height whichever tab is
 * open and nothing jumps when the player changes tab.
 */
export type StripMode = 'strip' | 'gap';

export function stripMode(tab: Tab): StripMode {
  return tab === 'jogos' ? 'strip' : 'gap';
}
