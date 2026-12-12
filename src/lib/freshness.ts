/**
 * How old the feed's last confirmation may be before the results on screen are
 * suspect.
 *
 * A sweep confirms the feed when every group it asked about answered (a sweep
 * with nothing to ask is not a failure either), so while the app is open the
 * server confirms about once a minute. A quarter of an hour without a single
 * confirmation means results are no longer arriving: either no scheduler ran,
 * or the sweep ran and the feed refused.
 */
export const STALE_RESULTS_MS = 15 * 60 * 1000;

/**
 * The warning's only wording, so every screen that shows it says the same.
 *
 * It talks about the odds, not the results: the referee keeps confirming
 * results when the odds feed is held back, so blaming the results would be
 * false. The odds are what the screen cannot vouch for.
 */
export const STALE_WARNING = 'Odds sem confirmação — podem estar velhas.';

/** Minutes in the freshness window, for wording that quotes it. */
const STALE_MINUTES = Math.round(STALE_RESULTS_MS / 60_000);

/**
 * Said right after a hand refresh the server answered from its cache.
 *
 * The guard closes the day when its write allowance is spent, and the board
 * that comes back is the one already on screen. Without a word the button looks
 * broken.
 */
export const HELD_BACK_WARNING =
  'Odds não confirmadas agora: o servidor está no limite de escritas e devolveu a placa que já tinha. Tenta daqui a pouco.';

/** Marker on odds that come from a feed whose last confirmation is old. */
export const UNCONFIRMED_ODDS_TAG = 'Odds por confirmar';

/** Explains, before a bet is accepted, what an unconfirmed odd means. */
export const UNCONFIRMED_ODDS_NOTE = `O feed não está confirmado: ou não confirma há mais de ${STALE_MINUTES} minutos, ou não foi possível falar com o servidor. As odds podem ter mudado; o bilhete fica registado com as que vês agora.`;

/** One line in the slip: the bet cannot be accepted without an extra tap. */
export const UNCONFIRMED_ODDS_WARNING = 'Odds por confirmar — vais ter de confirmar antes de apostar.';

/**
 * Whether the feed's last confirmation is old enough to warn about.
 *
 * `null` means the heartbeat has not answered yet, not that the feed never
 * confirmed anything: the screen must not accuse anything before it has had a
 * chance to speak.
 */
export function resultsStale(lastConfirmedAt: number | null, now: number): boolean {
  if (lastConfirmedAt === null) return false;
  return now - lastConfirmedAt > STALE_RESULTS_MS;
}

export type FeedState = 'unknown' | 'confirmed' | 'unconfirmed';

/**
 * What the screen may say about the feed.
 *
 * `unknown` is the only silent state, and it lasts only while the first
 * heartbeat is still in flight: the screen must not accuse the feed before it
 * has had a chance to answer. A failed heartbeat is different from silence — it
 * means offline or a server that refused, so the odds on screen cannot be
 * confirmed and the feed counts as `unconfirmed`.
 */
export function feedState(
  lastConfirmedAt: number | null,
  heartbeatFailed: boolean,
  now: number,
): FeedState {
  if (heartbeatFailed) return 'unconfirmed';
  if (lastConfirmedAt === null) return 'unknown';
  return now - lastConfirmedAt > STALE_RESULTS_MS ? 'unconfirmed' : 'confirmed';
}
