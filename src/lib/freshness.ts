/**
 * How old the last sweep may be before the results on screen are suspect.
 *
 * While the app is open the server sweeps about once a minute (the settlement
 * poll), so a quarter of an hour of silence means nothing has looked for
 * results: either the app is closed and no scheduler ran, or it is failing.
 */
export const STALE_SWEEP_MS = 15 * 60 * 1000;

/** The warning's only wording, so every screen that shows it says the same. */
export const STALE_WARNING = 'Varredura parada — os resultados podem estar velhos.';

/**
 * Whether the heartbeat's last sweep is old enough to warn about.
 *
 * `null` means the heartbeat has not answered yet, not that the referee never
 * ran: the screen must not accuse anything before it has had a chance to speak.
 */
export function sweepStale(lastSweepAt: number | null, now: number): boolean {
  if (lastSweepAt === null) return false;
  return now - lastSweepAt > STALE_SWEEP_MS;
}
