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

import { adminHeaderAuthorised } from './api.js';
import { feedDayKey, spentNow, writeGuard } from './feed.js';
import { langOf, translateError } from './i18n.js';
import { bumpFeedCall } from './feed-metrics.js';
import {
  ODDS_LEAGUES,
  TOTAL_LINE,
  fetchOddsBoard,
  matchOdds,
  overlap,
  quotedOdds,
  tokens,
} from './oddssafari.js';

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
/**
 * A live board moves every few seconds; a finished day barely at all.
 *
 * Thirty seconds, the same as the ESPN board: one live screen with two delays
 * is confusing, and every renewal is a row write. A goal can wait this long
 * plus the client's own poll, which is what the whole board waits.
 */
const LIVE_TTL_MS = 30 * 1000;
const DAY_TTL_MS = 10 * 60 * 1000;
/** The table changes once a week; an hour of reuse is plenty. */
const STANDINGS_TTL_MS = 60 * 60 * 1000;
/** A price moves in minutes; a minute of reuse keeps the board honest. */
const ODDS_TTL_MS = 60 * 1000;
/**
 * The competitions whose real prices teach the model its shape. The model has
 * to price the Taça da Liga, and the two Portuguese leagues are the closest
 * market to it: same clubs, same referees, same goals.
 */
const CALIBRATION = [
  { leagueId: 894, competition: 'ligaportugalmeusuper' },
  { leagueId: 771, competition: 'ligaportugalbetclic' },
];
/** The fit barely moves in a day; an hour of reuse is plenty. */
const DAMPING_TTL_MS = 60 * 60 * 1000;
/** A fit that found nothing is retried after a minute, not on every request. */
const DAMPING_RETRY_MS = 60 * 1000;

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
  /** The rows with a unique name, for the loose lookup the odds board needs. */
  const named = [];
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
      name: String(row?.team_name ?? ''),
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
    if (name) {
      if (byName.has(name)) byName.set(name, null);
      else {
        byName.set(name, stats);
        named.push(stats);
      }
    }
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
    named,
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
  named: [],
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

/** 0! to 8!, so the grid below costs one exponential per goal count. */
const FACTORIAL = [1];
for (let i = 1; i <= 8; i += 1) FACTORIAL[i] = FACTORIAL[i - 1] * i;


/**
 * The damping the real Portuguese prices support, as a shape rather than a
 * single number.
 *
 * One league-wide number flattened the mismatches the market is sure about:
 * an unbeaten leader at home against a bottom-half side came out at 58% where
 * the market had 81%. The damping now depends on how lopsided each side's
 * matchup is, `m` being that side's attack ratio times the opponent's defence
 * ratio:
 *
 *   k(m) = k0 + (1 - k0) * clamp((m - m0) / w, 0, 1)
 *
 * A level matchup keeps the old damping of 0.2, a big one (m at 2.4 or above)
 * is priced from the table almost whole, and the ramp between them is 0.4
 * wide. On the eleven Portuguese fixtures the board priced in December 2026
 * the mean squared error per 1X2+2.5 probability was 0.0046 with this shape,
 * against 0.0068 for the best single number and 0.0171 for the raw table;
 * leaving one fixture out at a time it was 0.0053 against 0.0107. `fitDamping`
 * measures the three numbers instead of assuming them, inside `DAMPING_RANGE`
 * until it has `DAMPING_WIDEN_AT` samples to pay for a wider search.
 */
export const DAMPING = { k0: 0.2, m0: 2.0, w: 0.4 };

/**
 * How far the hourly fit may wander from that trio.
 *
 * Eleven fixtures cannot separate three numbers, and a free grid let the fit
 * jump between hours: leaving one game out at a time it chose k0 between 0.2
 * and 0.35, m0 between 1.7 and 2.2 and w between 0.1 and 0.8, which moved the
 * Taça prices with no new information behind them. The hourly fit searches
 * only this neighbourhood, and `DAMPING` is both its centre and its fallback.
 */
export const DAMPING_RANGE = { k0: [0.1, 0.3], m0: [1.8, 2.2], w: [0.2, 0.6] };

/**
 * From how many real prices the fit stops being anchored.
 *
 * The anchor is a bridge over a small sample, not a rule for the season. On
 * the eleven fixtures of December 2026 the free fit never won a one-out draw
 * at ten samples, and with the market's own noise — 0.083 on the home
 * probability, 0.088 on the away, measured against the published trio — it
 * needs a while to stop chasing it. Simulating a truth on the edge of the
 * window, the free fit drew level at twelve samples, won 67% of the draws at
 * fifteen and 75% at twenty-four; with the truth inside the window it was a
 * tie at twenty-four (0.0051 against 0.0051). Twenty-four fixtures is about
 * two rounds, which is how long the anchor is meant to hold.
 */
export const DAMPING_WIDEN_AT = 24;

/**
 * How many calibration samples the season keeps and the fit reads — the same
 * number for both, so there is one limit to reason about.
 *
 * A round gives the board about fourteen fixtures, so three rounds clear
 * `DAMPING_WIDEN_AT` with room to spare and still describe the season the
 * model is pricing. The row the season stores is exactly the list the fit
 * reads: nothing older is kept that no fit would ever see.
 */
export const CALIBRATION_SAMPLES = 48;

/** A stored sample written before the samples carried their competition. */
const SEM_COMPETITION = 'sem-competicao';

/** A number damps every match alike; the trio turns on the ramp over `m`. */
const dampingShape = (damping) =>
  typeof damping === 'number' ? { k0: damping, m0: Infinity, w: 1 } : damping;

const dampingAt = (shape, imbalance) =>
  shape.k0 + (1 - shape.k0) * clamp((imbalance - shape.m0) / shape.w, 0, 1);

/**
 * The goals each side is expected to score.
 *
 * `damping` is how much of the table's edge the model keeps, and now it is
 * asked per side: each rate multiplies an attack ratio by the opponent's
 * defence ratio, so the product of the two says how far from a level match
 * the table puts that side, and a lopsided side keeps more of its edge. At 1
 * the ratios go in whole, which makes a good attack meeting a leaky defence
 * worth twice the league average — that is how the model priced draws at 5.3
 * where the market had 3.7. At 0 every club is average.
 *
 * A straight pull towards 1 rather than an exponent: both fit the middle of
 * the table about the same, but the exponent also flattens the big mismatches
 * the market is quite sure about.
 */
function lambdasFromStats(homeStats, awayStats, standing, damping = DAMPING) {
  const neutral = !homeStats || !awayStats || homeStats.played === 0 || awayStats.played === 0;
  const average = neutral ? 1.35 : standing.average;
  const homeAverage = neutral ? 1.5 : standing.homeAverage;
  const awayAverage = neutral ? 1.2 : standing.awayAverage;
  if (neutral) return { lambdaHome: homeAverage, lambdaAway: awayAverage };

  const shape = dampingShape(damping);
  const blend = (ratio, k) => 1 + k * (ratio - 1);
  const attack = (stats) => clamp(stats.goalsFor / stats.played / average, 0.35, 2.6);
  const defence = (stats) =>
    clamp(stats.goalsAgainst / stats.played / average, 0.35, 2.6);
  const homeAttack = attack(homeStats);
  const homeDefence = defence(homeStats);
  const awayAttack = attack(awayStats);
  const awayDefence = defence(awayStats);
  // The home rate is the home attack against the away defence, so both of its
  // factors are damped by the imbalance of that same product.
  const kHome = dampingAt(shape, homeAttack * awayDefence);
  const kAway = dampingAt(shape, awayAttack * homeDefence);
  return {
    lambdaHome: clamp(
      homeAverage * blend(homeAttack, kHome) * blend(awayDefence, kHome),
      0.25,
      4.2,
    ),
    lambdaAway: clamp(
      awayAverage * blend(awayAttack, kAway) * blend(homeDefence, kAway),
      0.25,
      4.2,
    ),
  };
}

/** The three-way and the 2.5 line a Poisson match at these rates produces. */
/**
 * The nine probabilities of one rate, reused across calls.
 *
 * Synchronous code runs to completion on a worker's single thread, so these
 * two scratch arrays cannot be seen half-written by another call; the fit makes
 * tens of thousands of them an hour, and a new array per call was most of the
 * cost. One exponential per side replaces one per goal count.
 */
const PMF_HOME = new Array(9);
const PMF_AWAY = new Array(9);

const fillPmf = (out, lambda) => {
  let term = Math.exp(-lambda);
  out[0] = term;
  for (let k = 1; k <= 8; k += 1) {
    term *= lambda;
    out[k] = term / FACTORIAL[k];
  }
};

export function outcomeProbs(lambdaHome, lambdaAway) {
  fillPmf(PMF_HOME, lambdaHome);
  fillPmf(PMF_AWAY, lambdaAway);
  const pmfHome = PMF_HOME;
  const pmfAway = PMF_AWAY;
  let home = 0;
  let draw = 0;
  let away = 0;
  let over = 0;
  for (let h = 0; h <= 8; h += 1) {
    for (let a = 0; a <= 8; a += 1) {
      const p = pmfHome[h] * pmfAway[a];
      if (h > a) home += p;
      else if (h === a) draw += p;
      else away += p;
      if (h + a >= 3) over += p;
    }
  }
  return { home, draw, away, over };
}

/** The model's probabilities for a match, at a given damping. */
export function modelProbs(homeStats, awayStats, standing, damping = DAMPING) {
  const { lambdaHome, lambdaAway } = lambdasFromStats(homeStats, awayStats, standing, damping);
  return outcomeProbs(lambdaHome, lambdaAway);
}

/**
 * The grids `fitDamping` searches: the whole space once there are enough
 * samples to pay for it, the anchored window before that.
 */
const within = (values, [min, max]) => values.filter((value) => value >= min && value <= max);
const K0_ALL = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1];
const M0_ALL = Array.from({ length: 13 }, (_, i) => Math.round((1.4 + i * 0.1) * 10) / 10);
const W_ALL = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
const gridsFor = (count) =>
  count >= DAMPING_WIDEN_AT
    ? { k0: K0_ALL, m0: M0_ALL, w: W_ALL }
    : {
        k0: within(K0_ALL, DAMPING_RANGE.k0),
        m0: within(M0_ALL, DAMPING_RANGE.m0),
        w: within(W_ALL, DAMPING_RANGE.w),
      };

/**
 * How much of the table's strength the market agrees with, and where it starts
 * to agree.
 *
 * Every sample is a real price (de-vigged) next to the model's read of the
 * same match. The grid is coarse on purpose: the fit is eleven fixtures, and
 * the error curve is flat around the answer, so a finer grid would only
 * pretend to a precision the data does not have. It also never leaves
 * `DAMPING_RANGE`, because eleven fixtures cannot support a fit that wanders;
 * `DAMPING` is the centre it is anchored to, and the fallback when the board
 * says nothing at all. From `DAMPING_WIDEN_AT` samples on, the anchor is a
 * bridge that has served its purpose and the whole grid is searched.
 */
export function fitDamping(samples) {
  const usable = (Array.isArray(samples) ? samples : []).filter(
    (sample) => sample?.homeStats && sample?.awayStats && Array.isArray(sample?.probs),
  );
  if (usable.length === 0) return null;
  const grid = gridsFor(usable.length);

  let best = null;
  for (const k0 of grid.k0) {
    for (const m0 of grid.m0) {
      for (const w of grid.w) {
        const damping = { k0, m0, w };
        let error = 0;
        for (const sample of usable) error += sampleError(sample, damping);
        const mean = error / usable.length;
        if (!best || mean < best.error) best = { k0, m0, w, error: mean, samples: usable.length };
      }
    }
  }
  return best;
}

/** One sample's squared error at a damping: the fit's unit of cost. */
function sampleError(sample, damping) {
  const probs = modelProbs(sample.homeStats, sample.awayStats, sample.standing, damping);
  let error = (probs.home - sample.probs[0]) ** 2 + (probs.draw - sample.probs[1]) ** 2;
  error += (probs.away - sample.probs[2]) ** 2;
  if (typeof sample.over === 'number') error += (probs.over - sample.over) ** 2;
  return error;
}

/**
 * The error of the fit with one fixture left out at a time, averaged.
 *
 * `fitDamping`'s own error is in-sample: it falls by construction as the grid
 * gains freedom, so it cannot tell a better shape from a tighter bend around
 * the samples the trio was chosen on. This one chooses the trio again without
 * each sample and scores it on the one it never saw.
 *
 * One pass over the grid, not one fit per fold: the residuals of every grid
 * point on every sample are kept, so a fold's best point is the grid argmin of
 * the total minus its own residual — the same answer a refit without that
 * sample gives, at the cost of a single fit.
 */
export function leaveOneOutError(samples) {
  const usable = (Array.isArray(samples) ? samples : []).filter(
    (sample) => sample?.homeStats && sample?.awayStats && Array.isArray(sample?.probs),
  );
  if (usable.length < 2) return null;
  const grid = gridsFor(usable.length);
  const count = usable.length;

  const totals = [];
  const residuals = [];
  for (const k0 of grid.k0) {
    for (const m0 of grid.m0) {
      for (const w of grid.w) {
        const damping = { k0, m0, w };
        const row = new Float64Array(count);
        let sum = 0;
        for (let i = 0; i < count; i += 1) {
          const error = sampleError(usable[i], damping);
          row[i] = error;
          sum += error;
        }
        totals.push(sum);
        residuals.push(row);
      }
    }
  }

  // Each fold refits on the others (total minus its residual) and is scored on
  // the one left out; the first grid point wins a tie, as in `fitDamping`.
  let held = 0;
  for (let i = 0; i < count; i += 1) {
    let best = Infinity;
    let bestError = 0;
    for (let g = 0; g < totals.length; g += 1) {
      const error = totals[g] - residuals[g][i];
      if (error < best) {
        best = error;
        bestError = residuals[g][i];
      }
    }
    held += bestError;
  }
  return held / count;
}

/** The row an odds board names, by the words the two feeds share. */
function statsByLabel(standing, label) {
  const wanted = tokens(label);
  if (wanted.size === 0) return null;
  let best = null;
  let bestScore = 0;
  let tie = false;
  for (const stats of standing.named ?? []) {
    const score = overlap(wanted, tokens(stats.name));
    if (score > bestScore) {
      bestScore = score;
      best = stats;
      tie = false;
    } else if (score === bestScore && score > 0) {
      tie = true;
    }
  }
  return tie ? null : best;
}

/** The chance of more than 2.5 goals the two prices agree on, margin out. */
function overProbability(total) {
  const over = Number(total?.over) > 1 ? 1 / Number(total.over) : 0;
  const under = Number(total?.under) > 1 ? 1 / Number(total.under) : 0;
  return over + under > 0 ? over / (over + under) : null;
}

/**
 * Real prices cut to what the fit needs: both clubs' table rows and the
 * de-vigged three-way, plus the 2.5 line when the board carries it.
 */
export function calibrationSamples(board, standing) {
  const out = [];
  for (const entry of Array.isArray(board) ? board : []) {
    const odds = entry?.oneXtwo;
    if (!odds) continue;
    const homeStats = statsByLabel(standing, entry.home);
    const awayStats = statsByLabel(standing, entry.away);
    if (!homeStats || !awayStats) continue;
    const raw = [1 / odds.home, 1 / odds.draw, 1 / odds.away];
    const total = raw.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(total) || total <= 0) continue;
    const over = entry.total ? overProbability(entry.total) : null;
    out.push({
      // The provider's event id follows the fixture from round to round, so a
      // stored sample can be replaced by a fresher price of the same match.
      key: String(entry.id ?? `${normalize(entry.home)}|${normalize(entry.away)}`),
      standing,
      homeStats,
      awayStats,
      probs: raw.map((value) => value / total),
      over,
    });
  }
  return out;
}

/**
 * A sample in the shape D1 keeps: only the numbers the model reads, so a whole
 * season's calibration stays a small row. The standings maps are not stored;
 * the three league averages are all `lambdasFromStats` asks of them.
 */
export function storedSample(sample) {
  const stats = (row) => ({
    name: String(row?.name ?? ''),
    played: Number(row?.played) || 0,
    goalsFor: Number(row?.goalsFor) || 0,
    goalsAgainst: Number(row?.goalsAgainst) || 0,
  });
  const round = (value) => Math.round(value * 1e5) / 1e5;
  return {
    key: String(sample.key ?? ''),
    // Which board taught this sample: a stored row that predates the field has
    // none, and the diagnostic counts it as unknown rather than guessing.
    competition: String(sample.competition ?? ''),
    at: Number(sample.at) || 0,
    home: stats(sample.homeStats),
    away: stats(sample.awayStats),
    average: round(sample.standing.average),
    homeAverage: round(sample.standing.homeAverage),
    awayAverage: round(sample.standing.awayAverage),
    probs: sample.probs.map(round),
    over: typeof sample.over === 'number' ? round(sample.over) : null,
  };
}

/** The reverse, or null for a row that cannot be a sample. */
export function sampleFromStored(row) {
  if (!row || !row.home || !row.away || !Array.isArray(row.probs) || row.probs.length !== 3) {
    return null;
  }
  const stats = (value) => ({
    name: String(value?.name ?? ''),
    played: Number(value?.played) || 0,
    goalsFor: Number(value?.goalsFor) || 0,
    goalsAgainst: Number(value?.goalsAgainst) || 0,
  });
  const homeStats = stats(row.home);
  const awayStats = stats(row.away);
  if (homeStats.played <= 0 || awayStats.played <= 0) return null;
  if (!row.probs.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return null;
  const average = Number(row.average);
  const homeAverage = Number(row.homeAverage);
  const awayAverage = Number(row.awayAverage);
  if (![average, homeAverage, awayAverage].every((value) => Number.isFinite(value) && value > 0)) {
    return null;
  }
  return {
    key: String(row.key ?? ''),
    competition: typeof row.competition === 'string' ? row.competition : '',
    at: Number(row.at) || 0,
    homeStats,
    awayStats,
    standing: {
      average,
      homeAverage,
      awayAverage,
      byId: new Map(),
      byExternalId: new Map(),
      byName: new Map(),
      named: [],
    },
    probs: row.probs.map(Number),
    over: row.over === null || row.over === undefined ? null : Number(row.over),
  };
}

/**
 * The season's samples plus this round's, one per fixture.
 *
 * A board seen again an hour later, or after a postponement, replaces its own
 * sample instead of adding a second one for the same match. The list is oldest
 * first and capped, so the newest rounds are the ones the fit reads.
 */
export function mergeCalibrationSamples(stored, fresh) {
  const byKey = new Map();
  for (const row of Array.isArray(stored) ? stored : []) {
    const sample = sampleFromStored(row);
    if (sample && sample.key) byKey.set(sample.key, sample);
  }
  for (const sample of Array.isArray(fresh) ? fresh : []) {
    if (sample?.key) byKey.set(sample.key, sample);
  }
  return [...byKey.values()].sort((a, b) => a.at - b.at).slice(-CALIBRATION_SAMPLES);
}

/**
 * What the fit reads from a stored sample, without the moment it was seen.
 *
 * `at` only orders the list, so a board read again an hour later is the same
 * sample even though it carries a newer timestamp; comparing the shapes is how
 * the store knows a write would change nothing.
 */
function sampleShape(row) {
  const sample = row?.homeStats ? row : sampleFromStored(row);
  if (!sample) return null;
  const { at: _at, ...rest } = storedSample(sample);
  return JSON.stringify(rest);
}

/** Whether the season's row already holds exactly these samples. */
function sameCalibration(stored, rows) {
  const before = (Array.isArray(stored) ? stored : []).map(sampleShape);
  const after = rows.map(sampleShape);
  return before.length === after.length && after.every((shape, i) => shape === before[i]);
}

const dampingCache = new Map();

/**
 * The damping the real Portuguese prices support, reused for an hour.
 *
 * The samples are kept in the store for the season: one round prices about
 * fourteen fixtures, so without them the fit would be back inside the anchor
 * every week and the Taça would never see a wider window. A failed lookup
 * returns the last good fit, and without one the model keeps its undamped
 * shape: a calibration must never be the reason a match has no price at all.
 */
async function dampingFor(fetchImpl, season, now, store) {
  const cached = dampingCache.get(season);
  const ttl = cached?.value ? DAMPING_TTL_MS : DAMPING_RETRY_MS;
  if (cached && now - cached.at < ttl) return cached.value;

  let stored = [];
  if (store?.readCalibration) {
    try {
      stored = await store.readCalibration(season);
    } catch {
      stored = [];
    }
  }

  const boards = await Promise.allSettled(
    CALIBRATION.map(async (source) => {
      const [table, board] = await Promise.all([
        standingsFor(fetchImpl, source.competition, season, now),
        oddsBoardFor(fetchImpl, source.leagueId, now),
      ]);
      return calibrationSamples(board, table).map((sample) => ({
        ...sample,
        competition: source.competition,
      }));
    }),
  );
  const fresh = boards
    .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
    .map((sample) => ({ ...sample, at: now }));
  const samples = mergeCalibrationSamples(stored, fresh);
  // Only a write that would change the samples: the hourly call that finds the
  // same board again has nothing to add, and rewriting the row would only move
  // `at` — the very way to tell whether the season is accumulating.
  const rows = samples.map(storedSample);
  // The fit reads exactly what the row keeps: the trio that prices this round,
  // the one written to the history and the one the diagnostic recomputes from
  // D1 are then the same numbers, not three readings a rounding apart.
  const fitted = rows.map(sampleFromStored).filter(Boolean);
  const changed = Boolean(store?.writeCalibration) && !sameCalibration(stored, rows);
  // A write is also the only moment the season pays for the out-of-sample
  // error, and it is kept next to the trio it belongs to: one point per move
  // of the calibration, which is what makes the trend readable later.
  let fit = changed ? fitDamping(fitted) : null;
  if (changed) {
    const looError = leaveOneOutError(fitted);
    const entry = fit
      ? { at: now, samples: fitted.length, k0: fit.k0, m0: fit.m0, w: fit.w, error: fit.error, looError }
      : { at: now, samples: fitted.length, k0: null, m0: null, w: null, error: null, looError };
    await store.writeCalibration(season, rows, now, entry).catch(() => undefined);
  }

  fit = fit ?? fitDamping(fitted);
  if (!fit) {
    dampingCache.set(season, { at: now, value: cached?.value ?? null });
    return cached?.value ?? null;
  }
  dampingCache.set(season, { at: now, value: fit });
  return fit;
}

/**
 * Prices a fixture from the league table: both attacks and defences against
 * the league average, split into home and away. No table (a brand-new season)
 * falls back to a neutral match, so the competition still has a market.
 */
export function modelOdds(home, away, standing = emptyStanding(), damping = DAMPING) {
  const { lambdaHome, lambdaAway } = lambdasFromStats(
    statsOf(standing, home),
    statsOf(standing, away),
    standing,
    damping,
  );
  const { home: pHome, draw: pDraw, away: pAway, over: pOver } = outcomeProbs(
    lambdaHome,
    lambdaAway,
  );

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
 * The market's quote when there is one. A pre-match fixture of a competition
 * the odds provider covers stays unpriced when the board simply has no row for
 * it — that is a real absence of market — but when the provider itself failed
 * the model prices it, tagged `MODELO` so the screen still shows it as
 * derived. A played match keeps the model object the app reads before it can
 * price the in-play markets.
 */
function pricedOdds(quoted, fixture, league, standing, status, damping, providerDown) {
  if (quoted) return [quoted];
  if (status === STATUS.pre && ODDS_LEAGUES[league?.slug] && !providerDown) return [];
  return [modelOdds(fixture?.homeTeam, fixture?.awayTeam, standing, damping)];
}

/**
 * One fixture, cut to the contract `parseEvent` in the app reads.
 *
 * `quoted` is the market's price when there is one; a competition with an odds
 * page that has not priced the fixture yet travels with no odds at all, and
 * the screen says there is no market instead of showing a guess.
 */
/**
 * Final scores for a Portuguese competition, in the same shape as ESPN's
 * `fetchFinalScores`, so the sweep can decide `por.2` and `por.taca.liga`
 * tickets. Only the calendar is fetched: no standings or odds.
 */
export async function fetchPortugalScores(fetchImpl, leagueSlug, day) {
  const league = PORTUGAL_LEAGUES.find((l) => l.slug === leagueSlug);
  if (!league) throw new Error('unknown league');
  const key = String(day).replace(/-/g, '');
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
    .filter(sameDay);

  const scores = new Map();
  const voids = new Set();
  const starts = new Map();
  const live = new Set();
  for (const fixture of fixtures) {
    const status = stateOf(fixture);
    const id = `pt-${fixture?.fixtureCode ?? `${fixture?.matchweekNumber}-${fixture?.fixtureNumber}`}`;
    const kickoff = Date.parse(fixture?.matchDate ?? fixture?.fixtureDate ?? '');
    if (Number.isFinite(kickoff)) starts.set(id, kickoff);
    if (status === STATUS.postponed || status === STATUS.cancelled) {
      voids.add(id);
      continue;
    }
    if (status.state === 'in') live.add(id);
    if (!status.completed) continue;
    const gh = Number(fixture?.homeTeamGoals);
    const ga = Number(fixture?.awayTeamGoals);
    if (!Number.isFinite(gh) || !Number.isFinite(ga)) continue;
    scores.set(id, { gh, ga });
  }
  return { scores, voids, starts, live };
}

export function trimPortugalEvent(
  fixture,
  league,
  standing = emptyStanding(),
  now = Date.now(),
  quoted = null,
  damping = DAMPING,
  providerDown = false,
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
        odds: pricedOdds(quoted, fixture, league, standing, status, damping, providerDown),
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
export async function fetchPortugalEvents(
  fetchImpl,
  league,
  day,
  now = Date.now(),
  store = null,
) {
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
  const open = fixtures.some((fixture) => stateOf(fixture) === STATUS.pre);
  const board = leagueId && open ? await oddsBoardFor(fetchImpl, leagueId, now).catch(() => null) : null;
  // The provider answering nothing is not a match without a market: the model
  // steps in, tagged as its own, so the screen keeps a price instead of going
  // blank in silence.
  const providerDown = Boolean(leagueId) && open && board === null;
  const byModel = open && (providerDown || !leagueId);
  // The fit is refreshed whenever there is a fixture still to price, not only
  // when the model needs it: this round's real prices are the next one's
  // calibration, and the Taça is priced weeks before it has a board of its own.
  const fit = open ? await dampingFor(fetchImpl, season, now, store).catch(() => null) : null;
  const damping = (byModel && fit) || DAMPING;

  return fixtures.map((fixture) =>
    trimPortugalEvent(
      fixture,
      league,
      standing,
      now,
      oddsFor(board, fixture),
      damping,
      providerDown,
    ),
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
  if (day !== 'live' && !/^\d{8}$/.test(day))
    return reply({ error: translateError(langOf(request), 'dia inválido') }, 400);

  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());
  const baseFetch = deps.fetchImpl ?? fetch;
  const fetchImpl = async (url, init) => {
    bumpFeedCall('portugal', 'pt');
    return baseFetch(url, init);
  };
  const store = deps.store;
  // A hand refresh on the live screen asks for both boards now, past the copy
  // the poll shares, the same as the ESPN feed. The write guard still decides:
  // with the day closed, what is stored answers and the reply says it is old.
  const force = day === 'live' && url.searchParams.get('force') === '1';
  let throttled = false;
  if (force && typeof store?.spend === 'function') {
    const spend = await store.spend(feedDayKey(now)).catch(() => null);
    throttled = Boolean(spend) && writeGuard(spentNow(spend)) === 'throttle';
  }
  const ttl = day === 'live' ? (force ? 0 : LIVE_TTL_MS) : DAY_TTL_MS;

  let stored = { at: 0, leagues: {} };
  if (store) {
    try {
      stored = await store.read(day);
    } catch {
      stored = { at: 0, leagues: {} };
    }
  }

  if (throttled) {
    const leagues = {};
    const missing = [];
    let at = 0;
    for (const league of PORTUGAL_LEAGUES) {
      const entry = stored.leagues?.[league.slug];
      if (entry) {
        leagues[league.slug] = entry.events;
        at = Math.max(at, entry.at);
      } else {
        missing.push(league.slug);
      }
    }
    return reply({ day, at: at || now, leagues, unchanged: [], missing, stale: true, throttled: true });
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
      const events = await fetchPortugalEvents(fetchImpl, league, day, now, store);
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

/**
 * What the season's calibration row holds, for confirming in production that
 * the samples are accumulating: how many there are, when the row was last
 * written and the damping they choose. Read-only, one D1 read, admin only.
 *
 * The row is only rewritten when its samples change, so the newest sample's
 * `at` is also the last time the calibration actually moved.
 */
export async function handleCalibrationReport(request, deps = {}) {
  if (!adminHeaderAuthorised(request, { adminToken: deps.adminToken })) {
    return reply({ error: translateError(langOf(request), 'Sem autorização') }, 401);
  }

  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());
  const season = portugalSeason(feedDayKey(now));
  let stored = [];
  if (deps.store?.readCalibration) {
    try {
      stored = await deps.store.readCalibration(season);
    } catch {
      stored = [];
    }
  }

  let history = [];
  if (deps.store?.readCalibrationHistory) {
    try {
      history = await deps.store.readCalibrationHistory(season);
    } catch {
      history = [];
    }
  }

  const samples = mergeCalibrationSamples(stored, []);
  const fit = fitDamping(samples);
  const looError = leaveOneOutError(samples);
  // Samples are oldest first, so the ends are the season's oldest and newest
  // fixtures — what tells accumulating apart from being overwritten.
  const edge = (sample) =>
    sample
      ? { key: sample.key, at: sample.at, competition: sample.competition || SEM_COMPETITION }
      : null;
  const competitions = {};
  for (const sample of samples) {
    const name = sample.competition || SEM_COMPETITION;
    competitions[name] = (competitions[name] ?? 0) + 1;
  }

  return reply({
    ok: true,
    season,
    // The rows in D1, and the ones the fit can actually use from them.
    stored: Array.isArray(stored) ? stored.length : 0,
    samples: samples.length,
    at: samples.reduce((last, sample) => Math.max(last, sample.at), 0) || null,
    competitions,
    oldest: edge(samples[0]),
    newest: edge(samples[samples.length - 1]),
    damping: fit ? { k0: fit.k0, m0: fit.m0, w: fit.w } : null,
    // Mean squared error of that trio over the stored prices: it should fall as
    // the season accumulates, and a jump means the window stopped fitting.
    error: fit ? fit.error : null,
    // The same fit leaving one fixture out at a time: it does not fall just
    // because the grid got freer, so it is what tells generalising from
    // overfitting when the two errors are read together.
    looError,
    // One point per write of the row, oldest first: the trio and both errors as
    // they stood when the samples last changed, so a fall or a rise can be
    // read against the journey it happened in.
    history: Array.isArray(history) ? history : [],
    widened: samples.length >= DAMPING_WIDEN_AT,
    now,
  });
}

/** Test helper: forget the tables, the odds boards and the fit between cases. */
export function resetPortugalCache() {
  standingsCache.clear();
  oddsCache.clear();
  dampingCache.clear();
}
