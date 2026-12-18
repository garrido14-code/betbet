import { t } from './i18n';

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
 * The warning when the feed stopped answering: no contact, or an answer older
 * than the window.
 *
 * It talks about the odds, not the results: the referee keeps confirming
 * results when the odds feed is held back, so blaming the results would be
 * false. The odds are what the screen cannot vouch for.
 */
export const NO_CONTACT_WARNING = 'Sem contacto com o servidor — as odds podem estar velhas.';

/**
 * The warning when the worker held the feed back to stay inside its writes.
 *
 * It names the cause, because these odds are not wrong: they are the ones the
 * server already had, and the guard lets go of them on its own. Saying "sem
 * contacto" here would blame a server that is answering.
 */
export const HELD_BACK_ODDS_WARNING =
  'Servidor no limite — as odds vêm da última cópia e podem estar atrasadas.';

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
  'Odds não confirmadas agora: o servidor está no limite e devolveu a placa que já tinha. Tenta daqui a pouco.';

/** Marker on odds that come from a feed whose last confirmation is old. */
export const UNCONFIRMED_ODDS_TAG = 'Odds por confirmar';

/** Explains, before a bet is accepted, what an unconfirmed odd means. */
const UNCONFIRMED_ODDS_NOTE_SOURCE =
  'O feed não está confirmado: ou não confirma há mais de {min} minutos, ou não foi possível falar com o servidor. As odds podem ter mudado; o bilhete fica registado com as que vês agora.';
export const UNCONFIRMED_ODDS_NOTE = UNCONFIRMED_ODDS_NOTE_SOURCE.replace(
  '{min}',
  String(STALE_MINUTES),
);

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
 * `lastConfirmedAt` is the newest confirmation from either side: the referee's
 * heartbeat or a feed answer this device received. `unknown` is the only silent
 * state, and it lasts only while nothing has confirmed and no attempt has
 * failed. A failed heartbeat is different from silence — it means offline or a
 * server that refused — but a fresh confirmation still wins: the odds arrived,
 * and a missed status check does not make them old.
 */
export function feedState(
  lastConfirmedAt: number | null,
  heartbeatFailed: boolean,
  now: number,
): FeedState {
  if (lastConfirmedAt !== null) {
    return now - lastConfirmedAt > STALE_RESULTS_MS ? 'unconfirmed' : 'confirmed';
  }
  return heartbeatFailed ? 'unconfirmed' : 'unknown';
}

/**
 * The line a screen shows, chosen by the reason the feed cannot be trusted.
 *
 * Held back comes first: the server is answering, so the lost-contact text
 * would be false even when the heartbeat is also old.
 */
export function oddsWarning(state: FeedState, heldBack: boolean): string | null {
  if (heldBack) return t(HELD_BACK_ODDS_WARNING);
  return state === 'unconfirmed' ? t(NO_CONTACT_WARNING) : null;
}

/** The extra-tap note, worded for the current language. */
export function unconfirmedOddsNote(): string {
  return t(UNCONFIRMED_ODDS_NOTE_SOURCE, { min: STALE_MINUTES });
}
