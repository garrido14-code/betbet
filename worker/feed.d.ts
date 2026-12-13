/** Type surface for the plain-JS feed module, used by the Vite dev middleware. */

/** One competition's events for a day, with the moment they were fetched. */
export interface FeedEntry {
  at: number;
  /** When this competition was last asked, even if the answer was unchanged. */
  tried?: number;
  /** How many times this row was written; the day's write bill is their sum. */
  writes?: number;
  events: unknown[];
}

/**
 * Where the feed keeps a day. Reads give back everything the day has; writes
 * only ever carry the leagues the caller fetched, so two requests refreshing
 * different competitions cannot erase each other.
 */
export interface FeedStore {
  read(day: string): Promise<{ at: number; leagues: Record<string, FeedEntry> }>;
  write(day: string, entries: Record<string, FeedEntry>): Promise<void>;
  /**
   * Notes that these competitions were asked, without touching their events.
   * Optional: a store without it keeps the old ordering by staleness.
   */
  touch?(day: string, slugs: string[], at: number): Promise<void>;
  /** The day's budget row: where the live counter stood when it opened. */
  budget?(day: string): Promise<{ liveBase: number; at: number } | null>;
  /**
   * What the day has written, in one small query: the day's rows, the live
   * board's rows and the base the day opened with.
   */
  spend?(day: string): Promise<{ dayTotal: number; liveTotal: number; liveBase: number }>;
  /** Opens the day's budget row once; a second caller keeps the first base. */
  openBudget?(day: string, liveBase: number, at: number): Promise<void>;
}

export interface FeedDeps {
  store?: FeedStore | null;
  fetchImpl?: typeof fetch;
  now?: number | (() => number);
  /** Scoreboards one invocation may fetch; defaults to `MAX_FETCHES`. */
  maxFetches?: number;
  /** Competitions to refresh before the merely stale ones (the live window). */
  priority?: string[];
  /** A day the caller already read, reused instead of reading it again. */
  snapshot?: { at: number; leagues: Record<string, FeedEntry> } | null;
  /** The day's TTL once the write guard has tightened it; defaults to ten minutes. */
  ttlMs?: number;
  /** `false` takes the discovery attempts away (the guard's first step). */
  discovery?: boolean;
}

export interface FeedContext {
  waitUntil?(promise: Promise<unknown>): void;
}

export const MAX_FETCHES: number;
export const MAX_LEAGUES: number;
/** A day's share of the monthly write allowance (100 000 over 30.4 days). */
export const DAILY_WRITE_TARGET: number;
/** The day's TTL at the guard's first step. */
export const DAY_TTL_TIGHT_MS: number;
/** The day's TTL once the guard has tightened it. */
export const DAY_TTL_RELAXED_MS: number;

/** Rows written for a day: its own rows, plus the live board's since it opened. */
export function writesFor(
  dayLeagues: Record<string, FeedEntry> | null | undefined,
  liveLeagues: Record<string, FeedEntry> | null | undefined,
  liveBase: number | undefined,
): number;

/** `normal`, `tight` (no discovery, twenty-minute TTL) or `throttle` (thirty). */
export function writeGuard(writes: number, target?: number): 'normal' | 'tight' | 'throttle';

/** The day's spend, from the one small query `FeedStore.spend` answers. */
export function spentNow(spend: {
  dayTotal?: number;
  liveTotal?: number;
  liveBase?: number;
} | null): number;

export function trimEvent(event: unknown): unknown;
export function trimScoreboard(json: unknown): unknown[];

/** Competitions with a match in the live window, in kick-off order, live first. */
export function playingOf(leagues: Record<string, FeedEntry>, now?: number): string[];
export function d1FeedStore(db: unknown, options?: { now?: () => number }): FeedStore;
export function handleFeed(request: Request, ctx?: FeedContext, deps?: FeedDeps): Promise<Response>;

/** The Lisbon calendar day the app opens on, as `YYYYMMDD`. */
export function feedDayKey(now?: number): string;

export interface WarmResult {
  day: string;
  /** Scoreboards this call asked ESPN for. */
  fetched: number;
  /** Competitions that changed and were stored. */
  saved: number;
  /** Attempts recorded as a row write: the discovery slice, or every live fetch. */
  attempted: number;
  /** Scoreboards that did not answer (each of them is retried next tick). */
  failed: number;
  /** The first failure, when there was one. */
  error?: string;
  /** Competitions the day has stored now. */
  leagues: number;
  /** Competitions whose stored day has matches; the live warm's list. */
  busy: string[];
  /**
   * Competitions whose match is in the live window (on the pitch, or kicking
   * off within half an hour), live ones first: the order the live warm should
   * spend its fetches in.
   */
  playing: string[];
}

/** What a tick warms: the calendar day and the live board. */
export interface WarmBoth {
  day: WarmResult | null;
  live: WarmResult | null;
}

/** Fills a day before anyone asks for it, within one invocation's budget. */
export function warmFeed(
  store: FeedStore | null | undefined,
  options?: FeedDeps & { day?: string; leagues?: string[] },
): Promise<WarmResult>;
