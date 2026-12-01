/**
 * The ESPN feed, fetched once and served to everybody.
 *
 * The app used to ask ESPN for one scoreboard per competition, from the phone:
 * 220 requests to open the site and dozens every 30 seconds, repeated by every
 * person using it. Here the Worker keeps one entry per day in its cache, fetches
 * at most a league budget per call (the free plan allows 50 subrequests per
 * invocation) and answers with everything it already has, so a warm open is a
 * single request.
 *
 * The payload is the raw ESPN event cut down to the fields the app's parser
 * reads: 12,9 KB per match become 1 KB, and the client keeps parsing with the
 * same code as before, so there is only one version of the rules for a postponed
 * fixture or a placeholder 0–0.
 */

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const CACHE_ORIGIN = 'https://feed.betbet.internal';

/** A live scoreboard moves every few seconds; a finished day barely at all. */
const LIVE_TTL_MS = 25 * 1000;
const DAY_TTL_MS = 10 * 60 * 1000;

/** How long a stale answer is still better than no answer at all. */
const STALE_MS = 10 * 60 * 1000;

/** ESPN fetches of one invocation. The free plan allows 50; the rest is margin. */
export const MAX_FETCHES = 40;

/** Competitions a client may name in one request (the whole table fits). */
export const MAX_LEAGUES = 260;

const DAY = /^\d{8}$/;
const SLUG = /^[a-z0-9][a-z0-9_.-]*$/i;

// ------------------------------------------------------------------ the trim

const pick = (source, keys) => {
  const out = {};
  for (const key of keys) if (source && source[key] !== undefined) out[key] = source[key];
  return out;
};

/** Only the prices the app reads: the American odds and the goal line. */
const side = (entry) => (entry ? pick(entry, ['odds', 'line']) : null);

const trimTeam = (raw) =>
  raw && {
    homeAway: raw.homeAway,
    score: raw.score,
    form: raw.form,
    team: pick(raw.team ?? {}, ['displayName', 'shortDisplayName', 'abbreviation', 'logo', 'id']),
  };

const trimOdds = (raw) =>
  raw && {
    moneyline: raw.moneyline && {
      home: { close: side(raw.moneyline.home?.close), open: side(raw.moneyline.home?.open) },
      away: { close: side(raw.moneyline.away?.close), open: side(raw.moneyline.away?.open) },
      draw: { close: side(raw.moneyline.draw?.close), open: side(raw.moneyline.draw?.open) },
    },
    homeTeamOdds: pick(raw.homeTeamOdds ?? {}, ['moneyLine']),
    awayTeamOdds: pick(raw.awayTeamOdds ?? {}, ['moneyLine']),
    drawOdds: pick(raw.drawOdds ?? {}, ['moneyLine']),
    total: {
      over: { close: side(raw.total?.over?.close), open: side(raw.total?.over?.open) },
      under: { close: side(raw.total?.under?.close), open: side(raw.total?.under?.open) },
    },
    overUnder: raw.overUnder,
    overOdds: raw.overOdds,
    underOdds: raw.underOdds,
    provider: pick(raw.provider ?? {}, ['name', 'displayName']),
  };

/** One ESPN event, cut to what `parseEvent` in the app reads. */
export function trimEvent(event) {
  const comp = event?.competitions?.[0] ?? {};
  return {
    id: event?.id ?? comp.id,
    date: event?.date ?? comp.date,
    status: event?.status && {
      displayClock: event.status.displayClock,
      period: event.status.period,
      clock: event.status.clock,
      type: pick(event.status.type ?? {}, ['name', 'detail', 'state']),
    },
    competitions: [
      {
        venue: pick(comp.venue ?? {}, ['fullName']),
        competitors: (Array.isArray(comp.competitors) ? comp.competitors : []).map(trimTeam),
        odds: Array.isArray(comp.odds) && comp.odds[0] ? [trimOdds(comp.odds[0])] : [],
      },
    ],
  };
}

/** A whole scoreboard, cut down. Exported so a test can prove the parser agrees. */
export function trimScoreboard(json) {
  const events = Array.isArray(json?.events) ? json.events : [];
  return events.map(trimEvent);
}

// ----------------------------------------------------------------- the cache

const keyFor = (day) => `${CACHE_ORIGIN}/${day}`;

/**
 * The cache as D1 sees it: one row per day holding the whole bundle. The Sites
 * runtime does not keep a Workers cache between requests (the same call answered
 * with a new timestamp every time), and D1 is already there, so the day's bundle
 * lives in a row instead of in `caches.default`.
 */
let schemaReady = null;

const ensureTable = (db) =>
  (schemaReady ??= db
    .prepare('CREATE TABLE IF NOT EXISTS feed_day (day TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL)')
    .run()
    .catch(() => undefined));

export function d1Cache(db) {
  return {
    async match(key) {
      await ensureTable(db);
      const row = await db.prepare('SELECT body FROM feed_day WHERE day = ?').bind(String(key)).first();
      if (!row || typeof row.body !== 'string') return null;
      return new Response(row.body, { headers: { 'content-type': 'application/json; charset=utf-8' } });
    },
    async put(key, response) {
      const body = await response.text();
      await ensureTable(db);
      const result = await db
        .prepare(
          'INSERT INTO feed_day (day, at, body) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET at = excluded.at, body = excluded.body',
        )
        .bind(String(key), Date.now(), body)
        .run();
      // D1 can answer a refused write with `success: false` instead of throwing.
      if (result && result.success === false) throw new Error(`D1 recusou: ${JSON.stringify(result).slice(0, 160)}`);
      // A handful of days is plenty: the app only ever asks for its window.
      await db
        .prepare('DELETE FROM feed_day WHERE day NOT IN (SELECT day FROM feed_day ORDER BY at DESC LIMIT 6)')
        .run()
        .catch(() => undefined);
    },
  };
}

export function defaultCache() {
  try {
    return typeof caches !== 'undefined' && caches.default ? caches.default : null;
  } catch {
    return null;
  }
}

async function readBundle(cache, day) {
  try {
    const hit = await cache.match(keyFor(day));
    if (!hit) return { bundle: null, error: null };
    const bundle = await hit.json();
    return { bundle: bundle && bundle.leagues && typeof bundle.leagues === 'object' ? bundle : null, error: null };
  } catch (error) {
    return { bundle: null, error: String(error?.message ?? error).slice(0, 200) };
  }
}

async function writeBundle(cache, day, bundle) {
  try {
    await cache.put(
      keyFor(day),
      new Response(JSON.stringify(bundle), {
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': `max-age=${Math.ceil(STALE_MS / 1000)}`,
        },
      }),
    );
    return null;
  } catch (error) {
    // A cache that refuses a write still answered the client; the feed reports it
    // so a broken store shows up in a curl instead of hiding behind fresh data.
    return String(error?.message ?? error).slice(0, 200);
  }
}

// ------------------------------------------------------------------ the fetch

const urlFor = (slug, day) => (day === 'live' ? `${BASE}/${slug}/scoreboard` : `${BASE}/${slug}/scoreboard?dates=${day}`);

async function scoreboard(fetchImpl, slug, day) {
  const res = await fetchImpl(urlFor(slug, day), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`ESPN ${res.status}`);
  return trimScoreboard(await res.json());
}

/**
 * Updates the given leagues in a copy of the bundle. A league that fails keeps
 * its previous entry: an unanswered scoreboard is not an empty one, and losing
 * a match from the feed would make a bet on it vanish.
 */
async function refresh(fetchImpl, leagues, slugs, day, now) {
  const next = { ...leagues };
  let changed = false;
  await Promise.all(
    slugs.map(async (slug) => {
      try {
        const events = await scoreboard(fetchImpl, slug, day);
        // Same answer as last time: nothing to store, and D1 writes are the
        // scarce resource here (a quiet pass must not spend one).
        if (JSON.stringify(leagues[slug]?.events) === JSON.stringify(events)) return;
        next[slug] = { at: now, events };
        changed = true;
      } catch {
        /* keep the older entry */
      }
    }),
  );
  return { leagues: next, changed };
}

// ---------------------------------------------------------------- the handler

const reply = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      // The Worker caches the feed itself; the edge must not cache the answer.
      'cache-control': 'no-store',
      ...headers,
    },
  });

function parseLeagues(value) {
  if (!value) return [];
  const seen = new Set();
  for (const raw of value.split(',')) {
    const slug = raw.trim();
    if (!slug || !SLUG.test(slug)) continue;
    seen.add(slug);
    if (seen.size >= MAX_LEAGUES) break;
  }
  return [...seen];
}

/**
 * `GET /api/feed?day=YYYYMMDD|live&leagues=a,b,c&since=<ms>`
 *
 * - `leagues` is the client's list (its own league table is the only copy of it).
 *   The Worker refreshes the stalest ones within its budget and answers with
 *   everything it already has for the named leagues.
 * - `missing` names the leagues it has never managed to fetch; the client asks
 *   for those in a follow-up (a cold region needs a handful of requests).
 * - `since` marks the leagues the client already has: those come back in
 *   `unchanged` instead of being sent again.
 */
export async function handleFeed(request, ctx, deps = {}) {
  const cache = deps.cache ?? defaultCache();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());

  const url = new URL(request.url);
  const day = (url.searchParams.get('day') ?? '').trim();
  if (day !== 'live' && !DAY.test(day)) return reply({ error: 'dia inválido' }, 400);

  const asked = parseLeagues(url.searchParams.get('leagues'));
  const since = Number(url.searchParams.get('since') ?? 0) || 0;
  const ttl = day === 'live' ? LIVE_TTL_MS : DAY_TTL_MS;

  if (!cache) {
    // Without a cache the endpoint can still answer, just without keeping anything.
    const slugs = asked.slice(0, MAX_FETCHES);
    const { leagues } = await refresh(fetchImpl, {}, slugs, day, now);
    return reply({ day, at: now, leagues: Object.fromEntries(Object.entries(leagues).map(([k, v]) => [k, v.events])), unchanged: [], missing: asked.slice(MAX_FETCHES), stale: false });
  }

  if (url.searchParams.get('debug') === '1' && deps.inspect) {
    return reply({ day, stored: await deps.inspect() });
  }

  const stored = await readBundle(cache, day);
  const bundle = stored.bundle;
  const known = bundle?.leagues ?? {};
  const names = asked.length > 0 ? asked : Object.keys(known);

  // Missing first, then the oldest: a cold start fills the table across calls,
  // and a warm one only tops up what has aged past its TTL.
  const cold = names.filter((slug) => !known[slug]);
  const stale = names
    .filter((slug) => !known[slug] || now - known[slug].at > ttl)
    .sort((a, b) => (known[a]?.at ?? 0) - (known[b]?.at ?? 0));
  const budget = stale.slice(0, deps.maxFetches ?? MAX_FETCHES);

  let leagues = known;
  let at = bundle?.at ?? 0;
  let writeError = null;
  if (budget.length > 0) {
    if (cold.length === 0) {
      // Everything asked for is already here: answer now and top up afterwards,
      // so a warm open stays a single fast request.
      const job = refresh(fetchImpl, known, budget, day, now)
        .then((next) => (next.changed ? writeBundle(cache, day, { at: Math.max(at, now), leagues: next.leagues }) : undefined))
        .catch(() => undefined);
      ctx?.waitUntil?.(job);
    } else {
      const fresh = await refresh(fetchImpl, known, budget, day, now);
      leagues = fresh.leagues;
      at = Math.max(at, now);
      if (fresh.changed) writeError = await writeBundle(cache, day, { at, leagues });
    }
  }

  const out = {};
  const unchanged = [];
  for (const slug of names) {
    const entry = leagues[slug];
    if (!entry) continue;
    if (since > 0 && entry.at <= since) unchanged.push(slug);
    else out[slug] = entry.events;
  }

  return reply({
    day,
    at,
    leagues: out,
    unchanged,
    missing: asked.filter((slug) => !leagues[slug]),
    stale: names.length > 0 && now - at > ttl,
    ...(writeError ? { writeError } : {}),
    ...(stored.error ? { readError: stored.error } : {}),
  });
}
