/**
 * Edge entrypoint for the BetBet website.
 *
 * `/api/*` is the sync API (D1 behind it); everything else is the same Vite
 * bundle the Android WebView already shows.
 */
import { d1Store, handleApi, sweep, finalizeLeaguesAndNotify } from './api.js';
import { FEED_LEAGUES } from './leagues.js';
import {
  DAY_TTL_RELAXED_MS,
  DAY_TTL_TIGHT_MS,
  MAX_FETCHES,
  d1FeedStore,
  feedDayKey,
  handleFeed,
  playingOf,
  warmFeed,
  writeGuard,
  writesFor,
} from './feed.js';
import { handleCupsFeed } from './cups.js';
import { handleCalibrationReport, handlePortugalFeed } from './portugal.js';
import { pushConfigFromEnv } from './push.js';
import { d1FeedTraffic, flushFeedMetrics } from './feed-metrics.js';
import { langOf, translateError } from './i18n.js';

/**
 * How often the referee runs on its own. The Sites manifest accepts no cron
 * field (`triggers` is rejected; only entrypoint, compatibilityDate, modules,
 * compatibilityFlags, assetsDirectory, spa, runtime, realtime and cache are
 * allowed), so the Worker cannot be woken here on a schedule: every `/api/*`
 * request checks this and sweeps when it is due, and the external scheduler
 * pings `/api/tick` every few minutes. `scheduled` below runs the same code on
 * a host that does support Cron Triggers.
 */
const SWEEP_EVERY_MS = 10 * 60 * 1000;

/**
 * The rhythm while someone is actually asking for verdicts. The app polls
 * `/api/settlements` every minute, so this is what makes a match that just
 * ended close in front of the player instead of up to ten minutes later.
 * Still a throttle: the claim written before the sweep stays the lock.
 */
export const REACTIVE_SWEEP_MS = 60 * 1000;

/** One D1 read per minute per isolate is enough to notice that a sweep is due. */
const CHECK_EVERY_MS = 60 * 1000;

/** A verdict request waits at most this long for the sweep before answering. */
const REACTIVE_WAIT_MS = 4000;
/** The reactive sweep looks at a couple of scoreboards, not the whole queue. */
const REACTIVE_GROUPS = 2;
/**
 * The external scheduler pings every few minutes. Its window is shorter than
 * the app's so a ping after a quiet spell is not skipped just because a
 * request-triggered sweep ran moments before.
 */
const SCHEDULER_SWEEP_MS = 50 * 1000;
const SCHEDULER_GROUPS = 4;

/**
 * The feed warm of one tick, split between the calendar day and the live board.
 *
 * An invocation gets twenty subrequests and the scheduler's sweep spends some
 * of them on the scoreboards it needs, so the warm no longer asks for a fixed
 * fifteen: it takes what the sweep left (`MAX_FETCHES - sweep.fetched`). A
 * quiet sweep therefore buys the day seventeen competitions instead of twelve,
 * and the 220-competition table fills in about twelve ticks instead of
 * nineteen. The calendar day gets the rest.
 *
 * Six of them are reserved for the live board, and six is a rotation over the
 * live window — never a sweep of the table: the warm asks for the competitions
 * the day says are playing (`playing`), on the pitch first and those kicking
 * off within half an hour next. Measured on 2 December 2026: 220 competitions
 * stored, 23 with a match, 4 in the live window at 09:00 UTC, and the busiest
 * evening in the week the store held (4 December) reached 15 at once. Six a
 * tick gives a fifteen-competition evening a fifteen-minute round, so a live
 * score is at most about twelve minutes old; three gave twenty-five. Three
 * spread over the 220 the live store itself lists — its scoreboards also return
 * finished fixtures — would take about six hours.
 *
 * Most of the twenty would buy only a few more minutes at the day's expense,
 * and the day's work is real: those 23 competitions have odds and kick-off
 * changes the app bets on, with a ten-minute TTL, and 14 fetches a tick still
 * refresh them every other tick. The client also refreshes the leagues it shows
 * on every poll, so the warm is a head start, not the only path to a moving
 * score.
 *
 * Six is a ceiling, not a quota: a window with fewer competitions leaves
 * fetches the live board cannot use, and they go back to the day. At 09:00 on
 * 2 December one competition was on the pitch, so five of the six were better
 * spent on the day's 23 matches with odds to move.
 */
export const LIVE_WARM = 6;

let checkedAt = 0;

function storeFor(env) {
  return env.DB ? d1Store(env.DB) : null;
}

/**
 * Sweeps unless the last run is younger than `every`. Never throws.
 * Returns the sweep result, or null when it was skipped or failed early.
 */
export async function sweepIfDue(store, trigger, options = {}) {
  const every = Number(options.every) > 0 ? Number(options.every) : SWEEP_EVERY_MS;
  const now = Date.now();
  // The admin panel warns when the scheduler stops pinging, even if a
  // request-triggered sweep has run since.
  // The GitHub schedule and an external cron record separate pings: a cron that
  // keeps sweeping must not hide a stopped GitHub schedule from the watchdog.
  if (trigger === 'scheduler' || trigger === 'scheduler-cron') {
    try {
      await store.markSchedulerPing?.(now, trigger === 'scheduler-cron' ? 'cron' : 'primary');
    } catch {
      /* a failed ping write must not break the sweep */
    }
  }
  try {
    const last = await store.lastSweep();
    if (last && now - last.at < every) return null;
  } catch {
    return null;
  }
  // Claim the slot before fetching, so two requests cannot sweep at once.
  try {
    await store.markSweep(now, { ok: true, trigger, running: true });
  } catch {
    return null;
  }
  try {
    const result = await sweep(store, {
      now,
      push: options.push,
      ...(options.maxGroups ? { maxGroups: options.maxGroups } : {}),
    });
    // `closed` is the notification work, not something the heartbeat should
    // carry: the heartbeat is a small public document.
    const { closed, ...detail } = result;
    await store.markSweep(now, { ok: true, trigger, ...detail });
    return result;
  } catch (error) {
    await store
      .markSweep(now, { ok: false, trigger, error: String(error?.message ?? error) })
      .catch(() => undefined);
    return null;
  }
}

/**
 * Warms the day the app opens on, then the live boards of the competitions that
 * day says are actually playing. Both are bounded, both report what they saved,
 * and a failure in either never stops the other.
 *
 * The day spends on the competitions that play it before the ones it has cached
 * as empty, and keeps two of its fetches for those empties: without that slice
 * a fixture ESPN publishes after the first warm would never be found.
 */
export async function warmBothDays(store, options = {}) {
  if (!store) return null;
  // The day and the live board share one invocation's budget, so the two
  // together never ask for more scoreboards than the runtime lets them fetch.
  const budget = Math.max(0, Number(options.budget ?? MAX_FETCHES) || 0);
  // The sweep spent the whole invocation, so there is nothing to fetch: warming
  // nothing is the answer, and it must not cost a D1 read to find that out.
  if (budget === 0) return { day: null, live: null };
  const reserved = Math.max(0, Math.min(options.liveFetches ?? LIVE_WARM, budget));
  const pinned = options.liveFetches !== undefined || options.dayFetches !== undefined;
  const now = typeof options.now === 'function' ? options.now() : (options.now ?? Date.now());
  const dayKey = options.day ?? feedDayKey(now);

  // What today has already written, read from the rows themselves: the day's
  // rows carry their own write counts, and the live board's count is what it
  // wrote since the day opened. Reading the live board here also saves the live
  // warm a read of its own.
  let liveSnapshot = null;
  let budgetRow = null;
  try {
    [liveSnapshot, budgetRow] = await Promise.all([store.read('live'), store.budget?.(dayKey) ?? null]);
  } catch {
    liveSnapshot = null;
    budgetRow = null;
  }
  const liveBase = writesFor({}, liveSnapshot?.leagues, 0);

  // The live window is read from the day *before* anything is fetched, so the
  // split is decided once. Warming the day first and topping it up afterwards
  // was wrong: a scoreboard that comes back unchanged is not written, so its
  // `at` stays old and the top-up asked for the very boards the first pass had
  // just fetched instead of moving down the table.
  let snapshot = null;
  try {
    snapshot = await store.read(dayKey);
  } catch {
    snapshot = null;
  }
  // The day's share of the bill is its own rows plus the live board's writes
  // since the day opened, which is what makes the count exact without a write.
  // A failed read must not silence the warm: without a count the guard stays
  // open, which is the old behaviour.
  const dayWrites = liveSnapshot ? writesFor(snapshot?.leagues, liveSnapshot.leagues, budgetRow?.liveBase) : 0;
  const mode = writeGuard(dayWrites);
  const known = snapshot ? Object.keys(snapshot.leagues ?? {}).length : 0;
  const playing = snapshot ? playingOf(snapshot.leagues, now) : [];

  // A live competition has one scoreboard moving, so a window with fewer
  // competitions than the reservation leaves fetches the live board cannot use,
  // and they go to the day: on 2 December at 09:00 only one league was on the
  // pitch, and the other two were worth more on the day's 23 matches with odds
  // to move. A caller that pinned the split keeps it, and a cold day (nothing
  // stored yet) keeps its reservation: it knows no window yet.
  const liveFetches = pinned || known === 0 ? reserved : Math.min(reserved, playing.length);
  const dayFetches = Math.max(0, options.dayFetches ?? budget - liveFetches);

  // The snapshot above is the day this pass would read anyway: handing it over
  // keeps the tick at one D1 read for the day. The live board is the other one,
  // and the guard's count is what it buys.
  const day = await warmFeed(store, {
    ...options,
    snapshot,
    maxFetches: dayFetches,
    discovery: mode === 'normal',
    ttlMs:
      mode === 'throttle' ? DAY_TTL_RELAXED_MS : mode === 'tight' ? DAY_TTL_TIGHT_MS : undefined,
  }).catch(() => null);
  const busy = Array.isArray(day?.busy) ? day.busy : FEED_LEAGUES;
  const live = await warmFeed(store, {
    ...options,
    day: 'live',
    // The guard already read the live board: the warm reuses it instead of
    // paying a second read of the same rows in the same tick.
    snapshot: liveSnapshot ?? undefined,
    leagues: busy.length > 0 ? busy : FEED_LEAGUES,
    // The scoreboards a live tick can actually change: the day it just warmed
    // knows the kick-offs, so this costs no fetch of its own.
    priority: Array.isArray(day?.playing) ? day.playing : playing,
    maxFetches: liveFetches,
  }).catch(() => null);
  // Opening the day's budget row is the guard's only write: one a day, and it
  // records where the live counter stood so its writes can be told apart.
  if (!budgetRow && liveSnapshot && typeof store.openBudget === 'function') {
    await store.openBudget(dayKey, liveBase, now).catch(() => undefined);
  }
  return { day: day ?? null, live: live ?? null, budget: { writes: dayWrites, mode } };
}

/**
 * Warms the feed with what the sweep did not spend: the invocation's twenty
 * subrequests minus the scoreboards the sweep fetched. The sweep runs first for
 * that reason — side by side, with a fixed warm of fifteen, a quiet sweep left
 * five of the twenty unspent on every tick.
 */
export async function warmAfterSweep(swept, store, options = {}) {
  const spent =
    Math.max(0, Number(swept?.fetched) || 0) + Math.max(0, Number(swept?.deferredCalls) || 0);
  return warmBothDays(store, { ...options, budget: Math.max(0, MAX_FETCHES - spent) }).catch(() => null);
}

/**
 * Resolves with the promise's value, or undefined once the deadline passes.
 * The sweep keeps running in the meantime; the next poll picks up its result.
 * The timer is always cleared, so a request never waits out a deadline the
 * sweep already beat.
 */
async function withDeadline(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms, undefined);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    // The feed has its own cache and needs no database, so it answers even when
    // D1 is unavailable. Everything below it is the sync API.
    const feedPath =
      pathname === '/api/feed' || pathname === '/api/portugal' || pathname === '/api/cups';
    if (feedPath) {
      const store = env.DB ? { ...d1FeedStore(env.DB), ...d1FeedTraffic(env.DB) } : undefined;
      const waitUntil = ctx?.waitUntil ? (promise) => ctx.waitUntil(promise) : undefined;
      const response =
        pathname === '/api/feed'
          ? await handleFeed(request, ctx, { store })
          : pathname === '/api/portugal'
            ? await handlePortugalFeed(request, ctx, { store })
            : await handleCupsFeed(request, ctx, { store });
      await flushFeedMetrics(store, feedDayKey(), { waitUntil });
      return response;
    }
    // The calibration lives in the feed's own table, so it answers here rather
    // than behind the sync API's store; the ADMIN_TOKEN is the same one.
    if (pathname === '/api/admin/calibration') {
      return handleCalibrationReport(request, {
        store: env.DB ? d1FeedStore(env.DB) : undefined,
        adminToken: env.ADMIN_TOKEN,
      });
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const store = storeFor(env);
      const unavailable = JSON.stringify({
        error: translateError(langOf(request), 'Base de dados indisponível'),
      });
      const unavailableResponse = () =>
        new Response(unavailable, {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      if (!store) return unavailableResponse();
      try {
        await store.ready();
      } catch {
        return unavailableResponse();
      }

      // A player asking for verdicts gets a sweep before the reply, so the legs
      // that just closed are already in it. Every other route only keeps the
      // ten-minute heartbeat, which costs one D1 read a minute per isolate.
      const push = pushConfigFromEnv(env);
      const verdicts = pathname === '/api/settlements';
      if (!verdicts && Date.now() - checkedAt > CHECK_EVERY_MS) {
        checkedAt = Date.now();
        ctx.waitUntil(sweepIfDue(store, 'request', { push }));
      }

      return handleApi(request, store, {
        fetch,
        waitUntil: ctx?.waitUntil ? (promise) => ctx.waitUntil(promise) : undefined,
        adminToken: env.ADMIN_TOKEN,
        tickToken: env.TICK_TOKEN,
        cronToken: env.CRON_TOKEN,
        push,
        // Immediate help after an upload: it just indexed the client's pending
        // legs, so try a small sweep without delaying the sync.
        afterPush: () =>
          ctx.waitUntil(sweep(store, { now: Date.now(), maxGroups: 2, push }).catch(() => undefined)),
        // Called by `/api/settlements` once the caller is authenticated, right
        // before the legs are read. Bounded, throttled, and never fatal.
        // The external scheduler's ping: same bounded sweep, no deadline, so a
        // result closes even with nobody on the site.
        tick: async (source) => {
          // Before the first visitor opens the app, the scheduler fills the day's
          // feed and the live boards. The sweep goes first because the two share
          // the twenty subrequests an invocation gets: the warm then asks for
          // what the sweep left, so a quiet sweep buys the day seventeen
          // competitions and the table fills in about twelve ticks. The answer
          // waits for both, so neither is cut short by an idle timer, and the
          // reply says how much of the feed landed.
          const swept = await sweepIfDue(store, source === 'cron' ? 'scheduler-cron' : 'scheduler', {
            every: SCHEDULER_SWEEP_MS,
            maxGroups: SCHEDULER_GROUPS,
            push,
          });
          const feed = await warmAfterSweep(swept, env.DB ? d1FeedStore(env.DB) : null);
          return { sweep: swept, feed };
        },
        beforeSettlements: () =>
          withDeadline(
            sweepIfDue(store, 'settlement-poll', {
              every: REACTIVE_SWEEP_MS,
              maxGroups: REACTIVE_GROUPS,
              push,
            }),
            REACTIVE_WAIT_MS,
          ),
      });
    }
    return env.ASSETS.fetch(request);
  },

  /**
   * A cron trigger on the Worker itself: same sweep and heartbeat as the
   * external tick, so a result closes with nobody on the site.
   */
  async scheduled(controller, env, ctx) {
    const store = storeFor(env);
    if (!store) return;
    try {
      await store.ready();
    } catch {
      return;
    }
    const push = pushConfigFromEnv(env);
    // Finalize leagues (idempotent), credit prizes and send the weekly recap.
    try {
      await finalizeLeaguesAndNotify(store, Date.now(), push);
    } catch {
      /* finalization never breaks the scheduled run */
    }
    const swept = await sweepIfDue(store, 'scheduler', {
      every: SCHEDULER_SWEEP_MS,
      maxGroups: SCHEDULER_GROUPS,
      push,
    });
    const feedStore = env.DB ? { ...d1FeedStore(env.DB), ...d1FeedTraffic(env.DB) } : null;
    ctx?.waitUntil?.(
      warmAfterSweep(swept, feedStore)
        .then(() => flushFeedMetrics(feedStore, feedDayKey(), { force: true }))
        .catch(() => undefined),
    );
  },
};
