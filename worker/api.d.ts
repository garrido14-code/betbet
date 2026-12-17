/** Type surface for the plain-JS Worker module, used by the Vite dev middleware. */

export interface SyncAccount {
  id: string;
  payload: string | null;
  revision: number;
  updatedAt: number;
  /** Hash of the pending legs already indexed; syncs that do not change it skip D1 writes. */
  legFingerprint?: string | null;
  name: string | null;
  nickname: string | null;
  nicknameKey: string | null;
  pinHash: string | null;
  pinSalt: string | null;
  xp: number;
  wins: number;
  settled: number;
  division?: number;
  weeklyXp?: number;
  monthlyXp?: number;
  weekKey?: string | null;
  monthKey?: string | null;
  weeklySettled?: number;
  finalizedWeek?: string | null;
  finalizedMonth?: string | null;
  trophies?: number;
  prizePoints?: number;
  /** The last closed week as JSON, written before the history existed. */
  lastRecap?: string | null;
  /** The recent closed weeks as a JSON list, newest first. */
  weekRecaps?: string | null;
}

/** One entry of the admin audit trail: what was done, to whom, and whether it worked. */
export interface AdminAction {
  id: string;
  at: number;
  action: string;
  targetId?: string | null;
  targetNickname?: string | null;
  detail?: string | null;
  ok: boolean | number;
}

/** One message of the room, as every signed-in player may read it. */
export interface ChatMessage {
  id: string;
  nickname: string;
  body: string;
  at: number;
}

/** A leg of someone else's ticket: the pick, never the balance behind it. */
export interface PublicLeg {
  market: string;
  label: string;
  odds: number;
  homeName: string;
  awayName: string;
  league: string;
  kickoff: string;
  status: string;
}

export interface PublicBet {
  id: string;
  type: 'single' | 'multiple';
  stake: number;
  odds: number;
  status: 'pending' | 'won' | 'lost' | 'void';
  payout: number;
  /** What the referee paid this ticket; null while it is open or never closed. */
  xp: number | null;
  /** When the app recorded the bet, in ms, or null when the backup lacks it. */
  placedAt: number | null;
  finalScore: string | null;
  settledAt: number | null;
  legs: PublicLeg[];
}

/** Another player's card: their profile, their open tickets, their closed ones. */
export interface PlayerCard {
  player: Player;
  settled: PublicBet[];
  open: PublicBet[];
}

/** The public profile a register/login returns. */
export interface Player {
  name: string;
  nickname: string;
  xp: number;
  wins: number;
  settled: number;
  division?: number;
  weeklyXp?: number;
  monthlyXp?: number;
  weekKey?: string | null;
  monthKey?: string | null;
  weeklySettled?: number;
  trophies?: number;
  prizePoints?: number;
  /** The recent week ends, newest first: where the player finished each time. */
  weekRecaps: WeekRecap[];
}

/** One closed week as the account keeps it, for the player who missed the push. */
export interface WeekRecap {
  /** The Monday of that week, as `YYYY-MM-DD`. */
  week: string | null;
  rank: number | null;
  weeklyXp: number;
  oldDivision: number;
  newDivision: number;
  prizePoints: number;
}

export interface SettledLeg {
  betId: string;
  matchId: string;
  /** `void`: the match was postponed or cancelled, so the leg is annulled. */
  status: 'won' | 'lost' | 'void';
  score: string | null;
  settledAt: number;
  /** Why an annulled leg was annulled: `late`, `placed`, `postponed`, `missing`, `expired`. */
  reason: string | null;
}

export interface IndexedLeg {
  betId: string;
  matchId: string;
  league: string;
  market: string;
  kickoff: number;
  day: string;
  /** When the app recorded the bet, or 0 when the backup cannot say. */
  placedAt: number;
}

export interface SweepResult {
  groups: number;
  fetched: number;
  failed: number;
  settled: number;
  /** Legs annulled because their match was postponed, cancelled or missing. */
  voided: number;
  /** Tickets this run closed; each is paid at most once, and unverified ones not at all. */
  scored: number;
  /** League counters this run rebuilt; 0 when the hourly repair was not due. */
  repaired: number;
  /**
   * The tickets it closed, so their phones can be told. A refunded one carries
   * the cause of the annulment and the stake that came back, which is what the
   * notification says; both are null for a ticket that was decided.
   */
  closed: {
    accountId: string;
    betId: string;
    status: 'won' | 'lost' | 'void';
    reason: string | null;
    refund: number | null;
  }[];
}

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The outcome of the last send to one browser, as the server keeps it. */
export type PushDeliveryStatus = 'sent' | 'failed' | 'gone';

/** What the account screen reads back about this account's phones. */
export interface PushStats {
  devices: number;
  lastAttemptAt: number | null;
  lastStatus: PushDeliveryStatus | null;
  /** Failed attempts in a row on the worst device: 2 or more means trouble. */
  failures: number;
}

export interface PushConfig {
  publicKey: string;
  subject: string;
  privateJwk: { x: string; y: string; d: string };
}

export interface BetTermsLeg {
  matchId: string;
  market: string;
  odds: number;
  kickoff: string;
  league: string;
  leagueSlug: string;
}

export interface BetTermsInput {
  betId: string;
  stake: number;
  odds: number;
  placedAt: number;
  legs: BetTermsLeg[];
}

export interface BetTerms extends BetTermsInput {
  at: number;
}

export interface SyncStore {
  ready(): Promise<void>;
  createPlayer(
    row: SyncAccount & { tokenHash: string; createdAt: number; nickname: string; nicknameKey: string; pinHash: string; pinSalt: string },
  ): Promise<boolean>;
  playerByNickname(nicknameKey: string): Promise<SyncAccount | null>;
  accountByToken(tokenHash: string): Promise<SyncAccount | null>;
  accountById(id: string): Promise<SyncAccount | null>;
  addToken(tokenHash: string, accountId: string): Promise<void>;
  replacePayload(id: string, payload: string, baseRevision: number, updatedAt: number): Promise<boolean>;
  leaderboard(limit: number): Promise<SyncAccount[]>;
  playerCount(): Promise<number>;
  /** Read-only admin views: a page of players, one player's counts, and data health. */
  adminListPlayers(query: { q: string; limit: number; offset: number }): Promise<{ total: number; rows: SyncAccount[] }>;
  adminPlayerStats(
    id: string,
  ): Promise<{ tokens: number; subscriptions: number; pendingLegs: number; scoredBets: number }>;
  adminHealth(): Promise<{
    players: number;
    openLegs: number;
    subscriptions: number;
    pendingPushes: number;
    failedPushes: number;
    orphans: Record<string, number>;
  }>;
  /** Appends one entry to the admin audit trail (never a token, PIN or payload). */
  adminRecordAction(row: AdminAction): Promise<void>;
  /** One page of audit entries, newest first, with the total count. */
  adminListActions(query: {
    limit: number;
    offset: number;
    target?: string;
    action?: string;
    ok?: boolean;
  }): Promise<{ total: number; rows: AdminAction[] }>;
  /** One audit entry by id, or null when it does not exist. */
  adminActionById(id: string): Promise<AdminAction | null>;
  /** True when this call took the lock: false while another one still holds it. */
  tryAcquireLock(key: string, value: string, ttlMs: number): Promise<boolean>;
  /** Deletes the account and writes the audit entry in one atomic operation. */
  adminDeleteAccount(id: string, audit: AdminAction): Promise<boolean>;
  /** Rewrites the wallet payload and writes the audit entry in one atomic operation. */
  adminResetWallet(
    id: string,
    payload: string,
    baseRevision: number,
    updatedAt: number,
    audit: AdminAction,
  ): Promise<boolean>;
  /** Applies every division and the audit entry in one batch. */
  adminAssignDivisions(
    updates: { id: string; division: number }[],
    audit: AdminAction,
  ): Promise<number>;
  /** Resets every account, the league markers and the audit entry in one batch. */
  adminResetLeague(
    updates: { id: string; division: number; payload: string | null; updatedAt: number }[],
    markers: Record<string, string>,
    audit: AdminAction,
  ): Promise<number>;
  bumpAttempt(bucket: string, windowMs: number, now: number): Promise<{ count: number; expiresAt: number }>;
  /** Inserts a message and trims the room to the newest `keep` (200 by default). */
  chatAdd(
    row: { id: string; accountId: string; nickname: string; body: string; at: number },
    keep?: number,
  ): Promise<void>;
  /** The last `limit` messages after `since`, oldest first. */
  chatSince(since: number, limit: number): Promise<ChatMessage[]>;
  chatDelete(id: string): Promise<void>;
  /** How many messages the room holds right now (never more than the window). */
  chatCount(): Promise<number>;
  deleteAccount(id: string): Promise<void>;
  setLegFingerprint(id: string, fingerprint: string): Promise<void>;
  addScore(id: string, score: { xp: number; wins: number; settled: number }): Promise<void>;
  setDivision(id: string, division: number): Promise<void>;
  finalizeWeekPlayer(id: string, prizePoints: number, trophies: number, division: number, weekKey: string): Promise<void>;
  /** Keeps the recent closes on the account itself; absent from older test stores. */
  saveWeekRecaps?(id: string, closes: string): Promise<void>;
  finalizeMonthPlayer(id: string, prizePoints: number, trophies: number, monthKey: string): Promise<void>;
  recordLeagueXp(id: string, xp: number, now: number, settledInc?: number): Promise<void>;
  repairLeagueCounters(id: string, payload: { weeklyXp: number; monthlyXp: number; weekKey: string | null; monthKey: string | null; weeklySettled: number }): Promise<void>;
  resetWeekly(id: string): Promise<void>;
  resetMonthly(id: string): Promise<void>;
  creditPrizePoints(id: string, points: number): Promise<void>;
  resetLeagueAccount(id: string): Promise<void>;
  nextPlacementDivision(): Promise<number>;
  getLeagueState(key: string): Promise<string | null>;
  setLeagueState(key: string, value: string): Promise<void>;
  /** Writes the marker and the audit entry in one atomic operation. */
  setLeagueStateWithAudit(key: string, value: string, audit: AdminAction): Promise<void>;
  allAccounts(): Promise<SyncAccount[]>;
  /** The players of one division, with the profile fields the weekly rule reads. */
  divisionAccounts(division: number): Promise<SyncAccount[]>;
  /** The legs this push actually added: a row already there keeps its first arrival. */
  syncLegs(accountId: string, legs: IndexedLeg[], now: number): Promise<IndexedLeg[]>;
  legsOfBet(accountId: string, betId: string): Promise<
    {
      matchId: string;
      status: string;
      /** The scheduled kick-off, the fallback when no real start was reported. */
      kickoff: number;
      realKickoff: number | null;
      indexedAt: number;
      placedAt: number;
      reason: string | null;
    }[]
  >;
  /** Stores the stake and odds of a ticket the first time the server sees it. */
  rememberBetTerms?(accountId: string, terms: BetTermsInput[], now: number): Promise<void>;
  /** The tickets whose terms are already stored, so a sync validates only new ones. */
  betTermIds?(accountId: string): Promise<string[]>;
  /** Keeps the tickets the server refused, so no sync asks the feed about them again. */
  refuseBetTerms?(accountId: string, betIds: string[], now: number): Promise<void>;
  /** The tickets already refused, so a sync validates only new ones. */
  refusedBetIds?(accountId: string): Promise<string[]>;
  /**
   * The bank the server can vouch for: the start, minus the stakes it accepted,
   * plus the payouts, cash-outs and refunds it paid. Never the phone's numbers.
   */
  bankOf?(accountId: string): Promise<number>;
  /** The stake and odds stored at the ticket's first sync, or null. */
  betTerms?(accountId: string, betId: string): Promise<BetTerms | null>;
  /** Keeps the tickets a phone marked cashed without a server record. */
  rememberLocalCashouts?(accountId: string, betIds: string[], now: number): Promise<void>;
  /** True when the server saw this ticket cashed without a server record. */
  localCashout?(accountId: string, betId: string): Promise<boolean>;
  /** True only for the caller that claims the ticket: no open leg and not claimed before. */
  claimTicket(accountId: string, betId: string, now: number): Promise<boolean>;
  /** Records what a claimed ticket actually paid, so the card can show it. */
  setClaimScore(accountId: string, betId: string, xp: number): Promise<void>;
  claimScores(accountId: string): Promise<Map<string, number>>;
  /**
   * The XP and the number of paying tickets closed since `since`, stopping at
   * the tickets the account's total XP (`cap`) still pays for.
   */
  claimTotals(accountId: string, since: number, cap: number): Promise<{ xp: number; tickets: number }>;
  /** The tickets closed since `since`, newest first: what a ledger reads. */
  claimsSince(accountId: string, since: number): Promise<{ betId: string; at: number; xp: number }[]>;
  /** The accounts the server closed a ticket for at or after `since`, one query. */
  claimedAccountsSince(since: number): Promise<string[]>;
  accountsWithPayload(limit: number): Promise<{ id: string; nickname: string; payload: string }[]>;
  dueLegGroups(cutoff: number, limit: number): Promise<{ league: string; day: string }[]>;
  /** People with an open ticket per game, counting only games that have not started. */
  matchInterest(ids: string[], now: number): Promise<{ matchId: string; people: number }[]>;
  /** Pending legs that only reached the server after their own kick-off. */
  lateArrivals(
    grace: number,
    limit: number,
  ): Promise<
    {
      accountId: string;
      betId: string;
      matchId: string;
      league: string;
      day: string;
      kickoff: number;
      indexedAt: number;
    }[]
  >;
  /** Open tickets whose first match starts inside [from, to], one row per ticket. */
  dueKickoffs(
    from: number,
    to: number,
    limit: number,
  ): Promise<{ accountId: string; betId: string; kickoff: number }[]>;
  /** Marks every leg of the ticket as warned; false when another call got there first. */
  markKickoffWarned(accountId: string, betId: string, now: number): Promise<boolean>;
  pendingLegsFor(
    league: string,
    day: string,
    cutoff: number,
    limit: number,
  ): Promise<
    {
      accountId: string;
      betId: string;
      matchId: string;
      market: string;
      kickoff: number;
      /** When this leg first reached the server. */
      indexedAt: number;
    }[]
  >;
  settleLeg(leg: {
    accountId: string;
    betId: string;
    matchId: string;
    status: 'won' | 'lost' | 'void';
    score: string | null;
    now: number;
    /** The real start of the match, or null when the scoreboard never showed it. */
    realKickoff: number | null;
    /** Why the leg is annulled, kept so the app can explain the refund. */
    reason?: string | null;
  }): Promise<boolean>;
  /**
   * Tickets with a pending leg placed after its match had started, so they can
   * be annulled even when their competition never answers the feed.
   */
  lateTickets(grace: number, limit: number): Promise<{ accountId: string; betId: string }[]>;
  /** Annuls every pending leg of one ticket, returning how many it voided. */
  voidBet(accountId: string, betId: string, now: number, reason?: string): Promise<number>;
  settledLegs(accountId: string, after: number, limit: number): Promise<SettledLeg[]>;
  /** Annuls the pending legs whose kick-off is older than the cutoff, returning them. */
  expireLegs(cutoff: number, now: number): Promise<{ accountId: string; betId: string }[]>;
  pruneLegs(cutoff: number): Promise<void>;
  /** Records a scheduled sweep, so a run is visible even when it changes nothing. */
  markSweep(at: number, detail: Omit<SweepResult, 'closed'> & { ok: boolean; cron?: string | null; error?: string }): Promise<void>;
  lastSweep(): Promise<{ at: number; detail: unknown } | null>;
  /** When the external scheduler last pinged `/api/tick`. */
  markSchedulerPing(at: number, source?: 'primary' | 'cron'): Promise<void>;
  lastSchedulerPing(source?: 'primary' | 'cron'): Promise<number | null>;
  /** When the feed last answered every group a sweep asked about. */
  markConfirmed(at: number): Promise<void>;
  lastConfirmed(): Promise<number | null>;
  /** What the feed has written for one day, read from its own rows. */
  feedSpend?(day: string): Promise<{ dayTotal: number; liveTotal: number; liveBase: number } | null>;
  /** One row per browser; the endpoint is the only address a result is pushed to. */
  savePushSub(accountId: string, sub: PushSubscriptionRow, now: number): Promise<void>;
  pushSubsFor(accountId: string): Promise<PushSubscriptionRow[]>;
  deletePushSub(endpoint: string, accountId: string): Promise<void>;
  /** Records how one send ended, so a silent phone can be seen from the app. */
  notePushDelivery(
    endpoint: string,
    accountId: string,
    status: PushDeliveryStatus,
    now: number,
  ): Promise<void>;
  pushSubStats(accountId: string): Promise<PushStats>;
  /** News kept for the morning: nothing is pushed between 23:30 and 08:00. */
  queuePush(accountId: string, kind: string, data: string, at: number): Promise<void>;
  queuedPushes(
    limit: number,
  ): Promise<{ id: number; accountId: string; kind: string; data: string; at: number; attempts: number }[]>;
  /** Spends the one extra sweep a summary that reached nobody is allowed. */
  bumpQueuedPushes(ids: number[]): Promise<void>;
  clearQueuedPushes(ids: number[]): Promise<void>;
}

export interface ApiOptions {
  adminToken?: string;
  /** Dedicated secret for the scheduler ping; falls back to adminToken when absent. */
  tickToken?: string;
  /** The external cron's own secret (`X-Cron-Token`), the only one that opens `?source=cron`. */
  cronToken?: string;
  afterPush?: () => void;
  /** Runs after the caller is authenticated and before verdicts are read. */
  beforeSettlements?: () => Promise<unknown> | void;
  /** The `/api/tick` sweep; receives the source ('primary' or 'cron'). */
  tick?: (source?: string) => Promise<unknown> | unknown;
  /** VAPID material for result notifications; absent when not configured. */
  push?: PushConfig | null;
  /** Feed reader used to validate the odds of a ticket at its first sync. */
  fetch?: typeof fetch;
}

export function handleApi(request: Request, store: SyncStore, options?: ApiOptions): Promise<Response>;
export function memoryStore(): SyncStore;
export function d1Store(db: unknown): SyncStore;
export function wins(market: string, gh: number, ga: number): boolean;
export function ticketScore(
  statuses: string[],
  stake?: number,
  odds?: number,
  at?: number,
): { xp: number; wins: number; settled: number };
export const XP_PROFIT_FROM_WEEK: string;
export const XP_PROFIT_FROM_MONTH: string;
export function usesProfitRule(ms: number): boolean;
export function assignDivisions(store: SyncStore): Promise<{ assigned: number }>;
export function assignDivisionsWithAudit(store: SyncStore): Promise<{ assigned: number }>;
export function finalizeWeek(store: SyncStore, weekKey: string): Promise<void>;
export function finalizeWeekIfNeeded(
  store: SyncStore,
  now: number,
): Promise<{ finalized: boolean; week?: string; weeks: string[]; recaps: unknown[] }>;
export function finalizeMonth(store: SyncStore, monthKey: string): Promise<void>;
export function finalizeMonthIfNeeded(
  store: SyncStore,
  now: number,
): Promise<{ finalized: boolean; month?: string; months: string[] }>;
export function finalizeLeagues(store: SyncStore, now: number): Promise<{ week: unknown; month: unknown }>;
export function finalizeLeaguesAndNotify(store: SyncStore, now: number, push?: unknown): Promise<{ week: unknown; month: unknown }>;
export function computeLeagueWarnings(store: SyncStore, now: number): Promise<{
  accountId: string;
  kind: 'promotion' | 'relegation';
  division: number;
  places?: number;
  inactive?: boolean;
  gap?: number;
}[]>;
export function isInactiveWarningDay(ms: number): boolean;
/** The promotion order of the week end: weekly XP down, wins down, nickname up. */
export function weeklyOrder<T extends { nickname?: string; weeklyXp?: number; weeklySettled?: number; wins?: number }>(
  players: T[],
): T[];
/** The weekly list: active players first, inactive players at the bottom. */
export function weeklyDisplayOrder<T extends { nickname?: string; weeklyXp?: number; weeklySettled?: number; wins?: number }>(
  players: T[],
): T[];
/** How many places move across each division boundary. */
export function divisionMoves(
  byDiv: Map<number, Array<{ weeklyXp?: number; weeklySettled?: number }>>,
  lastDivision: number,
  options?: { profitWeek?: boolean },
): Map<number, { up: number; down: number }>;
/** How many places the week end moves in one division, under the one ladder rule. */
export function divisionPlaces(
  players: unknown[],
  division: number,
  lastDivision: number,
  lowerPlayers?: unknown[] | null,
  options?: { profitWeek?: boolean },
): { up: number; down: number };
/** The two cut lines of one division, read with the orders the week end moves on. */
export function divisionCuts(
  players: Array<{ id?: string; nickname?: string; weeklyXp?: number; weeklySettled?: number; wins?: number }>,
  division: number,
  lastDivision: number,
  at?: number,
  options?: {
    moves?: Map<number, { up: number; down: number }>;
    profitWeek?: boolean;
    lowerPlayers?: unknown[] | null;
  },
): {
  division: number;
  players: number;
  up: { places: number; xp: number } | null;
  down: { places: number; xp: number } | null;
  upIds: string[];
  downIds: string[];
};
export function creditAllPrizePoints(store: SyncStore): Promise<void>;
export function resetLeagueMigration(store: SyncStore): Promise<{ skipped?: boolean; reset?: number }>;
export function weekKeyOf(ms: number): string;
export function monthKeyOf(ms: number): string;
/** The odds a ticket pays with now: an annulled leg is worth odds 1. */
export function termsOdds(terms: BetTerms | null, legs: { matchId: string; status: string }[]): number | null;
/** The stake stored at the ticket's first sync, or null when there is none. */
export function stakeOfTerms(terms: BetTerms | null): number | null;

/**
 * How far above the server's bank a stake may go: it grows with the age of the
 * account and stops at a fixed maximum.
 */
export function bonusAllowance(createdAt: number, now: number): number;
/** What a won ticket paid from the stored terms, or null when there is none. */
export function payoutOfTerms(
  terms: BetTerms | null,
  legs: { matchId: string; status: string }[],
): number | null;
export function destinationOdds(
  bet: { odds?: unknown; legs?: Array<{ matchId?: string; odds?: unknown }> } | null,
  legs: Array<{ matchId: string; status: string }>,
): number | null;
/** A still-open multiple whose odds just changed, as the push tells it. */
export function openVoidNotice(
  store: SyncStore,
  ticket: { accountId: string; betId: string },
): Promise<{ accountId: string; betId: string; odds: number; cause: string | null } | null>;
/**
 * What a won ticket paid, in the arithmetic of payment() in src/lib/wallet.ts.
 * Only asked for a win: a refund is named by its stake and a loss by nothing.
 */
export function payoutOfBet(
  bet: { stake?: unknown; odds?: unknown; legs?: Array<{ matchId?: string; odds?: unknown }> } | null,
  legs: Array<{ matchId: string; status: string }>,
): number | null;
export function indexedLegs(payload: unknown, now?: number): IndexedLeg[];
export function fetchFinalScores(
  fetchImpl: typeof fetch,
  league: string,
  day: string,
): Promise<{
  scores: Map<string, { gh: number; ga: number }>;
  voids: Set<string>;
  /** Real kick-off of every event the scoreboard lists, by event id. */
  starts: Map<string, number>;
  /** Events the scoreboard shows under way, by event id. */
  live: Set<string>;
}>;
/** Read-only: the accounts whose stored week is above what its tickets justify. */
export function overWeekXp(
  store: SyncStore,
  options?: { now?: number },
): Promise<{
  weekKey: string;
  accounts: { id: string; nickname: string; weeklyXp: number; justifiedXp: number; extraXp: number; weeklySettled: number }[];
}>;
/**
 * Rebuilds the league counters from the tickets the server closed: every account
 * by default, or only the ones touched at or after `touchedSince`. One repair
 * runs at a time, so a second call answers `skipped: 'busy'`.
 */
export function repairLeague(
  store: SyncStore,
  options?: { now?: number; force?: boolean; dry?: boolean; touchedSince?: number },
): Promise<{
  dry: boolean;
  skipped: 'busy' | null;
  repaired: number;
  changes: {
    id: string;
    nickname: string;
    before: { weeklyXp: number; monthlyXp: number; weeklySettled: number };
    weeklyXp: number;
    monthlyXp: number;
    weeklySettled: number;
  }[];
  weekKey: string;
  monthKey: string;
}>;
export function sweep(
  store: SyncStore,
  options?: {
    now?: number;
    fetch?: typeof fetch;
    maxGroups?: number;
    push?: PushConfig | null;
    /** Act as if inside (true) or outside (false) the quiet window. */
    quiet?: boolean;
  },
): Promise<SweepResult>;
