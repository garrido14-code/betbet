/**
 * Why a leg was annulled, in the player's words — the one copy of this wording.
 *
 * The app (src/lib/refund.ts) and the push (worker/push.js) both read it from
 * here, so the notification, the toast and the history cannot drift apart.
 * Plain JavaScript on purpose: the Worker loads it as it is, with no build step.
 *
 * @type {Record<string, string>}
 */
export const VOID_CAUSE_TEXT = {
  late: 'chegou depois do apito',
  placed: 'foi feita com o jogo a começar',
  postponed: 'o jogo foi adiado',
  missing: 'o jogo não apareceu no calendário',
  expired: 'o resultado não chegou a tempo',
  removed: 'a competição saiu da lista',
};

/** What a ticket says when the server named no cause: it still must explain itself. */
export const VOID_CAUSE_FALLBACK = 'a perna não contou';
