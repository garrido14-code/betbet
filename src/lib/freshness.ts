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

/** The warning's only wording, so every screen that shows it says the same. */
export const STALE_WARNING = 'Resultados sem confirmação — podem estar velhos.';

/** Minutes in the freshness window, for wording that quotes it. */
const STALE_MINUTES = Math.round(STALE_RESULTS_MS / 60_000);

/** Marker on odds that come from a feed whose last confirmation is old. */
export const UNCONFIRMED_ODDS_TAG = 'Odds por confirmar';

/** Explains, before a bet is accepted, what an unconfirmed odd means. */
export const UNCONFIRMED_ODDS_NOTE = `O feed de resultados não confirma há mais de ${STALE_MINUTES} minutos. As odds podem ter mudado; o bilhete fica registado com as que vês agora.`;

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
