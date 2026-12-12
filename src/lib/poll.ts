/**
 * Which competitions the live poll asks.
 *
 * The 30-second poll follows the leagues that have shown a match today, so a
 * competition that was idle this morning would never be asked again and a fixture
 * ESPN adds later would only arrive on a manual refresh. Each poll therefore also
 * asks a slice of the idle competitions, and this module decides that slice: every
 * one of them is asked once per sweep, spread over a handful of polls.
 */

/** Polls a full sweep of the idle list is spread over. */
export const IDLE_SWEEP_POLLS = 10;

/** How often the live board is asked while the app sits on the games list. */
export const LIVE_POLL_MS = 30_000;

/**
 * And while the live screen is open. The wait a goal sees is the server's cache
 * plus this poll, so asking faster than this buys nothing but requests: the
 * server keeps a live board for thirty seconds, and that cache is what keeps a
 * match day inside its write budget.
 */
export const LIVE_TAB_POLL_MS = 10_000;

/**
 * The live poll's period. The live screen is the one place where a score
 * changing is the whole point, so it asks three times as often; every other
 * screen keeps the slower beat and its lighter request budget.
 */
export function livePollMs(onLiveTab: boolean): number {
  return onLiveTab ? LIVE_TAB_POLL_MS : LIVE_POLL_MS;
}

/** How many idle competitions one poll asks, so a sweep lasts about that long. */
export function sweepSize(total: number, polls: number = IDLE_SWEEP_POLLS): number {
  return Math.max(1, Math.ceil(total / Math.max(1, polls)));
}

/**
 * Stateful slice picker: call it with the idle slugs every poll and it answers the
 * ones this poll should ask. The picked slugs are remembered rather than counted,
 * because the idle list shrinks as competitions are discovered and an index would
 * skip some of them. A sweep that has covered everything starts over.
 */
export function createIdleSweep(size: number) {
  const swept = new Set<string>();
  return (idle: string[]): string[] => {
    let pending = idle.filter((slug) => !swept.has(slug));
    if (pending.length === 0) {
      swept.clear();
      pending = idle;
    }
    const slice = pending.slice(0, Math.max(1, size));
    for (const slug of slice) swept.add(slug);
    return slice;
  };
}
