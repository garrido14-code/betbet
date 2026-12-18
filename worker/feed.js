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

import { EXTERNAL_SLUGS, FEED_LEAGUES } from './leagues.js';
import { bumpFeedCall } from './feed-metrics.js';
import { langOf, translateError } from './i18n.js';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

/**
 * A live scoreboard moves every few seconds; a finished day barely at all.
 *
 * Thirty seconds, not twelve: every live fetch is a row write, so the live
 * board is where a day's write budget goes, and at twelve seconds it spent it
 * before the evening was over. The guard then closed the day and the odds came
 * from the cache until midnight. A row older than this is fetched on the next
 * ask, so the live board now writes about two fifths of what it did — the same
 * twenty fetches a request is allowed, at a slower beat.
 *
 * What it costs: a goal may be up to this far behind the screen. The client on
 * the live tab asks every ten seconds, so the worst case is thirty plus ten.
 */
const LIVE_TTL_MS = 30 * 1000;
const DAY_TTL_MS = 10 * 60 * 1000;

/**
 * A day's share of the monthly write allowance, and the two points where the
 * warm gives something up to stay inside it.
 *
 * The month allows 100 000 row writes; spread over the 30.4 days of an average
 * month that is 3 289 a day, and 3 200 is the number the guard plans around. At
 * 50% it stops the discovery attempts, which are two writes a tick, and stretches
 * the day's TTL to twenty minutes; at 85% it stretches it to thirty, which is
 * where the rest of the bill comes from. Degrading beats failing: a warm that
 * answers with odds a few minutes older is a better app than one whose writes D1
 * refuses. A busy day reaches the first step in the afternoon, so the last hours
 * — the ones with most games — spend about half of what they used to.
 *
 * The count is exact and costs nothing: every row of `feed_league` carries how
 * many times it was written, so the day adds its own rows and the live board's
 * rows written since the day began. That includes the writes of the client's
 * polls, which is the half of the bill a per-tick counter would have missed.
 */
export const DAILY_WRITE_TARGET = 3200;
const WRITE_SOFT = 0.5;
const WRITE_HARD = 0.85;

/**
 * The day's TTL at the first step: half the refetches of a quiet day.
 *
 * Twenty, so a busy afternoon fetches each board half as often. It applies from
 * 50% of the share, which is exactly when a crowded day needs it and a quiet one
 * never reaches it.
 */
export const DAY_TTL_TIGHT_MS = 20 * 60 * 1000;

/**
 * The day's TTL at the hard step: fewer refetches, older odds still.
 *
 * The next step after the twenty minutes of `DAY_TTL_TIGHT_MS`. Thirty, and
 * not fifteen: at fifteen the day still closed at 3 370 writes with the odds of
 * the busiest days (a `saved` of 8 in every tick), which is 102 448 a month
 * against the 100 000 allowed. Thirty closes it at 3 226 (98 070 a month). It
 * applies only after 85% of the day has been spent; from 50% the boards are
 * already at twenty minutes, so a busy day never falls back to the ten-minute
 * TTL of a quiet one once it is half spent. The client's own poll keeps
 * refreshing what it shows either way.
 */
export const DAY_TTL_RELAXED_MS = 30 * 60 * 1000;

/**
 * Rows written for one day: the day's rows count themselves, and the live board
 * counts only what it wrote since the day opened (`liveBase`).
 */
export function writesFor(dayLeagues, liveLeagues, liveBase) {
  const total = (leagues) =>
    Object.values(leagues ?? {}).reduce((sum, entry) => sum + (Number(entry?.writes) || 0), 0);
  return spentNow({ dayTotal: total(dayLeagues), liveTotal: total(liveLeagues), liveBase });
}

/** The same number, from the one small query `FeedStore.spend` answers. */
export function spentNow(spend) {
  const dayTotal = Number(spend?.dayTotal) || 0;
  const live = Math.max(0, (Number(spend?.liveTotal) || 0) - (Number(spend?.liveBase) || 0));
  return dayTotal + live;
}

/** `normal`, `tight` (no discovery, twenty-minute TTL) or `throttle` (thirty). */
export function writeGuard(writes, target = DAILY_WRITE_TARGET) {
  if (Number(writes) >= target * WRITE_HARD) return 'throttle';
  if (Number(writes) >= target * WRITE_SOFT) return 'tight';
  return 'normal';
}

/**
 * The window in which a scoreboard can still be moving: from half an hour
 * before kick-off (a board due to start is worth having warm) to a little past
 * the 150 minutes the referee waits for a final score. Kick-off times never
 * change, so this reads correctly from a stored day whose statuses are an hour
 * old — a row stuck on `pre` still counts once its kick-off has passed.
 */
const KICKOFF_SOON_MS = 30 * 60 * 1000;
const IN_PLAY_MS = 150 * 60 * 1000;

/**
 * How many of the slots the day holds back for discovery it actually spends.
 * Without the slice a table of 220 competitions where 23 play would spend every
 * fetch on those 23 and never notice a fixture ESPN publishes later; with it,
 * the empties are walked again in a few hours instead of never.
 *
 * Every empty board fetched is an attempt recorded (a write), so this is the
 * one number in the day that sits directly on the D1 bill: two a tick is 576
 * writes a day for the whole rotation, and still walks the 197 empties of a
 * full table in about eight hours. The rest of the slice stays idle rather than
 * going back to the plays, whose refresh rate is what the bill follows.
 */
const DAY_DISCOVER_FETCHES = 2;

/**
 * The share of a day's budget held back from the competitions that play, so
 * discovery is never crowded out by a busier day.
 */
const DAY_DISCOVER_SHARE = 0.25;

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
      // `completed` is the flag that says a match is over even when ESPN still
      // reports `state: "in"`; the app reads it before the state.
      type: pick(event.status.type ?? {}, ['name', 'detail', 'state', 'completed']),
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
      'CREATE TABLE IF NOT EXISTS feed_league (day TEXT NOT NULL, slug TEXT NOT NULL, at INTEGER NOT NULL, tried INTEGER NOT NULL DEFAULT 0, writes INTEGER NOT NULL DEFAULT 0, events TEXT NOT NULL, PRIMARY KEY (day, slug))',
    )
    .run()
    // A table from before attempts were tracked keeps its rows: the column is
    // added once, and a database that already has it answers with an error that
    // is not worth failing the feed over.
    .then(() =>
      db
        .prepare('ALTER TABLE feed_league ADD COLUMN tried INTEGER NOT NULL DEFAULT 0')
        .run()
        .catch(() => undefined),
    )
    // Every row counts how many times it was written. That is what lets the day
    // report what it spent without paying a write to record the number.
    .then(() =>
      db
        .prepare('ALTER TABLE feed_league ADD COLUMN writes INTEGER NOT NULL DEFAULT 0')
        .run()
        .catch(() => undefined),
    )
    // One row a day: where the live board's counter stood when the day opened,
    // so its share of the bill can be told apart from yesterday's.
    .then(() =>
      db
        .prepare('CREATE TABLE IF NOT EXISTS feed_budget (day TEXT PRIMARY KEY, live_base INTEGER NOT NULL, at INTEGER NOT NULL)')
        .run()
        .catch(() => undefined),
    )
    // The model's calibration, one row a season: the de-vigged prices of the
    // fixtures the board priced, kept across rounds so the fit can outgrow the
    // trio it was anchored to.
    .then(() =>
      db
        .prepare(
          'CREATE TABLE IF NOT EXISTS feed_calibration (season TEXT PRIMARY KEY, at INTEGER NOT NULL, samples TEXT NOT NULL, history TEXT NOT NULL DEFAULT \'[]\')',
        )
        .run()
        .catch(() => undefined),
    )

    // The history column came after the table: an older row gains it empty, and
    // a deployment that finds it already there is the normal case.
    .then(() =>
      db
        .prepare("ALTER TABLE feed_calibration ADD COLUMN history TEXT NOT NULL DEFAULT '[]'")
        .run()
        .catch(() => undefined),
    )
    // The first store kept the whole day in one row; a table nobody reads would
    // only sit there taking up room.
    .then(() => db.prepare('DROP TABLE IF EXISTS feed_day').run())
    .catch(() => undefined));

/** How many fits the season's row keeps: a journey's worth, not a year's. */
const CALIBRATION_HISTORY = 200;

/** The fits a season has chosen, oldest first. A bad row is no history. */
async function readCalibrationHistory(db, season) {
  try {
    const { results } = await db
      .prepare('SELECT history FROM feed_calibration WHERE season = ?')
      .bind(season)
      .all();
    const parsed = JSON.parse(results?.[0]?.history ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function d1FeedStore(db, options = {}) {
  const clock = typeof options.now === 'function' ? options.now : Date.now;
  return {
    async read(day) {
      await ensureTable(db);
      const { results } = await db
        .prepare('SELECT slug, at, tried, writes, events FROM feed_league WHERE day = ?')
        .bind(day)
        .all();
      const leagues = {};
      let at = 0;
      for (const row of results ?? []) {
        try {
          leagues[row.slug] = {
            at: row.at,
            tried: row.tried ?? 0,
            writes: row.writes ?? 0,
            events: JSON.parse(row.events),
          };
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
            'INSERT INTO feed_league (day, slug, at, events, writes) VALUES (?, ?, ?, ?, 1)' +
              ' ON CONFLICT(day, slug) DO UPDATE SET at = excluded.at, events = excluded.events, tried = excluded.at,' +
              ' writes = feed_league.writes + 1' +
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

    /**
     * The calibration samples kept for a season, or none. A row that cannot be
     * read is an empty season, never an error: a bad row must not be the reason
     * a match goes unpriced.
     */
    async readCalibration(season) {
      await ensureTable(db);
      try {
        const { results } = await db
          .prepare('SELECT samples FROM feed_calibration WHERE season = ?')
          .bind(season)
          .all();
        const parsed = JSON.parse(results?.[0]?.samples ?? '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },

    /** The fits the season's row has kept, oldest first. */
    async readCalibrationHistory(season) {
      await ensureTable(db);
      return readCalibrationHistory(db, season);
    },

    /**
     * Replaces the season's samples and appends the fit it chose to the row's
     * history. The newest write wins, so a slow hour cannot overwrite a fresher
     * calibration with the one it had read before.
     *
     * The history is read and written in the same statement as the samples: an
     * append that raced another would lose an entry, and losing the point where
     * the error moved is the one thing this column exists to avoid.
     */
    async writeCalibration(season, samples, at, entry) {
      if (!Array.isArray(samples)) return;
      await ensureTable(db);
      const kept = await readCalibrationHistory(db, season);
      const history = entry ? [...kept, entry].slice(-CALIBRATION_HISTORY) : kept;
      await db
        .prepare(
          'INSERT INTO feed_calibration (season, at, samples, history) VALUES (?, ?, ?, ?)' +
            ' ON CONFLICT(season) DO UPDATE SET at = excluded.at, samples = excluded.samples, history = excluded.history' +
            ' WHERE excluded.at >= feed_calibration.at',
        )
        .bind(season, at, JSON.stringify(samples), JSON.stringify(history))
        .run();
    },

    /**
     * Records that these competitions were asked, without touching their events.
     * `at` is the moment the bytes last changed, which is not the same thing: a
     * board that answers the same (half-time, a match just ended, a kick-off
     * still to come) would never move and would keep the live slots for ever.
     */
    async touch(day, slugs, at) {
      const list = Array.isArray(slugs) ? slugs : [];
      if (list.length === 0) return;
      await ensureTable(db);
      await db.batch(
        list.map((slug) =>
          db
            .prepare('UPDATE feed_league SET tried = ?, writes = feed_league.writes + 1 WHERE day = ? AND slug = ?')
            .bind(at, day, slug),
        ),
      );
    },
    /**
     * What this day has already written, and where the live counter stood when
     * it opened. `null` means the day is new: the caller opens it once.
     */
    async budget(day) {
      await ensureTable(db);
      const { results } = await db.prepare('SELECT live_base, at FROM feed_budget WHERE day = ?').bind(day).all();
      const row = (results ?? [])[0];
      return row ? { liveBase: row.live_base, at: row.at } : null;
    },

    /**
     * What this day has written, in one small query: the rows carry the count,
     * so asking costs no write. Answers the day's total, the live board's total
     * and the base the day opened with.
     */
    async spend(day) {
      await ensureTable(db);
      const { results } = await db
        .prepare(
          'SELECT (SELECT COALESCE(SUM(writes), 0) FROM feed_league WHERE day = ?) AS day_total,' +
            " (SELECT COALESCE(SUM(writes), 0) FROM feed_league WHERE day = 'live') AS live_total," +
            ' (SELECT live_base FROM feed_budget WHERE day = ?) AS live_base',
        )
        .bind(day, day)
        .all();
      const row = (results ?? [])[0] ?? {};
      return { dayTotal: row.day_total ?? 0, liveTotal: row.live_total ?? 0, liveBase: row.live_base ?? 0 };
    },

    /** Opens the day's budget row once; a second caller keeps the first base. */
    async openBudget(day, liveBase, at) {
      await ensureTable(db);
      await db
        .prepare('INSERT OR IGNORE INTO feed_budget (day, live_base, at) VALUES (?, ?, ?)')
        .bind(day, liveBase, at)
        .run();
    },
  };
}

// ------------------------------------------------------------------ the fetch

const urlFor = (slug, day) => (day === 'live' ? `${BASE}/${slug}/scoreboard` : `${BASE}/${slug}/scoreboard?dates=${day}`);

async function scoreboard(fetchImpl, slug, day) {
  bumpFeedCall('feed', 'espn');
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
 * seven requests). The scheduler calls this every few minutes and its budget
 * goes to the competitions that can still change — those with a match on that
 * day, then those never fetched — so a warm table costs nothing at all and the
 * fetches that do happen are the ones that can bring something back.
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

  // A caller that read this day to decide how to split the invocation's budget
  // hands the snapshot over, so the tick pays one D1 read for the day and not
  // two. Without one (a failed read, the dev server) the day is read here.
  let known = {};
  if (options.snapshot && typeof options.snapshot.leagues === 'object') {
    known = options.snapshot.leagues ?? {};
  } else {
    try {
      ({ leagues: known } = await store.read(day));
    } catch {
      known = {};
    }
  }

  // The guard may stretch the day's TTL when the day is writing too much: the
  // caller hands the longer one in, and nothing else changes shape.
  const ttl =
    day === 'live' ? LIVE_TTL_MS : Number(options.ttlMs) > 0 ? Number(options.ttlMs) : DAY_TTL_MS;
  // The caller may name the competitions whose match is in its live window, and
  // they go before the merely stale ones: a rotation over the whole day leaves
  // a goal being scored now waiting behind boards whose last match ended hours
  // ago, which is exactly what three fetches a tick cannot afford.
  const urgent = new Set(Array.isArray(options.priority) ? options.priority : []);
  // A day's competitions are not equal. One with a fixture today moves — odds,
  // kick-off, status — so it is the only kind whose fetch can bring something
  // new. One never fetched may be full of matches (a new day fills itself from
  // there). One already cached as empty only matters if ESPN publishes a
  // fixture later, and a plain oldest-first rotation spent every day's budget
  // on those: their row is never rewritten, so they are always the stalest.
  const rank = (slug) => {
    if (urgent.has(slug)) return 0;
    if (day === 'live') return 1;
    if (!known[slug]) return 1;
    return (known[slug].events ?? []).length > 0 ? 0 : 2;
  };
  // Ordered by when it was last *asked*, not by when its bytes last changed: a
  // board that answers the same is never rewritten, so keyed on `at` alone it
  // would stay at the front of the live window and hold the three slots while
  // the other twelve wait.
  const lastTry = (slug) => Math.max(known[slug]?.at ?? 0, known[slug]?.tried ?? 0);
  const due = slugs
    .filter((slug) => !known[slug] || now - known[slug].at > ttl)
    .sort((a, b) => rank(a) - rank(b) || lastTry(a) - lastTry(b));

  const max = Math.max(0, Number(options.maxFetches ?? MAX_FETCHES) || 0);
  let budget;
  if (day === 'live' || max === 0) {
    budget = due.slice(0, max);
  } else {
    // A quarter of the day is held back from the competitions that play, so a
    // fixture published after the first warm is still found; the rest goes to
    // the ones that play. A brand-new day has no empty rows yet, so it fills as
    // fast as before.
    const real = due.filter((slug) => rank(slug) !== 2);
    const empty = due.filter((slug) => rank(slug) === 2);
    const reserve = Math.min(empty.length, Math.floor(max * DAY_DISCOVER_SHARE));
    const chosen = real.slice(0, Math.max(0, max - reserve));
    // Only two of the held-back slots are spent. On a quiet day the old rule
    // spent the whole budget on them — seventeen writes a tick, 3 650 a day
    // against a monthly allowance of 100 000 — and handing the freed slots back
    // to the plays would only refresh them faster, which is where the rest of
    // the write bill comes from.
    // The guard takes the discovery attempts away first: two writes a tick is
    // the cheapest thing the day can give up without touching the odds on screen.
    const attempts =
      options.discovery === false ? 0 : Math.min(reserve, DAY_DISCOVER_FETCHES, Math.max(0, max - chosen.length));
    budget = [...chosen, ...empty.slice(0, attempts)];
  }
  if (budget.length === 0) {
    return {
      day,
      fetched: 0,
      saved: 0,
      failed: 0,
      leagues: Object.keys(known).length,
      busy: busyOf(known),
      playing: playingOf(known, now),
    };
  }

  const { updated, failed } = await refresh(fetchImpl, known, budget, day, now);
  await store.write(day, updated);
  // Recording the attempt costs one small write per competition, so a board is
  // asked again on its turn even when it answers with the very same bytes. The
  // live window pays it for everything it fetched (three a tick). The day pays
  // it only for the competitions cached as empty: those are the ones a fetch
  // never rewrites, so without it the same four filled the discovery share
  // every tick and the other 193 were never looked at again. The rest of the
  // day is ordered by content and its rows move on their own.
  let touched = 0;
  if (typeof store.touch === 'function') {
    const attempted = day === 'live' ? budget : budget.filter((slug) => rank(slug) === 2);
    touched = attempted.length;
    await store.touch(day, attempted, now).catch(() => undefined);
  }
  const merged = { ...known, ...updated };
  return {
    day,
    fetched: budget.length,
    saved: Object.keys(updated).length,
    // Attempts recorded as a row write (the discovery slice for a day, every
    // fetch for the live board): the other half of what this pass spent.
    attempted: touched,
    failed: failed.length,
    // The first failure says what the rest are: usually the same connection
    // error repeated, or ESPN refusing one competition.
    ...(failed.length > 0 ? { error: failed[0].error } : {}),
    leagues: Object.keys(merged).length,
    busy: busyOf(merged),
    playing: playingOf(merged, now),
  };
}

/**
 * The competitions that actually have a match on this day. The live warm uses
 * it: a live scoreboard for a competition with nothing on is a request nobody
 * needed, and the live budget is small enough to matter.
 */
const busyOf = (leagues) =>
  Object.keys(leagues ?? {}).filter((slug) => (leagues[slug]?.events ?? []).length > 0);

/**
 * The competitions whose match is in the live window, in the order the live
 * warm should spend its fetches: those on the pitch, then those about to start.
 *
 * `busy` is not enough for that. On 2 December 2026 the stored day had 220
 * competitions, 23 with a match and 4 in play, and the live store's own event
 * lists carried 220 competitions (its scoreboards also return finished and
 * old fixtures). Rotating three fetches over that list leaves a live score
 * untouched for hours; over this list it is refreshed every tick or two.
 */
export function playingOf(leagues, now = Date.now()) {
  const found = [];
  for (const [slug, entry] of Object.entries(leagues ?? {})) {
    let rank = null;
    for (const event of entry?.events ?? []) {
      const kickoff = Date.parse(event?.date);
      if (!Number.isFinite(kickoff)) continue;
      const delta = kickoff - now;
      if (delta > KICKOFF_SOON_MS || delta < -IN_PLAY_MS) continue;
      const running = delta <= 0 || event?.status?.type?.state === 'in';
      const key = running ? [0, delta] : [1, delta];
      if (!rank || key[0] < rank[0] || (key[0] === rank[0] && key[1] < rank[1])) rank = key;
    }
    if (rank) found.push({ slug, rank });
  }
  found.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]);
  return found.map((item) => item.slug);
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
  const store = deps.store;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());

  const url = new URL(request.url);
  const day = (url.searchParams.get('day') ?? '').trim();
  if (day !== 'live' && !DAY.test(day))
    return reply({ error: translateError(langOf(request), 'dia inválido') }, 400);

  // The second provider answers its own competitions; this endpoint never
  // asks ESPN for a board that does not exist, and never echoes one back.
  const requested = parseLeagues(url.searchParams.get('leagues'));
  const asked = requested.filter((slug) => !EXTERNAL_SLUGS.has(slug));
  const since = Number(url.searchParams.get('since') ?? 0) || 0;
  // A hand refresh on the live screen asks for the board now, past the copy the
  // poll shares. It writes what a poll would write, so it goes through the same
  // guard: a day past its hard step still answers from the cache.
  const force = day === 'live' && url.searchParams.get('force') === '1';
  const ttl = day === 'live' ? (force ? 0 : LIVE_TTL_MS) : DAY_TTL_MS;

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
  const known = Object.fromEntries(
    Object.entries(stored.leagues ?? {}).filter(([slug]) => !EXTERNAL_SLUGS.has(slug)),
  );
  const names = requested.length > 0 ? asked : Object.keys(known);

  // Missing first, then the oldest: a cold start fills the table across calls,
  // and a warm one only tops up what has aged past its TTL.
  const cold = names.filter((slug) => !known[slug]);
  const stale = names
    .filter((slug) => !known[slug] || now - known[slug].at > ttl)
    .sort((a, b) => (known[a]?.at ?? 0) - (known[b]?.at ?? 0));
  const budget = stale.slice(0, deps.maxFetches ?? MAX_FETCHES);

  // The write guard, read from the same rows the warm counts. Past the hard step
  // the day stops fetching for the client too: without this an open app keeps
  // writing long after the tick has given up, and the counter only watches.
  // What is stored still answers — flagged stale, so the screen can say the odds
  // are old instead of showing them as if they had just been fetched.
  const counted = day === 'live' || day === feedDayKey(now);
  let throttled = false;
  if (budget.length > 0 && counted && typeof store.spend === 'function') {
    const spend = await store.spend(feedDayKey(now)).catch(() => null);
    throttled = Boolean(spend) && writeGuard(spentNow(spend)) === 'throttle';
  }

  let leagues = known;
  let at = stored.at ?? 0;
  let writeError = null;
  // Only the leagues this call fetched are written, so a concurrent call cannot
  // lose them, and a refused write is reported instead of hiding behind fresh data.
  const persist = (entries) =>
    store.write(day, entries).catch((error) => {
      writeError = String(error?.message ?? error).slice(0, 200);
    });
  if (budget.length > 0 && !throttled) {
    if (cold.length === 0 && !force) {
      // Everything asked for is already here: answer now and top up afterwards,
      // so a warm open stays a single fast request. A hand refresh is the one
      // case that waits: its whole point is to answer with the new board.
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
    // `stale` also covers the live board's own TTL (a scoreboard that stopped
    // changing is not old), so `throttled` is the field that says *why*: the
    // guard closed the day and this answer came from the cache.
    stale: throttled || (names.length > 0 && now - at > (day === 'live' ? LIVE_TTL_MS : DAY_TTL_MS)),
    ...(throttled ? { throttled: true } : {}),
    ...(writeError ? { writeError } : {}),
    ...(readError ? { readError } : {}),
  });
}
