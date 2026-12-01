/**
 * Edge entrypoint for the BetBet website.
 *
 * `/api/*` is the sync API (D1 behind it); everything else is the same Vite
 * bundle the Android WebView already shows.
 */
import { d1Store, handleApi, sweep } from './api.js';
import { FEED_LEAGUES } from './leagues.js';
import { d1FeedStore, handleFeed, warmFeed } from './feed.js';
import { pushConfigFromEnv } from './push.js';

const UNAVAILABLE = JSON.stringify({ error: 'Base de dados indisponível' });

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
 * The external scheduler pings once a minute, so its window is shorter than
 * that: with the app's own 60 s window every other ping would land inside the
 * previous one and do nothing.
 */
const SCHEDULER_SWEEP_MS = 50 * 1000;
const SCHEDULER_GROUPS = 4;

/**
 * The feed warm of one tick, split between the calendar day and the live board.
 *
 * An invocation gets twenty subrequests, and the scheduler's sweep can spend
 * four of them in the same breath, so the warm asks for fifteen and leaves one
 * spare: a tick that ran to the ceiling would have its last fetches refused
 * (`Too many subrequests by single Worker invocation`) and would store less
 * than this one does. At twelve a tick the 220-competition day is full in about
 * twenty ticks, and the live boards of the competitions playing today cycle in
 * three.
 */
export const DAY_WARM = 12;
export const LIVE_WARM = 3;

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
 */
export async function warmBothDays(store, options = {}) {
  if (!store) return null;
  const day = await warmFeed(store, { ...options, maxFetches: options.dayFetches ?? DAY_WARM }).catch(() => null);
  const busy = Array.isArray(day?.busy) ? day.busy : FEED_LEAGUES;
  const live = await warmFeed(store, {
    ...options,
    day: 'live',
    leagues: busy.length > 0 ? busy : FEED_LEAGUES,
    maxFetches: options.liveFetches ?? LIVE_WARM,
  }).catch(() => null);
  return { day: day ?? null, live: live ?? null };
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
    if (pathname === '/api/feed') {
      return handleFeed(request, ctx, { store: env.DB ? d1FeedStore(env.DB) : undefined });
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const store = storeFor(env);
      if (!store) {
        return new Response(UNAVAILABLE, {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      try {
        await store.ready();
      } catch {
        return new Response(UNAVAILABLE, {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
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
        adminToken: env.ADMIN_TOKEN,
        push,
        // Immediate help after an upload: it just indexed the client's pending
        // legs, so try a small sweep without delaying the sync.
        afterPush: () =>
          ctx.waitUntil(sweep(store, { now: Date.now(), maxGroups: 2, push }).catch(() => undefined)),
        // Called by `/api/settlements` once the caller is authenticated, right
        // before the legs are read. Bounded, throttled, and never fatal.
        // The external scheduler's ping: same bounded sweep, no deadline, so a
        // result closes even with nobody on the site.
        tick: () => {
          // Before the first visitor opens the app, the scheduler fills the day's
          // feed and the live boards. It runs beside the sweep and shares the
          // twenty subrequests an invocation gets: the sweep uses four
          // scoreboards, the warm twelve plus three. The answer waits for both,
          // so neither is cut short by an idle timer, and the reply says how much
          // of the feed landed.
          const warm = warmBothDays(env.DB ? d1FeedStore(env.DB) : null).catch(() => null);
          const swept = sweepIfDue(store, 'scheduler', {
            every: SCHEDULER_SWEEP_MS,
            maxGroups: SCHEDULER_GROUPS,
            push,
          });
          return Promise.all([swept, warm]).then(([result, feed]) => ({ sweep: result, feed }));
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
    ctx?.waitUntil?.(warmBothDays(d1FeedStore(env.DB)).catch(() => undefined));
    await sweepIfDue(store, 'scheduler', {
      every: SCHEDULER_SWEEP_MS,
      maxGroups: SCHEDULER_GROUPS,
      push: pushConfigFromEnv(env),
    });
  },
};
