/**
 * The cup provider: the Turkish, Belgian and Greek cups and the Saudi Super Cup.
 *
 * ESPN publishes none of them. 365Scores' public web feed gives a whole day of
 * football in one request, with fixtures, live scores and the final result, so
 * the four competitions share an endpoint (`/api/cups`) and a cache row each.
 * The feed has no bookmaker prices for these matches, so the app's model builds
 * the market and the screen shows it as derived.
 */

import { feedDayKey, spentNow, writeGuard } from './feed.js';
import { langOf, translateError } from './i18n.js';
import { bumpFeedCall } from './feed-metrics.js';
import { modelOdds } from './portugal.js';

export const CUP_LEAGUES = [
  { slug: 'tur.turkiye_cup', competition: 80, name: 'Türkiye Kupası', abbr: 'TUK' },
  { slug: 'bel.cup', competition: 100, name: 'Belgian Cup', abbr: 'BEC' },
  { slug: 'gre.cup', competition: 87, name: 'Greek Cup', abbr: 'GRC' },
  { slug: 'ksa.super_cup', competition: 6164, name: 'Saudi Super Cup', abbr: 'KSC' },
];

const BASE = 'https://webws.365scores.com/web/games/allscores/';
/**
 * A live board moves every few seconds; a finished day barely at all.
 *
 * Thirty seconds, the same as the ESPN board: one live screen with two delays
 * is confusing, and every renewal is a row write. A goal can wait this long
 * plus the client's own poll, which is what the whole board waits.
 */
const LIVE_TTL_MS = 30 * 1000;
const DAY_TTL_MS = 10 * 60 * 1000;

const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; BetBet/1.0)',
    },
  });
  if (!res.ok) throw new Error(`365Scores ${res.status}`);
  return res.json();
}

/** `20261207` → `07/12/2026`, the shape the provider's date filter expects. */
function providerDate(day) {
  return `${day.slice(6, 8)}/${day.slice(4, 6)}/${day.slice(0, 4)}`;
}

const POSTPONED = /postpon|cancel|abandon|suspend/i;
const FINISHED = /final|ended|after/i;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const scoreOf = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function stateOf(game) {
  const text = `${game?.statusText ?? ''} ${game?.shortStatusText ?? ''}`.trim();
  if (POSTPONED.test(text)) {
    const cancelled = /cancel/i.test(text);
    return {
      name: cancelled ? 'STATUS_CANCELED' : 'STATUS_POSTPONED',
      description: cancelled ? 'CANCELED' : 'POSTPONED',
      detail: cancelled ? 'CANCELADO' : 'ADIADO',
      state: 'post',
      completed: true,
    };
  }
  if (Number(game?.statusGroup) === 3) {
    return { name: 'STATUS_IN_PROGRESS', detail: 'AO VIVO', state: 'in', completed: false };
  }
  if (Number(game?.statusGroup) >= 4 || FINISHED.test(text)) {
    return { name: 'STATUS_FULL_TIME', detail: 'FT', state: 'post', completed: true };
  }
  return { name: 'STATUS_SCHEDULED', detail: '', state: 'pre', completed: false };
}

function teamOf(competitor, homeAway, score) {
  return {
    homeAway,
    score,
    form: null,
    team: {
      displayName: competitor?.name ?? 'Equipa',
      shortDisplayName: competitor?.shortName ?? competitor?.name ?? 'Equipa',
      abbreviation: String(competitor?.symbolicName ?? competitor?.shortName ?? competitor?.name ?? '???')
        .slice(0, 4)
        .toUpperCase(),
      logo: '',
      id: String(competitor?.id ?? ''),
    },
  };
}

/** One game, cut to the contract `parseEvent` in the app reads. */
export function trimCupGame(game, league, now = Date.now()) {
  const status = stateOf(game);
  const live = status.state === 'in';
  const minute = live ? clamp(Math.ceil(Number(game?.gameTime) || 0) || 1, 1, 120) : 0;
  const homeScore = scoreOf(game?.homeCompetitor?.score);
  const awayScore = scoreOf(game?.awayCompetitor?.score);
  const home = teamOf(game?.homeCompetitor, 'home', homeScore);
  const away = teamOf(game?.awayCompetitor, 'away', awayScore);
  if (status.completed) {
    home.score = homeScore;
    away.score = awayScore;
  }

  return {
    id: `cup-${game?.id}`,
    date: game?.startTime ?? '',
    status: {
      displayClock: live ? `${minute}'` : status.detail,
      period: live ? (minute > 45 ? 2 : 1) : status.state === 'post' ? 2 : 0,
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
        odds: [modelOdds(game?.homeCompetitor ?? {}, game?.awayCompetitor ?? {})],
      },
    ],
  };
}

/** The four competitions of one Lisbon day, trimmed and priced. */
export async function fetchCupEvents(fetchImpl, day, now = Date.now()) {
  const key = day === 'live' ? feedDayKey(now) : day;
  const date = providerDate(key);
  const url =
    `${BASE}?appTypeId=5&langId=1&timezoneName=Europe%2FLisbon&userTimeZoneId=44&sports=1` +
    `&startDate=${date}&endDate=${date}&showOdds=true`;
  const json = await getJson(fetchImpl, url);
  const games = Array.isArray(json?.games) ? json.games : [];
  const byId = new Map(CUP_LEAGUES.map((league) => [league.competition, league]));
  const out = Object.fromEntries(CUP_LEAGUES.map((league) => [league.slug, []]));

  for (const game of games) {
    const league = byId.get(Number(game?.competitionId));
    if (!league) continue;
    out[league.slug].push(trimCupGame(game, league, now));
  }
  for (const league of CUP_LEAGUES) {
    out[league.slug].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  }
  return out;
}

/**
 * `GET /api/cups?day=YYYYMMDD|live`
 *
 * One upstream request covers all four competitions, and each is cached in its
 * own `feed_league` row, with the same \"only write what changed\" rule as the
 * other feeds. An empty cup day is cached too: an empty board is an answer.
 */
export async function handleCupsFeed(request, ctx, deps = {}) {
  const url = new URL(request.url);
  const day = (url.searchParams.get('day') ?? '').trim();
  if (day !== 'live' && !/^\d{8}$/.test(day))
    return reply({ error: translateError(langOf(request), 'dia inválido') }, 400);

  const now = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());
  const baseFetch = deps.fetchImpl ?? fetch;
  const fetchImpl = async (url, init) => {
    bumpFeedCall('cups', 'cup');
    return baseFetch(url, init);
  };
  const store = deps.store;
  // A hand refresh on the live screen asks for the boards now, past the copy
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

  const cached = stored.leagues ?? {};
  if (throttled) {
    const leagues = {};
    const missing = [];
    let at = 0;
    for (const league of CUP_LEAGUES) {
      const entry = cached[league.slug];
      if (entry) {
        leagues[league.slug] = entry.events;
        at = Math.max(at, entry.at);
      } else {
        missing.push(league.slug);
      }
    }
    return reply({ day, at: at || now, leagues, unchanged: [], missing, stale: true, throttled: true });
  }
  const allFresh = CUP_LEAGUES.every((league) => {
    const entry = cached[league.slug];
    return entry && now - entry.at <= ttl;
  });
  if (allFresh) {
    const leagues = {};
    let at = 0;
    for (const league of CUP_LEAGUES) {
      leagues[league.slug] = cached[league.slug].events;
      at = Math.max(at, cached[league.slug].at);
    }
    return reply({ day, at, leagues, unchanged: [], missing: [], stale: false });
  }

  try {
    const fetched = await fetchCupEvents(fetchImpl, day, now);
    const leagues = {};
    const updated = {};
    let at = 0;
    for (const league of CUP_LEAGUES) {
      const events = fetched[league.slug] ?? [];
      const entry = cached[league.slug];
      leagues[league.slug] = events;
      at = now;
      if (!entry || JSON.stringify(entry.events) !== JSON.stringify(events)) {
        updated[league.slug] = { at: now, events };
      }
    }
    if (store && Object.keys(updated).length > 0) {
      await store.write(day, updated).catch(() => undefined);
    }
    return reply({ day, at, leagues, unchanged: [], missing: [], stale: false });
  } catch {
    const leagues = {};
    const missing = [];
    let at = 0;
    for (const league of CUP_LEAGUES) {
      const entry = cached[league.slug];
      if (entry) {
        leagues[league.slug] = entry.events;
        at = Math.max(at, entry.at);
      } else {
        missing.push(league.slug);
      }
    }
    return reply({
      day,
      at: at || now,
      leagues,
      unchanged: [],
      missing,
      stale: at > 0,
    });
  }
}
