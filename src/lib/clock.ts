/**
 * The clock the betting window closes by.
 *
 * Kick-off is a moment on the referee's calendar, so it is compared with the
 * server's clock and not with this phone's: a device running minutes behind
 * would keep taking tickets for a match already under way, and one running ahead
 * would stop taking them early.
 *
 * Every heartbeat (`/api/heartbeat`) answers with the server's `now`, and the gap
 * between the two clocks is kept here. Until one arrives, this device's clock is
 * all there is.
 */

let skew = 0;

/** Records the server's clock as of this reply; nonsense is ignored. */
export function observeServerNow(serverNow: number, receivedAt = Date.now()) {
  if (!Number.isFinite(serverNow) || serverNow <= 0) return;
  skew = serverNow - receivedAt;
}

/** The server's idea of now, or this device's before the first heartbeat. */
export function serverNow(): number {
  return Date.now() + skew;
}

/** Forgets the referee's clock; the next heartbeat sets it again. */
export function resetClock() {
  skew = 0;
}
