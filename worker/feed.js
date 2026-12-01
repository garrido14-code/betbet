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
 *
 * An invocation may make twenty subrequests, so one request warms at most
 * `MAX_FETCHES` competitions and the rest come back in `missing`, to be asked
 * for again. Running past the ceiling does not buy more data; it only makes the
 * extra fetches fail.
 */

import { FEED_LEAGUES } from './leagues.js';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

/** A live scoreboard moves every few seconds; a finished day barely at all. */
const LIVE_TTL_MS = 25 * 1000;
const DAY_TTL_MS = 10 * 60 * 1000;

/**
 * ESPN fetches of one invocation.
 *
 * The platform stops an invocation after twenty subrequests — not the fifty the
 * plan's documentation suggests. Asking for forty did not store forty: the
 * first twenty answered and the rest failed with `Too many subrequests by
 * single Worker invocation`, so every batch lost half of itself and the table
 * filled at thirty competitions a minute instead of seventy. The budget is
 * twenty, and everything below it now plans around that number.
 */
export const MAX_FETCHES = 20;

/**
 * Scoreboards in flight at once.
 *
 * A fetch has a hard ceiling on simultaneous connections, and nothing used to
 * enforce it: forty promises were started together and only the first twenty
 * ever finished — the rest failed with a connection error, so a warm of forty
 * competitions stored twenty and the table crawled in at half speed. Running
 * them through a small pool keeps every fetch of a batch, and twenty still take
 * a couple of seconds.
 */
export const MAX_PARALLEL = 6;

/** Competitions a client may name in one request (the whole table fits). */
export const MAX_LEAGUES = 260;

/**
 * How often the store tidies up old days. Deleting is a write, and a write per
 * update is exactly what a busy day cannot afford, so it happens now and then.
 */
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let prunedAt = 0;

/** The app opens on the Lisbon calendar day; the scheduler warms that same one. */
const LISBON_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Lisbon',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export const feedDayKey = (now = Date.now()) => LISBON_DAY.format(new Date(now)).replace(/-/g, '');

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

/**
 * The store: one row per day **and competition**. A day in a single row meant
 * two requests refreshing different leagues each read the day, added their own
 * results and wrote the whole bundle back, so the later write erased the
 * leagues the other had just fetched — and a quiet pass could erase a busy one.
 * A row per league means a request only ever writes the leagues it fetched, and
 * the `at` guard stops a slow answer from replacing a newer one.
 *
 * D1 rather than `caches.default`: the Sites runtime does not keep a Workers
 * cache between requests (the same call answered with a new timestamp every
 * time), and the database is already there.
 */
let schemaReady = null;

const ensureTable = (db) =>
  (schemaReady ??= db
    .prepare(
      'CREATE TABLE IF NOT EXISTS feed_league (day TEXT NOT NULL, slug TEXT NOT NULL, at INTEGER NOT NULL, events TEXT NOT NULL, PRIMARY KEY (day, slug))',
    )
    .run()
    // The first store kept the whole day in one row; a table nobody reads would
    // only sit there taking up room.
    .then(() => db.prepare('DROP TABLE IF EXISTS feed_day').run())
    .catch(() => undefined));

export function d1FeedStore(db, options = {}) {
  const clock = typeof options.now === 'function' ? options.now : Date.now;
  return {
    async read(day) {
      await ensureTable(db);
      const { results } = await db.prepare('SELECT slug, at, events FROM feed_league WHERE day = ?').bind(day).all();
      const leagues = {};
      let at = 0;
      for (const row of results ?? []) {
        try {
          leagues[row.slug] = { at: row.at, events: JSON.parse(row.events) };
          at = Math.max(at, row.at);
        } catch {
          /* a half-written row is a league we fetch again */
        }
      }
      return { at, leagues };
    },

    async write(day, entries) {
      const slugs = Object.keys(entries ?? {});
      if (slugs.length === 0) return;
      await ensureTable(db);
      const statements = slugs.map((slug) =>
        db
          .prepare(
            'INSERT INTO feed_league (day, slug, at, events) VALUES (?, ?, ?, ?)' +
              ' ON CONFLICT(day, slug) DO UPDATE SET at = excluded.at, events = excluded.events' +
              ' WHERE excluded.at >= feed_league.at',
          )
          .bind(day, slug, entries[slug].at, JSON.stringify(entries[slug].events)),
      );
      const written = await db.batch(statements);
      // D1 can answer a refused write with `success: false` instead of throwing.
      if (Array.isArray(written) && written.some((result) => result && result.success === false)) {
        throw new Error('D1 recusou a escrita do feed');
      }
      // Tidying up costs a write of its own; an update must not pay for it.
      if (clock() - prunedAt < PRUNE_EVERY_MS) return;
      prunedAt = clock();
      // Six days is plenty: the app only ever asks for its window.
      await db
        .prepare(
          'DELETE FROM feed_league WHERE day NOT IN (SELECT day FROM (SELECT day, MAX(at) AS at FROM feed_league GROUP BY day ORDER BY at DESC LIMIT 6))',
        )
        .run()
        .catch(() => undefined);
    },
  };
}

// ------------------------------------------------------------------ the fetch

const urlFor = (slug, day) => (day === 'live' ? `${BASE}/${slug}/scoreboard` : `${BASE}/${slug}/scoreboard?dates=${day}`);

async function scoreboard(fetchImpl, slug, day) {
  const res = await fetchImpl(urlFor(slug, day), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`ESPN ${res.status}`);
  return trimScoreboard(await res.json());
}

/** Runs `fn` over every item, at most `limit` at a time, in the given order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(lanes);
  return out;
}

/**
 * Updates the given leagues in a copy of the bundle. A league that fails keeps
 * its previous entry: an unanswered scoreboard is not an empty one, and losing
 * a match from the feed would make a bet on it vanish. The failures are reported
 * instead of swallowed, so the caller can say how much of its budget landed.
 */
async function refresh(fetchImpl, leagues, slugs, day, now) {
  const asked = Math.max(1, Number(MAX_PARALLEL) || 1);
  const results = await mapLimit(slugs, asked, async (slug) => {
    try {
      const events = await scoreboard(fetchImpl, slug, day);
      // Same answer as last time: nothing to store, and D1 writes are the
      // scarce resource here (a quiet pass must not spend one).
      if (JSON.stringify(leagues[slug]?.events) === JSON.stringify(events)) return { slug, same: true };
      return { slug, entry: { at: now, events } };
    } catch (error) {
      return { slug, error: String(error?.message ?? error).slice(0, 120) };
    }
  });
  const next = { ...leagues };
  const updated = {};
  const failed = [];
  for (const result of results) {
    if (result.entry) {
      next[result.slug] = result.entry;
      updated[result.slug] = result.entry;
    } else if (result.error) {
      failed.push({ slug: result.slug, error: result.error });
    }
  }
  return { leagues: next, updated, failed };
}

/**
 * Fills a day before anyone opens the app.
 *
 * The first visitor of a competition used to pay for it (the whole table needs
 * seven requests). The scheduler calls this every few minutes and it spends its
 * budget on the stalest competitions, so successive ticks walk the table — 220
 * competitions in about nine of them — and a warm table costs nothing at all.
 *
 * `busy` answers with the competitions that have a match on this day, which is
 * what the live warm asks for next: twelve live scoreboards of competitions
 * with nothing on would buy nothing.
 */
export async function warmFeed(store, options = {}) {
  const day = options.day ?? feedDayKey();
  const now = typeof options.now === 'function' ? options.now() : (options.now ?? Date.now());
  const fetchImpl = options.fetchImpl ?? fetch;
  const slugs = options.leagues ?? FEED_LEAGUES;
  if (!store) return { day, fetched: 0, leagues: 0 };

  let known = {};
  try {
    ({ leagues: known } = await store.read(day));
  } catch {
    known = {};
  }

  const ttl = day === 'live' ? LIVE_TTL_MS : DAY_TTL_MS;
  const due = slugs
    .filter((slug) => !known[slug] || now - known[slug].at > ttl)
    .sort((a, b) => (known[a]?.at ?? 0) - (known[b]?.at ?? 0));
  const budget = due.slice(0, options.maxFetches ?? MAX_FETCHES);
  if (budget.length === 0) {
    return { day, fetched: 0, saved: 0, failed: 0, leagues: Object.keys(known).length, busy: busyOf(known) };
  }

  const { updated, failed } = await refresh(fetchImpl, known, budget, day, now);
  await store.write(day, updated);
  const merged = { ...known, ...updated };
  return {
    day,
    fetched: budget.length,
    saved: Object.keys(updated).length,
    failed: failed.length,
    // The first failure says what the rest are: usually the same connection
    // error repeated, or ESPN refusing one competition.
    ...(failed.length > 0 ? { error: failed[0].error } : {}),
    leagues: Object.keys(merged).length,
    busy: busyOf(merged),
  };
}

/**
 * The competitions that actually have a match on this day. The live warm uses
 * it: a live scoreboard for a competition with nothing on is a request nobody
 * needed, and the live budget is small enough to matter.
 */
const busyOf = (leagues) =>
  Object.keys(leagues ?? {}).filter((slug) => (leagues[slug]?.events ?? []).length > 0);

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
  const store = deps.store;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());

  const url = new URL(request.url);
  const day = (url.searchParams.get('day') ?? '').trim();
  if (day !== 'live' && !DAY.test(day)) return reply({ error: 'dia inválido' }, 400);

  const asked = parseLeagues(url.searchParams.get('leagues'));
  const since = Number(url.searchParams.get('since') ?? 0) || 0;
  const ttl = day === 'live' ? LIVE_TTL_MS : DAY_TTL_MS;

  if (!store) {
    // Without a store the endpoint can still answer, just without keeping anything.
    const slugs = asked.slice(0, MAX_FETCHES);
    const { leagues } = await refresh(fetchImpl, {}, slugs, day, now);
    return reply({ day, at: now, leagues: Object.fromEntries(Object.entries(leagues).map(([k, v]) => [k, v.events])), unchanged: [], missing: asked.slice(MAX_FETCHES), stale: false });
  }

  let stored = { at: 0, leagues: {} };
  let readError = null;
  try {
    stored = await store.read(day);
  } catch (error) {
    readError = String(error?.message ?? error).slice(0, 200);
  }
  const known = stored.leagues ?? {};
  const names = asked.length > 0 ? asked : Object.keys(known);

  // Missing first, then the oldest: a cold start fills the table across calls,
  // and a warm one only tops up what has aged past its TTL.
  const cold = names.filter((slug) => !known[slug]);
  const stale = names
    .filter((slug) => !known[slug] || now - known[slug].at > ttl)
    .sort((a, b) => (known[a]?.at ?? 0) - (known[b]?.at ?? 0));
  const budget = stale.slice(0, deps.maxFetches ?? MAX_FETCHES);

  let leagues = known;
  let at = stored.at ?? 0;
  let writeError = null;
  // Only the leagues this call fetched are written, so a concurrent call cannot
  // lose them, and a refused write is reported instead of hiding behind fresh data.
  const persist = (entries) =>
    store.write(day, entries).catch((error) => {
      writeError = String(error?.message ?? error).slice(0, 200);
    });
  if (budget.length > 0) {
    if (cold.length === 0) {
      // Everything asked for is already here: answer now and top up afterwards,
      // so a warm open stays a single fast request.
      const job = refresh(fetchImpl, known, budget, day, now)
        .then((next) => persist(next.updated))
        .catch(() => undefined);
      ctx?.waitUntil?.(job);
    } else {
      const fresh = await refresh(fetchImpl, known, budget, day, now);
      leagues = fresh.leagues;
      at = Math.max(at, now);
      if (Object.keys(fresh.updated).length > 0) await persist(fresh.updated);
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
    ...(readError ? { readError } : {}),
  });
}
