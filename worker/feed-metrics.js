/**
 * Shared feed traffic counters, threshold alerts and the batched D1 writer.
 *
 * The counters live in memory for the length of one invocation and leave in a
 * single daily row. Every route that reaches an external feed records its HTTP
 * calls here, so the total covers the app sync, cash-out, late arrivals, the
 * sweep and the feed endpoints themselves.
 */

export const METRIC_KEYS = [
  'httpCalls',
  'cacheHits',
  'cacheMisses',
  'coalesced',
  'rateLimited',
  'unavailable',
  'budgetStops',
];

export const ROUTE_KEYS = ['validation', 'cashout', 'late', 'sweep', 'feed', 'portugal', 'cups'];
export const PROVIDER_KEYS = ['espn', 'pt', 'cup'];

/** Daily HTTP feed alert: 80% of the 5 000-call planning target. */
export const FEED_HTTP_TARGET = 5000;
export const FEED_HTTP_ALERT_AT = Math.round(FEED_HTTP_TARGET * 0.8);
/** Batch local counters for this long before writing the shared row. */
export const FEED_BATCH_MS = 2000;
/** One alert of each kind per day is kept at most this often. */
export const FEED_ALERT_WINDOW_MS = 10 * 60 * 1000;

export const feedMetrics = {
  ...Object.fromEntries(METRIC_KEYS.map((key) => [key, 0])),
  routes: Object.fromEntries(ROUTE_KEYS.map((key) => [key, 0])),
  providers: Object.fromEntries(PROVIDER_KEYS.map((key) => [key, 0])),
};

export function bumpMetric(key, count = 1) {
  if (key in feedMetrics && METRIC_KEYS.includes(key)) feedMetrics[key] += count;
}

/** One real HTTP feed request: total plus its route and provider. */
export function bumpFeedCall(route, provider, count = 1) {
  feedMetrics.httpCalls += count;
  if (route && route in feedMetrics.routes) feedMetrics.routes[route] += count;
  if (provider && provider in feedMetrics.providers) feedMetrics.providers[provider] += count;
}

export function trafficFrom(source, extra = {}) {
  const out = { ...extra };
  for (const key of METRIC_KEYS) out[key] = Number(source?.[key]) || 0;
  out.routes = {};
  for (const key of ROUTE_KEYS) {
    out.routes[key] =
      Number(source?.routes?.[key]) || Number(source?.[`route${key[0].toUpperCase()}${key.slice(1)}`]) || 0;
  }
  out.providers = {};
  for (const key of PROVIDER_KEYS) {
    out.providers[key] =
      Number(source?.providers?.[key]) || Number(source?.[`provider${key[0].toUpperCase()}${key.slice(1)}`]) || 0;
  }
  out.alert =
    out.unavailable > 0 ||
    out.rateLimited > 0 ||
    out.budgetStops > 0 ||
    out.httpCalls >= FEED_HTTP_ALERT_AT;
  out.alertThreshold = FEED_HTTP_ALERT_AT;
  return out;
}

export function resetFeedMetrics() {
  for (const key of METRIC_KEYS) feedMetrics[key] = 0;
  for (const key of ROUTE_KEYS) feedMetrics.routes[key] = 0;
  for (const key of PROVIDER_KEYS) feedMetrics.providers[key] = 0;
}

export function feedMetricsSnapshot() {
  return trafficFrom(feedMetrics);
}

export function drainFeedMetrics() {
  const delta = {};
  let any = false;
  for (const key of METRIC_KEYS) {
    if (feedMetrics[key] > 0) {
      delta[key] = feedMetrics[key];
      feedMetrics[key] = 0;
      any = true;
    }
  }
  const routes = {};
  for (const key of ROUTE_KEYS) {
    if (feedMetrics.routes[key] > 0) {
      routes[key] = feedMetrics.routes[key];
      feedMetrics.routes[key] = 0;
      any = true;
    }
  }
  const providers = {};
  for (const key of PROVIDER_KEYS) {
    if (feedMetrics.providers[key] > 0) {
      providers[key] = feedMetrics.providers[key];
      feedMetrics.providers[key] = 0;
      any = true;
    }
  }
  if (Object.keys(routes).length > 0) delta.routes = routes;
  if (Object.keys(providers).length > 0) delta.providers = providers;
  return any ? delta : null;
}

export function restoreFeedMetrics(delta) {
  for (const key of METRIC_KEYS) feedMetrics[key] += Number(delta?.[key]) || 0;
  for (const key of ROUTE_KEYS) feedMetrics.routes[key] += Number(delta?.routes?.[key]) || 0;
  for (const key of PROVIDER_KEYS) feedMetrics.providers[key] += Number(delta?.providers?.[key]) || 0;
}

async function writeFeedMetrics(store, day, delta) {
  try {
    const row = await store.addFeedTraffic(day, delta);
    const traffic = trafficFrom(row ?? delta, { day });
    if (traffic.alert && typeof store.addFeedAlert === 'function') {
      const now = Date.now();
      const kind =
        traffic.budgetStops > 0
          ? 'budget'
          : traffic.unavailable > 0
            ? 'unavailable'
            : traffic.rateLimited > 0
              ? 'rateLimited'
              : 'httpCalls';
      await store.addFeedAlert(day, { at: now, kind, detail: traffic }, now).catch(() => undefined);
    }
  } catch {
    restoreFeedMetrics(delta);
  }
}

let batchTimer = null;
let batchStore = null;
let batchDay = null;
let batchPromise = null;

function scheduleBatch(store, day, waitUntil) {
  if (batchTimer && batchStore === store) {
    waitUntil(batchPromise);
    return;
  }
  batchStore = store;
  batchDay = day;
  batchPromise = new Promise((resolve) => {
    batchTimer = setTimeout(async () => {
      const pendingStore = batchStore;
      const pendingDay = batchDay;
      batchTimer = null;
      batchStore = null;
      batchDay = null;
      batchPromise = null;
      const delta = drainFeedMetrics();
      if (delta && pendingStore) await writeFeedMetrics(pendingStore, pendingDay, delta);
      resolve();
    }, FEED_BATCH_MS);
  });
  waitUntil(batchPromise);
}

/**
 * Sends the local counters to the shared daily row. Production D1 stores are
 * batched: several rapid requests in the same isolate share one write after a
 * short delay, kept alive by the Worker's waitUntil. Reads and forced flushes
 * write immediately.
 */
export async function flushFeedMetrics(store, day, options = {}) {
  if (!store || typeof store.addFeedTraffic !== 'function') {
    const delta = drainFeedMetrics();
    if (delta) restoreFeedMetrics(delta);
    return;
  }
  if (store.feedTrafficBatched && typeof options.waitUntil === 'function' && !options.force) {
    scheduleBatch(store, day, options.waitUntil);
    return;
  }
  const delta = drainFeedMetrics();
  if (!delta) return;
  await writeFeedMetrics(store, day, delta);
}

export async function sharedFeedTraffic(store, day) {
  await flushFeedMetrics(store, day, { force: true });
  let row = null;
  if (store && typeof store.feedTraffic === 'function') {
    try {
      row = await store.feedTraffic(day);
    } catch {
      row = null;
    }
  }
  let alerts = [];
  if (store && typeof store.listFeedAlerts === 'function') {
    try {
      alerts = (await store.listFeedAlerts(10)) ?? [];
    } catch {
      alerts = [];
    }
  }
  if (!row) return trafficFrom(feedMetricsSnapshot(), { alerts });
  return trafficFrom(row, { day: row.day, alerts });
}

// ---------------------------------------------------------------- D1 storage

const TRAFFIC_COLUMNS = ROUTE_KEYS.map((key) => `route_${key} INTEGER NOT NULL DEFAULT 0`)
  .concat(PROVIDER_KEYS.map((key) => `provider_${key} INTEGER NOT NULL DEFAULT 0`))
  .concat([
    'http_calls INTEGER NOT NULL DEFAULT 0',
    'cache_hits INTEGER NOT NULL DEFAULT 0',
    'cache_misses INTEGER NOT NULL DEFAULT 0',
    'coalesced INTEGER NOT NULL DEFAULT 0',
    'rate_limited INTEGER NOT NULL DEFAULT 0',
    'unavailable INTEGER NOT NULL DEFAULT 0',
    'budget_stops INTEGER NOT NULL DEFAULT 0',
    'updated_at INTEGER NOT NULL DEFAULT 0',
  ]);

const TRAFFIC_SELECT = [
  'day',
  'http_calls AS httpCalls',
  'cache_hits AS cacheHits',
  'cache_misses AS cacheMisses',
  'coalesced',
  'rate_limited AS rateLimited',
  'unavailable',
  'budget_stops AS budgetStops',
  'updated_at AS updatedAt',
  ...ROUTE_KEYS.map((key) => `route_${key} AS route${key[0].toUpperCase()}${key.slice(1)}`),
  ...PROVIDER_KEYS.map((key) => `provider_${key} AS provider${key[0].toUpperCase()}${key.slice(1)}`),
].join(', ');

const d1Ready = new WeakMap();

function packTraffic(row) {
  if (!row) return null;
  return {
    day: row.day,
    httpCalls: Number(row.httpCalls) || 0,
    cacheHits: Number(row.cacheHits) || 0,
    cacheMisses: Number(row.cacheMisses) || 0,
    coalesced: Number(row.coalesced) || 0,
    rateLimited: Number(row.rateLimited) || 0,
    unavailable: Number(row.unavailable) || 0,
    budgetStops: Number(row.budgetStops) || 0,
    routes: Object.fromEntries(
      ROUTE_KEYS.map((key) => [key, Number(row[`route${key[0].toUpperCase()}${key.slice(1)}`]) || 0]),
    ),
    providers: Object.fromEntries(
      PROVIDER_KEYS.map((key) => [key, Number(row[`provider${key[0].toUpperCase()}${key.slice(1)}`]) || 0]),
    ),
    updatedAt: Number(row.updatedAt) || 0,
  };
}

/** Lightweight D1 traffic/alerts store, safe to use on the feed endpoints too. */
export function d1FeedTraffic(db) {
  const ensure = () => {
    let ready = d1Ready.get(db);
    if (!ready) {
      ready = db
        .batch([
          db.prepare(
            `CREATE TABLE IF NOT EXISTS feed_traffic (day TEXT PRIMARY KEY, ${TRAFFIC_COLUMNS.join(', ')})`,
          ),
          db.prepare(
            'CREATE TABLE IF NOT EXISTS feed_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT)',
          ),
          db.prepare('CREATE INDEX IF NOT EXISTS feed_alerts_at ON feed_alerts (at)'),
        ])
        .then(async () => {
          // Older feed_traffic tables gain the breakdown columns here.
          for (const column of TRAFFIC_COLUMNS) {
            await db
              .prepare(`ALTER TABLE feed_traffic ADD COLUMN ${column}`)
              .run()
              .catch(() => undefined);
          }
        });
      d1Ready.set(db, ready);
    }
    return ready;
  };

  const traffic = {
    feedTrafficBatched: true,
    async addFeedTraffic(day, delta) {
      await ensure();
      const value = (key) => Math.max(0, Number(delta?.[key]) || 0);
      const routeValue = (key) => Math.max(0, Number(delta?.routes?.[key]) || value(`route${key[0].toUpperCase()}${key.slice(1)}`));
      const providerValue = (key) =>
        Math.max(0, Number(delta?.providers?.[key]) || value(`provider${key[0].toUpperCase()}${key.slice(1)}`));
      const columns = [
        'day',
        ...METRIC_KEYS.map((key) =>
          key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        ),
        ...ROUTE_KEYS.map((key) => `route_${key}`),
        ...PROVIDER_KEYS.map((key) => `provider_${key}`),
        'updated_at',
      ];
      const placeholders = columns.map(() => '?').join(', ');
      const updates = columns
        .slice(1)
        .map((column) =>
          column === 'updated_at'
            ? 'updated_at = excluded.updated_at'
            : `${column} = feed_traffic.${column} + excluded.${column}`,
        )
        .join(', ');
      await db
        .prepare(`INSERT INTO feed_traffic (${columns.join(', ')}) VALUES (${placeholders}) ON CONFLICT(day) DO UPDATE SET ${updates}`)
        .bind(
          day,
          ...METRIC_KEYS.map((key) => value(key)),
          ...ROUTE_KEYS.map((key) => routeValue(key)),
          ...PROVIDER_KEYS.map((key) => providerValue(key)),
          Date.now(),
        )
        .run();
      return traffic.feedTraffic(day);
    },
    async feedTraffic(day) {
      await ensure();
      const row = await db.prepare(`SELECT ${TRAFFIC_SELECT} FROM feed_traffic WHERE day = ?`).bind(day).first();
      return packTraffic(row);
    },
    async addFeedAlert(day, alert, now = Date.now()) {
      await ensure();
      const kind = String(alert?.kind ?? 'traffic');
      const recent = await db
        .prepare('SELECT at FROM feed_alerts WHERE day = ? AND kind = ? ORDER BY at DESC, id DESC LIMIT 1')
        .bind(day, kind)
        .first();
      if (recent && now - (Number(recent.at) || 0) < FEED_ALERT_WINDOW_MS) return;
      await db.batch([
        db
          .prepare('INSERT INTO feed_alerts (day, at, kind, detail) VALUES (?, ?, ?, ?)')
          .bind(day, now, kind, JSON.stringify(alert?.detail ?? {})),
        db
          .prepare(
            'DELETE FROM feed_alerts WHERE id NOT IN (SELECT id FROM feed_alerts ORDER BY at DESC, id DESC LIMIT 50)',
          ),
      ]);
    },
    async listFeedAlerts(limit = 10) {
      await ensure();
      const rows = await db
        .prepare('SELECT day, at, kind, detail FROM feed_alerts ORDER BY at DESC, id DESC LIMIT ?')
        .bind(Math.max(1, Number(limit) || 10))
        .all();
      return (rows?.results ?? []).map((row) => {
        let detail = {};
        try {
          detail = JSON.parse(row.detail ?? '{}');
        } catch {
          detail = {};
        }
        return { day: row.day, at: Number(row.at) || 0, kind: row.kind, detail };
      });
    },
  };
  return traffic;
}
