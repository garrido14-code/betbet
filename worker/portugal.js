/**
 * The second provider: Liga Portugal 2 and the Taça da Liga.
 *
 * ESPN publishes neither competition, so the Worker reads them from the
 * official Liga Portugal site. Its public API answers a whole month of fixtures
 * per competition (with live goals and state) and the standings.
 *
 * That API has no prices. Liga Portugal 2 takes its 1X2 and its 2.5 goal line
 * from OddSafari's bookmaker averages (`oddssafari.js`), so the app shows a real
 * quote. The Taça da Liga has no league page there and falls back to the app's
 * own Poisson model over the table, tagged `MODELO` and shown as derived.
 *
 * The feed lives on its own endpoint (`/api/portugal`) so it never competes
 * with the twenty subrequests an ESPN feed invocation is allowed. It keeps the
 * same day/league rows in D1 as the ESPN feed, which means the same TTLs and
 * the same "only write what changed" rule.
 */

import { feedDayKey } from './feed.js';
import { ODDS_LEAGUES, TOTAL_LINE, fetchOddsBoard, matchOdds, quotedOdds } from './oddssafari.js';

export const PORTUGAL_LEAGUES = [
  {
    slug: 'por.2',
    competition: 'ligaportugalmeusuper',
    standings: 'ligaportugalmeusuper',
    name: 'Liga Portugal 2',
    abbr: 'POR2',
  },
  {
    slug: 'por.taca.liga',
    competition: 'allianzcup',
    // A cup has no league table of its own: the API answers a group table with
    // one match per club, which prices every side from a single result. The
    // Taça is played by the Primeira Liga clubs, so theirs is the table read.
    standings: 'ligaportugalbetclic',
    name: 'Taça da Liga',
    abbr: 'PTL',
  },
];

const BASE = 'https://www.ligaportugal.pt/api';
/** A live board moves every few seconds; a finished day barely at all. */
const LIVE_TTL_MS = 12 * 1000;
const DAY_TTL_MS = 10 * 60 * 1000;
/** The table changes once a week; an hour of reuse is plenty. */
const STANDINGS_TTL_MS = 60 * 60 * 1000;
/** A price moves in minutes; a minute of reuse keeps the board honest. */
const ODDS_TTL_MS = 60 * 1000;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** A Lisbon day from a season code: 2026-27 for August to July. */
export function portugalSeason(day) {
  const year = Number(String(day).slice(0, 4));
  const month = Number(String(day).slice(4, 6));
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  return month >= 7 ? `${year}${year + 1}` : `${year - 1}${year}`;
}

const monthOf = (day) => Number(String(day).slice(4, 6));

const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Liga Portugal ${res.status}`);
  return res.json();
}

// --------------------------------------------------------------- the table

const standingsCache = new Map();

/**
 * The table of one competition, reused for an hour.
 *
 * The address is asked for the season as it stands. It used to carry
 * `round=1`, and the API answered the table *after the first round*: every
 * club had one match of history, so the model priced a whole season out of a
 * single result and put the wrong side favourite. A cup competition has no
 * table of its own — `allianzcup` answers a one-match group table — so the
 * caller names the league whose table should price it.
 */
async function standingsFor(fetchImpl, competition, season, now) {
  const key = `${competition}:${season}`;
  const cached = standingsCache.get(key);
  if (cached && now - cached.at < STANDINGS_TTL_MS) return cached.table;

  const json = await getJson(
    fetchImpl,
    `${BASE}/v2/competition/standings?competition=${competition}&season=${season}&live=false`,
  );
  const rows = Array.isArray(json?.standingsTable) ? json.standingsTable : [];
  const value = standingFrom(rows);
  standingsCache.set(key, { at: now, table: value });
  return value;
}

/**
 * A table as the model reads it, from the rows the API answers.
 *
 * A club is found by the `external_id` the calendar uses first, then by its
 * `team_id`, and only then by a name that is unique in the table. The three
 * keys live apart: one map for both ids would let a fixture's `team_id` land
 * on another club's `external_id` and price the match with the wrong team.
 */
export function standingFrom(rows) {
  const byId = new Map();
  const byExternalId = new Map();
  const byName = new Map();
  let teamGames = 0;
  let goals = 0;
  let homeGoals = 0;
  let awayGoals = 0;

  for (const row of Array.isArray(rows) ? rows : []) {
    const played = Number(row?.played ?? row?.number_matches) || 0;
    const stats = {
      played,
      goalsFor: Number(row?.total_goals_for) || 0,
      goalsAgainst: Number(row?.total_goals_against) || 0,
    };
    if (played > 0) {
      teamGames += played;
      goals += stats.goalsFor;
      homeGoals += Number(row?.home_goals_for) || 0;
      awayGoals += Number(row?.away_goals_for) || 0;
    }
    if (row?.team_id !== undefined && row?.team_id !== null) byId.set(String(row.team_id), stats);
    if (row?.external_id !== undefined && row?.external_id !== null) {
      byExternalId.set(String(row.external_id), stats);
    }
    const name = row?.team_name ? normalize(row.team_name) : '';
    // "Académica" and "Académico" are different clubs; a name that two rows
    // share identifies neither, so it is worth no key at all.
    if (name) byName.set(name, byName.has(name) ? null : stats);
  }

  // `played` counts one club in one match, so the season has half that many
  // matches. The averages are goals per match: dividing them by the team-match
  // count halved the home and away baselines and doubled every price.
  const matches = teamGames / 2;
  if (teamGames <= 0) return emptyStanding();
  return {
    byId,
    byExternalId,
    byName,
    average: goals / teamGames,
    homeAverage: homeGoals / matches,
    awayAverage: awayGoals / matches,
  };
}

// ------------------------------------------------------------------- the odds

const oddsCache = new Map();

/** A league's bookmaker board, reused for a minute so a live tick is cheap. */
async function oddsBoardFor(fetchImpl, leagueId, now) {
  const cached = oddsCache.get(leagueId);
  if (cached && now - cached.at < ODDS_TTL_MS) return cached.board;
  const board = await fetchOddsBoard(fetchImpl, leagueId);
  oddsCache.set(leagueId, { at: now, board });
  return board;
}

/**
 * The quoted odds for one fixture, or null when the market has none. The
 * fixture's own kick-off and both team names identify it: the calendar and the
 * provider share no ids.
 */
function oddsFor(board, fixture) {
  if (!board) return null;
  const th = fixture?.homeTeam;
  const ta = fixture?.awayTeam;
  const entry = matchOdds(
    board,
    th?.fullName ?? th?.name,
    ta?.fullName ?? ta?.name,
    fixture?.matchDate ?? fixture?.fixtureDate,
  );
  return quotedOdds(entry);
}

function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const emptyStanding = () => ({
  byId: new Map(),
  byExternalId: new Map(),
  byName: new Map(),
  average: 1.35,
  homeAverage: 1.5,
  awayAverage: 1.2,
});

/**
 * A club's row in the table: by the id the calendar uses, then by its name.
 * The name is the last resort because it is the only thing two feeds agree on,
 * and an ambiguous one was never stored.
 */
function statsOf(standing, team) {
  if (!team) return null;
  const external = team.external_id;
  if (external !== undefined && external !== null) {
    const found = standing.byExternalId.get(String(external));
    if (found) return found;
  }
  const id = team.id;
  if (id !== undefined && id !== null) {
    const found = standing.byId.get(String(id));
    if (found) return found;
  }
  return standing.byName.get(normalize(team.name ?? team.fullName)) ?? null;
}

const factorial = (n) => {
  let out = 1;
  for (let i = 2; i <= n; i += 1) out *= i;
  return out;
};

const poisson = (lambda, k) => (Math.exp(-lambda) * lambda ** k) / factorial(k);

/**
 * Prices a fixture from the league table: both attacks and defences against
 * the league average, split into home and away. No table (a brand-new season)
 * falls back to a neutral match, so the competition still has a market.
 */
export function modelOdds(home, away, standing = emptyStanding()) {
  const homeStats = statsOf(standing, home);
  const awayStats = statsOf(standing, away);
  const neutral = !homeStats || !awayStats || homeStats.played === 0 || awayStats.played === 0;

  const average = neutral ? 1.35 : standing.average;
  const homeAverage = neutral ? 1.5 : standing.homeAverage;
  const awayAverage = neutral ? 1.2 : standing.awayAverage;
  const attack = (stats) => clamp(stats.goalsFor / stats.played / average, 0.35, 2.6);
  const defence = (stats) => clamp(stats.goalsAgainst / stats.played / average, 0.35, 2.6);

  const lambdaHome = neutral
    ? homeAverage
    : clamp(homeAverage * attack(homeStats) * defence(awayStats), 0.25, 4.2);
  const lambdaAway = neutral
    ? awayAverage
    : clamp(awayAverage * attack(awayStats) * defence(homeStats), 0.25, 4.2);

  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  let pOver = 0;
  for (let h = 0; h <= 8; h += 1) {
    for (let a = 0; a <= 8; a += 1) {
      const p = poisson(lambdaHome, h) * poisson(lambdaAway, a);
      if (h > a) pHome += p;
      else if (h === a) pDraw += p;
      else pAway += p;
      if (h + a >= 3) pOver += p;
    }
  }

  // A 5% margin, the same idea as the app's derived markets: the price is the
  // fair one with the house's cut, never a number below even money.
  const decimal = (probability) => {
    const p = clamp(probability, 0.005, 0.995);
    return clamp(1 / (p * 1.05), 1.01, 25);
  };
  const american = (probability) => {
    const dec = decimal(probability);
    const value = dec >= 2 ? Math.round((dec - 1) * 100) : Math.round(-100 / (dec - 1));
    return Math.abs(value) >= 100 ? value : value < 0 ? -100 : 100;
  };

  return {
    moneyline: {
      home: { close: { odds: american(pHome) } },
      draw: { close: { odds: american(pDraw) } },
      away: { close: { odds: american(pAway) } },
    },
    total: {
      over: { close: { odds: american(pOver), line: 2.5 } },
      under: { close: { odds: american(1 - pOver), line: 2.5 } },
    },
    provider: { name: 'MODELO' },
  };
}

// --------------------------------------------------------------- the events

const STATUS = {
  pre: { name: 'STATUS_SCHEDULED', detail: '', state: 'pre', completed: false },
  live: { name: 'STATUS_IN_PROGRESS', detail: 'AO VIVO', state: 'in', completed: false },
  post: { name: 'STATUS_FULL_TIME', detail: 'FT', state: 'post', completed: true },
  ended: { name: 'STATUS_ENDED', detail: 'FT', state: 'post', completed: true },
  postponed: { name: 'STATUS_POSTPONED', description: 'POSTPONED', detail: 'ADIADO', state: 'post', completed: true },
  cancelled: { name: 'STATUS_CANCELED', description: 'CANCELED', detail: 'CANCELADO', state: 'post', completed: true },
};

function stateOf(fixture) {
  const type = Number(fixture?.fixtureStateTypeId) || 0;
  const sub = Number(fixture?.fixtureSubStateTypeId) || 0;
  if (sub === 14 || fixture?.postponedFixture) return STATUS.postponed;
  if (sub === 15 || fixture?.canceledFixture) return STATUS.cancelled;
  if (type === 3) return STATUS.live;
  if (type === 4) return STATUS.ended;
  if (type >= 5) return STATUS.post;
  return STATUS.pre;
}

const minuteOf = (fixture, now) => {
  const fromClock = Number(String(fixture?.time ?? '').replace(/[^0-9]/g, ''));
  if (Number.isFinite(fromClock) && fromClock > 0) return clamp(fromClock, 1, 120);
  const start = Date.parse(fixture?.matchDate ?? '');
  if (Number.isFinite(start)) return clamp(Math.ceil((now - start) / 60000), 1, 120);
  return 1;
};

const teamOf = (team, score) => ({
  homeAway: '',
  score,
  form: null,
  team: {
    displayName: team?.fullName ?? team?.name ?? 'Equipa',
    shortDisplayName: team?.name ?? team?.fullName ?? 'Equipa',
    abbreviation: String(team?.abbreviation ?? team?.name ?? '???').slice(0, 4).toUpperCase(),
    logo: team?.logo || team?.alternateLogo || '',
    id: String(team?.external_id ?? team?.id ?? ''),
  },
});

/**
 * What goes in `competitions[0].odds`.
 *
 * The market's quote when there is one. Otherwise a pre-match fixture of a
 * competition the odds provider covers stays unpriced — the model was the
 * thing getting the Liga Portugal 2 prices wrong — while a played match keeps
 * the model object the app reads before it can price the in-play markets.
 */
function pricedOdds(quoted, fixture, league, standing, status) {
  if (quoted) return [quoted];
  if (status === STATUS.pre && ODDS_LEAGUES[league?.slug]) return [];
  return [modelOdds(fixture?.homeTeam, fixture?.awayTeam, standing)];
}

/**
 * One fixture, cut to the contract `parseEvent` in the app reads.
 *
 * `quoted` is the market's price when there is one; a competition with an odds
 * page that has not priced the fixture yet travels with no odds at all, and
 * the screen says there is no market instead of showing a guess.
 */
export function trimPortugalEvent(
  fixture,
  league,
  standing = emptyStanding(),
  now = Date.now(),
  quoted = null,
) {
  const status = stateOf(fixture);
  const live = status.state === 'in';
  const minute = live ? minuteOf(fixture, now) : 0;
  const homeScore = live
    ? Number(fixture?.liveHomeTeamGoals ?? fixture?.homeTeamGoals) || 0
    : Number(fixture?.homeTeamGoals) || 0;
  const awayScore = live
    ? Number(fixture?.liveAwayTeamGoals ?? fixture?.awayTeamGoals) || 0
    : Number(fixture?.awayTeamGoals) || 0;
  const home = { ...teamOf(fixture?.homeTeam, homeScore), homeAway: 'home' };
  const away = { ...teamOf(fixture?.awayTeam, awayScore), homeAway: 'away' };
  if (status === STATUS.postponed || status === STATUS.cancelled) {
    home.score = null;
    away.score = null;
  }

  const period = live ? (Number(fixture?.fixtureSubStateTypeId) <= 3 ? 1 : 2) : status.state === 'post' ? 2 : 0;

  return {
    id: `pt-${fixture?.fixtureCode ?? `${fixture?.matchweekNumber}-${fixture?.fixtureNumber}`}`,
    date: fixture?.matchDate ?? fixture?.fixtureDate ?? '',
    status: {
      displayClock: live ? fixture?.time || `${minute}'` : status.detail,
      period,
      clock: live ? minute * 60 : status.state === 'post' ? 5400 : 0,
      type: {
        name: status.name,
        ...(status.description ? { description: status.description } : {}),
        detail: status.detail,
        state: status.state,
        completed: status.completed,
      },
    },
    competitions: [
      {
        venue: { fullName: '' },
        competitors: [home, away],
        odds: pricedOdds(quoted, fixture, league, standing, status),
      },
    ],
  };
}

/**
 * The fixtures of one competition on one Lisbon day, trimmed and priced.
 *
 * The official calendar is a month at a time; that is the smallest window it
 * offers, and the only way to see a live score without one request per match.
 * `day` is a `YYYYMMDD` key (or today, for the live board).
 */
export async function fetchPortugalEvents(fetchImpl, league, day, now = Date.now()) {
  const key = day === 'live' ? feedDayKey(now) : day;
  const season = portugalSeason(key);
  if (!season) throw new Error('dia inválido');
  const month = monthOf(key);
  const calendar = await getJson(
    fetchImpl,
    `${BASE}/v1/calendar/matches/month/${month}?season=${season}&competition=${league.competition}`,
  );
  const sameDay = (fixture) => {
    const kickoff = Date.parse(fixture?.matchDate ?? fixture?.fixtureDate ?? '');
    return Number.isFinite(kickoff) && feedDayKey(kickoff) === key;
  };
  const fixtures = (Array.isArray(calendar) ? calendar : [])
    .flatMap((group) => (Array.isArray(group?.fixtures) ? group.fixtures : []))
    .filter(sameDay)
    .sort((a, b) => Date.parse(a?.matchDate ?? '') - Date.parse(b?.matchDate ?? ''));

  if (fixtures.length === 0) return [];
  const table = league.standings ?? league.competition;
  const standing = await standingsFor(fetchImpl, table, season, now).catch(emptyStanding);

  // Only a fixture still to kick off needs a price, and only a competition
  // with a league page has one. The table is still read: it prices whatever
  // the market leaves out.
  const leagueId = ODDS_LEAGUES[league.slug];
  const wantsOdds = leagueId && fixtures.some((fixture) => stateOf(fixture) === STATUS.pre);
  const board = wantsOdds ? await oddsBoardFor(fetchImpl, leagueId, now).catch(() => null) : null;

  return fixtures.map((fixture) =>
    trimPortugalEvent(fixture, league, standing, now, oddsFor(board, fixture)),
  );
}

// ------------------------------------------------------------------ handler

/**
 * `GET /api/portugal?day=YYYYMMDD|live`
 *
 * Answers both Portuguese competitions, cached in the same `feed_league` rows
 * as the ESPN feed. A day with no fixture is cached too: an empty board is an
 * answer, not a request to repeat.
 */
export async function handlePortugalFeed(request, ctx, deps = {}) {
  const url = new URL(request.url);
  const day = (url.searchParams.get('day') ?? '').trim();
  if (day !== 'live' && !/^\d{8}$/.test(day)) return reply({ error: 'dia inválido' }, 400);

  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());
  const fetchImpl = deps.fetchImpl ?? fetch;
  const store = deps.store;
  const ttl = day === 'live' ? LIVE_TTL_MS : DAY_TTL_MS;

  let stored = { at: 0, leagues: {} };
  if (store) {
    try {
      stored = await store.read(day);
    } catch {
      stored = { at: 0, leagues: {} };
    }
  }

  const leagues = {};
  const missing = [];
  const updated = {};
  let stale = false;
  let at = 0;

  for (const league of PORTUGAL_LEAGUES) {
    const entry = stored.leagues?.[league.slug];
    if (entry && now - entry.at <= ttl) {
      leagues[league.slug] = entry.events;
      at = Math.max(at, entry.at);
      continue;
    }
    try {
      const events = await fetchPortugalEvents(fetchImpl, league, day, now);
      leagues[league.slug] = events;
      at = Math.max(at, now);
      if (!entry || JSON.stringify(entry.events) !== JSON.stringify(events)) {
        updated[league.slug] = { at: now, events };
      }
    } catch {
      if (entry) {
        leagues[league.slug] = entry.events;
        at = Math.max(at, entry.at);
        stale = true;
      } else {
        missing.push(league.slug);
      }
    }
  }

  if (store && Object.keys(updated).length > 0) {
    await store.write(day, updated).catch(() => undefined);
  }

  return reply({
    day,
    at: at || now,
    leagues,
    unchanged: [],
    missing,
    stale: stale || (day !== 'live' && at > 0 && now - at > ttl),
  });
}

/** Test helper: forget the standings table and the odds board between cases. */
export function resetPortugalCache() {
  standingsCache.clear();
  oddsCache.clear();
}
