/**
 * API for the BetBet website and app.
 *
 * Every participant registers with a name, a unique nickname and a 4–6 digit
 * PIN; nickname + PIN is the login. The server keeps the synced bank exactly as
 * the app exports it, plus the profile and the XP it derives from that bank for
 * the ranking. No email, no redirects, no third-party cookies — which is what
 * keeps it working inside the Android WebView.
 */

import { EXTERNAL_SLUGS, FEED_LEAGUES, LEAGUE_SLUGS } from './leagues.js';
import { langOf, translateError } from './i18n.js';
import { feedDayKey, spentNow, trimScoreboard, writeGuard } from './feed.js';
import { PORTUGAL_LEAGUES, fetchPortugalEvents, fetchPortugalScores } from './portugal.js';
import { CUP_LEAGUES, fetchCupEvents } from './cups.js';
import { buildMarkets, cashOutValue, parseEvent } from '../shared/market.js';
import {
  feedMetrics,
  bumpMetric,
  bumpFeedCall,
  flushFeedMetrics as flushSharedFeedMetrics,
  sharedFeedTraffic as readSharedFeedTraffic,
  resetFeedMetrics,
  feedMetricsSnapshot,
  d1FeedTraffic,
  METRIC_KEYS,
  FEED_ALERT_WINDOW_MS,
} from './feed-metrics.js';
import {
  TEST_KIND,
  flushMorning,
  notifyInactiveWarnings,
  notifyKickoffs,
  notifyLeagueWarnings,
  notifyOpenVoids,
  notifySettled,
  notifyValidation,
  notifyWeeklyRecap,
  queueForMorning,
  quietHours,
} from './push.js';

export { resetFeedMetrics, feedMetricsSnapshot };

/**
 * Leagues that are "external" for the ESPN feed but still have a dedicated
 * score provider (Liga Portugal), so the server sweep can grade them. Read from
 * the provider's own list, so a competition added there is settled too; asked
 * at use time because portugal.js imports this file.
 */
const isPortugalLeague = (slug) => PORTUGAL_LEAGUES.some((league) => league.slug === slug);

/** Ceiling for the synced backup and, with a little slack for the wrapper, for
 *  the whole request body. A backup of ~1000 bets fits; anything larger is
 *  refused before it is parsed, so a hostile client cannot make us buffer it. */
const MAX_PAYLOAD = 256 * 1024;
const MAX_BODY = MAX_PAYLOAD + 4 * 1024;
const MAX_BETS = 5000;

/**
 * A football match cannot end sooner than this, so asking for its score before
 * this only fetches a board that still says "in". From here the sweep asks on
 * every run until the final score arrives; 90 minutes is the earliest whistle.
 */
const MATCH_ENDED_AFTER_MS = 90 * 60 * 1000;

/**
 * A match that never shows up in its scoreboard — postponed, cancelled, moved
 * to another date — has no result to wait for. Once this long has passed since
 * kick-off the referee annuls its legs, so a bet cannot stay open forever.
 */
const MATCH_VOID_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * A leg with no result this long after kick-off is annulled: a day ESPN keeps
 * failing on would otherwise hold a sweep slot forever. Annulled, never scored.
 */
const MATCH_EXPIRE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/** Every slug the app lists, so a leg that already carries one is taken as is. */
const FEED_SLUGS = new Set(FEED_LEAGUES);

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

/** Ceilings for one sweep, so a single run cannot hammer ESPN or D1. */
const SWEEP = { groups: 8, legs: 400, late: 50, delivered: 300, keepSettledMs: 30 * 24 * 60 * 60 * 1000 };
/** How often a sweep rebuilds the league counters on its own, so nobody needs the admin call. */
const REPAIR_EVERY_MS = 60 * 60 * 1000;
/**
 * The hourly repair reads only the accounts touched in this window. A counter
 * lost to a failed write belongs to an account that was active a moment before,
 * so it is seen by one of these hourly runs; an account untouched for longer is
 * left alone instead of costing two queries on every run.
 */
const REPAIR_WINDOW_MS = 6 * 60 * 60 * 1000;
/** One repair walks a page of accounts at most; five minutes is far more than it needs. */
const REPAIR_LOCK_TTL_MS = 5 * 60 * 1000;
const REPAIR_LOCK_KEY = 'lock:repair-league';

/**
 * From this Monday (Lisbon) a closed ticket's XP is its profit divided by 10:
 * a win adds the payout minus the stake, a loss takes the stake away, and an
 * annulled ticket counts nothing. Earlier weeks keep the old rule (a win paid
 * (stake × odd) / 10, a loss paid 0), so the changeover needs no migration.
 */
export const XP_PROFIT_FROM_WEEK = '2026-12-21';
/** First whole month ranked under the profit rule; December 2026 mixes both. */
export const XP_PROFIT_FROM_MONTH = '2027-01';
/** Whether a moment falls in a week that uses the profit rule. */
export function usesProfitRule(ms) {
  return weekKeyOf(Number(ms)) >= XP_PROFIT_FROM_WEEK;
}

/** A bet already settled on the device is still indexed this long, so the referee can decide it. */
const SETTLED_INDEX_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long after the real kick-off a leg may still reach the server and count.
 * The app pushes a few seconds after the bet and closes betting at kick-off, so
 * only a short outage explains an arrival past the whistle: ten minutes cover a
 * reconnection, and anything later was written with the match already running.
 */
const LATE_LEG_GRACE_MS = 10 * 60 * 1000;

/**
 * How late a bet may be placed for its match and still be a bet on that match.
 * This is clock tolerance, not a betting window: the app closes betting at
 * kick-off, so a ticket written after the ball had rolled is annulled and its
 * stake returned instead of paying a result already on screen.
 */
const LATE_BET_GRACE_MS = 5 * 60 * 1000;

/**
 * Whether a market won with this final score.
 *
 * The client settles its own bets, so this must stay identical to wins() in
 * src/lib/wallet.ts — a test compares both across every market and score.
 */
export function wins(market, gh, ga) {
  switch (market) {
    case 'home':
      return gh > ga;
    case 'draw':
      return gh === ga;
    case 'away':
      return ga > gh;
    case 'over25':
      return gh + ga >= 3;
    case 'under25':
      return gh + ga <= 2;
    case 'btts':
      return gh > 0 && ga > 0;
    case 'bttsNo':
      return gh === 0 || ga === 0;
    case 'dc1x':
      return gh >= ga;
    case 'dcx2':
      return ga >= gh;
    case 'dc12':
      return gh !== ga;
    case 'hcpHome':
      return gh - ga >= 2;
    case 'hcpAway':
      return gh - ga <= 1;
    case 'homeOver15':
      return gh >= 2;
    case 'awayOver15':
      return ga >= 2;
    default:
      return false;
  }
}

/** One nickname and one PIN, shared by register and login. */
const NICKNAME = /^[A-Za-z0-9_.-]{3,16}$/;
const PIN_CODE = /^[0-9]{4,6}$/;

/**
 * Per-IP attempt budgets. Registration is rare, so ten an hour still covers a
 * household; login is limited harder because a PIN is only 10^4–10^6 wide.
 */
const RATE = {
  register: { limit: 10, windowMs: 60 * 60 * 1000 },
  login: { limit: 20, windowMs: 10 * 60 * 1000 },
  chat: { limit: 30, windowMs: 60 * 1000 },
};

/**
 * Budgets for the routes that ask the external feed for a signed-in player.
 * Both the account and the client address must stay under their own limit, so
 * one busy phone or one address full of accounts cannot spend the quota of all.
 */
const FEED_RATE = {
  cashout: { account: 20, ip: 40, windowMs: 10 * 60 * 1000 },
  terms: { account: 20, ip: 40, windowMs: 10 * 60 * 1000 },
  late: { account: 20, ip: 40, windowMs: 10 * 60 * 1000 },
};

/** The room's one control: how long a message may be, and how many poll a page. */
const CHAT_MAX = 200;
const CHAT_PAGE = 60;
/** Messages one account may post in a minute, before the room tells it to slow down. */
const CHAT_PER_MINUTE = 6;
/**
 * What the room keeps.
 *
 * The table is a rolling window, not an archive: every insert trims the room
 * back to the newest messages, so storage stays flat however long the league
 * talks. Trimming costs no extra round trip — it rides in the same batch as the
 * insert — and, once the room is full, one deleted row per message written.
 */
const CHAT_KEEP = 200;

/** One card list asks about a screenful of games at a time, never more. */
const INTEREST_MAX = 60;
/** Below this a count names a person instead of a crowd, so it never leaves. */
export const INTEREST_MIN = 3;

/**
 * PBKDF2 cost for the PIN. Deliberately modest: a hosted Worker has a tight CPU
 * budget per request, so the throttling below — not a slow hash — is what stops
 * someone from walking 10^4 PINs through the login route.
 */
const PIN_ITERATIONS = 10000;
const PIN_SALT_BYTES = 16;
const PIN_BYTES = 32;

const INVALID = Symbol('invalid');

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(digest);
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPin(pin, saltHex) {
  const salt = new Uint8Array(saltHex.match(/../g).map((pair) => parseInt(pair, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PIN_ITERATIONS },
    key,
    PIN_BYTES * 8,
  );
  return hex(bits);
}

/**
 * Only the app itself may talk to this API from another origin. The website is
 * same-origin, so it never needs CORS; the Android shell lives on app.pulso.local.
 */
function allowedOrigin(origin) {
  if (!origin) return null;
  if (origin === 'https://app.pulso.local') return origin;
  if (/^https:\/\/[a-z0-9-]+\.freebuff\.site$/.test(origin)) return origin;
  return null;
}

function respond(status, body, origin, extra) {
  const headers = { ...JSON_HEADERS, ...extra };
  const allow = allowedOrigin(origin);
  if (allow) {
    headers['access-control-allow-origin'] = allow;
    headers.vary = 'origin';
  }
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

/**
 * The bucket key is the hashed client address, never the address itself: the
 * counters are a security measure, not something worth keeping about a player.
 */
function bucketOf(request, name) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';
  return sha256(`${name}:${ip}`).then((hash) => `${name}:${hash.slice(0, 16)}`);
}

/** Returns a 429 response when this address has spent its budget, else null. */
async function throttled(request, store, origin, name) {
  const rule = RATE[name];
  const now = Date.now();
  const state = await store.bumpAttempt(await bucketOf(request, name), rule.windowMs, now);
  if (state.count <= rule.limit) return null;
  const retryAfter = Math.max(1, Math.ceil((state.expiresAt - now) / 1000));
  return respond(429, { error: 'Demasiadas tentativas. Tenta mais tarde.' }, origin, { 'retry-after': String(retryAfter) });
}

/** Spends one feed budget token for both the account and the client address. */
async function spendFeedBudget(request, store, name, accountId) {
  const rule = FEED_RATE[name];
  const now = Date.now();
  const accountHash = (await sha256(accountId)).slice(0, 16);
  const ipState = await store.bumpAttempt(await bucketOf(request, `feed-${name}`), rule.windowMs, now);
  const accountState = await store.bumpAttempt(`feed-${name}:account:${accountHash}`, rule.windowMs, now);
  const blocked = [];
  if (ipState.count > rule.ip) blocked.push(ipState.expiresAt);
  if (accountState.count > rule.account) blocked.push(accountState.expiresAt);
  if (blocked.length === 0) return null;
  return { retryAfter: Math.max(1, Math.ceil((Math.max(...blocked) - now) / 1000)) };
}

/** Flushes the local traffic counters for today; the shared module does the rest. */
async function flushFeedMetrics(store, options = {}) {
  return flushSharedFeedMetrics(store, feedDayKey(), options);
}

/** The day's counters summed across every instance, with alerts and pending deltas. */
async function sharedFeedTraffic(store) {
  return readSharedFeedTraffic(store, feedDayKey());
}

function feedLimited(limit, origin) {
  feedMetrics.rateLimited += 1;
  return respond(429, { error: 'Demasiadas tentativas. Tenta mais tarde.' }, origin, {
    'retry-after': String(limit.retryAfter),
  });
}

function oversize(value) {
  return typeof value === 'string' && value.length > MAX_PAYLOAD;
}

/** The stored payload must at least look like a BetBet backup. */
function payloadOf(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PAYLOAD) return INVALID;
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return INVALID;
  }
  const wallet = parsed?.wallet;
  if (!parsed || typeof parsed !== 'object' || parsed.app !== 'betbet') return INVALID;
  if (!wallet || typeof wallet !== 'object') return INVALID;
  if (typeof wallet.balance !== 'number' || !isFinite(wallet.balance) || wallet.balance < 0) return INVALID;
  if (!Array.isArray(wallet.bets) || wallet.bets.length > MAX_BETS) return INVALID;
  return value;
}

/**
 * The legs a backup reports, which is what the referee owns: the set it holds is
 * whatever the client last uploaded. Every bet is indexed, pending or already
 * settled on the device, so a ticket the app closed itself can still be decided
 * — and scored — on the server. Anything that does not look like a leg is
 * skipped, never guessed.
 */
/**
 * The ESPN slug behind a leg: the one the app recorded when the bet was placed,
 * the code it shows for the competition, or — for a backup written by an older
 * build — the slug itself. The referee needs the slug to find that day's
 * scoreboard, so a leg whose competition cannot be named is skipped, never
 * guessed.
 */
function slugOfLeg(leg) {
  if (typeof leg.leagueSlug === 'string' && leg.leagueSlug.length > 0) {
    // Portugal leagues are verified via Liga Portugal, not ESPN: keep them
    // indexable even though they are "external" for the feed.
    if (isPortugalLeague(leg.leagueSlug)) return leg.leagueSlug;
    // The second provider's competitions have no ESPN board: indexing one would
    // only ask ESPN for a league that does not exist.
    return EXTERNAL_SLUGS.has(leg.leagueSlug) ? null : leg.leagueSlug;
  }
  if (typeof leg.league !== 'string') return null;
  const raw = leg.league.trim();
  if (raw.length === 0) return null;
  const code = raw.toUpperCase();
  if (isPortugalLeague(raw)) return raw;
  if (EXTERNAL_SLUGS.has(raw)) return null;
  if (Object.prototype.hasOwnProperty.call(LEAGUE_SLUGS, code)) return LEAGUE_SLUGS[code];
  return FEED_SLUGS.has(raw) ? raw : null;
}

/** The bets a synced backup holds, already parsed, or none when it is unreadable. */
function betsOf(payload) {
  try {
    const bets = JSON.parse(payload)?.wallet?.bets;
    return Array.isArray(bets) ? bets : [];
  } catch {
    return [];
  }
}

export function indexedLegs(payload, now = Date.now()) {
  if (typeof payload !== 'string' || payload.length === 0) return [];
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return [];
  }
  const bets = parsed?.wallet?.bets;
  if (!Array.isArray(bets)) return [];

  const out = [];
  for (const bet of bets) {
    if (!bet || typeof bet.id !== 'string' || !Array.isArray(bet.legs)) continue;
    if (bet.status !== 'pending' && !(Number(bet.settledAt) >= now - SETTLED_INDEX_MS)) continue;
    for (const leg of bet.legs) {
      if (!leg || typeof leg.matchId !== 'string' || typeof leg.market !== 'string') continue;
      const kickoff = Date.parse(leg.kickoff);
      if (!Number.isFinite(kickoff)) continue;
      const league = slugOfLeg(leg);
      if (!league) continue;
      out.push({
        betId: bet.id,
        matchId: leg.matchId,
        league,
        market: leg.market,
        kickoff,
        day: new Date(kickoff).toISOString().slice(0, 10),
        // When the app recorded the bet; 0 when the backup is too old to say.
        placedAt: Number(bet.placedAt) || 0,
      });
      if (out.length >= MAX_BETS) return out;
    }
  }
  return out;
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY) return { tooLarge: true, value: null };
  const text = await request.text();
  if (text.length > MAX_BODY) return { tooLarge: true, value: null };
  try {
    return { tooLarge: false, value: JSON.parse(text) };
  } catch {
    return { tooLarge: false, value: null };
  }
}

async function auth(request, store) {
  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token.length === 0 || token.length > 128) return null;
  return store.accountByToken(await sha256(token));
}

/** How many closes one account keeps: a season of weeks, newest first. */
export const RECAP_WEEKS = 12;

/** One close, cleaned: a row that is not an object is no close at all. */
function recapEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return {
    week: typeof entry.week === 'string' ? entry.week : null,
    rank: Number(entry.rank) || null,
    weeklyXp: Number(entry.weeklyXp) || 0,
    oldDivision: Number(entry.oldDivision) || 1,
    newDivision: Number(entry.newDivision) || 1,
    prizePoints: Number(entry.prizePoints) || 0,
  };
}

/**
 * The closes kept on a row, newest first. A database from before the history
 * existed holds one close in `last_recap`, which is still read as a list of one.
 */
function weekRecapsOf(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map(recapEntry).filter(Boolean).slice(0, RECAP_WEEKS);
  } catch {
    return [];
  }
}

/** The public shape of a player: the profile and the ranking numbers. */
function playerOf(row) {
  return {
    name: row.name ?? '',
    nickname: row.nickname ?? '',
    xp: Number(row.xp) || 0,
    wins: Number(row.wins) || 0,
    settled: Number(row.settled) || 0,
    division: Number(row.division) || 1,
    weeklyXp: Number(row.weeklyXp) || 0,
    monthlyXp: Number(row.monthlyXp) || 0,
    weekKey: row.weekKey ?? null,
    monthKey: row.monthKey ?? null,
    weeklySettled: Number(row.weeklySettled) || 0,
    trophies: Number(row.trophies) || 0,
    prizePoints: Number(row.prizePoints) || 0,
    // Every recent week end, so a phone that missed the push still finds it here.
    weekRecaps: weekRecapsOf(row.weekRecaps ?? row.lastRecap),
  };
}

/** Name, nickname and PIN, refused rather than quietly repaired. */
function profileOf(body) {
  const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  const nickname = typeof body?.nickname === 'string' ? body.nickname.trim() : '';
  const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
  if (!/^[\p{L}][\p{L}\p{M} .'-]{1,23}$/u.test(name)) {
    return { error: 'Nome: 2 a 24 letras' };
  }
  if (!NICKNAME.test(nickname)) return { error: 'Nickname: 3 a 16 letras, números, . _ -' };
  if (!PIN_CODE.test(pin)) return { error: 'PIN: 4 a 6 dígitos' };
  return { name, nickname, nicknameKey: nickname.toLowerCase(), pin };
}

/**
 * XP a ticket is worth once the referee closes it.
 *
 * Before the profit week it was (stake × odd) / 10, only when every decided leg
 * won. From XP_PROFIT_FROM_WEEK it is the profit divided by 10: a win adds the
 * payout minus the stake, a loss takes the stake away, and a ticket with every
 * leg annulled counts nothing. Nothing here reads the bank the device uploads
 * beyond the stake/odds the caller passes (verified by the referee), so a
 * hand-edited backup cannot buy ranking points on its own.
 */
export function ticketScore(statuses, stake = 0, odds = 0, at = Date.now()) {
  if (!Array.isArray(statuses) || statuses.length === 0) return { xp: 0, wins: 0, settled: 0 };
  // An annulled leg is worth odds 1: it neither wins nor loses the ticket, which
  // is also how the phone pays a multiple that lost a selection to a postponement.
  const decided = statuses.filter((status) => status !== 'void');
  const won = decided.length > 0 && decided.every((status) => status === 'won');
  const s = Number(stake);
  const o = Number(odds);
  const stakeOk = Number.isFinite(s) && s > 0;
  const oddsOk = Number.isFinite(o) && o > 0;
  let raw = 0;
  if (usesProfitRule(at)) {
    if (decided.length > 0 && stakeOk) {
      if (won) raw = oddsOk ? (s * o - s) / 10 : 0;
      else raw = -s / 10;
    }
  } else if (won && stakeOk && oddsOk) {
    raw = (s * o) / 10;
  }
  const xp = Math.round(raw * 100) / 100 || 0;
  return { xp, wins: won ? 1 : 0, settled: 1 };
}

async function register(request, store, origin, options) {
  const limited = await throttled(request, store, origin, 'register');
  if (limited) return limited;

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Banca demasiado grande' }, origin);
  const profile = profileOf(body.value);
  if (profile.error) return respond(400, { error: profile.error }, origin);

  const raw = body.value.payload;
  if (oversize(raw)) return respond(413, { error: 'Banca demasiado grande' }, origin);
  const payload = raw == null ? null : payloadOf(raw);
  if (payload === INVALID) return respond(400, { error: 'Banca inválida' }, origin);

  const token = randomToken();
  const salt = hex(crypto.getRandomValues(new Uint8Array(PIN_SALT_BYTES)));
  const now = Date.now();
  const division = await store.nextPlacementDivision();
  // One row serves both the store and the reply, so the two cannot drift.
  const player = {
    id: crypto.randomUUID(),
    name: profile.name,
    nickname: profile.nickname,
    nicknameKey: profile.nicknameKey,
    payload,
    revision: payload ? 1 : 0,
    updatedAt: now,
    // The ranking starts empty: XP only comes from tickets the referee closes.
    xp: 0,
    wins: 0,
    settled: 0,
    // New users go to the last division if it is not full, otherwise a new one.
    division,
    weeklyXp: 0,
    monthlyXp: 0,
    weekKey: null,
    monthKey: null,
    weeklySettled: 0,
    trophies: 0,
    prizePoints: 0,
  };

  const created = await store.createPlayer({
    ...player,
    tokenHash: await sha256(token),
    pinHash: await hashPin(profile.pin, salt),
    pinSalt: salt,
    createdAt: now,
  });
  if (!created) return respond(409, { error: 'Esse nickname já está a ser usado' }, origin);
  await rememberLocalCashouts(store, player.id, payload, now);
  const allowFetch = async () => !(await spendFeedBudget(request, store, 'terms', player.id));
  const validation = await rememberBetTerms(store, player.id, payload, now, options?.fetch, now, allowFetch);
  await rememberCardSnapshots(store, player.id, payload, now);

  return respond(
    201,
    {
      accountId: player.id,
      token,
      revision: player.revision,
      updatedAt: now,
      player: playerOf(player),
      unregistered: validation.unregistered,
      deferred: validation.deferred,
    },
    origin,
  );
}

async function login(request, store, origin) {
  const limited = await throttled(request, store, origin, 'login');
  if (limited) return limited;

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Pedido demasiado grande' }, origin);
  const nickname = typeof body.value?.nickname === 'string' ? body.value.nickname.trim() : '';
  const pin = typeof body.value?.pin === 'string' ? body.value.pin.trim() : '';
  const refused = respond(401, { error: 'Nickname ou PIN errados' }, origin);
  if (!NICKNAME.test(nickname) || !PIN_CODE.test(pin)) return refused;

  const player = await store.playerByNickname(nickname.toLowerCase());
  // Hash even for an unknown nickname, so a wrong name costs what a wrong PIN does.
  const salt = player?.pinSalt ?? '00'.repeat(PIN_SALT_BYTES);
  const given = await hashPin(pin, salt);
  if (!player || !player.pinHash || !sameSecret(given, player.pinHash)) return refused;

  const token = randomToken();
  await store.addToken(await sha256(token), player.id);
  return respond(
    200,
    {
      accountId: player.id,
      token,
      revision: player.revision,
      updatedAt: player.updatedAt,
      payload: player.payload,
      player: playerOf(player),
      claims: Object.fromEntries(await store.claimScores(player.id)),
      cashouts: Object.fromEntries(await store.cashoutsOf(player.id)),
    },
    origin,
  );
}

/** The whole ladder plus this player's row, so the screen never guesses a rank. */
async function leaderboard(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  // The whole ladder, not the top hundred: a division list must be complete or
  // its cut lines are drawn in the wrong place. A player below the hundredth
  // place of the global table would otherwise be missing from their division.
  const at = Date.now();
  const players = await store.leaderboard(100000);
  const rows = players.map((row, index) => ({
    rank: index + 1,
    ...playerOf(row),
    you: row.id === account.id,
  }));
  const you = rows.find((row) => row.you) ?? null;
  const division = Number(account.division) || 1;
  // The rows just read are the whole ladder, so the divisions are built from
  // them: one read of the accounts per opening, not two. The cut lines and the
  // weekly rank must not depend on the size of the visible list, and every
  // division must show the same rule the week end applies, last one included.
  const accounts = players;
  const byDiv = new Map();
  for (const row of accounts) {
    const d = Number(row.division) || 1;
    if (!byDiv.has(d)) byDiv.set(d, []);
    byDiv.get(d).push(row);
  }
  const lastDivision = Math.max(1, ...byDiv.keys());
  const profitWeek = usesProfitRule(at);
  const moves = divisionMoves(byDiv, lastDivision, { profitWeek });
  const zones = [...byDiv.keys()]
    .sort((a, b) => a - b)
    .map((d) => {
      const cuts = divisionCuts(byDiv.get(d), d, lastDivision, at, { moves, profitWeek });
      return { division: cuts.division, players: cuts.players, up: cuts.up, down: cuts.down };
    });
  const inDivision = byDiv.get(division) ?? [];
  const zone = divisionCuts(inDivision, division, lastDivision, at, { moves, profitWeek });
  const weeklyRank = weeklyDisplayOrder(inDivision).findIndex((row) => row.id === account.id) + 1 || null;
  const weeklyZone = zone.upIds.includes(account.id)
    ? 'up'
    : zone.downIds.includes(account.id)
      ? 'down'
      : null;
  return respond(
    200,
    {
      players: rows,
      you: you ? { ...you, weeklyRank, weeklyZone } : null,
      zone: { division: zone.division, players: zone.players, up: zone.up, down: zone.down },
      zones,
      total: await store.playerCount(),
    },
    origin,
  );
}

/**
 * A player's bets, as someone else may read them.
 *
 * The card is the league's: the profile, the open tickets and the closed ones.
 * The balance, the backup and every device detail stay with their owner — this
 * is a table of results, not a bank statement, and the response is trimmed
 * before it leaves the server.
 */
/** One public card row in the old shape, used for snapshots and pre-sync accounts. */
function legacyCardRow(bet) {
  return {
    id: String(bet?.id ?? ''),
    type: bet?.type === 'multiple' ? 'multiple' : 'single',
    stake: Number(bet?.stake) || 0,
    odds: Number(bet?.odds) || 0,
    status: ['pending', 'won', 'lost', 'void'].includes(bet?.status) ? bet.status : 'pending',
    payout: Number(bet?.payout) || 0,
    placedAt: Number(bet?.placedAt) || null,
    finalScore: typeof bet?.finalScore === 'string' ? bet.finalScore : null,
    settledAt: Number(bet?.settledAt) || null,
    legs: (Array.isArray(bet?.legs) ? bet.legs : [])
      .filter((leg) => leg && typeof leg === 'object')
      .slice(0, 12)
      .map((leg) => ({
        matchId: typeof leg.matchId === 'string' ? leg.matchId : '',
        market: String(leg.market ?? ''),
        label: String(leg.label ?? ''),
        odds: Number(leg.odds) || 0,
        homeName: String(leg.homeName ?? ''),
        awayName: String(leg.awayName ?? ''),
        league: String(leg.league ?? ''),
        kickoff: String(leg.kickoff ?? ''),
        status: ['pending', 'won', 'lost', 'void'].includes(leg.status) ? leg.status : 'pending',
      })),
  };
}

/**
 * One-way result for a legacy snapshot: only a pending row can become final,
 * and only from the server's ledger or a server cash-out. Stake, odds and legs
 * never change.
 */
function snapshotWithLedger(snapshot, ledger, cash) {
  if (!snapshot || snapshot.status !== 'pending') return null;
  const betId = String(snapshot.id ?? '');
  if (!betId) return null;
  if (cash) {
    return {
      ...snapshot,
      status: 'won',
      payout: Number(cash.value) || 0,
      settledAt: Number(cash.at) || null,
    };
  }
  const rows = (ledger ?? []).filter((row) => row?.betId === betId);
  if (rows.length === 0 || rows.some((row) => !row.status || row.status === 'pending')) return null;
  const snapLegs = Array.isArray(snapshot.legs) ? snapshot.legs : [];
  if (snapLegs.length === 0) return null;
  const byMatch = new Map(rows.filter((row) => row.matchId).map((row) => [row.matchId, row]));
  const matched = snapLegs.map((leg, index) => {
    if (leg.matchId) return byMatch.get(leg.matchId) ?? null;
    return rows.length === snapLegs.length ? rows[index] ?? null : null;
  });
  if (matched.some((row) => !row || !row.status || row.status === 'pending')) return null;
  const statuses = matched.map((row) => row.status);
  const status = statuses.every((value) => value === 'void')
    ? 'void'
    : statuses.every((value) => value === 'won')
      ? 'won'
      : 'lost';
  const stake = Number(snapshot.stake) || 0;
  const liveOdds = snapLegs
    .filter((_, index) => matched[index].status !== 'void')
    .reduce((acc, leg) => acc * (Number(leg.odds) || 0), 1);
  let payout = 0;
  if (status === 'won') {
    payout = liveOdds > 0 ? Math.round(stake * liveOdds) : Math.round(stake * (Number(snapshot.odds) || 0));
  } else if (status === 'void') {
    payout = Math.round(stake * 100) / 100;
  }
  const times = rows.map((row) => Number(row.settledAt) || 0).filter(Boolean);
  const finalScore =
    snapLegs.length === 1 && rows.length === 1 && typeof rows[0].score === 'string' ? rows[0].score : null;
  return {
    ...snapshot,
    status,
    payout,
    settledAt: times.length > 0 ? Math.max(...times) : null,
    finalScore,
    legs: snapLegs.map((leg, index) => ({
      ...leg,
      status: ['pending', 'won', 'lost', 'void'].includes(matched[index].status)
        ? matched[index].status
        : 'pending',
    })),
  };
}

async function refreshCardSnapshots(store, accountId, snapshots, legs, cashouts) {
  const list = Array.isArray(snapshots) ? snapshots : [];
  if (list.length === 0) return list;
  const cashByBet = new Map((cashouts ?? []).map((row) => [row.betId, row]));
  const out = [];
  for (const snapshot of list) {
    const finalized = snapshotWithLedger(snapshot, legs, cashByBet.get(snapshot?.id));
    if (finalized) {
      out.push(finalized);
      try {
        await store.updateCardSnapshot?.(accountId, finalized);
      } catch {
        /* the read still shows the server result */
      }
    } else {
      out.push(snapshot);
    }
  }
  return out;
}

/**
 * A player's public card: server records first, then the immutable snapshot of
 * legacy tickets. The backup is only a migration fallback for an account that
 * has not synced since snapshots existed.
 */
function publicBets(
  terms,
  legs,
  cashouts,
  localIds,
  claims = new Map(),
  legacyPayload = null,
  refusedIds = [],
  snapshots = [],
  migrated = false,
) {
  const legRows = new Map();
  for (const leg of legs ?? []) {
    if (!leg?.betId) continue;
    if (!legRows.has(leg.betId)) legRows.set(leg.betId, []);
    legRows.get(leg.betId).push(leg);
  }
  const cashByBet = new Map((cashouts ?? []).map((row) => [row.betId, row]));
  const local = new Set(localIds ?? []);
  const refused = new Set(refusedIds ?? []);
  const seen = new Set();
  const rows = [];
  for (const term of terms ?? []) {
    const betId = typeof term?.betId === 'string' ? term.betId : '';
    const stake = Number(term?.stake) || 0;
    if (!betId || stake <= 0) continue;
    seen.add(betId);
    const termLegs = (Array.isArray(term.legs) ? term.legs : []).filter(
      (leg) => leg && typeof leg === 'object',
    );
    const ledger = legRows.get(betId) ?? [];
    const byMatch = new Map(ledger.map((leg) => [leg.matchId, leg]));
    let status = 'pending';
    let payout = 0;
    let settledAt = null;
    let finalScore = null;
    const cash = cashByBet.get(betId);
    if (cash) {
      status = 'won';
      payout = Number(cash.value) || 0;
      settledAt = Number(cash.at) || null;
    } else if (local.has(betId)) {
      status = 'won';
      settledAt = null;
    } else if (
      termLegs.length > 0 &&
      termLegs.every((leg) => {
        const row = byMatch.get(leg.matchId);
        return row && row.status && row.status !== 'pending';
      })
    ) {
      const statuses = termLegs.map((leg) => byMatch.get(leg.matchId).status);
      status = statuses.every((value) => value === 'void')
        ? 'void'
        : statuses.every((value) => value === 'won')
          ? 'won'
          : 'lost';
      const times = ledger.map((leg) => Number(leg.settledAt) || 0).filter(Boolean);
      settledAt = times.length > 0 ? Math.max(...times) : null;
      if (status === 'won') payout = payoutOfTerms(term, ledger) ?? Math.round(stake * (Number(term.odds) || 0));
      else if (status === 'void') payout = Math.round(stake * 100) / 100;
      if (termLegs.length === 1) {
        const score = byMatch.get(termLegs[0].matchId)?.score;
        if (typeof score === 'string' && score.length > 0) finalScore = score;
      }
    }
    rows.push({
      id: betId,
      type: termLegs.length > 1 ? 'multiple' : 'single',
      stake,
      odds: Number(term.odds) || 0,
      status,
      payout,
      // What the referee paid this ticket, so anyone looking at the profile can
      // tell a win that counted from one it never decided. Null when it never
      // closed (or before this was recorded).
      xp: claims.has(betId) ? Number(claims.get(betId)) || 0 : null,
      placedAt: Number(term.placedAt) || null,
      finalScore,
      settledAt,
      legs: termLegs.slice(0, 12).map((leg) => {
        const ledgerLeg = byMatch.get(leg.matchId);
        return {
          market: String(leg.market ?? ''),
          label: String(leg.label ?? ''),
          odds: Number(leg.odds) || 0,
          homeName: String(leg.homeName ?? ''),
          awayName: String(leg.awayName ?? ''),
          league: String(leg.league ?? ''),
          kickoff: String(leg.kickoff ?? ''),
          status: ['pending', 'won', 'lost', 'void'].includes(ledgerLeg?.status)
            ? ledgerLeg.status
            : 'pending',
        };
      }),
    });
  }
  // Legacy tickets: the server snapshot wins; the backup only covers an account
  // that has not reached its first sync with snapshots yet.
  const addLegacy = (bet) => {
    if (!bet || typeof bet !== 'object') return;
    const row = legacyCardRow(bet);
    if (!row.id || seen.has(row.id) || refused.has(row.id)) return;
    seen.add(row.id);
    row.xp = claims.has(row.id) ? Number(claims.get(row.id)) || 0 : null;
    rows.push(row);
  };
  for (const snapshot of snapshots ?? []) addLegacy(snapshot);
  if (!migrated) for (const bet of betsOf(legacyPayload)) addLegacy(bet);
  const latest = (a, b) => (Number(b?.settledAt) || 0) - (Number(a?.settledAt) || 0);
  const earliest = (a, b) => (Number(a?.placedAt) || 0) - (Number(b?.placedAt) || 0);
  return {
    settled: rows
      .filter((row) => row.status !== 'pending')
      .sort(latest)
      .slice(0, 20),
    open: rows
      .filter((row) => row.status === 'pending')
      .sort(earliest)
      .slice(0, 20),
  };
}

/** Another player's card. Any signed-in player may open one. */
async function playerCard(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  let key = '';
  try {
    key = decodeURIComponent(new URL(request.url).pathname.replace(/^\/api\/players\//, '')).trim().toLowerCase();
  } catch {
    key = '';
  }
  if (!NICKNAME.test(key)) return respond(400, { error: 'Nickname inválido' }, origin);

  const player = await store.playerByNickname(key);
  if (!player) return respond(404, { error: 'Jogador não encontrado' }, origin);
  const [terms, legs, cashouts, localIds, claims, refusedIds, snapshots, migrated] =
    await Promise.all([
      typeof store.betTermsList === 'function' ? store.betTermsList(player.id) : [],
      typeof store.legsOfAccount === 'function' ? store.legsOfAccount(player.id) : [],
      typeof store.cashoutRecords === 'function' ? store.cashoutRecords(player.id) : [],
      typeof store.localCashoutIds === 'function' ? store.localCashoutIds(player.id) : [],
      store.claimScores(player.id),
      typeof store.refusedBetIds === 'function' ? store.refusedBetIds(player.id) : [],
      typeof store.cardSnapshots === 'function' ? store.cardSnapshots(player.id) : [],
      typeof store.cardSnapshotsSaved === 'function' ? store.cardSnapshotsSaved(player.id) : false,
    ]);
  const finalSnapshots = await refreshCardSnapshots(store, player.id, snapshots, legs, cashouts);
  return respond(
    200,
    {
      player: playerOf(player),
      ...publicBets(
        terms,
        legs,
        cashouts,
        localIds,
        claims,
        player.payload,
        refusedIds,
        finalSnapshots,
        migrated,
      ),
    },
    origin,
  );
}

/**
 * The last messages of the room, oldest first, and the moment of this answer.
 *
 * `count=1` also reports how deep the room is. It is optional on purpose:
 * counting walks the whole window, and the room is polled every few seconds by
 * everyone with it open — so the client asks for the depth now and then, not on
 * every poll. Without the flag `total` is null.
 */
async function chatMessages(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  const params = new URL(request.url).searchParams;
  const since = Number(params.get('since') ?? 0) || 0;
  const messages = await store.chatSince(since, CHAT_PAGE);
  const total = params.get('count') === '1' ? await store.chatCount() : null;
  return respond(200, { messages, total, at: Date.now() }, origin);
}

/** One message in the room: trimmed, capped, and never faster than six a minute. */
async function postChat(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  const blocked = await throttled(request, store, origin, 'chat');
  if (blocked) return blocked;

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Pedido demasiado grande' }, origin);
  const text =
    typeof body.value?.text === 'string' ? body.value.text.replace(/\s+/g, ' ').trim() : '';
  if (text.length === 0) return respond(400, { error: 'Escreve uma mensagem' }, origin);
  if (text.length > CHAT_MAX) return respond(400, { error: `Máximo ${CHAT_MAX} caracteres` }, origin);

  const now = Date.now();
  const state = await store.bumpAttempt(`chat:${account.id}`, 60 * 1000, now);
  if (state.count > CHAT_PER_MINUTE) {
    const retryAfter = Math.max(1, Math.ceil((state.expiresAt - now) / 1000));
    return respond(
      429,
      { error: 'Devagar: demasiadas mensagens seguidas.' },
      origin,
      { 'retry-after': String(retryAfter) },
    );
  }

  const message = {
    id: crypto.randomUUID(),
    accountId: account.id,
    nickname: account.nickname ?? '',
    body: text,
    at: now,
  };
  await store.chatAdd(message);
  return respond(
    201,
    {
      message: { id: message.id, nickname: message.nickname, body: message.body, at: message.at },
      // How many the room holds after this post: the poster can see the rolling
      // window sitting at its limit instead of guessing what was dropped.
      total: await store.chatCount(),
    },
    origin,
  );
}

/** Takes one message down. The admin token is the same the sweep uses. */
async function deleteChat(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
  const id = new URL(request.url).pathname.replace(/^\/api\/chat\//, '');
  if (!id) return respond(400, { error: 'Falta o id' }, origin);
  await store.chatDelete(id);
  return respond(204, undefined, origin);
}

async function pull(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  // Tickets the server refused for this account: the phone warns the player
  // even when this sync only reads the bank and sends nothing.
  const unregistered =
    typeof store.refusedBetIds === 'function' ? await store.refusedBetIds(account.id) : [];
  await rememberCardSnapshots(store, account.id, account.payload, Date.now());
  const deferred = await pendingValidationIds(store, account.id, account.payload);
  return respond(
    200,
    {
      revision: account.revision,
      updatedAt: account.updatedAt,
      payload: account.payload,
      player: playerOf(account),
      // What the referee paid each closed ticket, so the owner's history can
      // show the same XP line as the public card.
      claims: Object.fromEntries(await store.claimScores(account.id)),
      unregistered,
      deferred,
    },
    origin,
  );
}

/**
 * The arrival rule: a leg that only reached the server well after its match began
 * was written with the game already running, whatever the backup's `placedAt`
 * says. `start` is the kick-off the scoreboard reported, or the leg's own date
 * when it has none.
 */
function arrivedLate(indexedAt, start) {
  return indexedAt > start + LATE_LEG_GRACE_MS;
}

/** Annuls such a leg, so its ticket closes as a refund. Says whether it did. */
async function annulLateLeg(store, leg, now) {
  return store.settleLeg({
    accountId: leg.accountId,
    betId: leg.betId,
    matchId: leg.matchId,
    status: 'void',
    score: null,
    now,
    realKickoff: null,
    reason: 'late',
  });
}

/**
 * Decides, on the push itself, the legs that only arrived after their match.
 *
 * It asks the scoreboard for the real kick-off before annulling anything: the
 * date the backup carries can be stale, and a fixture that moved later must not
 * cost a player a ticket. A match under way is enough: the final score is not
 * needed to see that the bet arrived too late, so the ticket is refunded on the
 * spot instead of waiting for the result. The rest stays for the sweep.
 */
async function settleArrivedLate(store, accountId, legs, now, fetchImpl) {
  const groups = new Map(legs.map((leg) => [`${leg.league}|${leg.day}`, { league: leg.league, day: leg.day }]));
  // Multiples that stayed open and now pay something else, so the phone hears
  // about it on the sync that annulled the leg, not on a later sweep.
  const notices = new Map();

  for (const group of groups.values()) {
    let sheet;
    const provider = isPortugalLeague(group.league) ? 'pt' : 'espn';
    const trackedFetch = async (url, init) => {
      bumpFeedCall('late', provider);
      return fetchImpl(url, init);
    };
    try {
      sheet = isPortugalLeague(group.league)
        ? await fetchPortugalScores(trackedFetch, group.league, group.day)
        : await fetchFinalScores(trackedFetch, group.league, group.day);
    } catch {
      continue;
    }

    for (const leg of legs) {
      if (leg.league !== group.league || leg.day !== group.day) continue;
      if (!sheet.scores.has(leg.matchId) && !sheet.live.has(leg.matchId)) continue;
      // This leg was just indexed, so this push is its arrival.
      if (!arrivedLate(now, sheet.starts.get(leg.matchId) ?? leg.kickoff)) continue;
      if (await annulLateLeg(store, { accountId, ...leg }, now)) {
        await closeTicket(store, { accountId, betId: leg.betId }, now);
        const notice = await openVoidNotice(store, { accountId, betId: leg.betId });
        if (notice) notices.set(notice.betId, notice);
      }
    }
  }
  return [...notices.values()];
}

async function push(request, store, origin, options) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Backup demasiado grande' }, origin);
  if (!body.value || typeof body.value !== 'object') return respond(400, { error: 'Pedido inválido' }, origin);

  if (oversize(body.value.payload)) return respond(413, { error: 'Backup demasiado grande' }, origin);
  const payload = payloadOf(body.value.payload);
  if (payload === INVALID) return respond(400, { error: 'Banca inválida' }, origin);

  const base = body.value.baseRevision;  if (!Number.isInteger(base) || base < 0) return respond(400, { error: 'Revisão inválida' }, origin);

  const now = Date.now();

  // Indexing writes a row per leg, so it only happens when that set actually
  // changed: most syncs upload the very same bets.
  const legs = indexedLegs(payload, now);
  const fingerprint =
    legs.length === 0
      ? ''
      : await sha256(
          legs
            .map((leg) => `${leg.betId}|${leg.matchId}|${leg.league}|${leg.market}|${leg.kickoff}`)
            .sort()
            .join('\n'),
        );
  const changed = (account.legFingerprint ?? null) !== fingerprint;

  if (!(await store.replacePayload(account.id, payload, base, now))) {
    const latest = await store.accountById(account.id);
    return respond(
      409,
      {
        error: 'Outro dispositivo escreveu entretanto',
        revision: latest?.revision ?? 0,
        updatedAt: latest?.updatedAt ?? 0,
        payload: latest?.payload ?? null,
      },
      origin,
    );
  }
  await rememberLocalCashouts(store, account.id, payload, now, account.payload);
  const allowFetch = async () => !(await spendFeedBudget(request, store, 'terms', account.id));
  const pushFeedImpl = options.fetch ?? fetch;
  const syncFeed = typeof pushFeedImpl === 'function' ? syncFeedBudget(pushFeedImpl, SYNC_FEED_CALLS_MAX) : null;
  const validationFetch = typeof options.fetch === 'function' ? syncFeed.fetch : options.fetch;
  const { unregistered, deferred } = await rememberBetTerms(
    store,
    account.id,
    payload,
    now,
    validationFetch,
    account.createdAt,
    allowFetch,
  );
  await rememberCardSnapshots(store, account.id, payload, now);
  // Refereeing must never fail the sync itself: if the index cannot be written
  // the client keeps settling on its own and the next push tries again.
  if (changed) {
    try {
      const added = await store.syncLegs(account.id, legs, now);
      await store.setLegFingerprint(account.id, fingerprint);
      // A leg that reaches the server long after its own kick-off is decided
      // here, instead of waiting for the group sweep that may never come round
      // to it: the phone would keep a ticket open for a match it has seen.
      const late = added.filter((leg) => now > leg.kickoff + LATE_LEG_GRACE_MS);
      if (late.length > 0) {
        // The same account/IP rate as validation and cash-out: repeated pushes
        // cannot keep spending the 24-call sync budget. Skipped legs stay for
        // the sweep, which owns the late pass as its backstop.
        const lateLimited = await spendFeedBudget(request, store, 'late', account.id);
        if (lateLimited) {
          feedMetrics.rateLimited += 1;
        } else {
        const lateFetch = syncFeed
          ? async (url, init) => {
              if (syncFeed.budget.left <= 0) {
                syncFeed.budget.exhausted = true;
                bumpMetric('budgetStops');
                throw Object.assign(new Error('feed budget'), { feed: true, budget: true });
              }
              return syncFeed.fetch(url, init);
            }
          : (options.fetch ?? fetch);
        const notices = await settleArrivedLate(store, account.id, late, now, lateFetch);
        if (notices.length > 0 && options.push) {
          // A sync can land in the small hours as well: it is kept for the morning.
          const sent = quietHours(now)
            ? queueForMorning(store, { openVoids: notices }, now)
            : notifyOpenVoids(store, notices, options.push, { fetch: options.fetch ?? fetch, now });
          await sent.catch(() => undefined);
        }
        }
      }
      options.afterPush?.();
    } catch {
      /* ignore */
    }
  }

  // The ranking is never read from the payload: it moves only when the sweep
  // closes a ticket. The reply carries the current score so the app can show it.
  // Re-read the account: a late settlement above (or a sweep that closed a
  // ticket in between) may have moved the ranking since this request started.
  const latest = await store.accountById(account.id);
  return respond(
    200,
    {
      revision: base + 1,
      updatedAt: now,
      player: playerOf(latest ?? account),
      claims: Object.fromEntries(await store.claimScores(account.id)),
      cashouts: Object.fromEntries(await store.cashoutsOf(account.id)),
      // The tickets the server would not register: the phone warns the player,
      // because their cash-out and their XP stay at zero.
      unregistered,
      // Tickets the server left for the next sync because the feed budget ran out.
      deferred,
    },
    origin,
  );
}

/** Settled legs this device has not applied yet, oldest first. */
async function settlements(request, store, origin, options) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  // Someone is looking at results right now, so this is the referee's moment:
  // it runs before the reply, inside a deadline, and only for a signed-in
  // player. A failure here still leaves a useful panel, so it is swallowed.
  try {
    await options.beforeSettlements?.();
  } catch {
    /* the legs already decided are still worth returning */
  }

  const raw = Number(new URL(request.url).searchParams.get('after'));
  const after = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  const legs = await store.settledLegs(account.id, after, SWEEP.delivered);
  const cursor = legs.reduce((max, leg) => Math.max(max, leg.settledAt), after);
  return respond(200, { legs, cursor }, origin);
}

/** Constant-time comparison for the sweep token. */
function sameSecret(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The header token, or null when neither header carries one. */
function adminHeaderToken(request) {
  const bearer = request.headers.get('authorization') ?? '';
  if (bearer.startsWith('Bearer ')) return bearer.slice(7).trim();
  const direct = (request.headers.get('x-admin-token') ?? '').trim();
  return direct.length > 0 ? direct : null;
}

/**
 * Privileged routes take the token in a header only. A token in the query
 * string ends up in logs, history and referrers, which is not acceptable for
 * actions that change someone's account, delete a chat message, or expose
 * player data.
 */
export function adminHeaderAuthorised(request, options) {
  const expected = typeof options.adminToken === 'string' ? options.adminToken.trim() : '';
  if (expected.length === 0) return false;
  const given = adminHeaderToken(request) ?? '';
  return given.length > 0 && sameSecret(given, expected);
}

/** The external cron's token: `X-Cron-Token`, or `Authorization: Bearer …`. */
function cronHeaderToken(request) {
  const bearer = request.headers.get('authorization') ?? '';
  if (bearer.startsWith('Bearer ')) return bearer.slice(7).trim();
  const direct = (request.headers.get('x-cron-token') ?? '').trim();
  return direct.length > 0 ? direct : null;
}

/**
 * The external cron has its own secret, so closing `/api/tick` did not make it
 * share the GitHub schedule's TICK_TOKEN: rotating one must not stop the other.
 * Only CRON_TOKEN opens this path. Neither TICK_TOKEN nor ADMIN_TOKEN does, so a
 * leaked admin secret cannot spend the feed's quota, and with no CRON_TOKEN the
 * route stays closed.
 */
export function cronAuthorised(request, options) {
  const expected = typeof options.cronToken === 'string' ? options.cronToken.trim() : '';
  if (expected.length === 0) return false;
  const given = cronHeaderToken(request) ?? '';
  return given.length > 0 && sameSecret(given, expected);
}

/**
 * Read-only: the tickets the referee annulled but a phone still shows as paid.
 *
 * The phone settles from the feed too, so a ticket voided here can sit in a
 * backup as won, with its payout spent — the verdict arrived while the device
 * ran an older build and was consumed without being applied. This lists them so
 * the correction on the device can be measured; it writes nothing.
 */
export async function arrivalPaid(store, options = {}) {
  const limit = Number(options.maxPlayers) || 500;
  const players = await store.accountsWithPayload(limit);
  const list = [];
  let scanned = 0;

  for (const player of players) {
    const claims = await store.claimScores(player.id);
    for (const bet of betsOf(player.payload)) {
      if (!bet || typeof bet.id !== 'string' || !Array.isArray(bet.legs) || bet.legs.length === 0) continue;
      if (bet.status === 'pending') continue;
      scanned += 1;
      const payout = Number(bet.payout) || 0;
      // Only a ticket the phone paid can keep money the referee refused.
      if (payout <= 0) continue;
      const rows = await store.legsOfBet(player.id, bet.id);
      if (rows.length === 0 || !rows.every((row) => row.status === 'void')) continue;

      const stake = Number(bet.stake) || 0;
      const kickoffs = bet.legs.map((leg) => Date.parse(leg?.kickoff)).filter((at) => Number.isFinite(at));
      const first = kickoffs.length > 0 ? Math.min(...kickoffs) : null;
      const arrivedAt = Math.max(...rows.map((row) => Number(row.indexedAt) || 0));
      list.push({
        nickname: player.nickname,
        betId: bet.id,
        status: String(bet.status ?? ''),
        stake,
        payout,
        // What the re-check on the phone will do: take back, or refund.
        takeBack: Math.max(0, payout - stake),
        refund: Math.max(0, stake - payout),
        firstKickoff: first === null ? null : new Date(first).toISOString(),
        arrivedAt: arrivedAt > 0 ? new Date(arrivedAt).toISOString() : null,
        lateByMin: first === null || arrivedAt === 0 ? null : Math.round((arrivedAt - first) / 60000),
        legs: bet.legs.length,
        ledger: rows.map((row) => row.status),
        // What the ranking paid for the ticket; it is not touched by a correction.
        xp: claims.get(bet.id) ?? null,
      });
    }
  }

  list.sort((a, b) => b.payout - a.payout);
  const scored = list.filter((ticket) => typeof ticket.xp === 'number');
  const total = (key) => list.reduce((sum, ticket) => sum + ticket[key], 0);

  return {
    players: players.length,
    capped: players.length >= limit,
    // Closed bets read, of which `tickets` are paid and fully annulled.
    scanned,
    tickets: list.length,
    accounts: new Set(list.map((ticket) => ticket.nickname)).size,
    stake: total('stake'),
    payout: total('payout'),
    takeBack: total('takeBack'),
    refund: total('refund'),
    xp: scored.reduce((sum, ticket) => sum + ticket.xp, 0),
    xpKnown: scored.length,
    list,
  };
}

/**
 * Read-only report of the tickets a phone paid after the referee annulled them.
 * Same ADMIN_TOKEN as the rest of the admin routes.
 */
async function adminArrivalPaid(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
  return respond(200, { ok: true, ...(await arrivalPaid(store)) }, origin);
}

async function adminLateSettled(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
  return respond(200, { ok: true, ...(await lateSettled(store)) }, origin);
}

/**
 * The GitHub schedule asks for a run every five minutes, but GitHub delivers
 * about one every seventy minutes (130 min was the worst gap measured from 6 to
 * 10 December 2026), so three hours without a ping is a real stop and a
 * quarter of an hour would cry wolf on every healthy install.
 */
const SCHEDULER_STALE_MS = 180 * 60 * 1000;
/**
 * Both paths sweep every few minutes, so twenty minutes without a sweep (or a
 * ping that asks for one) is a real stop of the feed, whatever the schedule did.
 */
const SWEEP_STALE_MS = 20 * 60 * 1000;
/** A sweep takes seconds; one still marked as running after five minutes died. */
const SWEEP_STUCK_MS = 5 * 60 * 1000;
/** The external cron runs every five minutes; a quarter of an hour without it is a fault. */
const CRON_STALE_MS = 15 * 60 * 1000;
/** The repair runs at most once an hour; two hours without one is a fault. */
const REPAIR_STALE_MS = 2 * 60 * 60 * 1000;

/**
 * The write guard's steps, in the words the status page shows: `tight` is where
 * discovery stops and the day's boards age twenty minutes, `throttle` where they
 * age thirty and the client is answered from the cache.
 */
const WRITE_STEP_NAME = { normal: 'normal', tight: 'apertado', throttle: 'limitado' };

/**
 * The scheduler's last signal and the last sweep's outcome, shared by the admin
 * panel and the public watchdog. A scheduler-triggered sweep is the fallback for
 * deployments that predate the dedicated ping row.
 *
 * Three signals live here on purpose. `stale` (and the HTTP code) measures the
 * feed: no sweep, and no ping asking for one, in the last twenty minutes. That
 * is the only failure a player notices, so it is what the dead-man's switch
 * watches. `schedulerStale` measures the GitHub schedule alone (`tick.yml`, its
 * backup, or a manual dispatch) and uses a three-hour window, because GitHub
 * delivers a five-minute cron about once every seventy minutes. `cronStale`
 * measures the external cron on its own five-minute rhythm. Keeping them apart
 * means a thin GitHub schedule does not paint every day red, and an external
 * cron that keeps sweeping still cannot hide that the GitHub side went quiet.
 *
 * A sweep that starts writes `running: true` before it fetches anything. If the
 * Worker dies mid-sweep that row never becomes `ok: false`, so a run still
 * marked as running after the scheduler window counts as a failed sweep too.
 */
async function schedulerState(store, now = Date.now()) {
  const [sweep, primaryPing, cronPing, repairedRaw] = await Promise.all([
    store.lastSweep().catch(() => null),
    store.lastSchedulerPing ? store.lastSchedulerPing('primary').catch(() => null) : null,
    store.lastSchedulerPing ? store.lastSchedulerPing('cron').catch(() => null) : null,
    store.getLeagueState ? store.getLeagueState('leagueRepairAt').catch(() => null) : null,
  ]);
  const repairedAt = Number(repairedRaw) || null;
  const trigger = sweep?.detail?.trigger;
  const schedulerAt = primaryPing ?? (trigger === 'scheduler' ? sweep.at : null);
  const cronAt = cronPing ?? (trigger === 'scheduler-cron' ? sweep.at : null);
  const detail = sweep?.detail && typeof sweep.detail === 'object' ? sweep.detail : null;
  const lastSweepRunning = detail?.running === true;
  const lastSweepStuck = lastSweepRunning && sweep != null && now - sweep.at > SWEEP_STUCK_MS;
  const lastSweepOk = lastSweepStuck ? false : detail ? detail.ok !== false : null;
  /** The freshest proof that the feed is still worked: a sweep, or a ping that asks for one. */
  const signalAt = sweep?.at ?? schedulerAt ?? cronAt;
  return {
    sweepStale: signalAt == null || now - signalAt >= SWEEP_STALE_MS,
    lastSweepAt: sweep?.at ?? null,
    lastSweepAgeMs: sweep ? Math.max(0, now - sweep.at) : null,
    lastSweepOk,
    lastRepairAt: repairedAt,
    lastRepairAgeMs: repairedAt == null ? null : Math.max(0, now - repairedAt),
    repairStale: repairedAt == null || now - repairedAt > REPAIR_STALE_MS,
    lastSweepError: typeof detail?.error === 'string' ? detail.error : null,
    lastSweepRunning,
    lastSweepStuck,
    sweepFailed: lastSweepOk === false,
    lastSchedulerAt: schedulerAt,
    schedulerAgeMs: schedulerAt == null ? null : Math.max(0, now - schedulerAt),
    schedulerStale: schedulerAt == null || now - schedulerAt > SCHEDULER_STALE_MS,
    lastCronAt: cronAt,
    cronAgeMs: cronAt == null ? null : Math.max(0, now - cronAt),
    cronStale: cronAt == null || now - cronAt > CRON_STALE_MS,
  };
}

/**
 * Public watchdog: 503 while nothing has swept the feed for twenty minutes, or
 * while the last sweep failed. The second condition is what makes a sweep that
 * runs but cannot reach the feed alert the dead-man's switch. A thin GitHub
 * schedule alone does not turn it red: `schedulerStale` reports that apart.
 */
async function schedulerStatus(store, origin) {
  const state = await schedulerState(store);
  // What the feed has written for today, in the same count the write guard
  // reads: the day's rows plus the live board's since the day opened. It is a
  // read-only number, for checking on a busy day whether the 85% step was hit.
  // `null` when the store cannot answer or the feed has never written.
  const spend =
    typeof store.feedSpend === 'function' ? await store.feedSpend(feedDayKey()).catch(() => null) : null;
  const feedWritesToday = spend ? spentNow(spend) : null;
  // `limitado` is the moment the day passed 85%: from there the client gets the
  // board from the cache, so it is the number to watch on a busy day.
  const feedWriteStep = feedWritesToday === null ? null : WRITE_STEP_NAME[writeGuard(feedWritesToday)];
  const healthy = !state.sweepStale && !state.sweepFailed;
  return respond(
    healthy ? 200 : 503,
    {
      ok: healthy,
      stale: state.sweepStale,
      sweepStale: state.sweepStale,
      schedulerStale: state.schedulerStale,
      sweepFailed: state.sweepFailed,
      lastSweepAt: state.lastSweepAt,
      lastSweepAgeMs: state.lastSweepAgeMs,
      lastSweepOk: state.lastSweepOk,
      lastSweepError: state.lastSweepError,
      lastSweepStuck: state.lastSweepStuck,
      lastSchedulerAt: state.lastSchedulerAt,
      schedulerAgeMs: state.schedulerAgeMs,
      lastCronAt: state.lastCronAt,
      cronAgeMs: state.cronAgeMs,
      cronStale: state.cronStale,
      feedWritesToday,
      feedWriteStep,
      feedTraffic: await sharedFeedTraffic(store),
      now: Date.now(),
    },
    origin,
  );
}

/**
 * Sweep on demand. The scheduler pings `/api/tick`; this route is for a human
 * or a checker holding the admin token. Safe to call as
 * often as wanted: every leg write is a compare-and-set on `pending`.
 */
async function adminSettle(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
  const result = await sweep(store, { now: Date.now(), push: options.push });
  try {
    await finalizeLeaguesAndNotify(store, Date.now(), options.push);
  } catch {
    /* ignore */
  }
  return respond(200, { ok: true, ...result }, origin);
}

/** Public (non-secret) admin view of an account row: no hashes, no payload. */
function adminPlayerRow(row) {
  let balance = null;
  let peak = null;
  try {
    const wallet = JSON.parse(row.payload ?? 'null')?.wallet;
    if (wallet) {
      balance = Number.isFinite(Number(wallet.balance)) ? Number(wallet.balance) : null;
      peak = Number.isFinite(Number(wallet.peak)) ? Number(wallet.peak) : null;
    }
  } catch {
    /* unreadable payload: leave the money fields empty */
  }
  return {
    id: row.id,
    nickname: row.nickname,
    division: Number(row.division) || 1,
    xp: Number(row.xp) || 0,
    weeklyXp: Number(row.weeklyXp) || 0,
    monthlyXp: Number(row.monthlyXp) || 0,
    // The tickets that counted for this week, the number the league gates on.
    weeklySettled: Number(row.weeklySettled) || 0,
    wins: Number(row.wins) || 0,
    settled: Number(row.settled) || 0,
    trophies: Number(row.trophies) || 0,
    prizePoints: Number(row.prizePoints) || 0,
    balance,
    peak,
    updatedAt: Number(row.updatedAt) || 0,
  };
}

function pageQuery(url) {
  const pageParam = Number(url.searchParams.get('page'));
  const sizeParam = Number(url.searchParams.get('size'));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;
  const size = Number.isFinite(sizeParam) && sizeParam >= 1 ? Math.min(50, Math.floor(sizeParam)) : 25;
  return { page, size };
}

/** Public admin view of one audit entry; `detail` is only included on request. */
function adminActionRow(row, withDetail = false) {
  return {
    id: row.id,
    at: Number(row.at) || 0,
    action: row.action,
    targetId: row.targetId ?? null,
    targetNickname: row.targetNickname ?? null,
    ok: Boolean(Number(row.ok ?? 1)),
    ...(withDetail ? { detail: row.detail ?? null } : {}),
  };
}

/** The audit entry for one admin write, with no token, PIN or payload inside. */
function auditRow(action, player, detail, ok = true) {
  return {
    id: crypto.randomUUID(),
    at: Date.now(),
    action,
    targetId: player?.id ?? null,
    targetNickname: player?.nickname ?? null,
    detail: detail ? JSON.stringify(detail) : null,
    ok,
  };
}

/** Whether the confirmation the admin typed matches the target's nickname. */
function confirmsPlayer(value, player) {
  const given = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const expected = String(player?.nicknameKey ?? player?.nickname ?? '').toLowerCase();
  return given.length > 0 && given === expected;
}

/**
 * Removes one player by nickname, for cleaning up test accounts. Authorised by
 * the same ADMIN_TOKEN as the sweep (header only), and gone from the ranking
 * immediately.
 */
async function adminDeletePlayer(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Pedido demasiado grande' }, origin);
  const nickname = typeof body.value?.nickname === 'string' ? body.value.nickname.trim() : '';
  if (!nickname) return respond(400, { error: 'Falta o nickname' }, origin);

  const player = await store.playerByNickname(nickname.toLowerCase());
  if (!player) return respond(404, { error: 'Jogador não encontrado' }, origin);
  if (!confirmsPlayer(body.value?.confirm, player)) {
    return respond(400, { error: 'Escreve o nickname para confirmar' }, origin);
  }

  const removed = await store.adminDeleteAccount(
    player.id,
    auditRow('delete-player', player, { nickname: player.nickname }),
  );
  if (!removed) return respond(409, { error: 'O jogador já não existe' }, origin);
  return respond(200, { ok: true, nickname: player.nickname }, origin);
}

/**
 * Resets one player's bank balance or peak to 100. The admin must type the
 * nickname to confirm, and every success is written to the audit trail.
 */
async function adminResetPlayer(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Pedido demasiado grande' }, origin);
  const id = typeof body.value?.id === 'string' ? body.value.id.trim() : '';
  const field = body.value?.field === 'peak' ? 'peak' : body.value?.field === 'bank' ? 'balance' : '';
  if (!id) return respond(400, { error: 'Falta o id' }, origin);
  if (!field) return respond(400, { error: 'Campo inválido' }, origin);

  const player = await store.accountById(id);
  if (!player) return respond(404, { error: 'Jogador não encontrado' }, origin);
  if (!confirmsPlayer(body.value?.confirm, player)) {
    return respond(400, { error: 'Escreve o nickname para confirmar' }, origin);
  }

  let payload;
  try {
    const parsed = JSON.parse(player.payload ?? 'null');
    if (!parsed || typeof parsed.wallet !== 'object' || parsed.wallet === null) {
      return respond(400, { error: 'Banca inválida' }, origin);
    }
    parsed.wallet[field] = 100;
    payload = JSON.stringify(parsed);
  } catch {
    return respond(400, { error: 'Banca inválida' }, origin);
  }

  const revision = Number(player.revision) || 0;
  const now = Date.now();
  const action = field === 'peak' ? 'reset-peak' : 'reset-bank';
  const saved = await store.adminResetWallet(
    id,
    payload,
    revision,
    now,
    auditRow(action, player, { field, value: 100 }),
  );
  if (!saved) return respond(409, { error: 'A banca mudou entretanto; tenta outra vez' }, origin);

  const updated = { ...player, payload, revision: revision + 1, updatedAt: now };
  return respond(200, { ok: true, player: adminPlayerRow(updated) }, origin);
}

/**
 * Deletes the caller's account and everything attached to it: every device
 * token and the bank itself. Any device can do this for the account it is
 * signed in to; nobody can delete someone else's.
 */
/**
 * A push subscription is an endpoint plus the two keys the browser generated.
 * Anything that does not look like one is refused, never stored: the endpoint is
 * the only address the referee will ever POST a result to.
 */
/**
 * The push services browsers actually use. The endpoint is a URL the Worker
 * POSTs to, so it is an allowlist and never "whatever the client sent":
 * otherwise the API would be a way to make the site fetch anyone's URL.
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
  'wns.windows.com',
];

function pushEndpointAllowed(endpoint) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') return false;
    return PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

function subscriptionOf(value) {
  const endpoint = typeof value?.endpoint === 'string' ? value.endpoint.trim() : '';
  const p256dh = typeof value?.keys?.p256dh === 'string' ? value.keys.p256dh.trim() : '';
  const auth = typeof value?.keys?.auth === 'string' ? value.keys.auth.trim() : '';
  if (!pushEndpointAllowed(endpoint)) return null;
  if (!/^[A-Za-z0-9_-]{80,200}$/.test(p256dh)) return null;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

/** The VAPID public key the browser subscribes with; public on purpose. */
/**
 * The heartbeat an external scheduler pings when nobody has the app open.
 * Public on purpose: a cron service has no way to keep `ADMIN_TOKEN` secret,
 * and the sweep is throttled to the same window the app itself uses, so there
 * is nothing to abuse and nothing to configure but the URL.
 */
async function tick(store, origin, options, source = 'primary') {
  let result = null;
  try {
    result = (await options.tick?.(source)) ?? null;
  } catch {
    /* the site is alive even when the sweep failed */
  }
  // Run league finalization (idempotent) and credit any accumulated prizes.
  try {
    await finalizeLeaguesAndNotify(store, Date.now(), options.push);
  } catch {
    /* finalization never breaks the tick */
  }
  // Promotion / relegation warnings: once per week, on the Sunday before the
  // Monday 00:00 close, so the phone still has about a day to act. The zones
  // and the places come from `computeLeagueWarnings`, which reads the same rule
  // as the week end.
  if (options.push) {
    try {
      const now = Date.now();
      // Inactive warning: once per week on Friday, for players without a
      // closed ticket at the bottom with a possible descent. It gives them the
      // weekend to close a ticket and leave inactivity before Sunday's warning.
      if (isInactiveWarningDay(now)) {
        const currentWeek = weekKeyOf(now);
        const last = await store.getLeagueState('lastInactiveWarningWeek');
        if (last !== currentWeek) {
          const warnings = (await computeLeagueWarnings(store, now)).filter(
            (w) => w.kind === 'relegation' && w.inactive && (Number(w.places) || 0) > 0,
          );
          if (warnings.length > 0) await notifyInactiveWarnings(store, warnings, options.push, { now });
          await store.setLeagueState('lastInactiveWarningWeek', currentWeek);
        }
      }
      if (isWarningDay(now)) {
        const currentWeek = weekKeyOf(now);
        // Its own mark: a warning from the old mid-week pass must not stop the
        // Sunday one from going out.
        const last = await store.getLeagueState('lastSundayWarningWeek');
        if (last !== currentWeek) {
          const warnings = await computeLeagueWarnings(store, now);
          if (warnings.length > 0) await notifyLeagueWarnings(store, warnings, options.push, { now });
          await store.setLeagueState('lastSundayWarningWeek', currentWeek);
        }
      }
    } catch {
      /* warnings never break the tick */
    }
  }
  // A tick returns `{ sweep, feed }`; a host that only sweeps returns the
  // sweep itself, so both shapes answer the same thing.
  const sweep = result && typeof result === 'object' && 'sweep' in result ? result.sweep : result;
  const feed = result && typeof result === 'object' ? (result.feed ?? null) : null;
  return respond(200, { ok: true, source, sweep, ...(feed ? { feed } : {}) }, origin);
}

async function pushSubscribe(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  const body = await readJson(request);
  if (body.tooLarge) return respond(413, { error: 'Pedido demasiado grande' }, origin);
  const subscription = subscriptionOf(body.value?.subscription ?? body.value);
  if (!subscription) return respond(400, { error: 'Subscrição inválida' }, origin);
  const lang = langOf(body.value?.lang ?? request);

  await store.savePushSub(account.id, { ...subscription, lang }, Date.now());
  return respond(201, { ok: true }, origin);
}

/**
 * How this account's notifications are doing, as the server saw them: how many
 * browsers are registered and how the last send ended. Read back on the account
 * screen, so a phone that stopped answering is visible instead of silent.
 */
async function pushStatus(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  const stats = (await store.pushSubStats?.(account.id)) ?? {
    devices: 0,
    lastAttemptAt: null,
    lastStatus: null,
    failures: 0,
  };
  return respond(200, stats, origin, { 'cache-control': 'no-store' });
}

/**
 * A rehearsal of the quiet night, for the phone that asks for it: `queue` keeps
 * a few sample notices exactly as a night would and sends nothing, `flush` sends
 * the one summary they add up to. Only the caller's own account is touched, so
 * this can never make another player's phone ring, and it waits for no clock:
 * the summary is the same code the first sweep after 08:00 runs.
 */
async function pushTest(request, store, origin, options) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  if (!options.push) return respond(503, { error: 'Avisos não configurados' }, origin);

  const body = await readJson(request);
  const step = body.value?.step === 'flush' ? 'flush' : 'queue';
  const now = Date.now();

  if (step === 'queue') {
    // A win, a loss and a multiple that lost a leg: the three lines the night's
    // summary knows how to write, all of them this account's — and all of them
    // marked as a rehearsal, so an 08:00 flush throws them away instead of
    // counting them as a night of results.
    const sample = `teste-${now}`;
    await queueForMorning(
      store,
      {
        test: true,
        closed: [
          { accountId: account.id, betId: `${sample}-ganho`, status: 'won', payout: 42 },
          { accountId: account.id, betId: `${sample}-perdido`, status: 'lost' },
        ],
        openVoids: [{ accountId: account.id, betId: `${sample}-odd`, odds: 3.4, cause: 'postponed' }],
      },
      now,
    );
    const rows = (await store.queuedPushes?.(500)) ?? [];
    const queued = rows.filter(
      (row) => row.accountId === account.id && String(row.kind).startsWith(TEST_KIND),
    ).length;
    return respond(200, { ok: true, step, queued }, origin);
  }

  // Only the samples: whatever this account really kept for the night is still
  // waiting for the morning.
  const result = await flushMorning(store, options.push, {
    now,
    fetch: options.fetch ?? fetch,
    accountId: account.id,
    tests: 'only',
  });
  return respond(200, { ok: true, step, ...result }, origin);
}

async function pushUnsubscribe(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);

  const fromQuery = new URL(request.url).searchParams.get('endpoint') ?? '';
  const body = await readJson(request);
  const endpoint = fromQuery || (typeof body.value?.endpoint === 'string' ? body.value.endpoint : '');
  if (!endpoint) return respond(400, { error: 'Falta o endpoint' }, origin);

  await store.deletePushSub(endpoint.trim(), account.id);
  return respond(204, undefined, origin);
}

/** Read-only proof that the scheduled sweep runs: last run and what it did. */
async function heartbeat(store, origin) {
  const last = await store.lastSweep();
  const confirmedAt = await store.lastConfirmed();
  return respond(
    200,
    {
      lastSweepAt: last?.at ?? null,
      lastSweepIso: last ? new Date(last.at).toISOString() : null,
      lastSweep: last?.detail ?? null,
      // When the feed last answered without a failure. The app warns on this
      // clock, not on the sweep's: a sweep that runs while the feed is down
      // must not make old results look fresh.
      lastConfirmedAt: confirmedAt ?? null,
      lastConfirmedIso: confirmedAt ? new Date(confirmedAt).toISOString() : null,
      now: Date.now(),
    },
    origin,
  );
}

async function deleteAccount(request, store, origin) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  await store.deleteAccount(account.id);
  return respond(204, undefined, origin);
}

/** Routes `/api/*`; anything else is not this API's business. */
/**
 * How many people hold an open ticket on each of the games on screen.
 *
 * Only a count leaves the server, and only once it reaches INTEREST_MIN: a
 * smaller number would name the player instead of the crowd. Only games that
 * have not kicked off yet count: a leg still open on a match already under way
 * — or long finished, waiting for the sweep — is not an active bet on a card a
 * player can still back. The answer is cacheable for a minute, so a card list
 * costs one query per minute.
 */
async function matchInterest(request, store, origin) {
  const raw = new URL(request.url).searchParams.get('ids') ?? '';
  const ids = [
    ...new Set(
      raw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => /^[A-Za-z0-9_-]{1,40}$/.test(id)),
    ),
  ].slice(0, INTEREST_MAX);
  if (ids.length === 0) return respond(400, { error: 'ids inválidos' }, origin);

  const rows = await store.matchInterest(ids, Date.now());
  const counts = {};
  for (const row of rows) {
    if (row.people >= INTEREST_MIN) counts[row.matchId] = row.people;
  }
  return respond(200, { at: Date.now(), counts }, origin, { 'cache-control': 'public, max-age=60' });
}

/** Week/month keys in Europe/Lisbon, used for league periods. */
function lisbonDateStr(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date(ms));
}
export function weekKeyOf(ms) {
  const s = lisbonDateStr(ms);
  const d = new Date(s + 'T00:00:00Z');
  const day = d.getUTCDay(); // 0 Sun .. 6 Sat
  const diff = day === 0 ? -6 : 1 - day;
  const monday = new Date(d.getTime() + diff * 86400000);
  return monday.toISOString().slice(0, 10);
}
export function monthKeyOf(ms) {
  return lisbonDateStr(ms).slice(0, 7);
}

/**
 * The day the week-end warning goes out: the Sunday before the Monday 00:00
 * close, so a player still has about a day to change the outcome.
 */
export function isWarningDay(ms) {
  return new Date(lisbonDateStr(ms) + 'T12:00:00Z').getUTCDay() === 0;
}

/**
 * The day the inactivity warning goes out: Friday, so an inactive player still
 * has the weekend to close a ticket and leave the descent before Sunday.
 */
export function isInactiveWarningDay(ms) {
  return new Date(lisbonDateStr(ms) + 'T12:00:00Z').getUTCDay() === 5;
}

/** The share of its XP a player keeps in the monthly table, by division. */
const divisionWeight = (division) => Math.max(0.1, 1 - ((Number(division) || 1) - 1) * 0.1);

/** The division each player would get from the current XP ranking. */
async function plannedDivisions(store) {
  const players = await store.leaderboard(100000);
  // leaderboard returns rows already sorted by XP desc; re-sort defensively.
  const sorted = [...players].sort(
    (a, b) => (Number(b.xp) || 0) - (Number(a.xp) || 0) || (Number(b.wins) || 0) - (Number(a.wins) || 0),
  );
  return sorted.map((row, index) => ({ id: row.id, division: Math.floor(index / 10) + 1 }));
}

/**
 * One-off assignment of divisions by the current global XP ranking: positions
 * 1-10 -> division 1, 11-20 -> division 2, and so on. New divisions are created
 * as needed (no fixed ceiling). Internal use (auto-assign on finalize): one
 * write per player and no audit.
 */
export async function assignDivisions(store) {
  const updates = await plannedDivisions(store);
  for (const update of updates) await store.setDivision(update.id, update.division);
  return { assigned: updates.length };
}

/**
 * Admin action: every division and its audit row commit in one batch, so the
 * ranking can never change without the record of who changed it.
 */
export async function assignDivisionsWithAudit(store) {
  const updates = await plannedDivisions(store);
  const audit = auditRow('assign-divisions', null, { assigned: updates.length });
  await store.adminAssignDivisions(updates, audit);
  return { assigned: updates.length };
}

const WEEKLY_PRIZES = { 1: [100, 50, 25], 2: [25, 12] };
const WEEKLY_DEFAULT_PRIZES = [12, 6];
function prizeForDivision(division, rank) {
  const table = WEEKLY_PRIZES[division] || WEEKLY_DEFAULT_PRIZES;
  return table[rank] || 0;
}

export async function finalizeWeek(store, weekKey) {
  const accounts = await store.allAccounts();
  const inWeek = accounts.filter((a) => a.weekKey === weekKey);
  const byDiv = new Map();
  for (const a of inWeek) {
    const d = Number(a.division) || 1;
    if (!byDiv.has(d)) byDiv.set(d, []);
    byDiv.get(d).push(a);
  }
  const allByDiv = new Map();
  for (const a of accounts) {
    const d = Number(a.division) || 1;
    if (!allByDiv.has(d)) allByDiv.set(d, []);
    allByDiv.get(d).push(a);
  }
  const recaps = [];
  const newDiv = new Map(inWeek.map((a) => [a.id, Number(a.division) || 1]));
  const prizeOf = new Map(inWeek.map((a) => [a.id, 0]));
  const trophyOf = new Map(inWeek.map((a) => [a.id, false]));
  const rankOf = new Map();
  const divisions = [...allByDiv.keys()].sort((a, b) => a - b);
  const lastDivision = divisions[divisions.length - 1] ?? 1;
  const profitWeek = weekKey >= XP_PROFIT_FROM_WEEK;
  const moves = divisionMoves(allByDiv, lastDivision, { profitWeek });
  for (const div of divisions) {
    const divAll = allByDiv.get(div);
    const weekPlayers = byDiv.get(div) || [];
    const ranking = [...weekPlayers].sort(
      (a, b) =>
        (Number(b.weeklyXp) || 0) - (Number(a.weeklyXp) || 0) ||
        (Number(b.wins) || 0) - (Number(a.wins) || 0) ||
        String(a.nickname).localeCompare(String(b.nickname)),
    );
    ranking.forEach((p, i) => rankOf.set(p.id, i + 1));
    const winnerCount = div === 1 ? 3 : 2;
    // From the profit week a negative XP is a real result: the best active
    // players of the division still take the places and the prizes. Before it,
    // only a player with positive XP could win anything.
    const prizeWinners = ranking
      .filter(
        (p) =>
          (Number(p.weeklySettled) || 0) >= 1 &&
          (profitWeek || (Number(p.weeklyXp) || 0) > 0),
      )
      .slice(0, winnerCount);
    const upPlaces = moves.get(div)?.up ?? 0;
    const downPlaces = moves.get(div)?.down ?? 0;
    const promotees =
      div > 1
        ? weeklyOrder(divAll)
            .filter((p) => profitWeek || weekXp(p) > 0)
            .slice(0, upPlaces)
        : [];
    const promoteIds = new Set(promotees.map((p) => p.id));
    const prizeIds = new Set(prizeWinners.map((p) => p.id));
    const demotees =
      downPlaces > 0
        ? weeklyBottomOrder(divAll)
            .filter((p) => !promoteIds.has(p.id) && !prizeIds.has(p.id))
            .slice(0, downPlaces)
        : [];
    const prizeMap = new Map();
    for (let i = 0; i < prizeWinners.length; i += 1) {
      prizeMap.set(prizeWinners[i].id, { pts: prizeForDivision(div, i), trophy: true });
    }
    const moveMap = new Map();
    for (const p of promotees) moveMap.set(p.id, div - 1);
    for (const p of demotees) if (!moveMap.has(p.id)) moveMap.set(p.id, div + 1);
    const touched = new Map();
    for (const p of [...prizeWinners, ...promotees, ...demotees]) touched.set(p.id, p);
    for (const p of touched.values()) {
      // Crash-safety: skip players already finalized for this week.
      if ((p.finalizedWeek ?? null) === weekKey) continue;
      const prize = prizeMap.get(p.id) ?? { pts: 0, trophy: false };
      const newDivision = moveMap.get(p.id) ?? (Number(p.division) || 1);
      // Single atomic write: prize + trophy + division + finalized marker.
      await store.finalizeWeekPlayer(p.id, prize.pts, prize.trophy ? 1 : 0, newDivision, weekKey);
      prizeOf.set(p.id, prize.pts);
      trophyOf.set(p.id, prize.trophy);
      newDiv.set(p.id, newDivision);
    }
  }
  for (const a of inWeek) {
    if ((Number(a.weeklySettled) || 0) < 1) continue;
    const recap = {
      accountId: a.id,
      nickname: a.nickname,
      weeklyXp: Number(a.weeklyXp) || 0,
      oldDivision: Number(a.division) || 1,
      newDivision: newDiv.get(a.id) ?? (Number(a.division) || 1),
      prizePoints: prizeOf.get(a.id) || 0,
      trophy: trophyOf.get(a.id) || false,
      rank: rankOf.get(a.id) ?? null,
    };
    // The close is kept on the account as well as pushed: a player who misses
    // the notification reads the same numbers later in the Conta tab. The list
    // is newest first, and a re-run of the same week replaces its own entry.
    const kept = weekRecapsOf(a.weekRecaps ?? a.lastRecap).filter((row) => row.week !== weekKey);
    const closes = [
      {
        week: weekKey,
        rank: recap.rank,
        weeklyXp: recap.weeklyXp,
        oldDivision: recap.oldDivision,
        newDivision: recap.newDivision,
        prizePoints: recap.prizePoints,
      },
      ...kept,
    ].slice(0, RECAP_WEEKS);
    await store.saveWeekRecaps?.(a.id, JSON.stringify(closes));
    recaps.push(recap);
  }
  for (const a of accounts) await store.resetWeekly(a.id);
  return { recaps };
}

export async function finalizeWeekIfNeeded(store, now) {
  const currentWeek = weekKeyOf(now);
  let last = await store.getLeagueState('lastFinalizedWeek');
  if (last === null) {
    await store.setLeagueState('lastFinalizedWeek', currentWeek);
    return { finalized: false, weeks: [], recaps: [] };
  }
  if (last === currentWeek) return { finalized: false, weeks: [], recaps: [] };
  // Catch up any missed weeks (capped to avoid a runaway ping).
  const MAX_CATCHUP = 4;
  const allRecaps = [];
  const finalizedWeeks = [];
  let finalizedAny = false;
  let iterations = 0;
  while (last !== currentWeek && iterations < MAX_CATCHUP) {
    iterations += 1;
    finalizedWeeks.push(last);
    const { recaps } = await finalizeWeek(store, last);
    allRecaps.push(...recaps);
    finalizedAny = true;
    const nextMs = Date.parse(last + 'T12:00:00Z') + 7 * 86400000;
    last = weekKeyOf(nextMs);
    await store.setLeagueState('lastFinalizedWeek', last);
  }
  // If still behind, jump to current to avoid permanent lag.
  if (last !== currentWeek) {
    await store.setLeagueState('lastFinalizedWeek', currentWeek);
  }
  return { finalized: finalizedAny, week: last, weeks: finalizedWeeks, recaps: allRecaps };
}

export async function finalizeMonth(store, monthKey) {
  const accounts = await store.allAccounts();
  const inMonth = accounts.filter((a) => a.monthKey === monthKey);
  const ranking = [...inMonth].sort(
    (a, b) =>
      (Number(b.monthlyXp) || 0) - (Number(a.monthlyXp) || 0) ||
      (Number(b.wins) || 0) - (Number(a.wins) || 0) ||
      String(a.nickname).localeCompare(String(b.nickname)),
  );
  const monthlyPrizes = [200, 100, 50];
  // Under the profit rule a month can end with every score negative: the top
  // three still win. December 2026 mixes both rules, so it keeps the old gate.
  const eligibleMonthly =
    monthKey >= XP_PROFIT_FROM_MONTH
      ? ranking
      : ranking.filter((p) => (Number(p.monthlyXp) || 0) > 0);
  for (let i = 0; i < Math.min(3, eligibleMonthly.length); i += 1) {
    const p = eligibleMonthly[i];
    if ((p.finalizedMonth ?? null) === monthKey) continue;
    // Single atomic write: prize + trophy + finalized marker.
    await store.finalizeMonthPlayer(p.id, monthlyPrizes[i], 1, monthKey);
  }
  for (const a of accounts) await store.resetMonthly(a.id);
}

export async function finalizeMonthIfNeeded(store, now) {
  const currentMonth = monthKeyOf(now);
  let last = await store.getLeagueState('lastFinalizedMonth');
  if (last === null) {
    await store.setLeagueState('lastFinalizedMonth', currentMonth);
    return { finalized: false, months: [] };
  }
  if (last === currentMonth) return { finalized: false, months: [] };
  const MAX_CATCHUP = 2;
  const finalizedMonths = [];
  let finalizedAny = false;
  let iterations = 0;
  while (last !== currentMonth && iterations < MAX_CATCHUP) {
    iterations += 1;
    finalizedMonths.push(last);
    await finalizeMonth(store, last);
    finalizedAny = true;
    const [y, m] = last.split('-').map(Number);
    const d = new Date(Date.UTC(y, m, 1)); // first day of next month
    last = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    await store.setLeagueState('lastFinalizedMonth', last);
  }
  if (last !== currentMonth) {
    await store.setLeagueState('lastFinalizedMonth', currentMonth);
  }
  return { finalized: finalizedAny, month: last, months: finalizedMonths };
}

const FINALIZE_LOCK_TTL_MS = 5 * 60 * 1000;

async function acquireFinalizeLock(store, now) {
  return store.tryAcquireLock('lock:finalize', String(now), FINALIZE_LOCK_TTL_MS);
}

async function releaseFinalizeLock(store, audit) {
  if (audit) {
    // The audit entry and the lock release commit together: a finalization that
    // gets this far can never be left without its record.
    await store.setLeagueStateWithAudit('lock:finalize', '0', audit);
    return;
  }
  await store.setLeagueState('lock:finalize', '0');
}

export async function finalizeLeagues(store, now, auditFactory) {
  // One-time: assign divisions by current XP ranking (guarded by marker).
  try {
    if ((await store.getLeagueState('divisionsAssignedV1')) !== '1') {
      await assignDivisions(store);
      await store.setLeagueState('divisionsAssignedV1', '1');
    }
  } catch {
    /* migration never breaks finalization */
  }
  if (!(await acquireFinalizeLock(store, now))) {
    return { recaps: [], locked: true };
  }
  let audit = null;
  try {
    const week = await finalizeWeekIfNeeded(store, now);
    let month;
    try {
      month = await finalizeMonthIfNeeded(store, now);
    } finally {
      // Built even when the month step throws, so a week that was already
      // finalized is still recorded by the lock release below.
      if (typeof auditFactory === 'function' && (week.finalized || month?.finalized)) {
        audit = auditFactory({ week, month, recaps: week.recaps || [] });
      }
    }
    return { week, month, recaps: week.recaps || [] };
  } finally {
    await releaseFinalizeLock(store, audit);
  }
}

/** Finalize leagues, credit prizes, and send the weekly recap. Best-effort. */
export async function finalizeLeaguesAndNotify(store, now, push) {
  const result = await finalizeLeagues(store, now);
  const weekFinalized = Boolean(result?.week?.finalized);
  const monthFinalized = Boolean(result?.month?.finalized);
  if (weekFinalized || monthFinalized) await creditAllPrizePoints(store);
  const recaps = Array.isArray(result?.recaps) ? result.recaps : [];
  if (weekFinalized && recaps.length > 0 && push) {
    await notifyWeeklyRecap(store, recaps, push, { now }).catch(() => undefined);
  }
  return result;
}

export async function creditAllPrizePoints(store) {
  const accounts = await store.allAccounts();
  for (const a of accounts) {
    const pts = Number(a.prizePoints) || 0;
    if (pts <= 0) continue;
    await store.creditPrizePoints(a.id, pts);
  }
}

function resetPayloadOf(payload) {
  if (typeof payload !== 'string' || payload.length === 0) return payload ?? null;
  try {
    const parsed = JSON.parse(payload);
    if (parsed?.wallet && typeof parsed.wallet === 'object') {
      parsed.wallet.balance = 100;
      return JSON.stringify(parsed);
    }
  } catch {
    /* keep the payload as it is */
  }
  return payload;
}

export async function resetLeagueMigration(store) {
  const done = await store.getLeagueState('resetV2Done');
  if (done === '1') return { skipped: true };
  const accounts = await store.allAccounts();
  const now = Date.now();
  // After the reset every XP and win is zero, so divisions follow nickname
  // order — the same result the old reset-then-assign sequence produced. The
  // comparison is code-unit order to match D1's `ORDER BY nickname ASC`
  // (localeCompare would reorder accented names differently).
  const ranked = [...accounts].sort((a, b) => {
    const an = String(a.nickname);
    const bn = String(b.nickname);
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
  const divisionOf = new Map(ranked.map((row, index) => [row.id, Math.floor(index / 10) + 1]));
  const updates = accounts.map((a) => ({
    id: a.id,
    division: divisionOf.get(a.id) || 1,
    payload: resetPayloadOf(a.payload),
    updatedAt: now,
  }));
  const audit = auditRow('reset-league', null, { accounts: updates.length });
  await store.adminResetLeague(updates, { resetV2Done: '1', divisionsAssignedV1: '1' }, audit);
  return { reset: updates.length };
}




const weekXp = (p) => Number(p.weeklyXp) || 0;
const weekWins = (p) => Number(p.wins) || 0;
const isWeekActive = (p) => (Number(p?.weeklySettled) || 0) >= 1;

/** Only a player who settled a ticket this week can move up. */
function weekActive(players) {
  return (Array.isArray(players) ? players : []).filter(isWeekActive);
}

function weekInactive(players) {
  return (Array.isArray(players) ? players : []).filter((p) => !isWeekActive(p));
}

const byWeeklyDisplay = (a, b) =>
  weekXp(b) - weekXp(a) || weekWins(b) - weekWins(a) || String(a.nickname).localeCompare(String(b.nickname));

/**
 * The promotion order of `finalizeWeek`: weekly XP down, wins down, nickname up.
 * The weekly rank on the screen is read from this order.
 */
export function weeklyOrder(players) {
  return weekActive(players).sort(byWeeklyDisplay);
}

/** The weekly list: active players first, inactive players at the bottom. */
export function weeklyDisplayOrder(players) {
  return [...weekActive(players).sort(byWeeklyDisplay), ...weekInactive(players).sort(byWeeklyDisplay)];
}

/**
 * The relegation order of `finalizeWeek`: inactive players are at the bottom,
 * then active players, both in reverse display order. The inverted nickname is
 * on purpose there, so the same players go down here as at the week end.
 */
function weeklyBottomOrder(players) {
  const bottom = (list) =>
    [...list].sort(
      (a, b) =>
        weekXp(a) - weekXp(b) || weekWins(a) - weekWins(b) || String(b.nickname).localeCompare(String(a.nickname)),
    );
  return [...bottom(weekInactive(players)), ...bottom(weekActive(players))];
}

/**
 * How many places move across each division boundary. Inactive players are at
 * the bottom and descend; they never promote. A division sends down at least
 * two places, or one for each inactive player when there are more than two.
 * The number is capped by the promotable players in the division below. A
 * division keeps the normal two promotion places, and gets one more for each
 * extra place that the division above sends down.
 */
export function divisionMoves(byDiv, lastDivision, options = {}) {
  const profitWeek = options.profitWeek !== false;
  const keys = [...byDiv.keys()]
    .map(Number)
    .filter((d) => Number.isFinite(d))
    .sort((a, b) => a - b);
  const last = Math.max(Number(lastDivision) || 1, ...keys);
  const listOf = (d) => (Array.isArray(byDiv.get(d)) ? byDiv.get(d) : []);
  const promotable = (d) =>
    listOf(d).filter((p) => isWeekActive(p) && (profitWeek || weekXp(p) > 0)).length;
  const moves = new Map();
  for (const d of keys) {
    const list = listOf(d);
    const upPlaces = d > 1 ? Math.max(2, moves.get(d - 1)?.down ?? 0) : 0;
    const up = Math.min(upPlaces, promotable(d));
    const inactive = list.filter((p) => !isWeekActive(p)).length;
    const base = d < last && list.length >= 10 ? Math.max(2, inactive) : 0;
    const down = Math.min(base, promotable(d + 1), Math.max(0, list.length - up));
    moves.set(d, { up, down });
  }
  return moves;
}

/**
 * How many places the week end moves in one division when no per-boundary move
 * table is given: the first division has nowhere to go up, the last division
 * has nowhere to go down, and a descent needs at least ten players.
 */
export function divisionPlaces(players, division, lastDivision, lowerPlayers = null, options = {}) {
  const div = Number(division) || 1;
  const last = Math.max(Number(lastDivision) || 1, div);
  const list = Array.isArray(players) ? players : [];
  const profitWeek = options.profitWeek !== false;
  const inactive = list.filter((p) => !isWeekActive(p)).length;
  const base = div < last && list.length >= 10 ? Math.max(2, inactive) : 0;
  const lower = Array.isArray(lowerPlayers) ? lowerPlayers : null;
  const cap = lower
    ? lower.filter((p) => isWeekActive(p) && (profitWeek || weekXp(p) > 0)).length
    : base;
  return {
    up: div > 1 ? 2 : 0,
    down: Math.min(base, cap),
  };
}

/**
 * The two cut lines of one division: the XP of the last place that goes up, and
 * the XP of the first place that stays. The orders and the number of places are
 * the ones `finalizeWeek` uses, so the screen and the week end cannot disagree.
 * `upIds` and `downIds` are the players those places move, and they stay on the
 * server (the response sends only the lines).
 */
export function divisionCuts(players, division, lastDivision, at = Date.now(), options = {}) {
  const div = Number(division) || 1;
  const list = Array.isArray(players) ? players : [];
  const profitWeek = options.profitWeek ?? usesProfitRule(at);
  const moves = options.moves instanceof Map ? options.moves : null;
  const places = moves
    ? { up: moves.get(div)?.up ?? 0, down: moves.get(div)?.down ?? 0 }
    : divisionPlaces(list, div, lastDivision, options.lowerPlayers, { profitWeek });
  const upPlaces = places.up;
  const downPlaces = places.down;
  // Before the profit week a winner needs weekly XP; from it, the best active
  // players go up even when the whole division is negative, as `finalizeWeek`.
  const winners = weeklyOrder(list)
    .filter((p) => profitWeek || weekXp(p) > 0)
    .slice(0, upPlaces);
  const winnerIds = new Set(winners.map((p) => p.id));
  const lastUp = winners[winners.length - 1] ?? null;
  const up = lastUp ? { places: winners.length, xp: weekXp(lastUp) } : null;
  const bottom = weeklyBottomOrder(list);
  const demotees = bottom.filter((p) => !winnerIds.has(p.id)).slice(0, downPlaces);
  // The bar is the best of the places that stay, not the worst of those that go.
  const lastSafe = downPlaces > 0 ? bottom[downPlaces] ?? null : null;
  const down =
    demotees.length > 0
      ? {
          places: demotees.length,
          xp: lastSafe ? weekXp(lastSafe) : Math.max(...demotees.map(weekXp)),
        }
      : null;
  return {
    division: div,
    players: list.length,
    up,
    down,
    upIds: winners.map((p) => p.id),
    downIds: demotees.map((p) => p.id),
  };
}

/**
 * Snapshot of who is in the promotion / relegation zone, so the player can be
 * warned while there is still time to change the outcome. The zones and the
 * places come from `divisionCuts`, the same rule the week end and the screen
 * use. `gap` is how many XP separate that player from the line: the margin
 * above the last promotion place, or the XP still missing to leave the descent.
 * Pure read: it writes nothing and never throws.
 */
export async function computeLeagueWarnings(store, now) {
  const accounts = await store.allAccounts();
  const byDiv = new Map();
  for (const a of accounts) {
    const d = Number(a.division) || 1;
    if (!byDiv.has(d)) byDiv.set(d, []);
    byDiv.get(d).push(a);
  }
  const lastDivision = Math.max(1, ...byDiv.keys());
  const profitWeek = usesProfitRule(now);
  const moves = divisionMoves(byDiv, lastDivision, { profitWeek });
  const warnings = [];
  for (const [div, players] of byDiv) {
    const zone = divisionCuts(players, div, lastDivision, now, { moves, profitWeek });
    const xpOf = new Map(players.map((p) => [p.id, Number(p.weeklyXp) || 0]));
    const byId = new Map(players.map((p) => [p.id, p]));
    for (const id of zone.upIds) {
      warnings.push({
        accountId: id,
        kind: 'promotion',
        division: div,
        gap: zone.up ? Math.max(0, (xpOf.get(id) || 0) - zone.up.xp) : 0,
      });
    }
    for (const id of zone.downIds) {
      const inactive = !isWeekActive(byId.get(id));
      warnings.push({
        accountId: id,
        kind: 'relegation',
        division: div,
        places: zone.down?.places ?? 0,
        inactive,
        gap: inactive || !zone.down ? 0 : Math.max(0, zone.down.xp - (xpOf.get(id) || 0)),
      });
    }
  }
  return warnings;
}

export async function handleApi(request, store, options = {}) {
  const lang = langOf(request);
  try {
    const response = await handleApiRoutes(request, store, options);
    return await localizeResponse(response, lang);
  } finally {
    await flushFeedMetrics(store, options);
  }
}

/** Rewrites a JSON error reply into the caller's language, keeping status and headers. */
async function localizeResponse(response, lang) {
  if (lang !== 'en' || response.body === null) return response;
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) return response;
  const text = await response.text();
  let body = text;
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.error === 'string') {
      data.error = translateError('en', data.error);
      body = JSON.stringify(data);
    }
  } catch {
    /* non-JSON body: leave it untouched */
  }
  return new Response(body || null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function handleApiRoutes(request, store, options = {}) {
  const origin = request.headers.get('origin');
  const path = new URL(request.url).pathname.replace(/^\/api/, '') || '/';
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    const allow = allowedOrigin(origin);
    if (!allow) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': allow,
        'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'access-control-allow-headers': 'authorization,content-type,x-betbet-lang',
        'access-control-max-age': '86400',
        vary: 'origin',
      },
    });
  }

  if (method === 'POST' && path === '/register') return register(request, store, origin, options);
  if (method === 'POST' && path === '/login') return login(request, store, origin);
  if (method === 'GET' && path === '/leaderboard') return leaderboard(request, store, origin);
  if (method === 'GET' && path.startsWith('/players/')) return playerCard(request, store, origin);
  if (method === 'GET' && path === '/chat') return chatMessages(request, store, origin);
  if (method === 'POST' && path === '/chat') return postChat(request, store, origin);
  if (method === 'DELETE' && path.startsWith('/chat/')) return deleteChat(request, store, origin, options);
  if (method === 'GET' && path === '/sync') return pull(request, store, origin);
  if (method === 'PUT' && path === '/sync') return push(request, store, origin, options);
  if (method === 'GET' && path === '/settlements') return settlements(request, store, origin, options);
  if (method === 'POST' && path === '/cashout/quote') return cashoutQuote(request, store, origin, options);
  if (method === 'POST' && path === '/cashout/confirm') return cashoutConfirm(request, store, origin, options);
  if (method === 'GET' && path === '/push/key') return respond(200, { key: options.push?.publicKey ?? '' }, origin);
  if (method === 'GET' && path === '/push/status') return pushStatus(request, store, origin);
  if (method === 'POST' && path === '/push/test') return pushTest(request, store, origin, options);
  if (method === 'POST' && path === '/push') return pushSubscribe(request, store, origin);
  if (method === 'DELETE' && path === '/push') return pushUnsubscribe(request, store, origin);
  if ((method === 'POST' || method === 'GET') && path === '/settle') return adminSettle(request, store, origin, options);
  if (method === 'GET' && path === '/heartbeat') return heartbeat(store, origin);
  if (method === 'GET' && path === '/scheduler/status') return schedulerStatus(store, origin);
  if (method === 'GET' && path === '/interest') return matchInterest(request, store, origin);
  if (method === 'GET' && path === '/tick') {
    // `?source=cron` marks the ping as the external cron's, so the watchdog
    // still notices a GitHub schedule that stopped. Anything else is GitHub:
    // tick.yml, its backup, or a manual dispatch — and those are the only
    // callers allowed to move the primary ping.
    //
    // Both paths ask for a token in a header: the repository is public, so a
    // sweep route without one is a tap anyone can open and spend the feed's
    // quota on. Each path has its own secret.
    const source = new URL(request.url).searchParams.get('source') === 'cron' ? 'cron' : 'primary';
    let authorised;
    if (source === 'cron') {
      authorised = cronAuthorised(request, options);
    } else {
      // Dedicated secret for the scheduler ping; falls back to ADMIN_TOKEN so a
      // deployment that has not been rotated yet keeps working.
      const expected = (typeof options.tickToken === 'string' && options.tickToken.trim().length > 0)
        ? options.tickToken
        : (typeof options.adminToken === 'string' ? options.adminToken : '');
      authorised = adminHeaderAuthorised(request, { adminToken: expected });
    }
    if (!authorised) return respond(401, { error: 'Sem autorização' }, origin);
    return tick(store, origin, options, source);
  }
  if (method === 'POST' && path === '/admin/assign-divisions') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const result = await assignDivisionsWithAudit(store);
    return respond(200, { ok: true, ...result }, origin);
  }
  if (method === 'POST' && path === '/admin/finalize') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const now = Date.now();
    const result = await finalizeLeagues(store, now, (finished) =>
      auditRow('finalize-league', null, {
        weeks: Array.isArray(finished.week?.weeks) ? finished.week.weeks : [],
        months: Array.isArray(finished.month?.months) ? finished.month.months : [],
        recaps: Array.isArray(finished.recaps) ? finished.recaps.length : 0,
      }),
    );
    const changed = Boolean(result?.week?.finalized || result?.month?.finalized);
    if (changed) await creditAllPrizePoints(store);
    const recaps = Array.isArray(result?.recaps) ? result.recaps : [];
    if (result?.week?.finalized && recaps.length > 0 && options.push) {
      try {
        const { notifyWeeklyRecap } = await import('./push.js');
        await notifyWeeklyRecap(store, recaps, options.push, { now });
      } catch {
        /* ignore */
      }
    }
    return respond(200, { ok: true, ...result }, origin);
  }
  if (method === 'POST' && path === '/admin/repair-league') return adminRepairLeague(request, store, origin, options);
  if (method === 'GET' && path === '/admin/league-over') return adminOverWeek(request, store, origin, options);
  if (method === 'GET' && path === '/admin/health') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const [health, scheduler, lastWeek, lastMonth, feedTraffic] = await Promise.all([
      store.adminHealth(),
      schedulerState(store),
      store.getLeagueState('lastFinalizedWeek').catch(() => null),
      store.getLeagueState('lastFinalizedMonth').catch(() => null),
      sharedFeedTraffic(store),
    ]);
    return respond(
      200,
      {
        ok: true,
        ...health,
        ...scheduler,
        feedTraffic,
        lastFinalizedWeek: lastWeek,
        lastFinalizedMonth: lastMonth,
      },
      origin,
    );
  }
  if (method === 'GET' && path === '/admin/players') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 40);
    const { page, size } = pageQuery(url);
    const { total, rows } = await store.adminListPlayers({ q, limit: size, offset: (page - 1) * size });
    return respond(200, { ok: true, total, page, size, players: rows.map(adminPlayerRow) }, origin);
  }
  if (method === 'GET' && path === '/admin/player') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const id = (new URL(request.url).searchParams.get('id') ?? '').trim();
    if (!id) return respond(400, { error: 'Falta o id' }, origin);
    const row = await store.accountById(id);
    if (!row) return respond(404, { error: 'Jogador não encontrado' }, origin);
    const stats = await store.adminPlayerStats(id);
    return respond(
      200,
      {
        ok: true,
        player: {
          ...adminPlayerRow(row),
          ...stats,
          weekKey: row.weekKey ?? null,
          monthKey: row.monthKey ?? null,
        },
      },
      origin,
    );
  }
  if (method === 'GET' && path === '/admin/actions') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const url = new URL(request.url);
    const { page, size } = pageQuery(url);
    const target = (url.searchParams.get('target') ?? '').trim().slice(0, 40);
    const action = (url.searchParams.get('action') ?? '').trim().slice(0, 40);
    const okParam = (url.searchParams.get('ok') ?? '').trim();
    const ok = okParam === '1' ? true : okParam === '0' ? false : undefined;
    const { total, rows } = await store.adminListActions({
      limit: size,
      offset: (page - 1) * size,
      target,
      action,
      ok,
    });
    return respond(
      200,
      { ok: true, total, page, size, actions: rows.map((row) => adminActionRow(row)) },
      origin,
    );
  }
  if (method === 'GET' && path === '/admin/action') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const id = (new URL(request.url).searchParams.get('id') ?? '').trim();
    if (!id) return respond(400, { error: 'Falta o id' }, origin);
    const row = await store.adminActionById(id);
    if (!row) return respond(404, { error: 'Ação não encontrada' }, origin);
    return respond(200, { ok: true, action: adminActionRow(row, true) }, origin);
  }
  if (method === 'POST' && path === '/admin/reset-league') {
    if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
    const result = await resetLeagueMigration(store);
    return respond(200, { ok: true, ...result }, origin);
  }
  if (method === 'POST' && path === '/admin/player/delete') {
    return adminDeletePlayer(request, store, origin, options);
  }
  if (method === 'POST' && path === '/admin/player/reset') {
    return adminResetPlayer(request, store, origin, options);
  }
  if (method === 'GET' && path === '/admin/late-settled') {
    return adminLateSettled(request, store, origin, options);
  }
  if (method === 'GET' && path === '/admin/arrival-paid') {
    return adminArrivalPaid(request, store, origin, options);
  }
  if (method === 'DELETE' && path === '/account') return deleteAccount(request, store, origin);
  return respond(404, { error: 'Rota desconhecida' }, origin);
}

/** In-memory store: the Vite dev server and the tests use it. */
export function memoryStore() {
  const accounts = new Map();
  const tokens = new Map();
      const attempts = new Map();
    const legs = new Map();
    const scored = new Map();
    const quotes = new Map();
    const cashouts = new Map();
    const localCashouts = new Map();
    const betTerms = new Map();
    const refusals = new Map();
    const pushSubs = new Map();
    const pushQueue = new Map();
    let pushSeq = 0;
    const chat = new Map();
    const leagueState = new Map();
    const adminActions = [];
    const feedTrafficByDay = new Map();
    const feedAlerts = [];
    const cardSnapshots = new Map();
    const cardSnapshotSync = new Map();
    const orderedAdminActions = () =>
      adminActions
        .map((row, index) => ({ row, index }))
        .sort((a, b) => b.row.at - a.row.at || b.index - a.index)
        .map((entry) => entry.row);
    let sweepState = null;
  let confirmedAt = null;
  let schedulerPingAt = null;
  let cronPingAt = null;
  const forgetAccount = (id) => {
    accounts.delete(id);
    for (const [hash, owner] of tokens) if (owner === id) tokens.delete(hash);
    for (const [key, leg] of legs) if (leg.accountId === id) legs.delete(key);
    for (const key of scored.keys()) if (key.startsWith(`${id}|`)) scored.delete(key);
    for (const key of quotes.keys()) if (key.startsWith(`${id}|`)) quotes.delete(key);
    for (const key of cashouts.keys()) if (key.startsWith(`${id}|`)) cashouts.delete(key);
    for (const key of localCashouts.keys()) if (key.startsWith(`${id}|`)) localCashouts.delete(key);
    for (const key of betTerms.keys()) if (key.startsWith(`${id}|`)) betTerms.delete(key);
    for (const key of refusals.keys()) if (key.startsWith(`${id}|`)) refusals.delete(key);
    for (const key of cardSnapshots.keys()) if (key.startsWith(`${id}|`)) cardSnapshots.delete(key);
    cardSnapshotSync.delete(id);
    for (const [endpoint, row] of pushSubs) if (row.accountId === id) pushSubs.delete(endpoint);
    for (const [seq, row] of pushQueue) if (row.accountId === id) pushQueue.delete(seq);
    for (const [key, message] of chat) if (message.accountId === id) chat.delete(key);
  };
  const legKey = (accountId, betId, matchId) => `${accountId}|${betId}|${matchId}`;
  const betKey = (accountId, betId) => `${accountId}|${betId}`;

  return {
    async ready() {},
    async createPlayer(row) {
      for (const other of accounts.values()) {
        if (other.nicknameKey === row.nicknameKey) return false;
      }
      accounts.set(row.id, { ...row });
      tokens.set(row.tokenHash, row.id);
      return true;
    },
    async playerByNickname(nicknameKey) {
      for (const row of accounts.values()) if (row.nicknameKey === nicknameKey) return row;
      return null;
    },
    async addScore(id, { xp, wins, settled }) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, {
        ...row,
        xp: Math.round(((Number(row.xp) || 0) + (Number(xp) || 0)) * 100) / 100,
        wins: (Number(row.wins) || 0) + wins,
                settled: (Number(row.settled) || 0) + settled,
      });
    },
    async recordLeagueXp(id, xp, now, settledInc = 1) {
      const row = accounts.get(id);
      if (!row) return;
      const wk = weekKeyOf(now);
      const mk = monthKeyOf(now);
      let weeklyXp = Number(row.weeklyXp) || 0;
      let monthlyXp = Number(row.monthlyXp) || 0;
      let weekKey = row.weekKey ?? null;
      let monthKey = row.monthKey ?? null;
      let weeklySettled = Number(row.weeklySettled) || 0;
      if (weekKey !== wk) { weeklyXp = 0; weeklySettled = 0; weekKey = wk; }
      if (monthKey !== mk) { monthlyXp = 0; monthKey = mk; }
      const weight = divisionWeight(row.division);
      weeklyXp = Math.round((weeklyXp + (Number(xp) || 0)) * 100) / 100;
      monthlyXp = Math.round((monthlyXp + (Number(xp) || 0) * weight) * 100) / 100;
      weeklySettled += settledInc;
      accounts.set(id, { ...row, weeklyXp, monthlyXp, weekKey, monthKey, weeklySettled });
    },
    async repairLeagueCounters(id, { weeklyXp, monthlyXp, weekKey, monthKey, weeklySettled }) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, { ...row, weeklyXp, monthlyXp, weekKey, monthKey, weeklySettled });
    },
    async setDivision(id, division) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, { ...row, division: Number(division) || 1 });
    },
    async saveWeekRecaps(id, closes) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, { ...row, weekRecaps: closes, lastRecap: null });
    },
    async finalizeWeekPlayer(id, prizePoints, trophies, division, weekKey) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, {
        ...row,
        prizePoints: (Number(row.prizePoints) || 0) + (Number(prizePoints) || 0),
        trophies: (Number(row.trophies) || 0) + (Number(trophies) || 0),
        division: Number(division) || (Number(row.division) || 1),
        finalizedWeek: weekKey,
      });
    },
    async finalizeMonthPlayer(id, prizePoints, trophies, monthKey) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, {
        ...row,
        prizePoints: (Number(row.prizePoints) || 0) + (Number(prizePoints) || 0),
        trophies: (Number(row.trophies) || 0) + (Number(trophies) || 0),
        finalizedMonth: monthKey,
      });
    },
    async resetWeekly(id) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, { ...row, weeklyXp: 0, weeklySettled: 0, weekKey: null });
    },
    async resetMonthly(id) {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, { ...row, monthlyXp: 0, monthKey: null });
    },
    async creditPrizePoints(id, points) {
      const row = accounts.get(id);
      if (!row) return;
      let payload = row.payload;
      if (typeof payload === 'string' && payload.length > 0) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed?.wallet && typeof parsed.wallet === 'object') {
            parsed.wallet.balance = (Number(parsed.wallet.balance) || 0) + points;
            payload = JSON.stringify(parsed);
          }
        } catch {
          /* keep payload */
        }
      }
      accounts.set(id, { ...row, payload, prizePoints: 0, revision: (Number(row.revision) || 0) + 1, updatedAt: Date.now() });
    },
    async resetLeagueAccount(id) {
      const row = accounts.get(id);
      if (!row) return;
      let payload = row.payload;
      if (typeof payload === 'string' && payload.length > 0) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed?.wallet && typeof parsed.wallet === 'object') {
            parsed.wallet.balance = 100;
            payload = JSON.stringify(parsed);
          }
        } catch {
          /* keep payload */
        }
      }
      for (const key of [...scored.keys()]) if (key.startsWith(`${id}|`)) scored.delete(key);
      accounts.set(id, {
        ...row,
        payload,
        xp: 0,
        wins: 0,
        settled: 0,
        weeklyXp: 0,
        monthlyXp: 0,
        weekKey: null,
        monthKey: null,
        weeklySettled: 0,
        finalizedWeek: null,
        finalizedMonth: null,
        trophies: 0,
        prizePoints: 0,
        lastRecap: null,
        weekRecaps: null,
        revision: (Number(row.revision) || 0) + 1,
        updatedAt: Date.now(),
      });
    },
    async nextPlacementDivision() {
      const counts = new Map();
      let maxDiv = 1;
      for (const row of accounts.values()) {
        if (typeof row.nickname !== 'string') continue;
        const d = Number(row.division) || 1;
        counts.set(d, (counts.get(d) || 0) + 1);
        if (d > maxDiv) maxDiv = d;
      }
      if ((counts.get(maxDiv) || 0) < 10) return maxDiv;
      return maxDiv + 1;
    },
    async getLeagueState(key) {
      return leagueState.get(key) ?? null;
    },
    async setLeagueState(key, value) {
      leagueState.set(key, value);
    },
    async setLeagueStateWithAudit(key, value, audit) {
      leagueState.set(key, value);
      adminActions.push({ ...audit });
    },
    async tryAcquireLock(key, value, ttlMs) {
      const now = Date.now();
      // The same reading as the D1 CAST: "1699999999999-ab12" holds its timestamp,
      // so a value with a random part expires like a plain one.
      const ts = Number.parseInt(String(leagueState.get(key) ?? '0'), 10) || 0;
      if (ts > 0 && now - ts < ttlMs) return false;
      leagueState.set(key, value);
      return true;
    },
    async allAccounts() {
      return [...accounts.values()].filter((r) => typeof r.nickname === 'string');
    },
    async divisionAccounts(division) {
      return [...accounts.values()].filter(
        (r) => typeof r.nickname === 'string' && (Number(r.division) || 1) === division,
      );
    },
    async adminListPlayers({ q, limit, offset }) {
      const needle = String(q ?? '').toLowerCase();
      const rows = [...accounts.values()]
        .filter(
          (r) =>
            typeof r.nickname === 'string' &&
            (needle === '' || String(r.nicknameKey ?? '').includes(needle)),
        )
        .sort(
          (a, b) =>
            (b.xp ?? 0) - (a.xp ?? 0) || String(a.nickname).localeCompare(String(b.nickname)),
        );
      return { total: rows.length, rows: rows.slice(offset, offset + limit) };
    },
    async adminPlayerStats(id) {
      let tokenCount = 0;
      for (const owner of tokens.values()) if (owner === id) tokenCount += 1;
      let subscriptions = 0;
      for (const row of pushSubs.values()) if (row.accountId === id) subscriptions += 1;
      let pendingLegs = 0;
      for (const leg of legs.values()) if (leg.accountId === id && leg.status === 'pending') pendingLegs += 1;
      let scoredBets = 0;
      for (const key of scored.keys()) if (key.startsWith(`${id}|`)) scoredBets += 1;
      return { tokens: tokenCount, subscriptions, pendingLegs, scoredBets };
    },
    async adminHealth() {
      let openLegs = 0;
      for (const leg of legs.values()) if (leg.status === 'pending') openLegs += 1;
      let failedPushes = 0;
      for (const row of pushSubs.values()) if ((Number(row.failures) || 0) >= 2) failedPushes += 1;
      const orphans = { bet_legs: 0, scored_bets: 0, tokens: 0, push_subs: 0, push_queue: 0, chat_messages: 0 };
      for (const leg of legs.values()) if (!accounts.has(leg.accountId)) orphans.bet_legs += 1;
      for (const key of scored.keys()) if (!accounts.has(key.split('|')[0])) orphans.scored_bets += 1;
      for (const owner of tokens.values()) if (!accounts.has(owner)) orphans.tokens += 1;
      for (const row of pushSubs.values()) if (!accounts.has(row.accountId)) orphans.push_subs += 1;
      for (const row of pushQueue.values()) if (!accounts.has(row.accountId)) orphans.push_queue += 1;
      for (const message of chat.values()) if (!accounts.has(message.accountId)) orphans.chat_messages += 1;
      return {
        players: [...accounts.values()].filter((r) => typeof r.nickname === 'string').length,
        openLegs,
        subscriptions: pushSubs.size,
        pendingPushes: pushQueue.size,
        failedPushes,
        orphans,
      };
    },
    async adminRecordAction(row) {
      adminActions.push({ ...row });
    },
    async adminListActions({ limit, offset, target = '', action = '', ok }) {
      const actionNeedle = String(action).toLowerCase();
      const ordered = orderedAdminActions().filter((row) => {
        if (target && row.targetId !== target && row.targetNickname !== target) return false;
        if (actionNeedle && !String(row.action ?? '').toLowerCase().includes(actionNeedle)) return false;
        if (ok !== undefined && Boolean(Number(row.ok ?? 1)) !== ok) return false;
        return true;
      });
      return { total: ordered.length, rows: ordered.slice(offset, offset + limit) };
    },
    async adminActionById(id) {
      return adminActions.find((row) => row.id === id) ?? null;
    },

    async leaderboard(limit) {
      return [...accounts.values()]
        .filter((row) => typeof row.nickname === 'string')
        .sort(
          (a, b) =>
            (b.xp ?? 0) - (a.xp ?? 0) ||
            (b.wins ?? 0) - (a.wins ?? 0) ||
            String(a.nickname).localeCompare(String(b.nickname)),
        )
        .slice(0, limit);
    },
    async playerCount() {
      return [...accounts.values()].filter((row) => typeof row.nickname === 'string').length;
    },
    async setLegFingerprint(id, fingerprint) {
      const row = accounts.get(id);
      if (row) accounts.set(id, { ...row, legFingerprint: fingerprint });
    },
    async accountByToken(tokenHash) {
      const id = tokens.get(tokenHash);
      return id ? accounts.get(id) ?? null : null;
    },
    async accountById(id) {
      return accounts.get(id) ?? null;
    },
    async addToken(tokenHash, accountId) {
      tokens.set(tokenHash, accountId);
    },
    async replacePayload(id, payload, baseRevision, updatedAt) {
      const row = accounts.get(id);
      if (!row || row.revision !== baseRevision) return false;
      accounts.set(id, { ...row, payload, revision: baseRevision + 1, updatedAt });
      return true;
    },
    async bumpAttempt(bucket, windowMs, now) {
      const row = attempts.get(bucket);
      const fresh = !row || row.expiresAt <= now;
      const next = { count: fresh ? 1 : row.count + 1, expiresAt: fresh ? now + windowMs : row.expiresAt };
      attempts.set(bucket, next);
      return next;
    },
    async deleteAccount(id) {
      forgetAccount(id);
    },
    async adminDeleteAccount(id, audit) {
      if (!accounts.has(id)) return false;
      forgetAccount(id);
      if (audit) adminActions.push({ ...audit });
      return true;
    },
    async adminResetWallet(id, payload, baseRevision, updatedAt, audit) {
      const row = accounts.get(id);
      if (!row || row.revision !== baseRevision) return false;
      accounts.set(id, { ...row, payload, revision: baseRevision + 1, updatedAt });
      if (audit) adminActions.push({ ...audit });
      return true;
    },
    async adminAssignDivisions(updates, audit) {
      for (const update of updates) {
        const row = accounts.get(update.id);
        if (!row) continue;
        accounts.set(update.id, { ...row, division: update.division });
      }
      if (audit) adminActions.push({ ...audit });
      return updates.length;
    },
    async adminResetLeague(updates, markers, audit) {
      for (const update of updates) {
        const row = accounts.get(update.id);
        if (!row) continue;
        accounts.set(update.id, {
          ...row,
          payload: update.payload,
          xp: 0,
          wins: 0,
          settled: 0,
          division: update.division,
          weeklyXp: 0,
          monthlyXp: 0,
          weekKey: null,
          monthKey: null,
          weeklySettled: 0,
          finalizedWeek: null,
          finalizedMonth: null,
          trophies: 0,
          prizePoints: 0,
          revision: (Number(row.revision) || 0) + 1,
          updatedAt: update.updatedAt,
        });
      }
      // A reset also forgets the closed-ticket claims: the profit rule sums the
      // claims of the window, so claims from before the reset must not return.
      for (const update of updates) {
        for (const key of [...scored.keys()]) if (key.startsWith(`${update.id}|`)) scored.delete(key);
      }
      for (const [key, value] of Object.entries(markers)) leagueState.set(key, value);
      if (audit) adminActions.push({ ...audit });
      return updates.length;
    },
    async chatAdd({ id, accountId, nickname, body, at }, keep = CHAT_KEEP) {
      chat.set(id, { id, accountId, nickname, body, at });
      if (chat.size <= keep) return;
      const ordered = [...chat.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
      for (const row of ordered.slice(keep)) chat.delete(row.id);
    },
    async chatSince(since, limit) {
      return [...chat.values()]
        .filter((message) => message.at > (Number(since) || 0))
        .sort((a, b) => a.at - b.at)
        .slice(-Math.max(1, Number(limit) || CHAT_PAGE))
        .map(({ id, nickname, body, at }) => ({ id, nickname, body, at }));
    },
    async chatDelete(id) {
      chat.delete(id);
    },
    async chatCount() {
      return chat.size;
    },
    async savePushSub(accountId, sub, now) {
      const row = pushSubs.get(sub.endpoint);
      pushSubs.set(sub.endpoint, {
        ...sub,
        lang: sub.lang === 'en' ? 'en' : 'pt',
        accountId,
        createdAt: now,
        // Registering again is not a delivery attempt: what the phone is owed is
        // the history of sends, which an upsert must not wipe.
        lastAttemptAt: row?.lastAttemptAt ?? null,
        lastStatus: row?.lastStatus ?? null,
        failures: row?.failures ?? 0,
      });
    },
    async pushSubsFor(accountId) {
      return [...pushSubs.values()]
        .filter((row) => row.accountId === accountId)
        .slice(0, 10)
        .map(({ endpoint, p256dh, auth, lang }) => ({ endpoint, p256dh, auth, lang: lang === 'en' ? 'en' : 'pt' }));
    },
    async deletePushSub(endpoint, accountId) {
      const row = pushSubs.get(endpoint);
      if (row && row.accountId === accountId) pushSubs.delete(endpoint);
    },
    async notePushDelivery(endpoint, accountId, status, now) {
      const row = pushSubs.get(endpoint);
      if (!row || row.accountId !== accountId) return;
      pushSubs.set(endpoint, {
        ...row,
        lastAttemptAt: now,
        lastStatus: status,
        failures: status === 'sent' ? 0 : (Number(row.failures) || 0) + 1,
      });
    },
    async pushSubStats(accountId) {
      const rows = [...pushSubs.values()].filter((row) => row.accountId === accountId);
      let lastAttemptAt = null;
      let lastStatus = null;
      let failures = 0;
      for (const row of rows) {
        // The newest attempt is the one the screen talks about; the worst run of
        // failures says whether a phone has quietly stopped answering.
        if (row.lastAttemptAt && (lastAttemptAt === null || row.lastAttemptAt > lastAttemptAt)) {
          lastAttemptAt = row.lastAttemptAt;
          lastStatus = row.lastStatus ?? null;
        }
        failures = Math.max(failures, Number(row.failures) || 0);
      }
      return { devices: rows.length, lastAttemptAt, lastStatus, failures };
    },
    async queuePush(accountId, kind, data, at) {
      pushSeq += 1;
      pushQueue.set(pushSeq, { id: pushSeq, accountId, kind, data, at, attempts: 0 });
    },
    async queuedPushes(limit) {
      return [...pushQueue.values()]
        .sort((a, b) => a.at - b.at || a.id - b.id)
        .slice(0, Math.max(1, Number(limit) || 300))
        .map((row) => ({ ...row, attempts: Number(row.attempts) || 0 }));
    },
    async bumpQueuedPushes(ids) {
      for (const id of ids ?? []) {
        const row = pushQueue.get(id);
        if (row) pushQueue.set(id, { ...row, attempts: (Number(row.attempts) || 0) + 1 });
      }
    },
    async clearQueuedPushes(ids) {
      for (const id of ids ?? []) pushQueue.delete(id);
    },
    async markSweep(at, detail) {
      sweepState = { at, detail };
    },
    async lastSweep() {
      return sweepState;
    },
    async markSchedulerPing(at, source = 'primary') {
      if (source === 'cron') cronPingAt = at;
      else schedulerPingAt = at;
    },
    async lastSchedulerPing(source = 'primary') {
      return source === 'cron' ? cronPingAt : schedulerPingAt;
    },
    async markConfirmed(at) {
      confirmedAt = at;
    },
    async lastConfirmed() {
      return confirmedAt;
    },
    async addFeedTraffic(day, delta) {
      const row = feedTrafficByDay.get(day) ?? { day, routes: {}, providers: {} };
      for (const key of METRIC_KEYS) {
        row[key] = (Number(row[key]) || 0) + Math.max(0, Number(delta?.[key]) || 0);
      }
      for (const [key, value] of Object.entries(delta?.routes ?? {})) {
        row.routes[key] = (Number(row.routes[key]) || 0) + Math.max(0, Number(value) || 0);
      }
      for (const [key, value] of Object.entries(delta?.providers ?? {})) {
        row.providers[key] = (Number(row.providers[key]) || 0) + Math.max(0, Number(value) || 0);
      }
      row.updatedAt = Date.now();
      feedTrafficByDay.set(day, row);
      return { ...row, routes: { ...row.routes }, providers: { ...row.providers } };
    },
    async feedTraffic(day) {
      const row = feedTrafficByDay.get(day);
      return row ? { ...row, routes: { ...row.routes }, providers: { ...row.providers } } : null;
    },
    async addFeedAlert(day, alert, now = Date.now()) {
      const kind = String(alert?.kind ?? 'traffic');
      const recent = [...feedAlerts].reverse().find((row) => row.day === day && row.kind === kind);
      if (recent && now - recent.at < FEED_ALERT_WINDOW_MS) return;
      feedAlerts.push({ day, at: now, kind, detail: alert?.detail ?? {} });
      if (feedAlerts.length > 50) feedAlerts.splice(0, feedAlerts.length - 50);
    },
    async listFeedAlerts(limit = 10) {
      return feedAlerts.slice(-Math.max(1, Number(limit) || 10)).reverse();
    },
    async cardSnapshotsSaved(accountId) {
      return cardSnapshotSync.has(accountId);
    },
    async saveCardSnapshots(accountId, snapshots, now) {
      for (const snapshot of (Array.isArray(snapshots) ? snapshots : []).slice(0, MAX_BETS)) {
        const key = betKey(accountId, snapshot.id);
        if (cardSnapshots.has(key)) continue;
        cardSnapshots.set(key, {
          ...snapshot,
          legs: (Array.isArray(snapshot.legs) ? snapshot.legs : []).map((leg) => ({ ...leg })),
        });
      }
      cardSnapshotSync.set(accountId, now);
    },
    async cardSnapshots(accountId) {
      const prefix = `${accountId}|`;
      const out = [];
      for (const [key, snapshot] of cardSnapshots) {
        if (!key.startsWith(prefix)) continue;
        out.push({ ...snapshot, legs: snapshot.legs.map((leg) => ({ ...leg })) });
      }
      return out;
    },
    async updateCardSnapshot(accountId, snapshot) {
      const key = betKey(accountId, snapshot?.id);
      const current = cardSnapshots.get(key);
      if (!current || current.status !== 'pending' || snapshot.status === 'pending') return false;
      cardSnapshots.set(key, {
        ...current,
        status: snapshot.status,
        payout: snapshot.payout,
        settledAt: snapshot.settledAt,
        finalScore: snapshot.finalScore,
        legs: (snapshot.legs ?? current.legs).map((leg) => ({ ...leg })),
      });
      return true;
    },
    // Legs are only ever added: the row keeps the moment it first arrived, which
    // is what the ranking later compares with the real kick-off.
    async syncLegs(accountId, indexed, now) {
      const added = [];
      for (const leg of indexed.slice(0, SWEEP.legs)) {
        const key = legKey(accountId, leg.betId, leg.matchId);
        if (legs.has(key)) continue;
        legs.set(key, { accountId, ...leg, status: 'pending', score: null, settledAt: null, indexedAt: now, placedAt: Number(leg.placedAt) || 0 });
        added.push(leg);
      }
      return added;
    },
    async dueLegGroups(cutoff, limit) {
      const groups = new Map();
      for (const leg of legs.values()) {
        if (leg.status !== 'pending' || leg.kickoff > cutoff) continue;
        const key = `${leg.league}|${leg.day}`;
        const group = groups.get(key) ?? { league: leg.league, day: leg.day, first: leg.kickoff };
        group.first = Math.min(group.first, leg.kickoff);
        groups.set(key, group);
      }
      return [...groups.values()]
        .sort((a, b) => a.first - b.first)
        .slice(0, limit)
        .map(({ league, day }) => ({ league, day }));
    },
    async dueKickoffs(from, to, limit) {
      const due = new Map();
      for (const leg of legs.values()) {
        if (leg.status !== 'pending' || leg.kickoff < from || leg.kickoff > to || leg.kickoffWarnedAt) continue;
        const key = betKey(leg.accountId, leg.betId);
        const row = due.get(key);
        if (!row || leg.kickoff < row.kickoff) {
          due.set(key, { accountId: leg.accountId, betId: leg.betId, kickoff: leg.kickoff });
        }
      }
      return [...due.values()]
        .sort((a, b) => a.kickoff - b.kickoff)
        .slice(0, Math.max(1, Number(limit) || 50));
    },
    async markKickoffWarned(accountId, betId, now) {
      let marked = false;
      for (const [key, leg] of legs) {
        if (leg.accountId !== accountId || leg.betId !== betId || leg.kickoffWarnedAt) continue;
        legs.set(key, { ...leg, kickoffWarnedAt: now });
        marked = true;
      }
      return marked;
    },
    async pendingLegsFor(league, day, cutoff, limit) {
      return [...legs.values()]
        .filter((leg) => leg.status === 'pending' && leg.league === league && leg.day === day && leg.kickoff <= cutoff)
        .slice(0, limit)
        .map(({ accountId, betId, matchId, market, kickoff, indexedAt, placedAt }) => ({
          accountId,
          betId,
          matchId,
          market,
          kickoff,
          indexedAt: indexedAt ?? 0,
          placedAt: placedAt ?? 0,
        }));
    },
    async matchInterest(ids, now) {
      const wanted = new Set(ids);
      const people = new Map();
      for (const leg of legs.values()) {
        if (leg.status !== 'pending' || !wanted.has(leg.matchId) || leg.kickoff <= now) continue;
        const crowd = people.get(leg.matchId) ?? new Set();
        crowd.add(leg.accountId);
        people.set(leg.matchId, crowd);
      }
      return [...people].map(([matchId, crowd]) => ({ matchId, people: crowd.size }));
    },
    async settleLeg({ accountId, betId, matchId, status, score, now, realKickoff, reason }) {
      const leg = legs.get(legKey(accountId, betId, matchId));
      if (!leg || leg.status !== 'pending') return false;
      legs.set(legKey(accountId, betId, matchId), {
        ...leg,
        status,
        score,
        settledAt: now,
        realKickoff,
        reason: reason ?? null,
      });
      return true;
    },
    // Bets with a leg placed once its match had started, judged by the clocks
    // the rows carry: the app's record of the bet, or the arrival for the rows
    // indexed before that record was kept.
    async lateTickets(grace, limit) {
      const out = new Map();
      for (const leg of legs.values()) {
        if (leg.status !== 'pending') continue;
        const placed = leg.placedAt || leg.indexedAt;
        if (!(placed > leg.kickoff + grace)) continue;
        out.set(betKey(leg.accountId, leg.betId), { accountId: leg.accountId, betId: leg.betId });
        if (out.size >= limit) break;
      }
      return [...out.values()];
    },
    // Legs that only reached the server after their own match had started: what
    // the push could not decide while the feed was down. Newest first, so a sweep
    // with a group budget still looks at the matches being played now.
    async lateArrivals(grace, limit) {
      return [...legs.values()]
        .filter((leg) => leg.status === 'pending' && (leg.indexedAt ?? 0) > leg.kickoff + grace)
        .sort((a, b) => b.indexedAt - a.indexedAt)
        .slice(0, limit)
        .map(({ accountId, betId, matchId, league, day, kickoff, indexedAt, placedAt }) => ({
          accountId,
          betId,
          matchId,
          league,
          day,
          kickoff,
          indexedAt: indexedAt ?? 0,
          placedAt: placedAt ?? 0,
        }));
    },
    // Annuls every leg of one ticket, so the whole bet is refunded instead of
    // paying with the selections that had not started yet.
    async voidBet(accountId, betId, now, reason) {
      let changed = 0;
      for (const [key, leg] of legs) {
        if (leg.accountId !== accountId || leg.betId !== betId || leg.status !== 'pending') continue;
        legs.set(key, { ...leg, status: 'void', score: null, settledAt: now, realKickoff: null, reason: reason ?? null });
        changed += 1;
      }
      return changed;
    },
    async expireLegs(cutoff, now) {
      const expired = [];
      for (const [key, leg] of legs) {
        if (leg.status !== 'pending' || leg.kickoff > cutoff) continue;
        legs.set(key, { ...leg, status: 'void', score: null, settledAt: now, realKickoff: null, reason: 'expired' });
        expired.push({ accountId: leg.accountId, betId: leg.betId });
      }
      return expired;
    },
    async legsOfBet(accountId, betId) {
      return [...legs.values()]
        .filter((leg) => leg.accountId === accountId && leg.betId === betId)
        .map((leg) => ({
          matchId: leg.matchId,
          status: leg.status,
          // The fallback in closeTicket reads this when the scoreboard had no
          // real kick-off: a row without it cannot prove the bet was on time.
          kickoff: leg.kickoff ?? 0,
          realKickoff: leg.realKickoff ?? null,
          indexedAt: leg.indexedAt ?? 0,
          placedAt: leg.placedAt ?? 0,
          reason: leg.reason ?? null,
        }));
    },
    async legsOfAccount(accountId) {
      return [...legs.values()]
        .filter((leg) => leg.accountId === accountId)
        .map((leg) => ({
          betId: leg.betId,
          matchId: leg.matchId,
          status: leg.status,
          score: leg.score ?? null,
          settledAt: leg.settledAt ?? null,
          reason: leg.reason ?? null,
        }));
    },
    async claimTicket(accountId, betId, now) {
      const key = betKey(accountId, betId);
      if (scored.has(key)) return false;
      for (const leg of legs.values()) {
        if (leg.accountId === accountId && leg.betId === betId && leg.status === 'pending') return false;
      }
      scored.set(key, { at: now, xp: 0 });
      return true;
    },
    async setClaimScore(accountId, betId, xp) {
      const claim = scored.get(betKey(accountId, betId));
      if (claim) claim.xp = Number(xp) || 0;
    },
    async setQuote(accountId, betId, quote) {
      quotes.set(betKey(accountId, betId), { ...quote });
    },
    async getQuote(accountId, betId) {
      const quote = quotes.get(betKey(accountId, betId));
      return quote ? { ...quote } : null;
    },
    async deleteQuote(accountId, betId) {
      quotes.delete(betKey(accountId, betId));
    },
    async cashoutRecord(accountId, betId) {
      const row = cashouts.get(betKey(accountId, betId));
      return row ? { ...row } : null;
    },
    async rememberLocalCashouts(accountId, betIds, now) {
      for (const betId of betIds.slice(0, MAX_BETS)) {
        const key = betKey(accountId, betId);
        if (cashouts.has(key) || localCashouts.has(key)) continue;
        localCashouts.set(key, { betId, at: now });
      }
    },
    async localCashout(accountId, betId) {
      return localCashouts.has(betKey(accountId, betId));
    },
    async localCashoutIds(accountId) {
      const prefix = `${accountId}|`;
      return [...localCashouts.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    },
    async rememberBetTerms(accountId, terms, now) {
      for (const term of terms) {
        const key = betKey(accountId, term.betId);
        if (betTerms.has(key)) continue;
        betTerms.set(key, { ...term, legs: term.legs.map((leg) => ({ ...leg })), at: now });
      }
    },
    async betTerms(accountId, betId) {
      const row = betTerms.get(betKey(accountId, betId));
      return row ? { ...row, legs: row.legs.map((leg) => ({ ...leg })) } : null;
    },
    async betTermIds(accountId) {
      const prefix = `${accountId}|`;
      return [...betTerms.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    },
    async betTermsList(accountId) {
      const prefix = `${accountId}|`;
      const out = [];
      for (const [key, term] of betTerms) {
        if (key.startsWith(prefix)) out.push({ ...term, legs: term.legs.map((leg) => ({ ...leg })) });
      }
      return out;
    },
    async refuseBetTerms(accountId, betIds, now) {
      for (const betId of betIds) {
        const key = betKey(accountId, betId);
        if (refusals.has(key)) continue;
        refusals.set(key, { betId, at: now });
      }
    },
    async refusedBetIds(accountId) {
      const prefix = `${accountId}|`;
      return [...refusals.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    },
    async bankOf(accountId) {
      const prefix = `${accountId}|`;
      const terms = [];
      for (const [key, term] of betTerms) if (key.startsWith(prefix)) terms.push(term);
      const cashed = [];
      for (const [key, row] of cashouts) if (key.startsWith(prefix)) cashed.push(row);
      const local = new Set();
      for (const key of localCashouts.keys()) if (key.startsWith(prefix)) local.add(key.slice(prefix.length));
      return bankFromLedger(
        terms,
        cashed,
        (term) =>
          [...legs.values()]
            .filter((leg) => leg.accountId === accountId && leg.betId === term.betId)
            .map((leg) => leg.status),
        local,
      );
    },
    async recordCashout(accountId, betId, { value, stake, xp }, now) {
      const key = betKey(accountId, betId);
      const existing = cashouts.get(key);
      if (existing) return existing;
      // A ticket the sweep already closed cannot be cashed out afterwards.
      if (scored.has(key)) return null;
      const record = { betId, value: Number(value) || 0, stake: Number(stake) || 0, xp: Number(xp) || 0, at: now };
      cashouts.set(key, record);
      scored.set(key, { at: now, xp: record.xp });
      return record;
    },
    async cashoutsOf(accountId) {
      const prefix = `${accountId}|`;
      const out = new Map();
      for (const [key, row] of cashouts) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), row.value);
      return out;
    },
    async cashoutRecords(accountId) {
      const prefix = `${accountId}|`;
      const out = [];
      for (const [key, row] of cashouts) {
        if (!key.startsWith(prefix)) continue;
        out.push({ betId: key.slice(prefix.length), ...row });
      }
      return out;
    },
    async claimScores(accountId) {
      const prefix = `${accountId}|`;
      const out = new Map();
      for (const [key, claim] of scored) {
        if (key.startsWith(prefix)) out.set(key.slice(prefix.length), Number(claim.xp) || 0);
      }
      return out;
    },
    async claimsSince(accountId, since) {
      const prefix = `${accountId}|`;
      const rows = [];
      for (const [key, claim] of scored) {
        if (!key.startsWith(prefix)) continue;
        const at = Number(claim.at) || 0;
        if (at < since) continue;
        rows.push({ betId: key.slice(prefix.length), at, xp: Number(claim.xp) || 0 });
      }
      rows.sort((a, b) => b.at - a.at || (a.betId < b.betId ? 1 : -1));
      return rows;
    },
    async claimedAccountsSince(since) {
      const ids = new Set();
      for (const [key, claim] of scored) {
        if ((Number(claim.at) || 0) >= since) ids.add(key.slice(0, key.indexOf('|')));
      }
      return [...ids];
    },
    async claimTotals(accountId, since, cap) {
      const prefix = `${accountId}|`;
      const rows = [];
      for (const [key, claim] of scored) {
        if (!key.startsWith(prefix)) continue;
        rows.push({
          betId: key.slice(prefix.length),
          at: Number(claim.at) || 0,
          xp: Number(claim.xp) || 0,
        });
      }
      rows.sort((a, b) => b.at - a.at || (a.betId < b.betId ? 1 : -1));
      if (cap === null) {
        // Profit rule: the claims of the window are the week. A ticket counts
        // when it paid or cost XP, or when the referee decided a leg (an
        // old-rule loss paid 0, and a refund has every leg void).
        let total = 0;
        let tickets = 0;
        for (const row of rows) {
          if (row.at < since) continue;
          if (row.xp !== 0) {
            total += row.xp;
            tickets += 1;
            continue;
          }
          const decided = [...legs.values()].some(
            (leg) => leg.accountId === accountId && leg.betId === row.betId && leg.status !== 'void',
          );
          if (decided) tickets += 1;
        }
        return { xp: Math.round(total * 100) / 100 || 0, tickets };
      }
      let xp = 0;
      let tickets = 0;
      let run = 0;
      for (const row of rows) {
        if (row.xp <= 0) {
          // Paid nothing: a loss was still decided by the referee, a refund was
          // not, so only a ticket with a leg that is not void is a week of play.
          if (row.at < since) continue;
          const decided = [...legs.values()].some(
            (leg) => leg.accountId === accountId && leg.betId === row.betId && leg.status !== 'void',
          );
          if (decided) tickets += 1;
          continue;
        }
        run += row.xp;
        // The total XP stops paying: everything older is already outside it.
        if (Math.round(run * 100) / 100 > cap) continue;
        if (row.at < since) continue;
        xp += row.xp;
        tickets += 1;
      }
      return { xp: Math.round(xp * 100) / 100, tickets };
    },
    async accountsWithPayload(limit) {
      return [...accounts.values()]
        .filter((row) => typeof row.payload === 'string' && row.payload.length > 0 && typeof row.nickname === 'string')
        .slice(0, limit)
        .map((row) => ({ id: row.id, nickname: row.nickname, payload: row.payload }));
    },
    async settledLegs(accountId, after, limit) {
      return [...legs.values()]
        .filter((leg) => leg.accountId === accountId && leg.status !== 'pending' && (leg.settledAt ?? 0) > after)
        .sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0))
        .slice(0, limit)
        .map((leg) => ({
          betId: leg.betId,
          matchId: leg.matchId,
          status: leg.status,
          score: leg.score,
          settledAt: leg.settledAt,
          reason: leg.reason ?? null,
        }));
    },
    async pruneLegs(cutoff) {
      for (const [key, leg] of legs) {
        if (leg.status !== 'pending' && (leg.settledAt ?? 0) <= cutoff) legs.delete(key);
      }
    },
  };
}

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, payload TEXT, revision INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, leg_fingerprint TEXT, name TEXT, nickname TEXT, nickname_key TEXT, pin_hash TEXT, pin_salt TEXT, xp REAL NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, settled INTEGER NOT NULL DEFAULT 0, division INTEGER NOT NULL DEFAULT 1, weekly_xp REAL NOT NULL DEFAULT 0, monthly_xp REAL NOT NULL DEFAULT 0, week_key TEXT, month_key TEXT, weekly_settled INTEGER NOT NULL DEFAULT 0, finalized_week TEXT, finalized_month TEXT, trophies INTEGER NOT NULL DEFAULT 0, prize_points REAL NOT NULL DEFAULT 0, last_recap TEXT, week_recaps TEXT, created_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS league_state (key TEXT PRIMARY KEY, value TEXT)',
  'CREATE TABLE IF NOT EXISTS tokens (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS attempts (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS bet_legs (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, match_id TEXT NOT NULL, league TEXT NOT NULL, day TEXT NOT NULL, market TEXT NOT NULL, kickoff INTEGER NOT NULL, indexed_at INTEGER NOT NULL DEFAULT 0, placed_at INTEGER NOT NULL DEFAULT 0, real_kickoff INTEGER, status TEXT NOT NULL DEFAULT \'pending\', score TEXT, settled_at INTEGER, reason TEXT, kickoff_warned_at INTEGER, PRIMARY KEY (account_id, bet_id, match_id))',
  'CREATE INDEX IF NOT EXISTS bet_legs_due ON bet_legs (status, league, day, kickoff)',
  'CREATE INDEX IF NOT EXISTS bet_legs_kickoff ON bet_legs (status, kickoff)',
  'CREATE INDEX IF NOT EXISTS bet_legs_acct ON bet_legs (account_id, settled_at)',
  'CREATE INDEX IF NOT EXISTS bet_legs_match ON bet_legs (match_id, status)',
  'CREATE TABLE IF NOT EXISTS scored_bets (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, at INTEGER NOT NULL, xp REAL NOT NULL DEFAULT 0, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS cashout_quotes (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, offer_id TEXT NOT NULL, value INTEGER NOT NULL, stake REAL NOT NULL DEFAULT 0, state_key TEXT NOT NULL, at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS cashouts (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, value INTEGER NOT NULL, stake REAL NOT NULL DEFAULT 0, xp REAL NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS local_cashouts (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS bet_terms (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, stake REAL NOT NULL, odds REAL NOT NULL, placed_at INTEGER NOT NULL DEFAULT 0, legs TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS refused_bets (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS sweep_state (id TEXT PRIMARY KEY, at INTEGER NOT NULL, detail TEXT)',
  'CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, account_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL, lang TEXT NOT NULL DEFAULT \'pt\', last_attempt_at INTEGER, last_status TEXT, failures INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS push_subs_acct ON push_subs (account_id)',
  'CREATE TABLE IF NOT EXISTS push_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS push_queue_at ON push_queue (at)',
  'CREATE TABLE IF NOT EXISTS chat_messages (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, nickname TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS chat_messages_at ON chat_messages (at)',
  'CREATE TABLE IF NOT EXISTS admin_actions (id TEXT PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, target_id TEXT, target_nickname TEXT, detail TEXT, ok INTEGER NOT NULL DEFAULT 1)',
  'CREATE INDEX IF NOT EXISTS admin_actions_at ON admin_actions (at)',
  'CREATE TABLE IF NOT EXISTS feed_traffic (day TEXT PRIMARY KEY, http_calls INTEGER NOT NULL DEFAULT 0, cache_hits INTEGER NOT NULL DEFAULT 0, cache_misses INTEGER NOT NULL DEFAULT 0, coalesced INTEGER NOT NULL DEFAULT 0, rate_limited INTEGER NOT NULL DEFAULT 0, unavailable INTEGER NOT NULL DEFAULT 0, budget_stops INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS card_snapshots (account_id TEXT NOT NULL, bet_id TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account_id, bet_id))',
  'CREATE TABLE IF NOT EXISTS card_snapshot_sync (account_id TEXT PRIMARY KEY, at INTEGER NOT NULL)',
];

/** Columns added after accounts existed, so a deployed database keeps its rows. */
const COLUMNS = [
  'leg_fingerprint TEXT',
  'name TEXT',
  'nickname TEXT',
  'nickname_key TEXT',
  'pin_hash TEXT',
  'pin_salt TEXT',
  'xp REAL NOT NULL DEFAULT 0',
  'wins INTEGER NOT NULL DEFAULT 0',
  'settled INTEGER NOT NULL DEFAULT 0',
  'division INTEGER NOT NULL DEFAULT 1',
  'weekly_xp REAL NOT NULL DEFAULT 0',
  'monthly_xp REAL NOT NULL DEFAULT 0',
  'week_key TEXT',
  'month_key TEXT',
  'weekly_settled INTEGER NOT NULL DEFAULT 0',
  'trophies INTEGER NOT NULL DEFAULT 0',
  'prize_points REAL NOT NULL DEFAULT 0',
  'last_recap TEXT',
  'week_recaps TEXT',
  'created_at INTEGER',
];

/** Columns the leg table gained after it existed, for the same reason. */
const LEG_COLUMNS = [
  'indexed_at INTEGER NOT NULL DEFAULT 0',
  'placed_at INTEGER NOT NULL DEFAULT 0',
  'real_kickoff INTEGER',
  'reason TEXT',
  'kickoff_warned_at INTEGER',
];

const SCORE_COLUMNS = ['xp REAL NOT NULL DEFAULT 0'];

/** How the last send to a browser went, added after push_subs existed. */
const SUB_COLUMNS = [
  'lang TEXT NOT NULL DEFAULT \'pt\'',
  'last_attempt_at INTEGER',
  'last_status TEXT',
  'failures INTEGER NOT NULL DEFAULT 0',
];

/** The retries a queued row has spent, added after push_queue existed. */
const QUEUE_COLUMNS = ['attempts INTEGER NOT NULL DEFAULT 0'];

const PLAYER_COLUMNS =
  'id, payload, revision, updated_at AS updatedAt, leg_fingerprint AS legFingerprint, name, nickname, nickname_key AS nicknameKey, pin_hash AS pinHash, pin_salt AS pinSalt, xp, wins, settled, division, weekly_xp AS weeklyXp, monthly_xp AS monthlyXp, week_key AS weekKey, month_key AS monthKey, weekly_settled AS weeklySettled, trophies, prize_points AS prizePoints, last_recap AS lastRecap, week_recaps AS weekRecaps, finalized_week AS finalizedWeek, finalized_month AS finalizedMonth, created_at AS createdAt';

const ADMIN_ACTION_COLUMNS =
  'id, at, action, target_id AS targetId, target_nickname AS targetNickname, detail, ok';

/** D1 store used by the deployed Worker; the schema is created on first use. */
export function d1Store(db) {
  let ready = null;
  let bumps = 0;
  const traffic = d1FeedTraffic(db);
  const auditStatement = (audit) =>
    db
      .prepare(
        'INSERT INTO admin_actions (id, at, action, target_id, target_nickname, detail, ok) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        audit.id,
        audit.at,
        audit.action,
        audit.targetId ?? null,
        audit.targetNickname ?? null,
        audit.detail ?? null,
        audit.ok ? 1 : 0,
      );
  const ensure = () => {
    if (!ready) {
      ready = db
        .batch(SCHEMA.map((sql) => db.prepare(sql)))
        .then(async () => {
          // SQLite cannot "ADD COLUMN IF NOT EXISTS": on a database that already
          // has the column this statement fails, which is the expected case.
          for (const column of COLUMNS) {
            await db
              .prepare(`ALTER TABLE accounts ADD COLUMN ${column}`)
              .run()
              .catch(() => undefined);
          }
          for (const column of LEG_COLUMNS) {
            await db
              .prepare(`ALTER TABLE bet_legs ADD COLUMN ${column}`)
              .run()
              .catch(() => undefined);
          }
          for (const column of SCORE_COLUMNS) {
            await db
              .prepare(`ALTER TABLE scored_bets ADD COLUMN ${column}`)
              .run()
              .catch(() => undefined);
          }
          for (const column of SUB_COLUMNS) {
            await db
              .prepare(`ALTER TABLE push_subs ADD COLUMN ${column}`)
              .run()
              .catch(() => undefined);
          }
          for (const column of QUEUE_COLUMNS) {
            await db
              .prepare(`ALTER TABLE push_queue ADD COLUMN ${column}`)
              .run()
              .catch(() => undefined);
          }
          // The old `late` flag became indexed_at + real_kickoff: drop the leftover.
          await db
            .prepare('ALTER TABLE bet_legs DROP COLUMN late')
            .run()
            .catch(() => undefined);
          await db
            .prepare(
              'CREATE UNIQUE INDEX IF NOT EXISTS accounts_nickname ON accounts (nickname_key) WHERE nickname_key IS NOT NULL',
            )
            .run();
          // Migrate older databases that predate finalized_week/month.
          for (const col of ['finalized_week', 'finalized_month']) {
            try {
              await db.prepare(`ALTER TABLE accounts ADD COLUMN ${col} TEXT`).run();
            } catch {
              /* column already exists */
            }
          }
          // Never trust those failures: prove every column is usable before this
          // store serves anything, or register/login would fail with a 500.
          await db
            .prepare(
              'SELECT leg_fingerprint, name, nickname, nickname_key, pin_hash, pin_salt, xp, wins, settled, division, weekly_xp, monthly_xp, week_key, month_key, weekly_settled, finalized_week, finalized_month, trophies, prize_points, last_recap, week_recaps FROM accounts LIMIT 1',
            )
            .all();
          await db.prepare('SELECT indexed_at, placed_at, real_kickoff FROM bet_legs LIMIT 1').all();
          await db.prepare('SELECT xp FROM scored_bets LIMIT 1').all();
          await db
            .prepare('SELECT lang, last_attempt_at, last_status, failures FROM push_subs LIMIT 1')
            .all();
          await db.prepare('SELECT attempts FROM push_queue LIMIT 1').all();
        })
        .catch((error) => {
          ready = null;
          throw error;
        });
    }
    return ready;
  };

  return {
    ready: ensure,
    async createPlayer(row) {
      await ensure();
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO accounts
             (id, payload, revision, updated_at, name, nickname, nickname_key, pin_hash, pin_salt, xp, wins, settled, division, weekly_xp, monthly_xp, week_key, month_key, weekly_settled, finalized_week, finalized_month, trophies, prize_points, week_recaps, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          row.id,
          row.payload,
          row.revision,
          row.updatedAt,
          row.name,
          row.nickname,
          row.nicknameKey,
          row.pinHash,
          row.pinSalt,
          row.xp,
          row.wins,
          row.settled,
          row.division ?? 1,
          row.weeklyXp ?? 0,
          row.monthlyXp ?? 0,
          row.weekKey ?? null,
          row.monthKey ?? null,
          row.weeklySettled ?? 0,
          row.finalizedWeek ?? null,
          row.finalizedMonth ?? null,
          row.trophies ?? 0,
          row.prizePoints ?? 0,
          row.weekRecaps ?? null,
          row.createdAt,
        )
        .run();
      if ((result?.meta?.changes ?? 0) === 0) return false;
      await db.prepare('INSERT INTO tokens (token_hash, account_id) VALUES (?, ?)').bind(row.tokenHash, row.id).run();
      return true;
    },
    async playerByNickname(nicknameKey) {
      await ensure();
      const row = await db
        .prepare(`SELECT ${PLAYER_COLUMNS} FROM accounts WHERE nickname_key = ?`)
        .bind(nicknameKey)
        .first();
      return row ?? null;
    },
    async addScore(id, { xp, wins, settled }) {
      await ensure();
      await db
        .prepare('UPDATE accounts SET xp = xp + ?, wins = wins + ?, settled = settled + ? WHERE id = ?')
        .bind(xp, wins, settled, id)
        .run();
    },
    async recordLeagueXp(id, xp, now, settledInc = 1) {
      await ensure();
      const row = await db.prepare(`SELECT division, weekly_xp, monthly_xp, week_key, month_key, weekly_settled FROM accounts WHERE id = ?`).bind(id).first();
      if (!row) return;
      const wk = weekKeyOf(now);
      const mk = monthKeyOf(now);
      let weeklyXp = Number(row.weekly_xp) || 0;
      let monthlyXp = Number(row.monthly_xp) || 0;
      let weekKey = row.week_key ?? null;
      let monthKey = row.month_key ?? null;
      let weeklySettled = Number(row.weekly_settled) || 0;
      if (weekKey !== wk) { weeklyXp = 0; weeklySettled = 0; weekKey = wk; }
      if (monthKey !== mk) { monthlyXp = 0; monthKey = mk; }
      const weight = divisionWeight(row.division);
      weeklyXp = Math.round((weeklyXp + (Number(xp) || 0)) * 100) / 100;
      monthlyXp = Math.round((monthlyXp + (Number(xp) || 0) * weight) * 100) / 100;
      weeklySettled += settledInc;
      await db
        .prepare('UPDATE accounts SET weekly_xp = ?, monthly_xp = ?, week_key = ?, month_key = ?, weekly_settled = ? WHERE id = ?')
        .bind(weeklyXp, monthlyXp, weekKey, monthKey, weeklySettled, id)
        .run();
    },
    async repairLeagueCounters(id, { weeklyXp, monthlyXp, weekKey, monthKey, weeklySettled }) {
      await ensure();
      await db
        .prepare('UPDATE accounts SET weekly_xp = ?, monthly_xp = ?, week_key = ?, month_key = ?, weekly_settled = ? WHERE id = ?')
        .bind(weeklyXp, monthlyXp, weekKey, monthKey, weeklySettled, id)
        .run();
    },
    async setDivision(id, division) {
      await ensure();
      await db.prepare('UPDATE accounts SET division = ? WHERE id = ?').bind(division, id).run();
    },
    async saveWeekRecaps(id, closes) {
      await ensure();
      await db.prepare('UPDATE accounts SET week_recaps = ?, last_recap = NULL WHERE id = ?').bind(closes, id).run();
    },
    async finalizeWeekPlayer(id, prizePoints, trophies, division, weekKey) {
      await ensure();
      await db
        .prepare(
          'UPDATE accounts SET prize_points = prize_points + ?, trophies = trophies + ?, division = ?, finalized_week = ? WHERE id = ?',
        )
        .bind(prizePoints, trophies, Number(division) || 1, weekKey, id)
        .run();
    },
    async finalizeMonthPlayer(id, prizePoints, trophies, monthKey) {
      await ensure();
      await db
        .prepare('UPDATE accounts SET prize_points = prize_points + ?, trophies = trophies + ?, finalized_month = ? WHERE id = ?')
        .bind(prizePoints, trophies, monthKey, id)
        .run();
    },
    async resetWeekly(id) {
      await ensure();
      await db.prepare('UPDATE accounts SET weekly_xp = 0, weekly_settled = 0, week_key = NULL WHERE id = ?').bind(id).run();
    },
    async resetMonthly(id) {
      await ensure();
      await db.prepare('UPDATE accounts SET monthly_xp = 0, month_key = NULL WHERE id = ?').bind(id).run();
    },
    async creditPrizePoints(id, points) {
      await ensure();
      const row = await db.prepare('SELECT payload, revision FROM accounts WHERE id = ?').bind(id).first();
      if (!row) return;
      let payload = row.payload;
      if (typeof payload === 'string' && payload.length > 0) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed?.wallet && typeof parsed.wallet === 'object') {
            parsed.wallet.balance = (Number(parsed.wallet.balance) || 0) + points;
            payload = JSON.stringify(parsed);
          }
        } catch {
          /* keep payload */
        }
      }
      await db
        .prepare('UPDATE accounts SET payload = ?, prize_points = 0, revision = revision + 1, updated_at = ? WHERE id = ?')
        .bind(payload, Date.now(), id)
        .run();
    },
    async resetLeagueAccount(id) {
      await ensure();
      const row = await db.prepare('SELECT payload, revision FROM accounts WHERE id = ?').bind(id).first();
      if (!row) return;
      let payload = row.payload;
      if (typeof payload === 'string' && payload.length > 0) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed?.wallet && typeof parsed.wallet === 'object') {
            parsed.wallet.balance = 100;
            payload = JSON.stringify(parsed);
          }
        } catch {
          /* keep payload */
        }
      }
      await db.batch([
        db
          .prepare(
            'UPDATE accounts SET payload = ?, xp = 0, wins = 0, settled = 0, weekly_xp = 0, monthly_xp = 0, week_key = NULL, month_key = NULL, weekly_settled = 0, finalized_week = NULL, finalized_month = NULL, trophies = 0, prize_points = 0, last_recap = NULL, week_recaps = NULL, revision = revision + 1, updated_at = ? WHERE id = ?',
          )
          .bind(payload, Date.now(), id),
        db.prepare('DELETE FROM scored_bets WHERE account_id = ?').bind(id),
      ]);
    },
    async nextPlacementDivision() {
      await ensure();
      const rows = await db.prepare('SELECT division, COUNT(*) AS c FROM accounts WHERE nickname IS NOT NULL GROUP BY division').all();
      const counts = new Map((rows?.results ?? []).map((r) => [Number(r.division), Number(r.c)]));
      let maxDiv = 1;
      for (const d of counts.keys()) if (d > maxDiv) maxDiv = d;
      if ((counts.get(maxDiv) || 0) < 10) return maxDiv;
      return maxDiv + 1;
    },
    async getLeagueState(key) {
      await ensure();
      const row = await db.prepare('SELECT value FROM league_state WHERE key = ?').bind(key).first();
      return row?.value ?? null;
    },
    async setLeagueState(key, value) {
      await ensure();
      await db
        .prepare('INSERT INTO league_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .bind(key, value)
        .run();
    },
    async setLeagueStateWithAudit(key, value, audit) {
      await ensure();
      await db.batch([
        db
          .prepare('INSERT INTO league_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .bind(key, value),
        auditStatement(audit),
      ]);
    },
    async tryAcquireLock(key, value, ttlMs) {
      await ensure();
      const now = Date.now();
      const cutoff = now - ttlMs;
      await db
        .prepare(
          `INSERT INTO league_state (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value
           WHERE league_state.value IS NULL OR league_state.value = '0' OR CAST(league_state.value AS INTEGER) < ?`,
        )
        .bind(key, value, cutoff)
        .run();
      const row = await db.prepare('SELECT value FROM league_state WHERE key = ?').bind(key).first();
      return row?.value === value;
    },
    async allAccounts() {
      await ensure();
      const rows = await db.prepare(`SELECT ${PLAYER_COLUMNS} FROM accounts WHERE nickname IS NOT NULL`).all();
      return rows?.results ?? [];
    },
    async divisionAccounts(division) {
      await ensure();
      const rows = await db
        .prepare(`SELECT ${PLAYER_COLUMNS} FROM accounts WHERE nickname IS NOT NULL AND division = ?`)
        .bind(division)
        .all();
      return rows?.results ?? [];
    },
    async adminListPlayers({ q, limit, offset }) {
      await ensure();
      const needle = String(q ?? '').toLowerCase();
      const where = needle === '' ? 'nickname IS NOT NULL' : 'nickname IS NOT NULL AND nickname_key LIKE ?';
      const args = needle === '' ? [] : [`%${needle}%`];
      const totalRow = await db.prepare(`SELECT COUNT(*) AS n FROM accounts WHERE ${where}`).bind(...args).first();
      const rows = await db
        .prepare(
          `SELECT ${PLAYER_COLUMNS} FROM accounts WHERE ${where}
           ORDER BY xp DESC, nickname ASC LIMIT ? OFFSET ?`,
        )
        .bind(...args, limit, offset)
        .all();
      return { total: Number(totalRow?.n) || 0, rows: rows?.results ?? [] };
    },
    async adminPlayerStats(id) {
      await ensure();
      const [tokenRow, subRow, legRow, scoredRow] = await Promise.all([
        db.prepare('SELECT COUNT(*) AS n FROM tokens WHERE account_id = ?').bind(id).first(),
        db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE account_id = ?').bind(id).first(),
        db.prepare("SELECT COUNT(*) AS n FROM bet_legs WHERE account_id = ? AND status = 'pending'").bind(id).first(),
        db.prepare('SELECT COUNT(*) AS n FROM scored_bets WHERE account_id = ?').bind(id).first(),
      ]);
      return {
        tokens: Number(tokenRow?.n) || 0,
        subscriptions: Number(subRow?.n) || 0,
        pendingLegs: Number(legRow?.n) || 0,
        scoredBets: Number(scoredRow?.n) || 0,
      };
    },
    async adminHealth() {
      await ensure();
      const [playerRow, openLegRow, subRow, queueRow, failedRow] = await Promise.all([
        db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE nickname IS NOT NULL').first(),
        db.prepare("SELECT COUNT(*) AS n FROM bet_legs WHERE status = 'pending'").first(),
        db.prepare('SELECT COUNT(*) AS n FROM push_subs').first(),
        db.prepare('SELECT COUNT(*) AS n FROM push_queue').first(),
        db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE failures >= 2').first(),
      ]);
      const tables = ['bet_legs', 'scored_bets', 'tokens', 'push_subs', 'push_queue', 'chat_messages'];
      const orphanRows = await Promise.all(
        tables.map((table) =>
          db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id NOT IN (SELECT id FROM accounts)`).first(),
        ),
      );
      const orphans = {};
      tables.forEach((table, i) => {
        orphans[table] = Number(orphanRows[i]?.n) || 0;
      });
      return {
        players: Number(playerRow?.n) || 0,
        openLegs: Number(openLegRow?.n) || 0,
        subscriptions: Number(subRow?.n) || 0,
        pendingPushes: Number(queueRow?.n) || 0,
        failedPushes: Number(failedRow?.n) || 0,
        orphans,
      };
    },
    async adminRecordAction(row) {
      await ensure();
      await db
        .prepare(
          'INSERT INTO admin_actions (id, at, action, target_id, target_nickname, detail, ok) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          row.id,
          row.at,
          row.action,
          row.targetId ?? null,
          row.targetNickname ?? null,
          row.detail ?? null,
          row.ok ? 1 : 0,
        )
        .run();
    },
    async adminListActions({ limit, offset, target = '', action = '', ok }) {
      await ensure();
      const where = [];
      const args = [];
      if (target) {
        where.push('(target_nickname = ? OR target_id = ?)');
        args.push(target, target);
      }
      if (action) {
        where.push('action LIKE ?');
        args.push(`%${action}%`);
      }
      if (ok !== undefined) {
        where.push('ok = ?');
        args.push(ok ? 1 : 0);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const totalRow = await db
        .prepare(`SELECT COUNT(*) AS n FROM admin_actions ${clause}`)
        .bind(...args)
        .first();
      const rows = await db
        .prepare(
          `SELECT ${ADMIN_ACTION_COLUMNS} FROM admin_actions ${clause} ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`,
        )
        .bind(...args, limit, offset)
        .all();
      return { total: Number(totalRow?.n) || 0, rows: rows?.results ?? [] };
    },
    async adminActionById(id) {
      await ensure();
      const row = await db
        .prepare(`SELECT ${ADMIN_ACTION_COLUMNS} FROM admin_actions WHERE id = ?`)
        .bind(id)
        .first();
      return row ?? null;
    },
    async leaderboard(limit) {
      await ensure();
      const rows = await db
        .prepare(
          `SELECT id, name, nickname, xp, wins, settled, division,
                  weekly_xp AS weeklyXp, monthly_xp AS monthlyXp,
                  week_key AS weekKey, month_key AS monthKey,
                  weekly_settled AS weeklySettled, trophies,
                  prize_points AS prizePoints
           FROM accounts
           WHERE nickname IS NOT NULL
           ORDER BY xp DESC, wins DESC, nickname ASC LIMIT ?`,
        )
        .bind(limit)
        .all();
      return rows?.results ?? [];
    },
    async playerCount() {
      await ensure();
      const row = await db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE nickname IS NOT NULL').first();
      return Number(row?.n) || 0;
    },
    async accountByToken(tokenHash) {
      await ensure();
      const row = await db
        .prepare(
          `SELECT a.${PLAYER_COLUMNS.split(', ').join(', a.')} FROM tokens t JOIN accounts a ON a.id = t.account_id WHERE t.token_hash = ?`,
        )
        .bind(tokenHash)
        .first();
      return row ?? null;
    },
    async accountById(id) {
      await ensure();
      const row = await db.prepare(`SELECT ${PLAYER_COLUMNS} FROM accounts WHERE id = ?`).bind(id).first();
      return row ?? null;
    },
    async addToken(tokenHash, accountId) {
      await ensure();
      await db.prepare('INSERT INTO tokens (token_hash, account_id) VALUES (?, ?)').bind(tokenHash, accountId).run();
    },
    async replacePayload(id, payload, baseRevision, updatedAt) {
      await ensure();
      const result = await db
        .prepare('UPDATE accounts SET payload = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
        .bind(payload, updatedAt, id, baseRevision)
        .run();
      return (result?.meta?.changes ?? 0) > 0;
    },
    async setLegFingerprint(id, fingerprint) {
      await ensure();
      await db.prepare('UPDATE accounts SET leg_fingerprint = ? WHERE id = ?').bind(fingerprint, id).run();
    },
    async bumpAttempt(bucket, windowMs, now) {
      await ensure();
      const expiresAt = now + windowMs;
      const row = await db
        .prepare(
          `INSERT INTO attempts (bucket, count, expires_at) VALUES (?, 1, ?)
           ON CONFLICT(bucket) DO UPDATE SET
             count = CASE WHEN attempts.expires_at <= ? THEN 1 ELSE attempts.count + 1 END,
             expires_at = CASE WHEN attempts.expires_at <= ? THEN ? ELSE attempts.expires_at END
           RETURNING count, expires_at`,
        )
        .bind(bucket, expiresAt, now, now, expiresAt)
        .first();
      // Expired buckets are only interesting to nobody; sweep them now and then
      // so the table does not keep a row per address forever.
      bumps += 1;
      if (bumps % 500 === 0) await db.prepare('DELETE FROM attempts WHERE expires_at <= ?').bind(now).run();
      return { count: row?.count ?? 1, expiresAt: row?.expires_at ?? expiresAt };
    },
    async deleteAccount(id) {
      await ensure();
      await db.batch([
        db.prepare('DELETE FROM bet_legs WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM scored_bets WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM cashout_quotes WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM cashouts WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM local_cashouts WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM bet_terms WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM refused_bets WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM card_snapshots WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM card_snapshot_sync WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM tokens WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM push_subs WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM push_queue WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM chat_messages WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
      ]);
    },
    async adminDeleteAccount(id, audit) {
      await ensure();
      // The audit insert runs first and only when the account still exists, so
      // the delete and its record commit or roll back together.
      const results = await db.batch([
        db
          .prepare(
            `INSERT INTO admin_actions (id, at, action, target_id, target_nickname, detail, ok)
             SELECT ?, ?, ?, ?, ?, ?, 1 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?)`,
          )
          .bind(audit.id, audit.at, audit.action, audit.targetId ?? null, audit.targetNickname ?? null, audit.detail ?? null, id),
        db.prepare('DELETE FROM bet_legs WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM scored_bets WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM cashout_quotes WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM cashouts WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM local_cashouts WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM bet_terms WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM refused_bets WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM card_snapshots WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM card_snapshot_sync WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM tokens WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM push_subs WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM push_queue WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM chat_messages WHERE account_id = ?').bind(id),
        db.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
      ]);
      return (results?.[0]?.meta?.changes ?? 0) > 0;
    },
    async adminResetWallet(id, payload, baseRevision, updatedAt, audit) {
      await ensure();
      // The audit insert is guarded by the exact post-update revision and
      // timestamp, so it only lands when this update is the one that applied.
      const results = await db.batch([
        db
          .prepare('UPDATE accounts SET payload = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
          .bind(payload, updatedAt, id, baseRevision),
        db
          .prepare(
            `INSERT INTO admin_actions (id, at, action, target_id, target_nickname, detail, ok)
             SELECT ?, ?, ?, ?, ?, ?, 1
             WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND revision = ? AND updated_at = ? AND payload = ?)`,
          )
          .bind(
            audit.id,
            audit.at,
            audit.action,
            audit.targetId ?? null,
            audit.targetNickname ?? null,
            audit.detail ?? null,
            id,
            baseRevision + 1,
            updatedAt,
            payload,
          ),
      ]);
      return (results?.[0]?.meta?.changes ?? 0) > 0;
    },
    async adminAssignDivisions(updates, audit) {
      await ensure();
      const statements = updates.map((update) =>
        db.prepare('UPDATE accounts SET division = ? WHERE id = ?').bind(update.division, update.id),
      );
      statements.push(auditStatement(audit));
      await db.batch(statements);
      return updates.length;
    },
    async adminResetLeague(updates, markers, audit) {
      await ensure();
      const statements = updates.map((update) =>
        db
          .prepare(
            'UPDATE accounts SET payload = ?, xp = 0, wins = 0, settled = 0, division = ?, weekly_xp = 0, monthly_xp = 0, week_key = NULL, month_key = NULL, weekly_settled = 0, finalized_week = NULL, finalized_month = NULL, trophies = 0, prize_points = 0, last_recap = NULL, revision = revision + 1, updated_at = ? WHERE id = ?',
          )
          .bind(update.payload, update.division, update.updatedAt, update.id),
      );
      // The reset also forgets the claims: the profit rule sums the claims of
      // the window, so claims from before the reset must not come back.
      for (const update of updates) {
        statements.push(db.prepare('DELETE FROM scored_bets WHERE account_id = ?').bind(update.id));
      }
      for (const [key, value] of Object.entries(markers)) {
        statements.push(db.prepare('INSERT OR REPLACE INTO league_state (key, value) VALUES (?, ?)').bind(key, value));
      }
      statements.push(auditStatement(audit));
      await db.batch(statements);
      return updates.length;
    },
    async chatAdd({ id, accountId, nickname, body, at }, keep = CHAT_KEEP) {
      await ensure();
      // Insert and trim in one batch: one round trip, and no interleaving that
      // could leave the room above its window.
      await db.batch([
        db
          .prepare('INSERT INTO chat_messages (id, account_id, nickname, body, at) VALUES (?, ?, ?, ?, ?)')
          .bind(id, accountId, nickname, body, at),
        db
          .prepare(
            'DELETE FROM chat_messages WHERE id NOT IN (SELECT id FROM chat_messages ORDER BY at DESC, id DESC LIMIT ?)',
          )
          .bind(keep),
      ]);
    },
    async chatSince(since, limit) {
      await ensure();
      const rows = await db
        .prepare('SELECT id, nickname, body, at FROM chat_messages WHERE at > ? ORDER BY at DESC LIMIT ?')
        .bind(Number(since) || 0, Math.max(1, Number(limit) || CHAT_PAGE))
        .all();
      // Newest page first from SQL, oldest first for the screen.
      return (rows?.results ?? []).slice().reverse();
    },
    async chatDelete(id) {
      await ensure();
      await db.prepare('DELETE FROM chat_messages WHERE id = ?').bind(id).run();
    },
    async chatCount() {
      await ensure();
      const row = await db.prepare('SELECT COUNT(*) AS n FROM chat_messages').first();
      return Number(row?.n) || 0;
    },
    async savePushSub(accountId, sub, now) {
      await ensure();
      await db
        .prepare(
          'INSERT INTO push_subs (endpoint, account_id, p256dh, auth, created_at, lang) VALUES (?, ?, ?, ?, ?, ?)\n           ON CONFLICT(endpoint) DO UPDATE SET account_id = excluded.account_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at, lang = excluded.lang',
        )
        .bind(sub.endpoint, accountId, sub.p256dh, sub.auth, now, sub.lang === 'en' ? 'en' : 'pt')
        .run();
    },
    async pushSubsFor(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT endpoint, p256dh, auth, lang FROM push_subs WHERE account_id = ? LIMIT 10')
        .bind(accountId)
        .all();
      return (rows?.results ?? []).map((row) => ({ ...row, lang: row.lang === 'en' ? 'en' : 'pt' }));
    },
    async deletePushSub(endpoint, accountId) {
      await ensure();
      await db
        .prepare('DELETE FROM push_subs WHERE endpoint = ? AND account_id = ?')
        .bind(endpoint, accountId)
        .run();
    },
    /** What the last send to this browser did, for the account screen. */
    async notePushDelivery(endpoint, accountId, status, now) {
      await ensure();
      await db
        .prepare(
          "UPDATE push_subs SET last_attempt_at = ?, last_status = ?, failures = CASE WHEN ? = 'sent' THEN 0 ELSE failures + 1 END WHERE endpoint = ? AND account_id = ?",
        )
        .bind(now, status, status, endpoint, accountId)
        .run();
    },
    async pushSubStats(accountId) {
      await ensure();
      const totals = await db
        .prepare(
          'SELECT COUNT(*) AS devices, MAX(last_attempt_at) AS lastAttemptAt, COALESCE(MAX(failures), 0) AS failures FROM push_subs WHERE account_id = ?',
        )
        .bind(accountId)
        .first();
      const last = await db
        .prepare(
          'SELECT last_status AS status FROM push_subs WHERE account_id = ? AND last_attempt_at IS NOT NULL ORDER BY last_attempt_at DESC LIMIT 1',
        )
        .bind(accountId)
        .first();
      return {
        devices: Number(totals?.devices) || 0,
        lastAttemptAt: Number(totals?.lastAttemptAt) || null,
        lastStatus: last?.status ?? null,
        failures: Number(totals?.failures) || 0,
      };
    },
    /** News kept for the morning: nothing is sent between 23:30 and 08:00. */
    async queuePush(accountId, kind, data, at) {
      await ensure();
      await db
        .prepare('INSERT INTO push_queue (account_id, kind, data, at) VALUES (?, ?, ?, ?)')
        .bind(accountId, kind, data, at)
        .run();
    },
    async queuedPushes(limit) {
      await ensure();
      const rows = await db
        .prepare(
          'SELECT id, account_id AS accountId, kind, data, at, attempts FROM push_queue ORDER BY at ASC, id ASC LIMIT ?',
        )
        .bind(Math.max(1, Number(limit) || 300))
        .all();
      return rows?.results ?? [];
    },
    /** Spends the one extra sweep a summary that reached nobody is allowed. */
    async bumpQueuedPushes(ids) {
      const list = (ids ?? []).filter((id) => Number.isFinite(Number(id)));
      if (list.length === 0) return;
      await ensure();
      await db.batch(
        list.map((id) => db.prepare('UPDATE push_queue SET attempts = attempts + 1 WHERE id = ?').bind(Number(id))),
      );
    },
    async clearQueuedPushes(ids) {
      const list = (ids ?? []).filter((id) => Number.isFinite(Number(id)));
      if (list.length === 0) return;
      await ensure();
      await db.batch(list.map((id) => db.prepare('DELETE FROM push_queue WHERE id = ?').bind(Number(id))));
    },
    /**
     * Legs are only ever added: a row keeps the moment it first arrived, which
     * is what the ranking later compares with the real kick-off, and a leg the
     * client stopped listing still gets decided by the referee.
     */
    async syncLegs(accountId, indexed, now) {
      await ensure();
      const taking = indexed.slice(0, SWEEP.legs);
      const statements = taking.map((leg) =>
        db
          .prepare(
            "INSERT OR IGNORE INTO bet_legs (account_id, bet_id, match_id, league, day, market, kickoff, indexed_at, placed_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
          )
          .bind(accountId, leg.betId, leg.matchId, leg.league, leg.day, leg.market, leg.kickoff, now, Number(leg.placedAt) || 0),
      );
      if (statements.length === 0) return [];
      const results = await db.batch(statements);
      // `INSERT OR IGNORE` leaves an old row alone: only a fresh row means this
      // push is the one that brought the leg in, at this very moment.
      return taking.filter((leg, i) => (results?.[i]?.meta?.changes ?? 0) > 0);
    },
    async dueLegGroups(cutoff, limit) {
      await ensure();
      const rows = await db
        .prepare(
          "SELECT league, day FROM bet_legs WHERE status = 'pending' AND kickoff <= ? GROUP BY league, day ORDER BY MIN(kickoff) ASC LIMIT ?",
        )
        .bind(cutoff, limit)
        .all();
      return (rows?.results ?? []).map((row) => ({ league: row.league, day: row.day }));
    },
    async dueKickoffs(from, to, limit) {
      await ensure();
      const rows = await db
        .prepare(
          `SELECT account_id AS accountId, bet_id AS betId, MIN(kickoff) AS kickoff
           FROM bet_legs
           WHERE status = 'pending' AND kickoff >= ? AND kickoff <= ? AND kickoff_warned_at IS NULL
           GROUP BY account_id, bet_id
           ORDER BY kickoff ASC LIMIT ?`,
        )
        .bind(from, to, Math.max(1, Number(limit) || 50))
        .all();
      return (rows?.results ?? []).map((row) => ({
        accountId: row.accountId,
        betId: row.betId,
        kickoff: Number(row.kickoff) || 0,
      }));
    },
    async markKickoffWarned(accountId, betId, now) {
      await ensure();
      const result = await db
        .prepare(
          'UPDATE bet_legs SET kickoff_warned_at = ? WHERE account_id = ? AND bet_id = ? AND kickoff_warned_at IS NULL',
        )
        .bind(now, accountId, betId)
        .run();
      return (result?.meta?.changes ?? 0) > 0;
    },
    async pendingLegsFor(league, day, cutoff, limit) {
      await ensure();
      const rows = await db
        .prepare(
          "SELECT account_id AS accountId, bet_id AS betId, match_id AS matchId, market, kickoff, indexed_at AS indexedAt, placed_at AS placedAt FROM bet_legs WHERE status = 'pending' AND league = ? AND day = ? AND kickoff <= ? LIMIT ?",
        )
        .bind(league, day, cutoff, limit)
        .all();
      return rows?.results ?? [];
    },
    async matchInterest(ids, now) {
      await ensure();
      if (ids.length === 0) return [];
      const holes = ids.map(() => '?').join(', ');
      const rows = await db
        .prepare(
          `SELECT match_id AS matchId, COUNT(DISTINCT account_id) AS people FROM bet_legs WHERE status = 'pending' AND kickoff > ? AND match_id IN (${holes}) GROUP BY match_id`,
        )
        .bind(now, ...ids)
        .all();
      return rows?.results ?? [];
    },
    async settleLeg({ accountId, betId, matchId, status, score, now, realKickoff, reason }) {
      await ensure();
      const result = await db
        .prepare(
          "UPDATE bet_legs SET status = ?, score = ?, settled_at = ?, real_kickoff = ?, reason = ? WHERE account_id = ? AND bet_id = ? AND match_id = ? AND status = 'pending'",
        )
        .bind(status, score, now, realKickoff, reason ?? null, accountId, betId, matchId)
        .run();
      return (result?.meta?.changes ?? 0) > 0;
    },
    /**
     * Bets with a leg placed once its match had started. `COALESCE` makes a row
     * indexed before the bet's own record was kept fall back to its arrival,
     * which is the only other clock there is.
     */
    async lateTickets(grace, limit) {
      await ensure();
      const rows = await db
        .prepare(
          "SELECT DISTINCT account_id AS accountId, bet_id AS betId FROM bet_legs WHERE status = 'pending' AND COALESCE(NULLIF(placed_at, 0), indexed_at) > kickoff + ? LIMIT ?",
        )
        .bind(grace, limit)
        .all();
      return rows?.results ?? [];
    },
    // Legs that only reached the server after their own match had started: what
    // the push could not decide while the feed was down. Newest first, so a sweep
    // with a group budget still looks at the matches being played now.
    async lateArrivals(grace, limit) {
      await ensure();
      const rows = await db
        .prepare(
          "SELECT account_id AS accountId, bet_id AS betId, match_id AS matchId, league, day, kickoff, indexed_at AS indexedAt, placed_at AS placedAt FROM bet_legs WHERE status = 'pending' AND indexed_at > kickoff + ? ORDER BY indexed_at DESC LIMIT ?",
        )
        .bind(grace, limit)
        .all();
      return rows?.results ?? [];
    },
    // Annuls every leg of one ticket, so the whole bet is refunded instead of
    // paying with the selections that had not started yet.
    async voidBet(accountId, betId, now, reason) {
      await ensure();
      const result = await db
        .prepare(
          "UPDATE bet_legs SET status = 'void', score = NULL, settled_at = ?, real_kickoff = NULL, reason = ? WHERE account_id = ? AND bet_id = ? AND status = 'pending'",
        )
        .bind(now, reason ?? null, accountId, betId)
        .run();
      return result?.meta?.changes ?? 0;
    },
    async legsOfBet(accountId, betId) {
      await ensure();
      const rows = await db
        .prepare(
          'SELECT match_id AS matchId, status, kickoff, real_kickoff AS realKickoff, indexed_at AS indexedAt, placed_at AS placedAt, reason FROM bet_legs WHERE account_id = ? AND bet_id = ?',
        )
        .bind(accountId, betId)
        .all();
      return (rows?.results ?? []).map((row) => ({
        matchId: String(row.matchId ?? ''),
        status: row.status,
        realKickoff: row.realKickoff === null || row.realKickoff === undefined ? null : Number(row.realKickoff),
        indexedAt: Number(row.indexedAt) || 0,
        placedAt: Number(row.placedAt) || 0,
        reason: row.reason ?? null,
      }));
    },
    async legsOfAccount(accountId) {
      await ensure();
      const rows = await db
        .prepare(
          'SELECT bet_id AS betId, match_id AS matchId, status, score, settled_at AS settledAt, reason FROM bet_legs WHERE account_id = ?',
        )
        .bind(accountId)
        .all();
      return (rows?.results ?? []).map((row) => ({
        betId: row.betId,
        matchId: String(row.matchId ?? ''),
        status: row.status,
        score: row.score ?? null,
        settledAt: row.settledAt === null || row.settledAt === undefined ? null : Number(row.settledAt),
        reason: row.reason ?? null,
      }));
    },
    async claimTicket(accountId, betId, now) {
      await ensure();
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO scored_bets (account_id, bet_id, at)
           SELECT ?, ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM bet_legs WHERE account_id = ? AND bet_id = ? AND status = 'pending'
           )`,
        )
        .bind(accountId, betId, now, accountId, betId)
        .run();
      return (result?.meta?.changes ?? 0) > 0;
    },
    async setClaimScore(accountId, betId, xp) {
      await ensure();
      await db
        .prepare('UPDATE scored_bets SET xp = ? WHERE account_id = ? AND bet_id = ?')
        .bind(Number(xp) || 0, accountId, betId)
        .run();
    },
    async claimScores(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT bet_id AS betId, xp FROM scored_bets WHERE account_id = ?')
        .bind(accountId)
        .all();
      return new Map((rows?.results ?? []).map((row) => [row.betId, Number(row.xp) || 0]));
    },
    async setQuote(accountId, betId, quote) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO cashout_quotes (account_id, bet_id, offer_id, value, stake, state_key, at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, bet_id) DO UPDATE SET
             offer_id = excluded.offer_id, value = excluded.value, stake = excluded.stake,
             state_key = excluded.state_key, at = excluded.at, expires_at = excluded.expires_at`,
        )
        .bind(accountId, betId, quote.offerId, quote.value, quote.stake, quote.stateKey, quote.at, quote.expiresAt)
        .run();
    },
    async getQuote(accountId, betId) {
      await ensure();
      const row = await db
        .prepare(
          'SELECT offer_id AS offerId, value, stake, state_key AS stateKey, at, expires_at AS expiresAt FROM cashout_quotes WHERE account_id = ? AND bet_id = ?',
        )
        .bind(accountId, betId)
        .first();
      return row
        ? {
            ...row,
            value: Number(row.value) || 0,
            stake: Number(row.stake) || 0,
            at: Number(row.at) || 0,
            expiresAt: Number(row.expiresAt) || 0,
          }
        : null;
    },
    async deleteQuote(accountId, betId) {
      await ensure();
      await db.prepare('DELETE FROM cashout_quotes WHERE account_id = ? AND bet_id = ?').bind(accountId, betId).run();
    },
    async cashoutRecord(accountId, betId) {
      await ensure();
      const row = await db
        .prepare('SELECT bet_id AS betId, value, stake, xp, at FROM cashouts WHERE account_id = ? AND bet_id = ?')
        .bind(accountId, betId)
        .first();
      return row
        ? { betId: row.betId, value: Number(row.value) || 0, stake: Number(row.stake) || 0, xp: Number(row.xp) || 0, at: Number(row.at) || 0 }
        : null;
    },
    async rememberLocalCashouts(accountId, betIds, now) {
      await ensure();
      if (!Array.isArray(betIds) || betIds.length === 0) return;
      await db.batch(
        betIds.slice(0, MAX_BETS).map((betId) =>
          db
            .prepare(
              `INSERT OR IGNORE INTO local_cashouts (account_id, bet_id, at)
               SELECT ?, ?, ?
               WHERE NOT EXISTS (SELECT 1 FROM cashouts WHERE account_id = ? AND bet_id = ?)`,
            )
            .bind(accountId, betId, now, accountId, betId),
        ),
      );
    },
    async localCashout(accountId, betId) {
      await ensure();
      const row = await db
        .prepare('SELECT 1 AS ok FROM local_cashouts WHERE account_id = ? AND bet_id = ?')
        .bind(accountId, betId)
        .first();
      return Boolean(row);
    },
    async localCashoutIds(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT bet_id AS betId FROM local_cashouts WHERE account_id = ?')
        .bind(accountId)
        .all();
      return (rows?.results ?? []).map((row) => row.betId);
    },
    async rememberBetTerms(accountId, terms, now) {
      await ensure();
      if (!Array.isArray(terms) || terms.length === 0) return;
      const existing = await db
        .prepare('SELECT bet_id AS betId FROM bet_terms WHERE account_id = ?')
        .bind(accountId)
        .all();
      const seen = new Set((existing?.results ?? []).map((row) => row.betId));
      const fresh = terms.filter((term) => !seen.has(term.betId));
      if (fresh.length === 0) return;
      await db.batch(
        fresh.map((term) =>
          db
            .prepare(
              'INSERT OR IGNORE INTO bet_terms (account_id, bet_id, stake, odds, placed_at, legs, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            )
            .bind(accountId, term.betId, term.stake, term.odds, Number(term.placedAt) || 0, JSON.stringify(term.legs), now),
        ),
      );
    },
    async betTermIds(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT bet_id AS betId FROM bet_terms WHERE account_id = ?')
        .bind(accountId)
        .all();
      return (rows?.results ?? []).map((row) => row.betId);
    },
    async betTermsList(accountId) {
      await ensure();
      const rows = await db
        .prepare(
          'SELECT bet_id AS betId, stake, odds, placed_at AS placedAt, legs, at FROM bet_terms WHERE account_id = ?',
        )
        .bind(accountId)
        .all();
      const out = [];
      for (const row of rows?.results ?? []) {
        let legs;
        try {
          legs = JSON.parse(row.legs);
        } catch {
          continue;
        }
        if (!Array.isArray(legs)) continue;
        out.push({
          betId: row.betId,
          stake: Number(row.stake) || 0,
          odds: Number(row.odds) || 0,
          placedAt: Number(row.placedAt) || 0,
          legs,
          at: Number(row.at) || 0,
        });
      }
      return out;
    },
    async refuseBetTerms(accountId, betIds, now) {
      await ensure();
      if (!Array.isArray(betIds) || betIds.length === 0) return;
      await db.batch(
        betIds.map((betId) =>
          db
            .prepare('INSERT OR IGNORE INTO refused_bets (account_id, bet_id, at) VALUES (?, ?, ?)')
            .bind(accountId, betId, now),
        ),
      );
    },
    async refusedBetIds(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT bet_id AS betId FROM refused_bets WHERE account_id = ?')
        .bind(accountId)
        .all();
      return (rows?.results ?? []).map((row) => row.betId);
    },
    async bankOf(accountId) {
      await ensure();
      const rows = await db
        .prepare(
          `SELECT t.bet_id AS betId, t.stake, t.odds,
             (SELECT COUNT(*) FROM bet_legs l WHERE l.account_id = t.account_id AND l.bet_id = t.bet_id AND l.status = 'pending') AS pending,
             (SELECT COUNT(*) FROM bet_legs l WHERE l.account_id = t.account_id AND l.bet_id = t.bet_id AND l.status = 'lost') AS lost,
             (SELECT COUNT(*) FROM bet_legs l WHERE l.account_id = t.account_id AND l.bet_id = t.bet_id AND l.status = 'won') AS won,
             (SELECT COUNT(*) FROM bet_legs l WHERE l.account_id = t.account_id AND l.bet_id = t.bet_id AND l.status = 'void') AS voided
           FROM bet_terms t WHERE t.account_id = ?`,
        )
        .bind(accountId)
        .all();
      const paid = await db
        .prepare('SELECT bet_id AS betId, value, stake FROM cashouts WHERE account_id = ?')
        .bind(accountId)
        .all();
      const localRows = await db
        .prepare('SELECT bet_id AS betId FROM local_cashouts WHERE account_id = ?')
        .bind(accountId)
        .all();
      const terms = (rows?.results ?? []).map((row) => ({
        betId: row.betId,
        stake: Number(row.stake) || 0,
        odds: Number(row.odds) || 0,
        statuses: [
          ...Array(Number(row.pending) || 0).fill('pending'),
          ...Array(Number(row.lost) || 0).fill('lost'),
          ...Array(Number(row.won) || 0).fill('won'),
          ...Array(Number(row.voided) || 0).fill('void'),
        ],
      }));
      return bankFromLedger(
        terms,
        paid?.results ?? [],
        (term) => term.statuses,
        new Set((localRows?.results ?? []).map((row) => row.betId)),
      );
    },
    async betTerms(accountId, betId) {
      await ensure();
      const row = await db
        .prepare(
          'SELECT bet_id AS betId, stake, odds, placed_at AS placedAt, legs, at FROM bet_terms WHERE account_id = ? AND bet_id = ?',
        )
        .bind(accountId, betId)
        .first();
      if (!row) return null;
      let legs = null;
      try {
        legs = JSON.parse(row.legs);
      } catch {
        return null;
      }
      if (!Array.isArray(legs)) return null;
      return {
        betId: row.betId,
        stake: Number(row.stake) || 0,
        odds: Number(row.odds) || 0,
        placedAt: Number(row.placedAt) || 0,
        legs,
        at: Number(row.at) || 0,
      };
    },
    async recordCashout(accountId, betId, { value, stake, xp }, now) {
      await ensure();
      const existing = await this.cashoutRecord(accountId, betId);
      if (existing) return existing;
      const scoredRow = await db
        .prepare('SELECT 1 AS ok FROM scored_bets WHERE account_id = ? AND bet_id = ?')
        .bind(accountId, betId)
        .first();
      if (scoredRow) return null;
      const inserted = await db
        .prepare('INSERT OR IGNORE INTO cashouts (account_id, bet_id, value, stake, xp, at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(accountId, betId, Number(value) || 0, Number(stake) || 0, Number(xp) || 0, now)
        .run();
      if ((inserted?.meta?.changes ?? 0) === 0) return this.cashoutRecord(accountId, betId);
      const claim = await db
        .prepare('INSERT OR IGNORE INTO scored_bets (account_id, bet_id, at, xp) VALUES (?, ?, ?, ?)')
        .bind(accountId, betId, now, Number(xp) || 0)
        .run();
      if ((claim?.meta?.changes ?? 0) === 0) {
        await db.prepare('DELETE FROM cashouts WHERE account_id = ? AND bet_id = ?').bind(accountId, betId).run();
        return null;
      }
      return { betId, value: Number(value) || 0, stake: Number(stake) || 0, xp: Number(xp) || 0, at: now };
    },
    async cashoutsOf(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT bet_id AS betId, value FROM cashouts WHERE account_id = ?')
        .bind(accountId)
        .all();
      return new Map((rows?.results ?? []).map((row) => [row.betId, Number(row.value) || 0]));
    },
    async cashoutRecords(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT bet_id AS betId, value, stake, xp, at FROM cashouts WHERE account_id = ?')
        .bind(accountId)
        .all();
      return (rows?.results ?? []).map((row) => ({
        betId: row.betId,
        value: Number(row.value) || 0,
        stake: Number(row.stake) || 0,
        xp: Number(row.xp) || 0,
        at: Number(row.at) || 0,
      }));
    },
    async claimsSince(accountId, since) {
      await ensure();
      const rows = await db
        .prepare(
          'SELECT bet_id AS betId, at, xp FROM scored_bets WHERE account_id = ? AND at >= ? ORDER BY at DESC, bet_id DESC',
        )
        .bind(accountId, since)
        .all();
      return (rows?.results ?? []).map((row) => ({
        betId: row.betId,
        at: Number(row.at) || 0,
        xp: Number(row.xp) || 0,
      }));
    },
    async claimedAccountsSince(since) {
      await ensure();
      const rows = await db
        .prepare('SELECT DISTINCT account_id AS id FROM scored_bets WHERE at >= ?')
        .bind(since)
        .all();
      return (rows?.results ?? []).map((row) => row.id);
    },
    async claimTotals(accountId, since, cap) {
      await ensure();
      if (cap === null) {
        // Profit rule: every claim of the window adds, negative ones included.
        const exact = await db
          .prepare(
            `SELECT COUNT(*) AS tickets, COALESCE(SUM(s.xp), 0) AS xp FROM scored_bets s
             WHERE s.account_id = ? AND s.at >= ?
               AND (s.xp <> 0 OR EXISTS (
                 SELECT 1 FROM bet_legs l
                 WHERE l.account_id = s.account_id AND l.bet_id = s.bet_id AND l.status <> 'void'
               ))`,
          )
          .bind(accountId, since)
          .first();
        return {
          xp: Math.round((Number(exact?.xp) || 0) * 100) / 100 || 0,
          tickets: Number(exact?.tickets) || 0,
        };
      }
      // The running sum, newest ticket first, is the order the total XP was
      // built in: a ticket that does not fit in `cap` was paid before a reset.
      const paid = await db
        .prepare(
          `SELECT COUNT(*) AS tickets, COALESCE(SUM(xp), 0) AS xp FROM (
             SELECT xp, at, SUM(xp) OVER (ORDER BY at DESC, bet_id DESC) AS run
             FROM scored_bets WHERE account_id = ? AND xp > 0
           ) WHERE ROUND(run, 2) <= ? AND at >= ?`,
        )
        .bind(accountId, Number(cap) || 0, since)
        .first();
      // A ticket that paid nothing still counts as play when the referee
      // decided a leg; a refund has every leg void and does not.
      const lost = await db
        .prepare(
          `SELECT COUNT(*) AS tickets FROM scored_bets s
           WHERE s.account_id = ? AND s.at >= ? AND s.xp <= 0
             AND EXISTS (
               SELECT 1 FROM bet_legs l
               WHERE l.account_id = s.account_id AND l.bet_id = s.bet_id AND l.status <> 'void'
             )`,
        )
        .bind(accountId, since)
        .first();
      return {
        xp: Math.round((Number(paid?.xp) || 0) * 100) / 100,
        tickets: (Number(paid?.tickets) || 0) + (Number(lost?.tickets) || 0),
      };
    },
    async accountsWithPayload(limit) {
      await ensure();
      const rows = await db
        .prepare('SELECT id, nickname, payload FROM accounts WHERE payload IS NOT NULL AND nickname IS NOT NULL LIMIT ?')
        .bind(limit)
        .all();
      return rows?.results ?? [];
    },
    async settledLegs(accountId, after, limit) {
      await ensure();
      const rows = await db
        .prepare(
          "SELECT bet_id AS betId, match_id AS matchId, status, score, settled_at AS settledAt, reason FROM bet_legs WHERE account_id = ? AND status <> 'pending' AND settled_at > ? ORDER BY settled_at ASC LIMIT ?",
        )
        .bind(accountId, after, limit)
        .all();
      return rows?.results ?? [];
    },
    async expireLegs(cutoff, now) {
      await ensure();
      const rows = await db
        .prepare(
          "UPDATE bet_legs SET status = 'void', settled_at = ?, real_kickoff = NULL, reason = 'expired' WHERE status = 'pending' AND kickoff <= ? RETURNING account_id AS accountId, bet_id AS betId",
        )
        .bind(now, cutoff)
        .all();
      return rows?.results ?? [];
    },
    async markSweep(at, detail) {
      await ensure();
      await db
        .prepare(
          'INSERT INTO sweep_state (id, at, detail) VALUES (?, ?, ?)\n           ON CONFLICT(id) DO UPDATE SET at = excluded.at, detail = excluded.detail',
        )
        .bind('last', at, JSON.stringify(detail ?? null))
        .run();
    },
    async lastSweep() {
      await ensure();
      const row = await db.prepare('SELECT at, detail FROM sweep_state WHERE id = ?').bind('last').first();
      if (!row) return null;
      let detail = null;
      try {
        detail = row.detail ? JSON.parse(row.detail) : null;
      } catch {
        detail = null;
      }
      return { at: Number(row.at) || 0, detail };
    },
    // Two rows: `scheduler` is the GitHub schedule, `scheduler-cron` an external
    // cron calling `/api/tick?source=cron`. Kept apart so one cannot answer for
    // the other in `/api/scheduler/status`.
    async markSchedulerPing(at, source = 'primary') {
      await ensure();
      await db
        .prepare(
          "INSERT INTO sweep_state (id, at, detail) VALUES (?, ?, NULL)\n           ON CONFLICT(id) DO UPDATE SET at = excluded.at",
        )
        .bind(source === 'cron' ? 'scheduler-cron' : 'scheduler', at)
        .run();
    },
    async lastSchedulerPing(source = 'primary') {
      await ensure();
      const row = await db
        .prepare('SELECT at FROM sweep_state WHERE id = ?')
        .bind(source === 'cron' ? 'scheduler-cron' : 'scheduler')
        .first();
      return row ? Number(row.at) || 0 : null;
    },
    // The feed's last clean answer lives apart from the sweep's own row, so a
    // failing sweep can never age it into looking fresh.
    async markConfirmed(at) {
      await ensure();
      await db
        .prepare(
          "INSERT INTO sweep_state (id, at, detail) VALUES ('confirmed', ?, NULL)\n           ON CONFLICT(id) DO UPDATE SET at = excluded.at",
        )
        .bind(at)
        .run();
    },
    async lastConfirmed() {
      await ensure();
      const row = await db.prepare("SELECT at FROM sweep_state WHERE id = 'confirmed'").first();
      return row ? Number(row.at) || 0 : null;
    },
    async pruneLegs(cutoff) {
      await ensure();
      await db.prepare("DELETE FROM bet_legs WHERE status <> 'pending' AND settled_at <= ?").bind(cutoff).run();
    },
    feedTrafficBatched: true,
    async addFeedTraffic(day, delta) {
      await ensure();
      return traffic.addFeedTraffic(day, delta);
    },
    async feedTraffic(day) {
      await ensure();
      return traffic.feedTraffic(day);
    },
    async addFeedAlert(day, alert, now) {
      await ensure();
      return traffic.addFeedAlert(day, alert, now);
    },
    async listFeedAlerts(limit = 10) {
      await ensure();
      return traffic.listFeedAlerts(limit);
    },
    async cardSnapshotsSaved(accountId) {
      await ensure();
      const row = await db
        .prepare('SELECT 1 AS ok FROM card_snapshot_sync WHERE account_id = ?')
        .bind(accountId)
        .first();
      return Boolean(row);
    },
    async saveCardSnapshots(accountId, snapshots, now) {
      await ensure();
      const statements = (Array.isArray(snapshots) ? snapshots : [])
        .slice(0, MAX_BETS)
        .map((snapshot) =>
          db
            .prepare(
              'INSERT OR IGNORE INTO card_snapshots (account_id, bet_id, data, at) VALUES (?, ?, ?, ?)',
            )
            .bind(accountId, snapshot.id, JSON.stringify(snapshot), now),
        );
      statements.push(
        db
          .prepare('INSERT OR IGNORE INTO card_snapshot_sync (account_id, at) VALUES (?, ?)')
          .bind(accountId, now),
      );
      await db.batch(statements);
    },
    async cardSnapshots(accountId) {
      await ensure();
      const rows = await db
        .prepare('SELECT data FROM card_snapshots WHERE account_id = ?')
        .bind(accountId)
        .all();
      const out = [];
      for (const row of rows?.results ?? []) {
        try {
          const snapshot = JSON.parse(row.data);
          if (snapshot && typeof snapshot === 'object') out.push(snapshot);
        } catch {
          /* skip an unreadable snapshot */
        }
      }
      return out;
    },
    async updateCardSnapshot(accountId, snapshot) {
      await ensure();
      const row = await db
        .prepare('SELECT data FROM card_snapshots WHERE account_id = ? AND bet_id = ?')
        .bind(accountId, snapshot?.id)
        .first();
      if (!row) return false;
      let current;
      try {
        current = JSON.parse(row.data);
      } catch {
        return false;
      }
      if (!current || current.status !== 'pending' || snapshot.status === 'pending') return false;
      await db
        .prepare('UPDATE card_snapshots SET data = ? WHERE account_id = ? AND bet_id = ?')
        .bind(JSON.stringify({ ...current, ...snapshot }), accountId, snapshot.id)
        .run();
      return true;
    },
    /**
     * What the feed has written for one day, in the same count the write guard
     * reads. One read, no write; `null` before the feed tables exist.
     */
    async feedSpend(day) {
      try {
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
      } catch {
        return null;
      }
    },
  };
}

function scoreNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.replace(/[^0-9]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * ESPN status wording that means the match will not produce a result.
 *
 * A suspended match may still resume and a forfeit is awarded a score, so
 * neither is annulled here: if they never finish, the missing-match rule takes
 * over a day after kick-off.
 */
const VOID_WORDS = /POSTPON|CANCEL|ABANDON/i;

function annulledEvent(event, competition) {
  const type = competition?.status?.type ?? event?.status?.type ?? {};
  return VOID_WORDS.test(`${type.name ?? ''} ${type.description ?? ''}`);
}

/**
 * Final scores of one league/day, keyed by the ESPN event id the app uses, plus
 * the ids the scoreboard reports as cancelled, postponed or abandoned and the
 * real kick-off of every event it lists.
 */
export async function fetchFinalScores(fetchImpl, league, day) {
  const url = `${ESPN_BASE}/${encodeURIComponent(league)}/scoreboard?dates=${day.replace(/-/g, '')}`;
  const response = await fetchImpl(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`ESPN ${response.status}`);
  const json = await response.json();

  const scores = new Map();
  const voids = new Set();
  const starts = new Map();
  // The matches the scoreboard shows under way: their real kick-off is known, so
  // a leg that only arrived after it can be annulled before the final score.
  const live = new Set();
  for (const event of Array.isArray(json?.events) ? json.events : []) {
    const competition = event?.competitions?.[0];
    const id = String(event?.id ?? competition?.id);
    const startsAt = Date.parse(event?.date);
    if (Number.isFinite(startsAt)) starts.set(id, startsAt);
    if (annulledEvent(event, competition)) {
      voids.add(id);
      continue;
    }
    const completed = competition?.status?.type?.completed ?? event?.status?.type?.completed;
    const state = competition?.status?.type?.state ?? event?.status?.type?.state;
    if (!completed && state === 'in') live.add(id);
    if (!completed) continue;
    const competitors = Array.isArray(competition?.competitors) ? competition.competitors : [];
    const home = competitors.find((team) => team?.homeAway === 'home');
    const away = competitors.find((team) => team?.homeAway === 'away');
    const gh = scoreNumber(home?.score);
    const ga = scoreNumber(away?.score);
    if (gh === null || ga === null) continue;
    scores.set(id, { gh, ga });
  }
  return { scores, voids, starts, live };
}

/** Tickets the phone marked cashed without asking the server for a price. */
function localCashoutsOf(payload) {
  const out = [];
  for (const bet of betsOf(payload)) {
    if (!bet || typeof bet.id !== 'string' || bet.id.length === 0) continue;
    if (bet.status === 'cashed') out.push(bet.id);
  }
  return out;
}

function betStatusesOf(payload) {
  const statuses = new Map();
  for (const bet of betsOf(payload)) {
    if (!bet || typeof bet.id !== 'string' || bet.id.length === 0) continue;
    statuses.set(bet.id, typeof bet.status === 'string' ? bet.status : '');
  }
  return statuses;
}

/** Pending tickets the server has not validated or refused yet. */
async function pendingValidationIds(store, accountId, payload) {
  const known = new Set();
  try {
    if (typeof store.betTermIds === 'function') {
      for (const betId of await store.betTermIds(accountId)) known.add(betId);
    }
    if (typeof store.refusedBetIds === 'function') {
      for (const betId of await store.refusedBetIds(accountId)) known.add(betId);
    }
  } catch {
    return [];
  }
  const waiting = [];
  for (const bet of betsOf(payload)) {
    if (!bet || typeof bet.id !== 'string' || bet.id.length === 0) continue;
    if (bet.status === 'pending' && !known.has(bet.id)) waiting.push(bet.id);
  }
  return waiting;
}

/**
 * Keeps those tickets on the server, so closeTicket never reads the backup.
 * Only a ticket whose first server state is already cashed counts: a ticket
 * seen pending cannot become a local cash-out later to block its close or XP.
 */
async function rememberLocalCashouts(store, accountId, payload, now, previousPayload) {
  if (typeof store.rememberLocalCashouts !== 'function') return;
  const betIds = localCashoutsOf(payload);
  if (betIds.length === 0) return;
  const previous = betStatusesOf(previousPayload);
  let known = null;
  if (typeof store.betTermIds === 'function') {
    try {
      known = new Set(await store.betTermIds(accountId));
    } catch {
      known = null;
    }
  }
  const firstState = betIds.filter((betId) => {
    if (previous.has(betId)) return previous.get(betId) === 'cashed';
    if (known?.has(betId)) return false;
    return true;
  });
  if (firstState.length === 0) return;
  try {
    await store.rememberLocalCashouts(accountId, firstState, now);
  } catch {
    /* the next sync tries again; closeTicket never reads the backup */
  }
}

/**
 * Saves the immutable public snapshot of every ticket the server does not track
 * in bet_terms or refused_bets, once per account at its first sync. The marker
 * makes later pushes stop reading the editable backup for the public card.
 */
async function rememberCardSnapshots(store, accountId, payload, now) {
  if (typeof store.saveCardSnapshots !== 'function' || typeof store.cardSnapshotsSaved !== 'function') return;
  try {
    if (await store.cardSnapshotsSaved(accountId)) return;
  } catch {
    return;
  }
  const known = new Set();
  try {
    if (typeof store.betTermIds === 'function') {
      for (const betId of await store.betTermIds(accountId)) known.add(betId);
    }
    if (typeof store.refusedBetIds === 'function') {
      for (const betId of await store.refusedBetIds(accountId)) known.add(betId);
    }
  } catch {
    return;
  }
  const snapshots = [];
  const seen = new Set();
  for (const bet of betsOf(payload)) {
    if (!bet || typeof bet.id !== 'string' || bet.id.length === 0) continue;
    if (known.has(bet.id) || seen.has(bet.id)) continue;
    const row = legacyCardRow(bet);
    if (!row.id) continue;
    seen.add(bet.id);
    snapshots.push(row);
  }
  try {
    await store.saveCardSnapshots(accountId, snapshots, now);
  } catch {
    /* the next sync tries again */
  }
}

/**
 * The stake and odds of every ticket in a backup, taken from the first sync
 * that brings each ticket. The cash-out reads only this record, so a phone
 * cannot change its stake or odds later to raise the close value.
 */
function betTermsFromPayload(payload) {
  if (typeof payload !== 'string' || payload.length === 0) return [];
  let bets;
  try {
    bets = JSON.parse(payload)?.wallet?.bets;
  } catch {
    return [];
  }
  if (!Array.isArray(bets)) return [];
  const out = [];
  for (const bet of bets) {
    if (!bet || typeof bet !== 'object' || typeof bet.id !== 'string' || bet.id.length === 0) continue;
    const stake = Number(bet.stake);
    if (!Number.isFinite(stake) || stake <= 0) continue;
    const rawLegs = Array.isArray(bet.legs) ? bet.legs : [];
    if (rawLegs.length === 0) continue;
    const legs = [];
    let valid = true;
    for (const leg of rawLegs) {
      if (!leg || typeof leg.matchId !== 'string' || leg.matchId.length === 0) {
        valid = false;
        break;
      }
      if (typeof leg.market !== 'string' || leg.market.length === 0) {
        valid = false;
        break;
      }
      const odds = Number(leg.odds);
      if (!Number.isFinite(odds) || odds <= 0) {
        valid = false;
        break;
      }
      legs.push({
        matchId: leg.matchId,
        market: leg.market,
        odds,
        kickoff: typeof leg.kickoff === 'string' ? leg.kickoff : '',
        league: typeof leg.league === 'string' ? leg.league : '',
        leagueSlug: typeof leg.leagueSlug === 'string' ? leg.leagueSlug : '',
        label: typeof leg.label === 'string' ? leg.label : '',
        homeName: typeof leg.homeName === 'string' ? leg.homeName : '',
        awayName: typeof leg.awayName === 'string' ? leg.awayName : '',
      });
    }
    if (!valid) continue;
    const odds = Number(bet.odds);
    out.push({
      betId: bet.id,
      stake,
      odds: Number.isFinite(odds) && odds > 0 ? odds : Math.round(legs.reduce((acc, leg) => acc * leg.odds, 1) * 100) / 100,
      placedAt: Number(bet.placedAt) || 0,
      status: typeof bet.status === 'string' ? bet.status : '',
      settledAt: Number(bet.settledAt) || 0,
      legs,
    });
  }
  return out;
}

/** How far the submitted odd may sit above the feed price at the first sync. */
const TERMS_ODDS_TOLERANCE = 1.5;

/** The bank every account starts with, as in src/lib/wallet.ts. */
const START_BALANCE = 100;

/** One day, for the bonus allowance below. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Points the app can grant outside a ticket in one day: the daily bonus, the
 * missions and the achievements. The server cannot see them, so the stake limit
 * allows for them.
 */
const BONUS_PER_DAY = 100;

/** The allowance of a brand-new account: one day of bonuses. */
const BONUS_START = 100;

/** The allowance stops growing here, so an old account cannot bet without limit. */
const BONUS_MAX = 2000;

/**
 * How far above the server's bank a stake may go. It grows with the age of the
 * account, because the bonuses the server cannot see pile up day after day, and
 * it stops at BONUS_MAX. An account with no start date gets the smallest one.
 */
export function bonusAllowance(createdAt, now) {
  const start = Number(createdAt) || 0;
  const days = start > 0 ? Math.max(0, Math.floor((Number(now) - start) / DAY_MS)) : 0;
  return Math.min(BONUS_MAX, BONUS_START + BONUS_PER_DAY * days);
}

/**
 * The bank the server can vouch for: the start, minus every stake it accepted,
 * plus every payout, cash-out and refund it paid. It never reads the balance or
 * the peak of the phone, so a changed phone cannot raise the stake limit.
 */
function bankFromLedger(terms, cashouts, legsOf, localCashouts = new Set()) {
  let bank = START_BALANCE;
  const cashed = new Set(cashouts.map((row) => row.betId));
  for (const term of terms) {
    const stake = Number(term.stake) || 0;
    if (stake <= 0) continue;
    // A cashed ticket is paid by its own row below, not by its result.
    if (cashed.has(term.betId)) continue;
    // A local cash-out has no server payout: the stake stays spent, never a win.
    if (localCashouts.has(term.betId)) {
      bank -= stake;
      continue;
    }
    const statuses = legsOf(term);
    const live = statuses.filter((status) => status !== 'void').length;
    // An open ticket holds its stake, and a lost one keeps it.
    if (statuses.length === 0 || statuses.some((status) => status === 'pending' || status === 'lost')) {
      bank -= stake;
      continue;
    }
    // Every leg won: the ticket paid stake × odds, and the stake was already out.
    if (live > 0) bank += Math.round(stake * (Number(term.odds) || 0)) - stake;
  }
  for (const row of cashouts) bank += (Number(row.value) || 0) - (Number(row.stake) || 0);
  return Math.round(bank * 100) / 100;
}

/** Whether one ticket's odds are the odds the feed showed before the match. */
function termsMatchFeed(term, matches, now) {
  const product = Math.round(term.legs.reduce((acc, leg) => acc * leg.odds, 1) * 100) / 100;
  if (Math.abs(product - term.odds) > 0.02) return false;
  return term.legs.every((leg) => {
    const match = matches.get(leg.matchId);
    if (!match) return false;
    // The feed's pre-match price is the price the app showed when the ticket
    // was placed, whatever state the match is in now.
    const price = buildMarkets({ ...match, state: 'pre', minute: 0, postponed: false }, now)?.[leg.market];
    if (price === null || price === undefined || price <= 1) return false;
    return leg.odds <= price * TERMS_ODDS_TOLERANCE + 0.01;
  });
}

/** Most new tickets one request validates, and most HTTP feed requests it makes. */
const SYNC_TERMS_LIMIT = 10;
const SYNC_FEED_CALLS_LIMIT = 12;
/** A single ticket may make more calls than the batch budget, but never above this cap. */
const SYNC_FEED_CALLS_MAX = 24;

/** Cache and single-flight key: a budget wrapper shares its base fetch identity. */
const FEED_BASE_FETCH = Symbol('feed base fetch');
function feedIdentity(fetchImpl) {
  return typeof fetchImpl === 'function' && fetchImpl[FEED_BASE_FETCH] ? fetchImpl[FEED_BASE_FETCH] : fetchImpl;
}

/** One HTTP call budget shared by validation and late arrivals in the same sync. */
function syncFeedBudget(fetchImpl, max = SYNC_FEED_CALLS_MAX) {
  const budget = { left: Math.max(0, Number(max) || 0), exhausted: false };
  const fetchWithBudget = async (url, init) => {
            if (budget.left <= 0) {
          budget.exhausted = true;
          bumpMetric('budgetStops');
          throw Object.assign(new Error('feed budget'), { feed: true, budget: true });
        }
    budget.left -= 1;
    return fetchImpl(url, init);
  };
  fetchWithBudget[FEED_BASE_FETCH] = fetchImpl;
  return { fetch: fetchWithBudget, budget };
}

/**
 * Splits the new tickets into the ones whose stake fits the bank the server
 * knows and whose odds match the feed, and the ones it refuses. The feed is read
 * only when a fetch implementation is given; production always gives one.
 *
 * One sync reads at most a few tickets and feed groups. Tickets over that cap
 * are left unregistered for the next sync, so a large payload cannot spend the
 * feed quota in one request.
 *
 * `retry` says the feed did not answer or the feed budget is spent: nothing is
 * decided then, so the ticket is not stored as refused and the next sync asks
 * again.
 */
async function validateBetTerms(terms, bank, allowance, now, fetchImpl, allowFetch) {
  const limit = Math.max(0, Number(bank) || 0) + (Number(allowance) || 0);
  const affordable = terms.filter((term) => term.stake <= limit);
  const refused = terms.filter((term) => term.stake > limit).map((term) => term.betId);
  if (affordable.length === 0) return { valid: [], refused, retry: false, deferred: [] };
  if (typeof fetchImpl !== 'function') return { valid: affordable, refused, retry: false, deferred: [] };
  if (typeof allowFetch === 'function') {
    let allowed = false;
    try {
      allowed = await allowFetch();
    } catch {
      allowed = false;
    }
    if (!allowed) {
      return { valid: [], refused: [], retry: true, deferred: affordable.map((term) => term.betId) };
    }
  }

  const valid = [];
  const deferred = [];
  let retry = false;
  let callsUsed = 0;
  let callsLeft = SYNC_FEED_CALLS_LIMIT;
  let checked = 0;
  const noteCalls = (budget, limit) => {
    const spent = limit - Math.max(0, budget.left);
    callsUsed += spent;
    callsLeft = Math.max(0, SYNC_FEED_CALLS_LIMIT - callsUsed);
  };
  const deferRest = (from) => {
    for (let index = from; index < affordable.length; index += 1) deferred.push(affordable[index].betId);
  };
  for (let index = 0; index < affordable.length; index += 1) {
    const term = affordable[index];
    if (checked >= SYNC_TERMS_LIMIT) {
      deferRest(index);
      break;
    }
    let needed;
    try {
      needed = await uncachedFeedGroups(term.legs, now, fetchImpl);
    } catch {
      retry = true;
      deferRest(index);
      break;
    }
    // Each uncached group needs at least one HTTP request, so a ticket with more
    // groups than the hard call cap is refused without asking the feed.
    if (needed > SYNC_FEED_CALLS_MAX) {
      refused.push(term.betId);
      continue;
    }
    // A single ticket must not wait forever because it spans more groups than
    // one sync budget. The first ticket of the sync may use up to the hard cap;
    // later tickets wait for the next sync when the budget is short.
    const firstTicket = checked === 0 && callsUsed === 0;
    if (needed > callsLeft && !firstTicket) {
      deferred.push(term.betId);
      continue;
    }
    const limit = firstTicket
      ? SYNC_FEED_CALLS_MAX - callsUsed
      : Math.min(callsLeft, SYNC_FEED_CALLS_MAX - callsUsed);
    const budget = { left: limit, exhausted: false };
    let matches;
    try {
      matches = await freshLegMatches(term.legs, now, fetchImpl, budget, { route: 'validation' });
    } catch (error) {
      noteCalls(budget, limit);
      if (error?.budget) {
        if (firstTicket) refused.push(term.betId);
        else deferred.push(term.betId);
        deferRest(index + 1);
        break;
      }
      retry = true;
      deferRest(index);
      break;
    }
    noteCalls(budget, limit);
    if (budget.exhausted) {
      if (firstTicket) refused.push(term.betId);
      else deferred.push(term.betId);
      deferRest(index + 1);
      break;
    }
    checked += 1;
    if (termsMatchFeed(term, matches, now)) valid.push(term);
    else refused.push(term.betId);
  }
  return { valid, refused, retry, deferred };
}

/**
 * Saves the terms of any ticket this account has not stored yet, and returns the
 * bet ids it refused now, so the phone can warn the player.
 *
 * A refused ticket is kept as refused: the next sync does not ask the feed about
 * it again, and the player is warned once.
 */
async function rememberBetTerms(store, accountId, payload, now, fetchImpl, createdAt, allowFetch) {
  const terms = betTermsFromPayload(payload);
  if (terms.length === 0 || typeof store.rememberBetTerms !== 'function') {
    return { unregistered: [], deferred: [] };
  }

  let fresh = terms;
  if (typeof store.betTermIds === 'function') {
    try {
      const known = new Set(await store.betTermIds(accountId));
      if (typeof store.refusedBetIds === 'function') {
        for (const betId of await store.refusedBetIds(accountId)) known.add(betId);
      }
      fresh = terms.filter((term) => !known.has(term.betId));
    } catch {
      return { unregistered: [], deferred: [] };
    }
  }
  // Only a ticket that can still be closed needs terms: an open one, or one the
  // phone closed so recently that the referee may still score it.
  fresh = fresh.filter(
    (term) => term.status === 'pending' || (term.settledAt > 0 && term.settledAt >= now - SETTLED_INDEX_MS),
  );
  if (fresh.length === 0) return { unregistered: [], deferred: [] };

  // The limit comes from the server's own ledger. Without it no terms are
  // stored, so the cash-out and the XP of the ticket stay at zero.
  let bank;
  try {
    bank = typeof store.bankOf === 'function' ? await store.bankOf(accountId) : START_BALANCE;
  } catch {
    return { unregistered: fresh.map((term) => term.betId), deferred: [] };
  }
  const { valid, refused, retry, deferred } = await validateBetTerms(
    fresh,
    bank,
    bonusAllowance(createdAt, now),
    now,
    fetchImpl,
    allowFetch,
  );
  if (valid.length > 0) {
    try {
      await store.rememberBetTerms(accountId, valid, now);
    } catch {
      /* the next sync tries again; a cash-out without terms is refused */
    }
  }
  if (refused.length > 0 && typeof store.refuseBetTerms === 'function') {
    try {
      await store.refuseBetTerms(accountId, refused, now);
    } catch {
      /* the next sync asks the feed again; the ticket stays unregistered */
    }
  }
  const resolved = new Set([...valid.map((term) => term.betId), ...refused]);
  const waiting = new Set(deferred);
  for (const term of fresh) if (!resolved.has(term.betId)) waiting.add(term.betId);
  // A feed that did not answer decides nothing: the ticket is not refused yet.
  return { unregistered: retry ? [] : refused, deferred: [...waiting] };
}

/**
 * The odds a ticket would pay with now, in the arithmetic of payment() in
 * src/lib/wallet.ts: an annulled leg is worth odds 1, so a multiple pays on the
 * legs that survived, rounded to the same two decimals. With every leg standing
 * it is the ticket's own odds, which is already that product.
 *
 * The leg rows are matched by `matchId`, which is why legsOfBet() returns it: a
 * row without one would look like a leg still waiting and pay the old price.
 */
export function destinationOdds(bet, legs) {
  const done = new Map(legs.map((leg) => [leg.matchId, leg.status]));
  const list = Array.isArray(bet?.legs) ? bet.legs : [];
  const live = list.filter((leg) => done.get(leg.matchId) !== 'void');
  const odds =
    live.length === list.length
      ? Number(bet?.odds)
      : Math.round(live.reduce((acc, leg) => acc * (Number(leg.odds) || 0), 1) * 100) / 100;
  return Number.isFinite(odds) && odds > 0 ? odds : null;
}

/**
 * The combined odd of the stored terms for the legs that still count: a leg
 * the referee annulled is worth odds 1, as in destinationOdds(). Null when no
 * valid terms were stored at the first sync.
 */
export function termsOdds(terms, legs) {
  const done = new Map(legs.map((leg) => [leg.matchId, leg.status]));
  const list = Array.isArray(terms?.legs) ? terms.legs : [];
  if (list.length === 0) return null;
  const live = list.filter((leg) => done.get(leg.matchId) !== 'void');
  let product = 1;
  for (const leg of live) {
    const odds = Number(leg?.odds);
    if (!Number.isFinite(odds) || odds <= 0) return null;
    product *= odds;
  }
  const rounded = Math.round(product * 100) / 100;
  return Number.isFinite(rounded) && rounded > 0 ? rounded : null;
}

/** The stake of the ticket at its first sync, or null when no valid terms exist. */
export function stakeOfTerms(terms) {
  const stake = Number(terms?.stake);
  return Number.isFinite(stake) && stake > 0 ? stake : null;
}

/**
 * What a won ticket paid from the stored terms, in the arithmetic of
 * payment() in src/lib/wallet.ts. Null when no valid terms were stored.
 */
export function payoutOfTerms(terms, legs) {
  const stake = stakeOfTerms(terms);
  if (stake === null) return null;
  const odds = termsOdds(terms, legs);
  if (odds === null) return null;
  return Math.round(stake * odds);
}

/**
 * What a won ticket paid, in the arithmetic of payment() in src/lib/wallet.ts.
 * Null when the bank no longer holds the ticket or never said what was staked —
 * the notification then simply leaves the amount out. Exported so a test can
 * compare it with payment() itself across stakes, odds and annulled legs.
 */
export function payoutOfBet(bet, legs) {
  const stake = Number(bet?.stake);
  if (!Number.isFinite(stake) || stake <= 0) return null;
  const odds = destinationOdds(bet, legs);
  if (odds === null) return null;
  return Math.round(stake * odds);
}

/**
 * The notice a multiple still waiting on other legs deserves when one of its
 * selections is annulled: the ticket stays open, but what it can pay changed,
 * and the player is looking at a number that no longer applies.
 *
 * Only an open ticket is worth telling: once the last leg is decided the normal
 * result notification takes over, and an all-void ticket closes as a refund.
 * Null when this is a single, the ticket already closed, or the bank no longer
 * explains it.
 */
export async function openVoidNotice(store, { accountId, betId }) {
  const terms = typeof store.betTerms === 'function' ? await store.betTerms(accountId, betId) : null;
  const termLegs = Array.isArray(terms?.legs) ? terms.legs : [];
  if (termLegs.length < 2) return null;
  const termIds = new Set(termLegs.map((leg) => leg.matchId));
  const rows = (await store.legsOfBet(accountId, betId)).filter((row) => termIds.has(row.matchId));
  if (rows.length < 2) return null;
  if (!rows.some((row) => row.status === 'pending')) return null;
  const odds = termsOdds(terms, rows);
  if (odds === null) return null;
  return {
    accountId,
    betId,
    odds,
    cause: rows.find((row) => row.status === 'void' && row.reason)?.reason ?? null,
  };
}

/** Cash-out: the server prices the close from a fresh scoreboard, never from the phone. */
const CASHOUT_TIMEOUT_MS = 4000;
const CASHOUT_QUOTE_MS = 30 * 1000;
/** Most real HTTP feed requests one cash-out quote or confirmation may make. */
const CASHOUT_FEED_CALLS_MAX = 24;

/** The slug of a leg for the cash-out feed, Portugal and cups included. */
function cashoutSlug(leg) {
  const raw =
    typeof leg?.leagueSlug === 'string' && leg.leagueSlug.length > 0
      ? leg.leagueSlug
      : typeof leg?.league === 'string'
        ? leg.league.trim()
        : '';
  const code = raw.toUpperCase();
  const candidates = [raw, LEAGUE_SLUGS[code]];
  for (const slug of candidates) {
    if (!slug) continue;
    if (PORTUGAL_LEAGUES.some((l) => l.slug === slug)) return slug;
    if (CUP_LEAGUES.some((l) => l.slug === slug)) return slug;
  }
  return slugOfLeg(leg);
}

/** fetch with a hard timeout and one retry on a network error (not on a timeout). */
function guardedFetch(fetchImpl, timeoutMs = CASHOUT_TIMEOUT_MS) {
  return async (url, init = {}, meta) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { timeout: true })), timeoutMs);
        });
        const res = await Promise.race([fetchImpl(url, init, meta), timeout]);
        clearTimeout(timer);
        if (!res || !res.ok) {
          throw Object.assign(new Error(`feed ${res?.status ?? 0}`), { feed: true });
        }
        return res;
      } catch (error) {
        clearTimeout(timer);
        if (error?.budget) throw error;
        if (attempt === 0 && !error?.timeout && !error?.feed) continue;
        throw Object.assign(new Error('feed unavailable'), { feed: true });
      }
    }
    throw Object.assign(new Error('feed unavailable'), { feed: true });
  };
}

const leagueMeta = (slug) =>
  PORTUGAL_LEAGUES.find((l) => l.slug === slug) ??
  CUP_LEAGUES.find((l) => l.slug === slug) ??
  { slug, name: slug, abbr: '' };

/**
 * One feed reader for cash-out, term checks and late arrivals.
 *
 * It has three layers: a short memory cache per fetch function, a shared edge
 * cache for the production fetch (so another isolate can reuse the answer), and
 * one in-flight promise per group (so two requests at the same time make one
 * HTTP request, not two). Every real HTTP attempt goes through one counter and
 * the caller's budget.
 */
const FEED_CACHE_MS = 15 * 1000;
const FEED_CACHE_ORIGIN = 'https://feed-cache.betbet.invalid/';
const feedCaches = new WeakMap();
const feedInflight = new WeakMap();

function feedCacheFor(fetchImpl) {
  const base = feedIdentity(fetchImpl);
  let cache = feedCaches.get(base);
  if (!cache) {
    cache = new Map();
    feedCaches.set(base, cache);
  }
  return cache;
}

function feedInflightFor(fetchImpl) {
  const base = feedIdentity(fetchImpl);
  let map = feedInflight.get(base);
  if (!map) {
    map = new Map();
    feedInflight.set(base, map);
  }
  return map;
}

/** The edge cache only serves the real fetch, never a test mock. */
function sharedFeedCacheFor(fetchImpl) {
  if (feedIdentity(fetchImpl) !== globalThis.fetch) return null;
  const cache = globalThis.caches?.default;
  return cache && typeof cache.match === 'function' && typeof cache.put === 'function' ? cache : null;
}

async function sharedFeedGet(cache, key, now) {
  try {
    const response = await cache.match(`${FEED_CACHE_ORIGIN}${encodeURIComponent(key)}`);
    if (!response) return undefined;
    const entry = await response.json();
    if (!entry || !Number.isFinite(entry.at)) return undefined;
    if (now < entry.at || now - entry.at >= FEED_CACHE_MS) return undefined;
    return entry.value;
  } catch {
    return undefined;
  }
}

async function sharedFeedPut(cache, key, at, value) {
  try {
    const response = new Response(JSON.stringify({ at, value }), {
      headers: {
        'content-type': 'application/json',
        'cache-control': `public, max-age=${Math.ceil(FEED_CACHE_MS / 1000)}`,
      },
    });
    await cache.put(`${FEED_CACHE_ORIGIN}${encodeURIComponent(key)}`, response);
  } catch {
    /* the memory cache still protects this isolate */
  }
}

function cachedEvents(cache, key, now) {
  for (const [entryKey, entry] of cache) {
    if (now < entry.at || now - entry.at >= FEED_CACHE_MS) cache.delete(entryKey);
  }
  const entry = cache.get(key);
  return entry && now >= entry.at && now - entry.at < FEED_CACHE_MS ? entry.value : undefined;
}

function legFeedGroups(legs, now) {
  const groups = new Map();
  for (const leg of legs) {
    const slug = cashoutSlug(leg);
    if (!slug) throw Object.assign(new Error('feed unavailable'), { feed: true });
    const kickoff = Date.parse(leg.kickoff);
    const day = Number.isFinite(kickoff) ? feedDayKey(kickoff) : feedDayKey(now);
    const provider = PORTUGAL_LEAGUES.some((l) => l.slug === slug)
      ? 'pt'
      : CUP_LEAGUES.some((l) => l.slug === slug)
        ? 'cup'
        : 'espn';
    groups.set(`${provider}|${slug}|${day}`, { provider, slug, day });
  }
  return groups;
}

function feedCacheKey(group) {
  return group.provider === 'cup' ? `cup|${group.day}` : `${group.provider}|${group.slug}|${group.day}`;
}

async function uncachedFeedGroups(legs, now, fetchImpl) {
  const cache = feedCacheFor(fetchImpl);
  const shared = sharedFeedCacheFor(fetchImpl);
  const keys = new Set();
  for (const group of legFeedGroups(legs, now).values()) keys.add(feedCacheKey(group));
  let count = 0;
  for (const key of keys) {
    if (cachedEvents(cache, key, now) !== undefined) continue;
    if (shared) {
      const entry = await sharedFeedGet(shared, key, now);
      if (entry !== undefined) {
        cache.set(key, { at: now, value: entry });
        continue;
      }
    }
    count += 1;
  }
  return count;
}

async function fetchGroupValue(group, now, guarded) {
  if (group.provider === 'espn') {
    const res = await guarded(`${ESPN_BASE}/${group.slug}/scoreboard?dates=${group.day}`);
    return trimScoreboard(await res.json());
  }
  if (group.provider === 'pt') {
    return fetchPortugalEvents(guarded, leagueMeta(group.slug), group.day, now);
  }
  return (await fetchCupEvents(guarded, group.day, now)) ?? {};
}

/** Memory cache, shared edge cache, one in-flight promise, then the provider. */
async function cachedGroupValue(group, now, fetchImpl, guarded, options = {}) {
  const { fresh = false, route = 'cashout' } = options;
  const baseFetch = feedIdentity(fetchImpl);
  const cache = feedCacheFor(baseFetch);
  const key = feedCacheKey(group);
  // A cash-out confirmation must see the scoreboard as it is now: it skips
  // both caches and only shares a request that is already on the wire.
  if (!fresh) {
    const local = cachedEvents(cache, key, now);
    if (local !== undefined) {
      feedMetrics.cacheHits += 1;
      return local;
    }
    const sharedNow = sharedFeedCacheFor(baseFetch);
    if (sharedNow) {
      const edge = await sharedFeedGet(sharedNow, key, now);
      if (edge !== undefined) {
        feedMetrics.cacheHits += 1;
        cache.set(key, { at: now, value: edge });
        return edge;
      }
    }
  }
  const inflight = feedInflightFor(baseFetch);
  const running = inflight.get(key);
  if (running) {
    feedMetrics.coalesced += 1;
    return running;
  }
  feedMetrics.cacheMisses += 1;
  const shared = sharedFeedCacheFor(baseFetch);
  const pending = (async () => {
    const value = await fetchGroupValue(group, now, (url, init) =>
      guarded(url, init, { route, provider: group.provider }),
    );
    cache.set(key, { at: now, value });
    if (shared) await sharedFeedPut(shared, key, now, value);
    return value;
  })();
  inflight.set(key, pending);
  try {
    return await pending;
  } finally {
    if (inflight.get(key) === pending) inflight.delete(key);
  }
}

/** Fresh match state for the given legs, counted against the caller's HTTP budget. */
async function freshLegMatches(legs, now, fetchImpl, budget, options = {}) {
  const { route = 'cashout', fresh = false } = options;
  const limitedFetch = async (url, init, meta = {}) => {
    if (budget) {
      if (budget.left <= 0) {
        budget.exhausted = true;
        bumpMetric('budgetStops');
        throw Object.assign(new Error('feed budget'), { feed: true, budget: true });
      }
      budget.left -= 1;
    }
    bumpFeedCall(meta.route ?? route, meta.provider);
    return fetchImpl(url, init);
  };
  const guarded = (url, init, meta) => guardedFetch(limitedFetch)(url, init, meta);
  const groups = legFeedGroups(legs, now);
  const byMatch = new Map();
  for (const group of groups.values()) {
    let events = [];
    try {
      const value = await cachedGroupValue(group, now, fetchImpl, guarded, { fresh, route });
      events = group.provider === 'cup' ? value?.[group.slug] ?? [] : value;
    } catch (error) {
      if (error?.budget) throw error;
      throw Object.assign(new Error('feed unavailable'), { feed: true });
    }
    const league = leagueMeta(group.slug);
    for (const event of events) {
      const match = parseEvent(event, league);
      if (match) byMatch.set(match.id, match);
    }
  }
  return byMatch;
}

/** State that must not change between the quote and the confirmation. */
function cashoutStateKey(matches) {
  return [...matches.values()]
    .map((m) =>
      [
        m.id,
        m.state,
        m.postponed ? 1 : 0,
        m.home?.score ?? '-',
        m.away?.score ?? '-',
        m.raw?.home ?? '-',
        m.raw?.draw ?? '-',
        m.raw?.away ?? '-',
        m.raw?.over ?? '-',
        m.raw?.under ?? '-',
        m.raw?.totalLine ?? '-',
      ].join('|'),
    )
    .sort()
    .join('~');
}

/**
 * Prices a pending ticket from a fresh scoreboard and from the stake and odds
 * stored at its first sync; returns { value, stateKey, stake } or { error }.
 */
async function priceCashout(store, accountId, betId, now, fetchImpl, options = {}) {
  const closed = { status: 409, code: 'closed', message: 'Este bilhete já não pode fechar' };
  const terms = typeof store.betTerms === 'function' ? await store.betTerms(accountId, betId) : null;
  if (!terms) return { error: closed };
  // The phone backup is not asked: a cash-out or a closed ticket is already in
  // the server's own records.
  const record = typeof store.cashoutRecord === 'function' ? await store.cashoutRecord(accountId, betId) : null;
  if (record) return { error: closed };
  // A ticket the phone closed locally has no server cash-out, so it cannot be quoted.
  const localCashout = typeof store.localCashout === 'function' ? await store.localCashout(accountId, betId) : false;
  if (localCashout) return { error: closed };
  const claims = typeof store.claimScores === 'function' ? await store.claimScores(accountId) : null;
  if (claims?.has(betId)) return { error: closed };
  const legs = (Array.isArray(terms.legs) ? terms.legs : []).filter(
    (leg) => leg && typeof leg.matchId === 'string' && typeof leg.market === 'string',
  );
  if (legs.length === 0) return { error: closed };
  const stake = Number(terms.stake);
  if (!Number.isFinite(stake) || stake <= 0) return { error: closed };
  const placedAt = Number(terms.placedAt) || 0;
  const ledger = new Map((await store.legsOfBet(accountId, betId)).map((row) => [row.matchId, row]));
  const openLegs = [];
  let potential = stake;
  let live = 0;
  for (const leg of legs) {
    const kickoff = Date.parse(leg.kickoff);
    if (placedAt > 0 && Number.isFinite(kickoff) && placedAt > kickoff + LATE_BET_GRACE_MS) {
      return { error: closed };
    }
    const row = ledger.get(leg.matchId);
    if (row?.status === 'lost') {
      return { error: { status: 409, code: 'lost', message: 'Uma seleção já perdeu' } };
    }
    if (row?.status === 'void') continue;
    live += 1;
    const odds = Number(leg.odds);
    if (!Number.isFinite(odds) || odds <= 0) return { error: closed };
    potential *= odds;
    if (!row || row.status === 'pending') openLegs.push(leg);
  }
  if (live === 0 || !Number.isFinite(potential) || potential <= 0) return { error: closed };
  let probability = 1;
  let stateKey = '';
  if (openLegs.length > 0) {
    let matches;
    const budget = { left: CASHOUT_FEED_CALLS_MAX, exhausted: false };
    try {
      matches = await freshLegMatches(openLegs, now, fetchImpl, budget, {
        route: 'cashout',
        fresh: Boolean(options.fresh),
      });
    } catch {
      return { error: { status: 503, code: 'feed', message: 'Fecho indisponível agora. Tenta outra vez.' } };
    }
    if (budget.exhausted) {
      return { error: { status: 503, code: 'feed', message: 'Fecho indisponível agora. Tenta outra vez.' } };
    }
    const used = new Map();
    for (const leg of openLegs) {
      const match = matches.get(leg.matchId);
      if (!match) {
        return { error: { status: 503, code: 'feed', message: 'Fecho indisponível agora. Tenta outra vez.' } };
      }
      used.set(match.id, match);
      if (match.postponed) {
        return { error: { status: 409, code: 'closed', message: 'Este bilhete já não pode fechar' } };
      }
      if (match.state === 'post') {
        const gh = match.home?.score;
        const ga = match.away?.score;
        if (match.postponed || gh === null || gh === undefined || ga === null || ga === undefined) {
          return { error: { status: 409, code: 'closed', message: 'Este bilhete já não pode fechar' } };
        }
        if (!wins(leg.market, gh, ga)) {
          return { error: { status: 409, code: 'lost', message: 'Uma seleção já perdeu' } };
        }
        continue;
      }
      const price = buildMarkets(match, now)?.[leg.market];
      if (price === null || price === undefined || price <= 1) {
        return { error: { status: 409, code: 'closed', message: 'Sem preço para este jogo agora' } };
      }
      probability *= 1 / price;
    }
    stateKey = cashoutStateKey(used);
  }
  const value = cashOutValue(potential, probability);
  if (value === null) {
    return { error: { status: 409, code: 'closed', message: 'Fecho indisponível' } };
  }
  return { value, stateKey, stake };
}

/** Error reply with a code the phone can act on. */
function cashoutRefusal(error, origin) {
  if (error?.code === 'feed') feedMetrics.unavailable += 1;
  return respond(error.status, { error: error.message, code: error.code }, origin);
}

/** POST /cashout/quote: server prices the ticket from a fresh scoreboard. */
async function cashoutQuote(request, store, origin, options) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  const limited = await spendFeedBudget(request, store, 'cashout', account.id);
  if (limited) return feedLimited(limited, origin);
  const body = await readJson(request);
  const betId = typeof body.value?.betId === 'string' ? body.value.betId.trim() : '';
  if (!betId) return respond(400, { error: 'Falta o bilhete' }, origin);
  const now = Date.now();
  const priced = await priceCashout(store, account.id, betId, now, options.fetch ?? fetch);
  if (priced.error) return cashoutRefusal(priced.error, origin);
  const offerId = crypto.randomUUID();
  const quote = {
    offerId,
    value: priced.value,
    stake: priced.stake,
    stateKey: priced.stateKey,
    at: now,
    expiresAt: now + CASHOUT_QUOTE_MS,
  };
  await store.setQuote(account.id, betId, quote);
  return respond(200, { ok: true, betId, offerId, value: priced.value, expiresAt: quote.expiresAt }, origin);
}

/** POST /cashout/confirm: pays the quoted value if the match state is unchanged. */
async function cashoutConfirm(request, store, origin, options) {
  const account = await auth(request, store);
  if (!account) return respond(401, { error: 'Sessão inválida' }, origin);
  const limited = await spendFeedBudget(request, store, 'cashout', account.id);
  if (limited) return feedLimited(limited, origin);
  const body = await readJson(request);
  const betId = typeof body.value?.betId === 'string' ? body.value.betId.trim() : '';
  const offerId = typeof body.value?.offerId === 'string' ? body.value.offerId.trim() : '';
  if (!betId || !offerId) return respond(400, { error: 'Pedido inválido' }, origin);
  const now = Date.now();
  const previous = await store.cashoutRecord(account.id, betId);
  if (previous) {
    return respond(200, { ok: true, betId, value: previous.value, xp: previous.xp, already: true }, origin);
  }
  const quote = await store.getQuote(account.id, betId);
  if (!quote || quote.offerId !== offerId) {
    return respond(409, { error: 'Pede um valor novo', code: 'quote' }, origin);
  }
  if (now > quote.expiresAt) {
    await store.deleteQuote(account.id, betId);
    return respond(409, { error: 'O valor expirou. Pede um valor novo.', code: 'expired' }, origin);
  }
  // Confirmation never trusts the short quote cache: a goal in the meantime is
  // a changed match, and it must be seen before paying.
  const priced = await priceCashout(store, account.id, betId, now, options.fetch ?? fetch, { fresh: true });
  if (priced.error) {
    await store.deleteQuote(account.id, betId);
    return cashoutRefusal(priced.error, origin);
  }
  if (priced.stateKey !== quote.stateKey || priced.stake !== quote.stake) {
    await store.deleteQuote(account.id, betId);
    return respond(409, { error: 'O jogo mudou. Pede um valor novo.', code: 'changed' }, origin);
  }
  const xpRaw = usesProfitRule(now) ? (quote.value - quote.stake) / 10 : 0;
  const xp = Math.round(xpRaw * 100) / 100 || 0;
  const record = await store.recordCashout(account.id, betId, { value: quote.value, stake: quote.stake, xp }, now);
  if (!record) {
    await store.deleteQuote(account.id, betId);
    return respond(409, { error: 'Este bilhete já não pode fechar', code: 'closed' }, origin);
  }
  if (record.at === now) {
    await store.addScore(account.id, { xp: record.xp, wins: 0, settled: 1 });
    await store.recordLeagueXp(account.id, record.xp, now, 1);
  }
  await store.deleteQuote(account.id, betId);
  return respond(200, { ok: true, betId, value: record.value, xp: record.xp, at: record.at }, origin);
}

/**
 * Closes a ticket once its last leg is decided, paying XP only when every leg
 * was seen by the scoreboard and first reached the server while its real match
 * was still ahead (or within the grace). The claim is the lock: a re-run, a
 * cron overlap or a re-upload of the same bet cannot pay it twice.
 */
async function closeTicket(store, { accountId, betId }, now) {
  if (!(await store.claimTicket(accountId, betId, now))) return null;
  // A ticket the phone closed early without asking the server for a price (an
  // older build) counts nothing: the final result is not what the player took.
  // The server recorded that state at sync; the editable backup is not read here.
  const localCashout = typeof store.localCashout === 'function' ? await store.localCashout(accountId, betId) : false;
  const serverCashout = localCashout ? await store.cashoutRecord(accountId, betId) : null;
  const oldLocalCashout = localCashout && !serverCashout;
  // Stake and odds of every close message come from the first sync, never from
  // the editable backup. The leg statuses come from the server's own leg index.
  const terms = typeof store.betTerms === 'function' ? await store.betTerms(accountId, betId) : null;
  const legs = await store.legsOfBet(accountId, betId);
  const statuses = legs.map((leg) => leg.status);
  // Only the legs the referee decided must prove they reached the server before
  // their own match: an annulled leg was never played, so a combined ticket must
  // not lose its ranking credit because one selection was postponed or its
  // scoreboard never answered.
  const decided = legs.filter((leg) => leg.status !== 'void');
  // The arrival is the server's clock when the leg first reached the index.
  // The backup's `placedAt` is phone data and cannot move it.
  const arrivalAt = (leg) => Number(leg.indexedAt) || 0;
  const countable =
    decided.length > 0 &&
    decided.every((leg) => {
      // A scoreboard that never reported the real start falls back to the leg's
      // own kick-off, the clock the app closed betting on. A real start of 0 is
      // as unknown as a missing one, so both take the fallback.
      const real = Number(leg.realKickoff);
      const start = real > 0 ? real : Number(leg.kickoff) || 0;
      return start > 0 && start + LATE_LEG_GRACE_MS >= arrivalAt(leg);
    });
  let earnedXp = 0;
  if (countable) {
    // Stake and effective odds come from the terms saved at the ticket's first
    // sync, never from the editable backup. Before the profit week a won ticket
    // paid (stake × odd) / 10; from it the ticket pays its profit / 10, and a
    // loss costs the stake / 10.
    const stake = stakeOfTerms(terms) ?? 0;
    const odds = termsOdds(terms, legs) ?? 0;
    const score = ticketScore(statuses, stake, odds, now);
    if (!oldLocalCashout || score.xp < 0) {
      // The claim is written first: the hourly repair reads it to rebuild the
      // counters, so it must never lag behind them.
      await store.setClaimScore(accountId, betId, score.xp);
      await store.addScore(accountId, score);
      // League counters: weekly (raw) and monthly (weighted by division).
      await store.recordLeagueXp(accountId, score.xp, now, 1);
      earnedXp = score.xp;
    } else {
      // A local cash-out pays no positive XP: the final result is not what the
      // player took. A loss still costs XP, so it cannot avoid a negative score.
      // The claim exists so the sweep cannot score the ticket later; its zero is
      // written explicitly because a missing score is not the same as zero.
      await store.setClaimScore(accountId, betId, 0);
    }
  } else if (oldLocalCashout) {
    // Proven untrusted arrival: the ticket still claims its zero.
    await store.setClaimScore(accountId, betId, 0);
  }
  // The verdict is the whole message of the notification: won, lost or refunded.
  const status =
    decided.length === 0 ? 'void' : decided.every((leg) => leg.status === 'won') ? 'won' : 'lost';
  if (status === 'lost') return { accountId, betId, status, reason: null, refund: null, payout: null, xp: earnedXp };
  // Both messages use the stored terms: the stake that came back on a refund,
  // the payout on a win.
  if (status === 'won') {
    return { accountId, betId, status, reason: null, refund: null, payout: payoutOfTerms(terms, legs), xp: earnedXp };
  }
  // A refunded ticket is told with its cause and the points that came back, the
  // same words the app puts in its toast and its history: the reason is on the
  // annulled leg, the stake in the stored terms.
  const reason = legs.find((leg) => leg.reason)?.reason ?? null;
  return { accountId, betId, status, reason, refund: stakeOfTerms(terms), payout: null, xp: earnedXp };
}

/**
 * Permanent, idempotent repair of the weekly/monthly league counters.
 *
 * A closed ticket keeps the XP it paid and the moment it paid it, so the week
 * is the sum of the tickets closed since Monday and the month the sum of those
 * closed since the 1st, weighted by the division. The lifetime total is never
 * used, so an account from an earlier week is repaired too when it played this
 * week. Only accounts that played this week are written, and `finalizedWeek` /
 * `finalizedMonth` are left alone, so a second call changes nothing.
 *
 * Without `force` the counters only go up: the tickets of the week may be gone
 * from the table (pruned, or an earlier reset), and a lower sum would take away
 * XP the player did earn. `force=1` is the only way down.
 *
 * The sweep calls this once an hour without `force`, so every account heals on
 * its own and an account made later is covered too, with no admin call.
 *
 * The account's total XP is the ceiling: the tickets that build it are the
 * newest ones, so a ticket older than a reset (the reset put the total back to
 * zero) is not counted again. When the week holds XP that nothing backs, the
 * counters are cleared, because a reset already took that XP away.
 *
 * `weeklySettled` counts the tickets the server closed this week, paid or lost:
 * a player who only lost still played and can still go down. A refund does not
 * count, because every leg of it was annulled.
 *
 * The monthly counter is never lowered without `force=1`: a month already
 * counted keeps its value when the tickets of this month add up to less, so a
 * repair can only give the month XP, not take it away.
 *
 * `dry=1` answers with the same list of values and saves nothing, so the result
 * can be read before it is applied. Each row carries the stored counters in
 * `before` and the ones it would write beside them.
 *
 * `touchedSince` limits the walk to accounts touched at or after that moment,
 * which is how the hourly run keeps its cost down. An account counts as touched
 * when its phone synced (its `updatedAt`) or when the server closed a ticket for
 * it (a claim in the window); the second is what heals a counter whose own write
 * failed, and it does not wait for the phone to come back. The admin call omits
 * the window to look at every account.
 *
 * One repair runs at a time: the lock is taken before the walk and released
 * after it, so a manual call during a sweep answers `skipped: 'busy'` instead of
 * reading and writing the same counters twice. A dry run takes no lock, because
 * it writes nothing.
 */
export async function repairLeague(store, options = {}) {
  const now = Number(options.now) || Date.now();
  const force = Boolean(options.force);
  const dry = Boolean(options.dry);
  const touchedSince = Number.isFinite(options.touchedSince) ? Number(options.touchedSince) : null;
  const wk = weekKeyOf(now);
  const mk = monthKeyOf(now);
  // Both are UTC midnights of the Lisbon week and month the keys name.
  const weekStart = Date.parse(`${wk}T00:00:00Z`);
  const monthStart = Date.parse(`${mk}-01T00:00:00Z`);
  // A dry run writes nothing, so it takes no lock. The value carries a random
  // part because D1 compares it by equality: two runs in the same millisecond
  // would otherwise both read back their own value and both go ahead.
  const lock = dry ? null : `${now}-${Math.random().toString(36).slice(2, 10)}`;
  if (lock && !(await store.tryAcquireLock(REPAIR_LOCK_KEY, lock, REPAIR_LOCK_TTL_MS))) {
    return { dry, skipped: 'busy', repaired: 0, changes: [], weekKey: wk, monthKey: mk };
  }
  const changes = [];
  try {
    // One query for the whole run: the accounts the server closed a ticket for.
    const claimed = touchedSince === null ? null : new Set(await store.claimedAccountsSince(touchedSince));
    for (const a of await store.allAccounts()) {
      if (a.finalizedWeek === wk || a.finalizedMonth === mk) continue;
      if (touchedSince !== null && (Number(a.updatedAt) || 0) < touchedSince && !claimed.has(a.id)) continue;
      // Before the profit week only the tickets the total still pays for count:
      // an older one was paid before a reset and must not come back. From the
      // profit week a ticket may cost XP, so the running total cannot cut the
      // list: a reset clears the claims themselves and the week is their sum.
      const profitRule = usesProfitRule(now);
      const cap = Number(a.xp) || 0;
      const week = await store.claimTotals(a.id, weekStart, profitRule ? null : cap);
      const storedWeek = a.weekKey === wk ? Number(a.weeklyXp) || 0 : 0;
      const storedMonth = a.monthKey === mk ? Number(a.monthlyXp) || 0 : 0;
      // The activity of another week is not this week's floor.
      const storedTickets = a.weekKey === wk ? Number(a.weeklySettled) || 0 : 0;
      const before = {
        weeklyXp: Number(a.weeklyXp) || 0,
        monthlyXp: Number(a.monthlyXp) || 0,
        weeklySettled: Number(a.weeklySettled) || 0,
      };
      // Nothing this week and nothing stored either: no work.
      const empty = week.tickets <= 0;
      if (empty && storedWeek === 0 && storedMonth === 0) continue;
      let monthlyXp;
      let weeklyXp;
      let weeklySettled;
      if (profitRule) {
        // The claims of the window are the week, negative tickets included.
        // The month is weighted by the division the player is in now, as
        // recordLeagueXp does when it adds a ticket.
        const month = await store.claimTotals(a.id, monthStart, null);
        monthlyXp = Math.round(month.xp * divisionWeight(a.division) * 100) / 100;
        weeklyXp = week.xp;
        weeklySettled = week.tickets;
      } else {
        // The month is weighted by the division the player is in now, as
        // recordLeagueXp does when it adds a ticket. A week nothing backs counts
        // as zero and only `force` lets that clear a stored month.
        const month = empty ? null : await store.claimTotals(a.id, monthStart, cap);
        const countedMonth = month ? Math.round(month.xp * divisionWeight(a.division) * 100) / 100 : 0;
        monthlyXp = force ? countedMonth : Math.max(storedMonth, countedMonth);
        weeklyXp = force ? week.xp : Math.max(storedWeek, week.xp);
        weeklySettled = force ? week.tickets : Math.max(storedTickets, week.tickets);
      }
      // A week already written as this reports is left alone, so a second call
      // changes nothing.
      if (
        !force &&
        a.weekKey === wk &&
        storedWeek === weeklyXp &&
        storedMonth === monthlyXp &&
        storedTickets === weeklySettled
      ) {
        continue;
      }
      changes.push({ id: a.id, nickname: a.nickname ?? '', before, weeklyXp, monthlyXp, weeklySettled });
      if (dry) continue;
      await store.repairLeagueCounters(a.id, {
        weeklyXp,
        monthlyXp,
        weekKey: wk,
        monthKey: mk,
        weeklySettled,
      });
    }
  } finally {
    // Freed even when the walk throws, so one bad account cannot block the
    // repair until the lock expires.
    if (lock) await store.setLeagueState(REPAIR_LOCK_KEY, '0').catch(() => {});
  }
  // A repair that changed something is never silent: the audit trail keeps what
  // each account held before and after.
  if (!dry && changes.length > 0) {
    const accounts = changes.map((c) => ({
      nickname: c.nickname,
      before: c.before,
      after: { weeklyXp: c.weeklyXp, monthlyXp: c.monthlyXp, weeklySettled: c.weeklySettled },
    }));
    try {
      await store.adminRecordAction?.(auditRow('repair-league', null, { force, repaired: changes.length, accounts }));
    } catch {
      /* the counters are already written; the audit is best effort */
    }
  }
  return { dry, skipped: null, repaired: changes.length, changes, weekKey: wk, monthKey: mk };
}

/**
 * Read-only: the accounts whose stored week holds more XP than the tickets of
 * that week justify. Without `force` the repair only goes up, so those values
 * stay where they are; this is where they can be seen.
 */
export async function overWeekXp(store, options = {}) {
  const now = Number(options.now) || Date.now();
  const wk = weekKeyOf(now);
  const weekStart = Date.parse(`${wk}T00:00:00Z`);
  const profitRule = usesProfitRule(now);
  const accounts = [];
  for (const a of await store.allAccounts()) {
    if (a.weekKey !== wk) continue;
    const stored = Number(a.weeklyXp) || 0;
    if (!profitRule && stored <= 0) continue;
    const week = await store.claimTotals(a.id, weekStart, profitRule ? null : Number(a.xp) || 0);
    // Rounding of the stored counter must not read as an excess.
    if (stored <= week.xp + 0.004) continue;
    accounts.push({
      id: a.id,
      nickname: a.nickname ?? '',
      weeklyXp: stored,
      justifiedXp: week.xp,
      extraXp: Math.round((stored - week.xp) * 100) / 100,
      weeklySettled: Number(a.weeklySettled) || 0,
    });
  }
  accounts.sort((x, y) => y.extraXp - x.extraXp);
  return { weekKey: wk, accounts };
}

async function adminOverWeek(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
  return respond(200, { ok: true, ...(await overWeekXp(store)) }, origin);
}

async function adminRepairLeague(request, store, origin, options) {
  if (!adminHeaderAuthorised(request, options)) return respond(401, { error: 'Sem autorização' }, origin);
  const query = new URL(request.url).searchParams;
  const result = await repairLeague(store, {
    force: query.get('force') === '1',
    dry: query.get('dry') === '1',
  });
  return respond(200, { ok: true, ...result }, origin);
}

/**
 * Validates a few tickets the phone left deferred, without waiting for another
 * sync. Bounded per sweep and per account; a feed cap only leaves the ticket
 * deferred (it never refuses it). Returns the news for the phone push.
 */
const DEFERRED_SWEEP_ACCOUNTS = 2;
const DEFERRED_SWEEP_CALLS = 6;

async function validateDeferredInBackground(store, now, fetchImpl, maxAccounts, maxCalls) {
  const result = { accounts: 0, resolved: 0, calls: 0, news: [] };
  if (typeof store.accountsWithPayload !== 'function') return result;
  const players = await store.accountsWithPayload(100).catch(() => []);
  const budget = { left: Math.max(0, maxCalls) };
  const limitedFetch = async (url, init) => {
    if (budget.left <= 0) {
      result.calls = Math.max(0, maxCalls);
      throw Object.assign(new Error('feed cap'), { feed: true });
    }
    budget.left -= 1;
    result.calls = Math.max(0, maxCalls - budget.left);
    return fetchImpl(url, init);
  };
  for (const player of players) {
    if (result.accounts >= maxAccounts || budget.left <= 0) break;
    const waiting = await pendingValidationIds(store, player.id, player.payload);
    if (waiting.length === 0) continue;
    // The same per-account terms budget the live sync uses; an IP has no
    // meaning for a background task.
    try {
      const hash = (await sha256(player.id)).slice(0, 16);
      const state = await store.bumpAttempt(`feed-terms:account:${hash}`, FEED_RATE.terms.windowMs, now);
      if (state.count > FEED_RATE.terms.account) continue;
    } catch {
      /* a store without attempts still lets the bounded pass run */
    }
    const account = await store.accountById(player.id).catch(() => null);
    result.accounts += 1;
    let outcome;
    try {
      outcome = await rememberBetTerms(
        store,
        player.id,
        player.payload,
        now,
        limitedFetch,
        account?.createdAt ?? 0,
        async () => true,
      );
    } catch {
      continue;
    }
    const stillWaiting = new Set(outcome?.deferred ?? []);
    const resolved = waiting.filter((betId) => !stillWaiting.has(betId));
    if (resolved.length > 0) {
      result.resolved += resolved.length;
      result.news.push({
        accountId: player.id,
        resolved: resolved.length,
        refused: Array.isArray(outcome?.unregistered) ? outcome.unregistered.length : 0,
      });
    }
  }
  return result;
}

/**
 * Decides the legs whose matches already have a final score, and annuls the
 * ones whose match will never be played as scheduled.
 *
 * Every write is a compare-and-set on `status = 'pending'`, so running this
 * twice (cron overlap, a sync and a cron at once) settles each leg once.
 */
export async function sweep(store, options = {}) {
  const now = Number(options.now) || Date.now();
  const fetchImpl = options.fetch ?? fetch;

  let settled = 0;
  let voided = 0;
  let scored = 0;
  let fetched = 0;
  let failed = 0;
  // Tickets closed by this run, so the phones of their owners can be told.
  const closed = [];
  // Multiples that lost a leg but are still waiting on the others: their target
  // odds changed while the ticket stays open, which is its own notification.
  const openVoids = new Map();
  /** Closes a ticket whose legs are all decided, keeping it for the push. */
  const close = async (ticket) => {
    const done = await closeTicket(store, ticket, now);
    if (!done) return;
    scored += 1;
    closed.push(done);
  };
  /**
   * Records what an annulled leg did to a ticket that is still open. Best
   * effort on purpose: a push never costs a settlement.
   */
  const noteOpenVoid = async (leg) => {
    try {
      const notice = await openVoidNotice(store, leg);
      if (notice) openVoids.set(`${notice.accountId}|${notice.betId}`, notice);
    } catch {
      /* ignore */
    }
  };

  // A ticket placed after its match had started is annulled and refunded
  // wherever its competition is: a league the feed never answers, a day already
  // forgotten or a fixture moved elsewhere must not leave a multiple to be paid
  // with the legs that stayed on. The scheduled kick-off is the clock the app
  // itself closed betting on, so this asks no scoreboard — and it runs first, so
  // the loop below never decides one of these legs.
  for (const late of await store.lateTickets(LATE_BET_GRACE_MS, SWEEP.late)) {
    voided += await store.voidBet(late.accountId, late.betId, now, 'placed');
    await close(late);
  }

  // One scoreboard per league and day, so a group fetched for a late arrival is
  // not asked for again by the loop below.
  const sheets = new Map();
  const sheetFor = async (league, day) => {
    const key = `${league}|${day}`;
    if (sheets.has(key)) return sheets.get(key);
    let sheet = null;
    const provider = isPortugalLeague(league) ? 'pt' : 'espn';
    const trackedFetch = async (url, init) => {
      bumpFeedCall('sweep', provider);
      return fetchImpl(url, init);
    };
    try {
      if (isPortugalLeague(league)) {
        sheet = await fetchPortugalScores(trackedFetch, league, day);
      } else {
        sheet = await fetchFinalScores(trackedFetch, league, day);
      }
      fetched += 1;
    } catch {
      failed += 1;
    }
    sheets.set(key, sheet);
    return sheet;
  };

  // A leg that only reached the server after its own match had started is
  // annulled as soon as the scoreboard shows the match under way: the final
  // score is not needed to see that the bet arrived too late, and waiting for it
  // would keep the refund pending for the rest of the game. This is the backstop
  // for the push, which does the same whenever it can reach the feed.
  const budget = options.maxGroups ?? SWEEP.groups;
  const lateGroups = new Map();
  for (const leg of await store.lateArrivals(LATE_LEG_GRACE_MS, SWEEP.legs)) {
    const key = `${leg.league}|${leg.day}`;
    let group = lateGroups.get(key);
    if (!group) {
      // Each pass gets the same ceiling: a flood of late legs must not spend the
      // run's subrequests on scoreboards.
      if (lateGroups.size >= budget) continue;
      group = { league: leg.league, day: leg.day, legs: [] };
      lateGroups.set(key, group);
    }
    group.legs.push(leg);
  }
  for (const group of lateGroups.values()) {
    const sheet = await sheetFor(group.league, group.day);
    if (!sheet) continue;
    for (const leg of group.legs) {
      const started = sheet.scores.has(leg.matchId) || sheet.live.has(leg.matchId);
      if (!started) continue;
      if (!arrivedLate(leg.indexedAt, sheet.starts.get(leg.matchId) ?? leg.kickoff)) continue;
      if (await annulLateLeg(store, leg, now)) {
        voided += 1;
        await close(leg);
        await noteOpenVoid(leg);
      }
    }
  }

  // Read after those passes, so a group whose only legs were just annulled is
  // not fetched for nothing.
  const groups = await store.dueLegGroups(now - MATCH_ENDED_AFTER_MS, budget);

  for (const group of groups) {
    const sheet = await sheetFor(group.league, group.day);
    if (!sheet) continue;

    const legs = await store.pendingLegsFor(group.league, group.day, now - MATCH_ENDED_AFTER_MS, SWEEP.legs);
    for (const leg of legs) {
      const final = sheet.scores.get(leg.matchId);
      // The ranking refuses XP past the same grace, so the payout cannot outlive
      // it either: a late leg is annulled before its score is even read.
      if (final && arrivedLate(leg.indexedAt, sheet.starts.get(leg.matchId) ?? leg.kickoff)) {
        if (await annulLateLeg(store, leg, now)) {
          voided += 1;
          await close(leg);
          await noteOpenVoid(leg);
        }
        continue;
      }

      if (final) {
        const status = wins(leg.market, final.gh, final.ga) ? 'won' : 'lost';
        const changed = await store.settleLeg({
          accountId: leg.accountId,
          betId: leg.betId,
          matchId: leg.matchId,
          status,
          score: `${final.gh}-${final.ga}`,
          now,
          realKickoff: sheet.starts.get(leg.matchId) ?? null,
        });
        if (changed) {
          settled += 1;
          await close(leg);
        }
        continue;
      }

      // Postponed and cancelled matches are annulled right away, and a match
      // the scoreboard no longer lists is annulled a day after kick-off: either
      // way the leg stops being something the app waits for.
      const abandoned = sheet.voids.has(leg.matchId) || now - leg.kickoff >= MATCH_VOID_AFTER_MS;
      if (!abandoned) continue;

      const changed = await store.settleLeg({
        accountId: leg.accountId,
        betId: leg.betId,
        matchId: leg.matchId,
        status: 'void',
        score: null,
        now,
        realKickoff: sheet.starts.get(leg.matchId) ?? null,
        reason: sheet.voids.has(leg.matchId) ? 'postponed' : 'missing',
      });
      if (changed) {
        voided += 1;
        await close(leg);
        await noteOpenVoid(leg);
      }
    }
  }

  // A day that never answers would keep its group in the queue for good, so legs
  // still without a result after a few days are annulled here.
  const stale = await store.expireLegs(now - MATCH_EXPIRE_AFTER_MS, now);
  for (const leg of stale) {
    voided += 1;
    await close(leg);
    await noteOpenVoid(leg);
  }

  await store.pruneLegs(now - SWEEP.keepSettledMs);

  // Deferred tickets are retried here, so closing the app no longer pauses
  // their validation. The pass is tiny and never refuses a ticket just because
  // its own feed cap ran out.
  const deferredPass = await validateDeferredInBackground(
    store,
    now,
    fetchImpl,
    DEFERRED_SWEEP_ACCOUNTS,
    DEFERRED_SWEEP_CALLS,
  ).catch(() => ({ accounts: 0, resolved: 0, calls: 0, news: [] }));

  // Best effort, after everything is written: a phone that cannot be reached
  // never costs a settlement, and the next run does not retry it.
  // Between 23:30 and 08:00 (Lisbon) nothing wakes a phone: the night's news is
  // kept row by row and told once, on the first sweep after the window ends.
  if (options.push) {
    // `quiet` is the same decision the clock makes, and exists so a run can be
    // told which side of the window to act on without moving the clock.
    const quiet = typeof options.quiet === 'boolean' ? options.quiet : quietHours(now);
    try {
      if (quiet) {
        await queueForMorning(store, { closed, openVoids: [...openVoids.values()] }, now);
      } else {
        // Yesterday's night first, so a fresh result arrives after the summary.
        await flushMorning(store, options.push, { fetch: fetchImpl, now });
        if (closed.length > 0) {
          await notifySettled(store, closed, options.push, { fetch: fetchImpl, now });
        }
        // A ticket about to start is its own news, and the only one that asks
        // the player to look before the match does.
        await notifyKickoffs(store, options.push, { fetch: fetchImpl, now, quiet: false });
        // A still-open multiple is told separately, and only after the ones that
        // closed: a ticket cannot be both open and settled in the same run.
        if (openVoids.size > 0) {
          await notifyOpenVoids(store, [...openVoids.values()], options.push, { fetch: fetchImpl, now });
        }
        if (deferredPass.news.length > 0) {
          await notifyValidation(store, deferredPass.news, options.push, { fetch: fetchImpl, now });
        }
      }
    } catch {
      /* ignore */
    }
  }

  // The feed confirmed what it was asked about when nothing failed; a sweep
  // with no group due also confirms it, because there was nothing to doubt.
  // Recorded here so every sweep path (cron, tick, sync, manual) stamps it.
  if (failed === 0) await store.markConfirmed?.(now);

  // The league counters are rebuilt from the closed tickets once an hour, so an
  // account whose week was lost (a failed write, an old reset) heals without an
  // admin call, and an account made later is covered too. Only the accounts
  // touched in the last hours are read, so an idle account costs nothing; a
  // manual repair running at the same time makes this one answer `busy`.
  // Best effort on purpose: a repair never fails a settlement.
  let repaired = 0;
  try {
    const repairedAt = Number(await store.getLeagueState('leagueRepairAt')) || 0;
    if (now - repairedAt >= REPAIR_EVERY_MS) {
      repaired = (await repairLeague(store, { now, touchedSince: now - REPAIR_WINDOW_MS })).repaired;
      await store.setLeagueState('leagueRepairAt', String(now));
    }
  } catch {
    /* ignore */
  }

  return {
    groups: groups.length,
    fetched,
    failed,
    settled,
    voided,
    scored,
    closed,
    repaired,
    ...(deferredPass.resolved > 0 || deferredPass.calls > 0
      ? { deferredValidated: deferredPass.resolved, deferredCalls: deferredPass.calls }
      : {}),
  };
}

/**
 * Read-only: the closed tickets the referee already paid that the rule of this
 * round would have annulled — a bet placed once one of its matches had started.
 * Nothing is written on purpose: the payout lives in the phone's own wallet, so
 * undoing it is a decision for whoever reads this list.
 *
 * The bet comes from the account backup, the only place its payout and the
 * moment it was placed survive; the leg table is read only for the tickets that
 * match, to say whether the server had indexed them. The clock compared is the
 * scheduled kick-off, as in the live pass. One read per account, one per
 * matching ticket, and no writes.
 */
export async function lateSettled(store, options = {}) {
  const limit = Number(options.maxPlayers) || 500;
  const players = await store.accountsWithPayload(limit);
  const list = [];
  let scanned = 0;

  for (const player of players) {
    const claims = await store.claimScores(player.id);
    for (const bet of betsOf(player.payload)) {
      if (!bet || typeof bet.id !== 'string' || !Array.isArray(bet.legs) || bet.legs.length === 0) continue;
      if (bet.status === 'pending') continue;
      scanned += 1;
      const placedAt = Number(bet.placedAt);
      if (!Number.isFinite(placedAt) || placedAt <= 0) continue;
      const started = bet.legs
        .map((leg) => Date.parse(leg?.kickoff))
        .filter((kickoff) => Number.isFinite(kickoff) && placedAt > kickoff + LATE_BET_GRACE_MS);
      if (started.length === 0) continue;

      const rows = await store.legsOfBet(player.id, bet.id);
      const first = Math.min(...started);
      list.push({
        nickname: player.nickname,
        betId: bet.id,
        status: String(bet.status ?? ''),
        placedAt: new Date(placedAt).toISOString(),
        firstKickoff: new Date(first).toISOString(),
        lateByMin: Math.round((placedAt - first) / 60000),
        lateLegs: started.length,
        legs: bet.legs.length,
        stake: Number(bet.stake) || 0,
        payout: Number(bet.payout) || 0,
        settledAt: Number(bet.settledAt) ? new Date(Number(bet.settledAt)).toISOString() : null,
        // What the ranking paid for it; null when the ticket never scored.
        xp: claims.get(bet.id) ?? null,
        // The server's own copy of the legs, null when it never indexed them.
        ledger: rows.length === 0 ? null : rows.map((row) => row.status),
      });
    }
  }

  list.sort((a, b) => Date.parse(b.placedAt) - Date.parse(a.placedAt));
  const scored = list.filter((ticket) => typeof ticket.xp === 'number');
  const byStatus = {};
  for (const ticket of list) byStatus[ticket.status || 'desconhecido'] = (byStatus[ticket.status || 'desconhecido'] ?? 0) + 1;

  return {
    players: players.length,
    capped: players.length >= limit,
    // Closed bets read, of which `tickets` were placed after the whistle.
    scanned,
    tickets: list.length,
    byStatus,
    xp: scored.reduce((sum, ticket) => sum + ticket.xp, 0),
    xpKnown: scored.length,
    paid: list.reduce((sum, ticket) => sum + ticket.payout, 0),
    list,
  };
}
