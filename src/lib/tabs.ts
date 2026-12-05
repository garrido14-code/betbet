/**
 * The screens the app can show, and the one rule about them: the strip lives on
 * the games page alone. It scrolls that page's list, so it has a day to speak
 * for; no other tab has one — Ao Vivo lists every live game whatever the day it
 * kicked off, and Bilhete, Ranking, Sala and Conta hold no fixtures — and a
 * strip there would announce a choice the screen cannot show, or contradict it.
 */

export type Tab = 'jogos' | 'vivo' | 'bilhete' | 'ranking' | 'sala' | 'conta';

export function showsStrip(tab: Tab): boolean {
  return tab === 'jogos';
}
