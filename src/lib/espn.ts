import { serverNow } from './clock';
import { decimal } from './format';
import { t } from './i18n';
import { LEAGUES } from './leagues';
import type {
  League,
  MarketKey,
  MarketSet,
  Match,
  MatchEvent,
  MatchState,
  RawOdds,
  Standing,
  Team,
} from './types';
import {
  americanToDecimal,
  cdf,
  clamp,
  implied,
  matchModel,
  normalize,
  price,
  splitLambdas,
  totalFromDraw,
  totalFromLine,
} from './odds';

/** Every competition ESPN serves: the full table lives in its own module. */
export { LEAGUES };

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const TABLE_BASE = 'https://site.api.espn.com/apis/v2/sports/soccer';
const LISBON = 'Europe/Lisbon';
const MARGIN_DERIVED = 0.045;
const MARGIN_LIVE = 0.06;
/** Minimum edge before a market is flagged as value. */
const VALUE_MIN = 0.03;

/** yyyy-mm-dd of a timestamp in Lisbon time. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: LISBON,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function pickScore(value: unknown): number | null {
  if (typeof value === 'number' && isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value.replace(/[^0-9-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (value && typeof value === 'object') {
    const v = (value as { value?: unknown }).value;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTeam(raw: any): Team {
  const team = raw?.team ?? {};
  return {
    name: team.displayName ?? team.name ?? 'Equipa',
    short: team.shortDisplayName ?? team.name ?? team.displayName ?? 'Equipa',
    abbr: (team.abbreviation ?? team.shortDisplayName ?? team.displayName ?? '???')
      .slice(0, 4)
      .toUpperCase(),
    logo: typeof team.logo === 'string' ? team.logo : null,
    score: pickScore(raw?.score),
    form: typeof raw?.form === 'string' ? raw.form : null,
    id: team.id ? String(team.id) : null,
  };
}

function lineValue(line: unknown): number | null {
  if (typeof line === 'number' && isFinite(line)) return line;
  if (typeof line === 'string') {
    const n = Number(line.replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseOdds(comp: any): RawOdds | null {
  const list = comp?.odds;
  if (!Array.isArray(list) || list.length === 0) return null;
  const o = list[0];
  if (!o) return null;

  const ml = o.moneyline ?? {};
  const home =
    americanToDecimal(ml.home?.close?.odds ?? ml.home?.open?.odds) ??
    americanToDecimal(o.homeTeamOdds?.moneyLine) ??
    null;
  const away =
    americanToDecimal(ml.away?.close?.odds ?? ml.away?.open?.odds) ??
    americanToDecimal(o.awayTeamOdds?.moneyLine) ??
    null;
  const draw =
    americanToDecimal(ml.draw?.close?.odds ?? ml.draw?.open?.odds) ??
    americanToDecimal(o.drawOdds?.moneyLine) ??
    null;

  const over =
    americanToDecimal(o.total?.over?.close?.odds ?? o.total?.over?.open?.odds) ??
    americanToDecimal(o.overOdds) ??
    null;
  const under =
    americanToDecimal(o.total?.under?.close?.odds ?? o.total?.under?.open?.odds) ??
    americanToDecimal(o.underOdds) ??
    null;

  const totalLine =
    lineValue(o.overUnder) ??
    lineValue(o.total?.over?.close?.line) ??
    lineValue(o.total?.over?.open?.line) ??
    lineValue(o.total?.under?.close?.line) ??
    null;

  if (home === null && away === null && over === null && under === null) return null;

  return {
    home,
    draw,
    away,
    totalLine,
    over,
    under,
    provider: o.provider?.displayName ?? o.provider?.name ?? 'ESPN',
  };
}

/** ESPN wording for a fixture that will not be played as scheduled. */
const POSTPONED = /POSTPON|CANCEL|ABANDON/i;

function parseState(raw: any): MatchState {
  // A finished match can still arrive with `state: "in"` while ESPN's own
  // `completed` flag already says it is over: the flag wins, or the app keeps
  // painting the result of a match that ended as if it were being played.
  if (raw?.type?.completed === true) return 'post';
  const state = raw?.type?.state;
  if (state === 'in' || state === 'post') return state;
  return 'pre';
}

export function parseEvent(event: any, league: League): Match | null {
  const comp = event?.competitions?.[0];
  if (!comp) return null;
  const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
  const homeRaw = competitors.find((c: any) => c.homeAway === 'home');
  const awayRaw = competitors.find((c: any) => c.homeAway === 'away');
  if (!homeRaw || !awayRaw) return null;

  const status = event.status ?? comp.status ?? {};
  const state = parseState(status);
  const period = Number(status.period ?? 0);
  const clockSec = Number(status.clock ?? 0);

  // ESPN's clock is the total elapsed seconds of the match (5400 at 90'), not the
  // seconds inside the current half, so it can be read straight as the minute.
  const clockMinute = clockSec > 0 ? Math.ceil(clockSec / 60) : 0;
  const displayMinute = Number(String(status.displayClock ?? '').replace(/[^0-9]/g, '')) || 0;
  let minute = 0;
  if (state === 'in') {
    minute = clockMinute > 0 ? clockMinute : displayMinute || period * 45;
  } else if (state === 'post') {
    minute = 90;
  }
  minute = clamp(minute, 0, 120);

  const kickoff = event.date ?? comp.date ?? '';
  const clockText =
    state === 'in'
      ? String(status.displayClock ?? `${minute}'`)
      : state === 'post'
        ? String(status.type?.detail ?? 'FT')
        : '';

  const postponed = POSTPONED.test(`${status.type?.name ?? ''} ${status.type?.description ?? ''}`);
  const home = parseTeam(homeRaw);
  const away = parseTeam(awayRaw);
  // The 0–0 listed for an unplayed fixture is a placeholder, not a score.
  if (postponed) {
    home.score = null;
    away.score = null;
  }

  return {
    id: String(event.id ?? comp.id),
    league: league.slug,
    leagueName: league.name,
    leagueAbbr: league.abbr,
    kickoff,
    day: localDay(kickoff),
    state,
    minute,
    clockText,
    detail: String(status.type?.detail ?? ''),
    postponed,
    home,
    away,
    venue: comp.venue?.fullName ?? null,
    raw: parseOdds(comp),
  };
}

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`ESPN ${res.status}`);
  return res.json();
}

/** One league/date scoreboard, batched politely. */
export async function fetchLeagueDay(
  league: League,
  day?: string,
  signal?: AbortSignal,
): Promise<Match[]> {
  const url = day
    ? `${BASE}/${league.slug}/scoreboard?dates=${day}`
    : `${BASE}/${league.slug}/scoreboard`;
  const json = await getJson(url, signal);
  const events = Array.isArray(json?.events) ? json.events : [];
  const out: Match[] = [];
  for (const ev of events) {
    const match = parseEvent(ev, league);
    if (match) out.push(match);
  }
  return out;
}

async function inBatches<T>(items: League[], size: number, job: (l: League) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < items.length; i += size) {
    const slice = items.slice(i, i + size);
    const settled = await Promise.allSettled(slice.map(job));
    for (const r of settled) if (r.status === 'fulfilled') out.push(...r.value);
  }
  return out;
}

// ---------------------------------------------------------- the shared feed

/**
 * The Worker keeps one cached entry per day for every competition, so the phone
 * asks it once instead of asking ESPN 220 times. The payload is ESPN's own event
 * cut down to what `parseEvent` reads; a warm cache answers the whole day in a
 * single request. When the endpoint itself is down a few scoreboards are read
 * from ESPN so the screen is not empty, but the phone never replaces the feed:
 * what the endpoint cannot answer is left for its next pass, and the day is not
 * whole, so nothing already on screen is dropped from it.
 */
const FEED = '/api/feed';
/** The Portuguese provider: Liga Portugal 2 and the Taça da Liga. */
const PORTUGAL_FEED = '/api/portugal';
/** The cup provider: the Turkish, Belgian and Greek cups and the Saudi Super Cup. */
const CUPS_FEED = '/api/cups';
const PORTUGAL_SLUGS = new Set(
  LEAGUES.filter((league) => league.provider === 'pt').map((league) => league.slug),
);
const CUP_SLUGS = new Set(
  LEAGUES.filter((league) => league.provider === 'cups').map((league) => league.slug),
);
/** Leagues a follow-up request may name; one Worker invocation fetches this many. */
const FEED_CHUNK = 20;
/** The smaller round a refused one is split into: what ESPN answers in a burst. */
const FEED_HALF = 10;
/**
 * Scoreboards a phone may read straight from ESPN when the endpoint is down.
 *
 * One invocation's worth, not the table: a cold or throttled Worker used to send
 * the leftover two hundred to ESPN from every phone that opened the day, which is
 * the traffic this endpoint exists to spare.
 */
export const DIRECT_LIMIT = 20;

interface FeedReply {
  at?: number;
  leagues?: Record<string, unknown[]>;
  unchanged?: string[];
  missing?: string[];
  /** The data is older than the feed's TTL; always true when held back. */
  stale?: boolean;
  /** The worker answered from its cache without asking ESPN (write guard). */
  throttled?: boolean;
}

/**
 * When the worker last held the feed back to stay inside the write allowance.
 *
 * `stale` is not enough to say it: a live scoreboard that stopped changing is
 * "stale" by its own TTL and perfectly current. `throttled` is the reason, and
 * it lapses on its own a few minutes after the last such answer, so the warning
 * goes away by itself once the guard opens again.
 */
let heldBackAt = 0;
const HELD_BACK_MS = 5 * 60 * 1000;

/** Whether the feed's last answers came from the cache because of the guard. */
export const feedStale = () => heldBackAt > 0 && Date.now() - heldBackAt < HELD_BACK_MS;

/**
 * When the feed's own answer last carried odds, by the server's clock.
 *
 * The heartbeat only says when the referee last looked; this says when this
 * device last received a board the worker did not hold back. It is what lets a
 * feed answer clear the warning without waiting for the next status check.
 * `reply.at` and not the phone's clock: a board stored an hour ago is old, even
 * if the answer carrying it arrived this second.
 */
let confirmedAt = 0;
export const feedConfirmedAt = () => confirmedAt;

/**
 * Whether the last hand refresh was answered from the cache by the guard.
 *
 * The screen has to say it: the board that comes back is the one already on
 * display, so silence looks like a broken button. Reset by the next hand
 * refresh, so it speaks about that request and not about an old one.
 */
let forcedHeldBack = false;
export const forcedWasHeldBack = () => forcedHeldBack;

function noteReply(reply: FeedReply, forced = false) {
  if (reply.throttled !== true) {
    const at = typeof reply.at === 'number' && reply.at > 0 ? reply.at : Date.now();
    if (at > confirmedAt) confirmedAt = at;
    return;
  }
  heldBackAt = Date.now();
  if (forced) forcedHeldBack = true;
}

async function getFeed(params: Record<string, string>, signal?: AbortSignal): Promise<FeedReply> {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${FEED}?${query}`, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`feed ${res.status}`);
  return (await res.json()) as FeedReply;
}

/** The Portuguese competitions' own endpoint, same reply shape. */
async function getPortugalFeed(
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<FeedReply> {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${PORTUGAL_FEED}?${query}`, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`feed ${res.status}`);
  return (await res.json()) as FeedReply;
}

/** The cup provider's endpoint, same reply shape. */
async function getCupsFeed(
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<FeedReply> {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${CUPS_FEED}?${query}`, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`feed ${res.status}`);
  return (await res.json()) as FeedReply;
}

/** Parses a feed reply with the same event contract ESPN sends. */
function parseFeed(reply: FeedReply): Match[] {
  const byslug = new Map(LEAGUES.map((league) => [league.slug, league]));
  const out: Match[] = [];
  for (const [slug, events] of Object.entries(reply.leagues ?? {})) {
    const league = byslug.get(slug);
    if (!league || !Array.isArray(events)) continue;
    for (const event of events) {
      const match = parseEvent(event, league);
      if (match) out.push(match);
    }
  }
  return out;
}

/**
 * Leagues in the order a fallback should ask them: those that had a fixture on
 * that day first, the rest in the table's own order. Without a hint the table's
 * order is the best guess there is.
 */
function fallbackOrder(prefer: string[]): League[] {
  const rank = new Map(prefer.map((slug, index) => [slug, index]));
  return LEAGUES.filter((league) => !league.external).sort(
    (a, b) => (rank.get(a.slug) ?? 1e9) - (rank.get(b.slug) ?? 1e9),
  );
}

/** The moment the live feed last answered, so a poll can ask only for changes. */
let liveAt = 0;

/**
 * A day's answer, and whether it is the whole day.
 *
 * `whole` means every competition the app follows answered for that day, so the
 * fixtures it carries are the day's list: a scheduled fixture the app still has
 * and this list does not is one the feed has dropped. A day with a competition
 * still to answer is not whole, and may not say that about anything.
 */
export interface DayFeed {
  matches: Match[];
  whole: boolean;
}

/** Scoreboards read straight from ESPN; a competition that fails is skipped. */
async function directMatches(
  leagues: League[],
  day: string | undefined,
  signal?: AbortSignal,
): Promise<Match[]> {
  const matches: Match[] = [];
  for (let i = 0; i < leagues.length; i += 8) {
    const slice = leagues.slice(i, i + 8);
    const settled = await Promise.allSettled(slice.map((league) => fetchLeagueDay(league, day, signal)));
    for (const result of settled) if (result.status === 'fulfilled') matches.push(...result.value);
  }
  return matches;
}

/**
 * All leagues for a UTC day (yyyyMMdd), and whether the answer is the whole day.
 * `prefer` names the leagues worth reading first if ESPN has to be asked directly.
 */
export async function fetchDay(
  day: string,
  signal?: AbortSignal,
  prefer: string[] = [],
): Promise<DayFeed> {
  const stamp = day.replace(/-/g, '');
  // The first request names no leagues: the Worker answers with everything it has
  // cached for the day, which is the whole table once anyone has opened the feed.
  // What is still owed is asked for in chunks it can serve in one invocation.
  const out: Match[] = [];
  // The Portuguese competitions are answered by their own endpoint, so the ESPN
  // rounds only owe the competitions ESPN actually publishes.
  let pending = LEAGUES.filter((league) => !league.external).map((league) => league.slug);
  try {
    const first = await getFeed({ day: stamp }, signal);
    noteReply(first);
    out.push(...parseFeed(first));
    // A league with no fixtures today still arrives as an empty list: what counts
    // as answered is the key being there, not a match coming out of it.
    const answered = new Set(Object.keys(first.leagues ?? {}));
    pending = pending.filter((slug) => !answered.has(slug));
  } catch {
    // The endpoint is down. Read the handful of scoreboards most likely to have
    // something, so the screen is not empty — and never the whole table: with
    // the feed unreachable the phone cannot know what the day holds, so the day
    // is not whole and nothing is dropped from it. Nothing at all is a failure
    // to load, not a day without games.
    const matches = await directMatches(fallbackOrder(prefer).slice(0, DIRECT_LIMIT), day, signal);
    // The other providers may still answer while ESPN does not: an external
    // fixture is better than an empty screen, even when the day is not whole.
    const [portuguese, cups] = await Promise.all([
      getPortugalFeed({ day: stamp }, signal)
        .then(parseFeed)
        .catch(() => [] as Match[]),
      getCupsFeed({ day: stamp }, signal)
        .then(parseFeed)
        .catch(() => [] as Match[]),
    ]);
    const external = [...portuguese, ...cups];
    if (matches.length + external.length === 0) throw new Error('feed indisponível');
    return { matches: [...matches, ...external], whole: false };
  }

  // A day is whole only when every provider answered. The external feeds are
  // small enough to ask for on every open, and a failure there must not hide
  // the ESPN fixtures that did land.
  let externalWhole = true;
  const [portugalReply, cupsReply] = await Promise.allSettled([
    getPortugalFeed({ day: stamp }, signal),
    getCupsFeed({ day: stamp }, signal),
  ]);
  if (portugalReply.status === 'fulfilled') {
    out.push(...parseFeed(portugalReply.value));
    const answered = new Set(Object.keys(portugalReply.value.leagues ?? {}));
    for (const slug of PORTUGAL_SLUGS) if (!answered.has(slug)) externalWhole = false;
  } else {
    externalWhole = false;
  }
  if (cupsReply.status === 'fulfilled') {
    out.push(...parseFeed(cupsReply.value));
    const answered = new Set(Object.keys(cupsReply.value.leagues ?? {}));
    for (const slug of CUP_SLUGS) if (!answered.has(slug)) externalWhole = false;
  } else {
    externalWhole = false;
  }
  // A round buys at most `FEED_CHUNK` competitions, because that is all one
  // Worker invocation may fetch, so the table needs as many rounds as it has
  // chunks: eleven for the 220 leagues.
  //
  // A round can come back with no competition at all: ESPN refuses a burst for
  // a moment, and every scoreboard of that invocation fails. That is not a day
  // without those competitions, and abandoning the rest of the day over it is
  // how the list ended up empty while the feed was answering a second later.
  //
  // A refused round is asked once more. A round of twenty refused twice is
  // split into two of ten — the smaller request is the one ESPN answers —
  // before those competitions are left for the Worker's next pass. The budget
  // covers that worst case for the whole table: eleven rounds, the eleven
  // retries and the twenty-two halves they split into.
  const queue: Array<{ slugs: string[]; split: boolean }> = [];
  for (let i = 0; i < pending.length; i += FEED_CHUNK) {
    queue.push({ slugs: pending.slice(i, i + FEED_CHUNK), split: false });
  }
  const retried = new Set<string>();
  let rounds = 0;
  const maxRounds = Math.ceil(LEAGUES.length / FEED_CHUNK) * 4;
  while (queue.length > 0 && rounds < maxRounds) {
    rounds += 1;
    const round = queue.shift() as { slugs: string[]; split: boolean };
    const chunk = round.slugs;
    let reply: FeedReply;
    try {
      reply = await getFeed({ day: stamp, leagues: chunk.join(',') }, signal);
    } catch {
      // The endpoint itself did not answer; the rest of the queue may still.
      continue;
    }
    noteReply(reply);
    out.push(...parseFeed(reply));
    const got = new Set(Object.keys(reply.leagues ?? {}));
    pending = pending.filter((slug) => !got.has(slug));
    const missed = chunk.filter((slug) => !got.has(slug));
    if (missed.length === 0) continue;
    // A half is already the smaller request: a refusal there is final.
    if (round.split) continue;
    const key = missed.join(',');
    if (!retried.has(key)) {
      retried.add(key);
      queue.push({ slugs: missed, split: false });
      continue;
    }
    if (missed.length > FEED_HALF) {
      const half = Math.ceil(missed.length / 2);
      queue.push(
        { slugs: missed.slice(0, half), split: true },
        { slugs: missed.slice(half), split: true },
      );
    }
  }
  // Nothing answered at all is not a day without games: the Worker may be out
  // of fetch budget, throttled or refused by ESPN. Returning an empty list here
  // used to paint "Sem jogos" over a day nobody could read — the chips looked
  // broken. A day that nobody answered is a failure, and the screen may say so
  // and offer another try.
  if (out.length === 0 && pending.length > 0) throw new Error('feed indisponível');
  // Whatever the endpoint could not answer is left for its next pass, and the
  // day stays incomplete: the phone does not become the feed, and an unfinished
  // day may not say a fixture is gone.
  return { matches: out, whole: pending.length === 0 && externalWhole };
}

/**
 * Today's scoreboards — the live feed. With every competition listed, asking
 * all of them every 30s is a lot of requests, so `slugs` narrows the poll to the
 * leagues that actually have a match today.
 */
export async function fetchLive(
  signal?: AbortSignal,
  slugs?: string[],
  force = false,
): Promise<Match[]> {
  const only = slugs && slugs.length > 0 ? new Set(slugs) : null;
  const list = (only ? LEAGUES.filter((league) => only.has(league.slug)) : LEAGUES).filter(
    (league) => !league.external,
  );
  // Every feed is asked together: the external boards are small and must not
  // wait behind the ESPN round trip, nor fail the whole poll when one is down.
  // A hand refresh is passed on to both: they keep the same thirty-second copy
  // as the ESPN board, and the button must not leave them behind.
  if (force) forcedHeldBack = false;
  const externalForce: Record<string, string> = force ? { force: '1' } : {};
  const external = Promise.all([
    getPortugalFeed({ day: 'live', ...externalForce }, signal)
      .then((reply) => {
        noteReply(reply, force);
        return parseFeed(reply);
      })
      .catch(() => [] as Match[]),
    getCupsFeed({ day: 'live', ...externalForce }, signal)
      .then((reply) => {
        noteReply(reply, force);
        return parseFeed(reply);
      })
      .catch(() => [] as Match[]),
  ]).then(([portuguese, cups]) => [...portuguese, ...cups]);
  if (list.length === 0) return external;
  try {
    const reply = await getFeed(
      {
        day: 'live',
        leagues: list.map((league) => league.slug).join(','),
        ...(liveAt > 0 ? { since: String(liveAt) } : {}),
        // A hand refresh must not be answered by the thirty-second copy the
        // poll shares, or the button would look broken.
        ...(force ? { force: '1' } : {}),
      },
      signal,
    );
    noteReply(reply, force);
    if (typeof reply.at === 'number' && reply.at > liveAt) liveAt = reply.at;
    return [...parseFeed(reply), ...(await external)];
  } catch {
    return [...(await inBatches(list, 8, (l) => fetchLeagueDay(l, undefined, signal))), ...(await external)];
  }
}

/**
 * The Portuguese board for one UTC day. Used to settle bets whose match left the
 * feed window, exactly like `fetchLeagueDay` for the ESPN competitions.
 */
export async function fetchPortugalDay(day: string, signal?: AbortSignal): Promise<Match[]> {
  const stamp = day.replace(/-/g, '');
  return parseFeed(await getPortugalFeed({ day: stamp }, signal));
}

/** The cup board for one UTC day, for bets whose match left the feed window. */
export async function fetchCupsDay(day: string, signal?: AbortSignal): Promise<Match[]> {
  const stamp = day.replace(/-/g, '');
  return parseFeed(await getCupsFeed({ day: stamp }, signal));
}

// ----------------------------------------------------------- standings / events

const standingsCache = new Map<string, { at: number; data: Map<string, Standing> }>();
const STANDINGS_TTL = 10 * 60 * 1000;

const normName = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');

function statValue(stats: any[], names: string[]): number | null {
  for (const name of names) {
    const found = stats.find((s) => s?.name === name || s?.abbreviation === name);
    if (found) {
      const n = Number(found.value ?? found.displayValue);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

/** League table keyed by team id, abbreviation and name. */
export async function fetchStandings(slug: string, season: number): Promise<Map<string, Standing>> {
  const key = `${slug}:${season}`;
  const cached = standingsCache.get(key);
  if (cached && Date.now() - cached.at < STANDINGS_TTL) return cached.data;

  const json = await getJson(`${TABLE_BASE}/${slug}/standings?season=${season}`);
  const groups: any[] = [];
  if (Array.isArray(json?.children)) {
    for (const child of json.children) {
      if (Array.isArray(child?.standings?.entries)) groups.push(...child.standings.entries);
    }
  }
  if (Array.isArray(json?.standings?.entries)) groups.push(...json.standings.entries);

  const data = new Map<string, Standing>();
  for (const entry of groups) {
    const team = entry?.team ?? {};
    const stats = Array.isArray(entry?.stats) ? entry.stats : [];
    const standing: Standing = {
      rank: statValue(stats, ['rank']) ?? 0,
      points: statValue(stats, ['points']),
      played: statValue(stats, ['gamesPlayed', 'GP']),
    };
    if (!standing.rank) continue;
    if (team.id) data.set(`id:${team.id}`, standing);
    if (team.abbreviation) data.set(`abbr:${String(team.abbreviation).toLowerCase()}`, standing);
    if (team.displayName) data.set(`name:${normName(String(team.displayName))}`, standing);
    if (team.shortDisplayName) data.set(`name:${normName(String(team.shortDisplayName))}`, standing);
  }
  standingsCache.set(key, { at: Date.now(), data });
  return data;
}

export function standingFor(table: Map<string, Standing>, team: Team): Standing | null {
  if (team.id && table.has(`id:${team.id}`)) return table.get(`id:${team.id}`) ?? null;
  const abbr = table.get(`abbr:${team.abbr.toLowerCase()}`);
  if (abbr) return abbr;
  return table.get(`name:${normName(team.name)}`) ?? null;
}

const eventsCache = new Map<string, { at: number; data: MatchEvent[] }>();
const EVENTS_TTL = 20 * 1000;

function eventKind(text: string): MatchEvent['kind'] {
  const t = text.toLowerCase();
  if (t.includes('goal') || t.includes('penalty') || t.includes('own')) return 'goal';
  if (t.includes('card') || t.includes('yellow') || t.includes('red')) return 'card';
  return 'other';
}

/** Goals and cards for a match, straight from the ESPN summary. */
export async function fetchMatchEvents(match: Match): Promise<MatchEvent[]> {
  const key = match.id;
  const cached = eventsCache.get(key);
  if (cached && Date.now() - cached.at < EVENTS_TTL) return cached.data;

  const json = await getJson(`${BASE}/${match.league}/summary?event=${match.id}`);
  const raw: any[] = Array.isArray(json?.keyEvents)
    ? json.keyEvents
    : Array.isArray(json?.commentary)
      ? json.commentary
      : [];

  const out: MatchEvent[] = [];
  for (const item of raw) {
    const typeText = String(item?.type?.text ?? item?.play?.type?.text ?? '');
    const text = String(item?.text ?? item?.play?.text ?? '');
    const kind = eventKind(`${typeText} ${text}`);
    if (kind === 'other') continue;
    const minute = String(item?.clock?.displayValue ?? item?.time?.displayValue ?? '');
    out.push({
      id: String(item?.id ?? `${minute}-${out.length}`),
      minute: minute || '—',
      kind,
      text: text || typeText,
      team: item?.team?.displayName ?? item?.play?.team?.displayName ?? null,
    });
    if (out.length >= 12) break;
  }

  const data = out.reverse();
  eventsCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------------------------------------------------------------- markets

export const MARKET_KEYS: MarketKey[] = [
  'home',
  'draw',
  'away',
  'over25',
  'under25',
  'btts',
  'bttsNo',
  'dc1x',
  'dc12',
  'dcx2',
  'hcpHome',
  'hcpAway',
  'homeOver15',
  'awayOver15',
];

export const MARKET_GROUPS: Array<{
  title: string;
  sub?: string;
  keys: MarketKey[];
  source?: 'oneXtwo' | 'totals';
}> = [
  { title: 'Resultado final', sub: '1X2', keys: ['home', 'draw', 'away'], source: 'oneXtwo' },
  { title: 'Dupla chance', keys: ['dc1x', 'dc12', 'dcx2'] },
  { title: 'Total de golos', sub: '2.5', keys: ['over25', 'under25'], source: 'totals' },
  { title: 'Ambas marcam', keys: ['btts', 'bttsNo'] },
  { title: 'Handicap', sub: '−1 / +1', keys: ['hcpHome', 'hcpAway'] },
  { title: 'Golos por equipa', sub: '+1.5', keys: ['homeOver15', 'awayOver15'] },
];

function emptyMarkets(): Record<MarketKey, number | null> {
  return {
    home: null,
    draw: null,
    away: null,
    over25: null,
    under25: null,
    btts: null,
    bttsNo: null,
    dc1x: null,
    dc12: null,
    dcx2: null,
    hcpHome: null,
    hcpAway: null,
    homeOver15: null,
    awayOver15: null,
  };
}

/** Value only where a real quote exists and the model estimate is independent of it. */
function pregameValue(
  raw: RawOdds,
  totalLine: number | null,
  fair: number[] | null,
): Partial<Record<MarketKey, number>> {
  if (!fair || totalLine !== 2.5 || !raw.over || !raw.under) return {};
  const altTotal = totalFromDraw(fair[1]);
  const pOver = 1 - cdf(2, altTotal);
  const out: Partial<Record<MarketKey, number>> = {};
  const overEdge = pOver * raw.over - 1;
  const underEdge = (1 - pOver) * raw.under - 1;
  if (overEdge >= VALUE_MIN) out.over25 = overEdge;
  if (underEdge >= VALUE_MIN) out.under25 = underEdge;
  return out;
}

/**
 * Builds the playable markets of a match:
 *  - before kick-off: the real quoted prices, everything else derived from them;
 *  - in play: prices from a Poisson model fed by the real market expectations,
 *    the current score and the clock.
 *
 * Prices exist for a whole match, but new bets only until kick-off: `accepting`
 * says which. A stale feed used to leave a fixture that had already started (or
 * even finished) looking bettable, so the window is checked against the clock.
 */
/**
 * Whether ESPN actually prices this match. Without a line there is no market to
 * bet on — a card that can only say "sem mercado" is noise, so those fixtures
 * never reach the list the player sees.
 */
/** ESPN's own word for a fixture that never got played, in the app's language. */
export function unplayedLabel(detail: string): string {
  const text = (detail || '').toUpperCase();
  if (text.includes('CANCEL')) return 'CANCELADO';
  if (text.includes('ABANDON')) return 'ABANDONADO';
  return 'ADIADO';
}

export function hasMarket(match: Match): boolean {
  const raw = match.raw;
  if (!raw) return false;
  return raw.home !== null || raw.away !== null || (raw.over !== null && raw.under !== null);
}

/** Why the betting window is shut on a fixture that has already started. */
export const BETTING_CLOSED_AT_KICKOFF = 'Jogo já começou';

/**
 * Whether the app still takes new bets on a match. The window closes at
 * kick-off: after that the prices describe a game already under way, and a
 * result the feed has not caught up with would be a free guess. Kick-off is
 * read on the server's clock, so a phone running late cannot keep betting, and
 * a feed that already calls the match in play closes it whatever its date says.
 */
export function bettingOpen(match: Match, now = serverNow()): boolean {
  // The feed saying the match is on outranks its kick-off date: a fixture that
  // moved earlier, or a phone whose clock is behind, must not reopen it.
  if (match.state === 'in' || match.state === 'post' || match.postponed) return false;
  const kickoff = Date.parse(match.kickoff);
  // Without a start time there is no way to know the fixture has not begun.
  return Number.isFinite(kickoff) ? now < kickoff : false;
}

export function buildMarkets(match: Match, now = serverNow()): MarketSet {
  const base: MarketSet = {
    ...emptyMarkets(),
    probs: null,
    oneXtwo: null,
    totals: null,
    totalLine: match.raw?.totalLine ?? null,
    closed: true,
    closedReason: 'Sem mercado',
    accepting: false,
    value: {},
  };

  const raw = match.raw;
  if (!raw) return base;
  // Prices built by the second provider's model are a derived market, not a
  // bookmaker quote: the screen says so and no value edge is claimed from them.
  const modelled = raw.provider === 'MODELO';
  if (match.state === 'post') return { ...base, closedReason: 'Jogo terminado' };
  const accepting = bettingOpen(match, now);

  const fair = normalize([implied(raw.home), implied(raw.draw), implied(raw.away)]);
  const totalLine = raw.totalLine;
  const marketTotal =
    totalLine !== null && raw.over && raw.under ? totalFromLine(totalLine, raw.over, raw.under) : null;
  const expectedTotal = marketTotal ?? (fair ? totalFromDraw(fair[1]) : 2.65);
  const [lamHome, lamAway] = splitLambdas(clamp(expectedTotal, 1.6, 5), fair ? fair[0] : 0.45);

  if (match.state === 'pre') {
    let over25: number | null = null;
    let under25: number | null = null;
    let totalsTag: MarketSet['totals'] = null;
    let overP: number | null = null;

    if (totalLine === 2.5 && raw.over && raw.under) {
      over25 = raw.over;
      under25 = raw.under;
      const t = normalize([implied(raw.over), implied(raw.under)]);
      overP = t ? t[0] : null;
      totalsTag = 'REAL';
    } else {
      overP = clamp(1 - cdf(2, expectedTotal), 0.01, 0.99);
      over25 = price(overP, MARGIN_DERIVED);
      under25 = price(1 - overP, MARGIN_DERIVED);
      totalsTag = 'DERIVADO';
    }

    const model = matchModel(lamHome, lamAway, 0, 0);
    const d = (p: number) => price(p, MARGIN_DERIVED);
    const hasOneXtwo = raw.home !== null && raw.away !== null;

    return {
      ...base,
      home: hasOneXtwo ? raw.home : null,
      draw: hasOneXtwo ? raw.draw : null,
      away: hasOneXtwo ? raw.away : null,
      over25,
      under25,
      btts: d(model.btts),
      bttsNo: d(1 - model.btts),
      dc1x: d(model.oneXtwo.home + model.oneXtwo.draw),
      dc12: d(model.oneXtwo.home + model.oneXtwo.away),
      dcx2: d(model.oneXtwo.draw + model.oneXtwo.away),
      hcpHome: d(model.hcpHome),
      hcpAway: d(1 - model.hcpHome),
      homeOver15: d(model.home2),
      awayOver15: d(model.away2),
      probs: fair ? { home: fair[0], draw: fair[1], away: fair[2] } : { ...model.oneXtwo },
      oneXtwo: hasOneXtwo ? (modelled ? 'DERIVADO' : 'REAL') : null,
      totals: modelled ? 'DERIVADO' : totalsTag,
      totalLine,
      closed: false,
      closedReason: accepting ? null : BETTING_CLOSED_AT_KICKOFF,
      accepting,
      value: modelled ? {} : pregameValue(raw, totalLine, fair),
    };
  }

  // ---- In play -------------------------------------------------------------
  const goalsHome = match.home.score ?? 0;
  const goalsAway = match.away.score ?? 0;
  const lead = goalsHome - goalsAway;
  const goals = goalsHome + goalsAway;
  const minutesLeft = clamp(90 - match.minute, 0, 90);
  const remain = minutesLeft / 90;

  // Goals arrive faster as the clock runs down, and the side that is behind pushes harder.
  const late = 1 + 0.4 * (1 - remain);
  const chase = 1.15;
  const lh = lamHome * remain * late * (lead < 0 ? chase : 1);
  const la = lamAway * remain * late * (lead > 0 ? chase : 1);
  const model = matchModel(lh, la, goalsHome, goalsAway);
  const probs = model.oneXtwo;

  const totalRemaining = lh + la;
  let over25: number | null = null;
  let under25: number | null = null;
  let closedReason: string | null = null;

  if (goals >= 3) {
    closedReason = 'Linha de golos resolvida';
  } else {
    const pOver = clamp(1 - cdf(2 - goals, totalRemaining), 0.005, 0.995);
    over25 = price(pOver, MARGIN_LIVE);
    under25 = price(1 - pOver, MARGIN_LIVE);
  }

  // A market whose outcome is already decided stops accepting bets.
  const live = (p: number) => (p > 0.005 && p < 0.995 ? price(p, MARGIN_LIVE) : null);

  // The live prices stay (a cash-out is priced from them); only the window shuts.
  if (!accepting) closedReason = BETTING_CLOSED_AT_KICKOFF;

  return {
    ...base,
    home: live(probs.home),
    draw: live(probs.draw),
    away: live(probs.away),
    over25,
    under25,
    btts: live(model.btts),
    bttsNo: live(1 - model.btts),
    dc1x: live(probs.home + probs.draw),
    dc12: live(probs.home + probs.away),
    dcx2: live(probs.draw + probs.away),
    hcpHome: live(model.hcpHome),
    hcpAway: live(1 - model.hcpHome),
    homeOver15: live(model.home2),
    awayOver15: live(model.away2),
    probs,
    oneXtwo: 'AO VIVO',
    totals: goals >= 3 ? null : 'AO VIVO',
    totalLine: 2.5,
    closed: false,
    closedReason,
    accepting,
    value: {},
  };
}

function labelForTeams(homeShort: string, awayShort: string, homeAbbr: string, awayAbbr: string, market: string): string {
  switch (market) {
    case 'home':
      return t('Vitória {team}', { team: homeShort });
    case 'away':
      return t('Vitória {team}', { team: awayShort });
    case 'draw':
      return t('Empate');
    case 'over25':
      return t('Mais de 2,5 golos');
    case 'under25':
      return t('Menos de 2,5 golos');
    case 'btts':
      return t('Ambas marcam: Sim');
    case 'bttsNo':
      return t('Ambas marcam: Não');
    case 'dc1x':
      return t('Dupla chance 1X ({team})', { team: homeAbbr });
    case 'dc12':
      return t('Dupla chance 12 (sem empate)');
    case 'dcx2':
      return t('Dupla chance X2 ({team})', { team: awayAbbr });
    case 'hcpHome':
      return t('{team} −1 golo', { team: homeShort });
    case 'hcpAway':
      return t('{team} +1 golo', { team: awayShort });
    case 'homeOver15':
      return t('{team} +1,5 golos', { team: homeShort });
    case 'awayOver15':
      return t('{team} +1,5 golos', { team: awayShort });
    default:
      return market;
  }
}

export function marketLabel(match: Match, market: string): string {
  return labelForTeams(match.home.short, match.away.short, match.home.abbr, match.away.abbr, market);
}

/** A leg's market name in the current language, from its type and team names. */
export function legLabel(leg: { market: string; homeName?: string; awayName?: string; label?: string }): string {
  if (!leg.homeName && !leg.awayName) return leg.label || leg.market;
  const label = labelForTeams(
    leg.homeName ?? '',
    leg.awayName ?? '',
    leg.homeName ?? '',
    leg.awayName ?? '',
    leg.market,
  );
  return label === leg.market ? leg.label || leg.market : label;
}

/** "UCL · Champions League", but the name alone when the abbreviation is the name. */
export function leagueLabel(match: Match): string {
  const abbr = match.leagueAbbr.toUpperCase();
  return abbr === match.leagueName.toUpperCase()
    ? match.leagueName
    : `${match.leagueAbbr} · ${match.leagueName}`;
}

export function marketShort(market: string): string {
  switch (market) {
    case 'home':
      return '1';
    case 'draw':
      return 'X';
    case 'away':
      return '2';
    case 'over25':
      return decimal('+2.5');
    case 'under25':
      return decimal('−2.5');
    case 'btts':
      return t('SIM');
    case 'bttsNo':
      return t('NÃO');
    case 'dc1x':
      return '1X';
    case 'dc12':
      return '12';
    case 'dcx2':
      return 'X2';
    case 'hcpHome':
      return '1 −1';
    case 'hcpAway':
      return '2 +1';
    case 'homeOver15':
      return t('C +1,5');
    case 'awayOver15':
      return t('F +1,5');
    default:
      return '?';
  }
}

/** Name of the market family, as the source key the account translates. */
export function marketGroupLabel(market: MarketKey): string {
  if (market === 'home' || market === 'draw' || market === 'away') return '1X2';
  if (market === 'over25' || market === 'under25') return 'Golos 2,5';
  if (market === 'btts' || market === 'bttsNo') return 'Ambas marcam';
  if (market === 'dc1x' || market === 'dc12' || market === 'dcx2') return 'Dupla chance';
  if (market === 'hcpHome' || market === 'hcpAway') return 'Handicap';
  return 'Golos por equipa';
}
