/** Type surface for the plain-JS feed module, used by the Vite dev middleware. */

/** One competition's events for a day, with the moment they were fetched. */
export interface FeedEntry {
  at: number;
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
}

export interface FeedDeps {
  store?: FeedStore | null;
  fetchImpl?: typeof fetch;
  now?: number | (() => number);
  /** Scoreboards one invocation may fetch; defaults to `MAX_FETCHES`. */
  maxFetches?: number;
}

export interface FeedContext {
  waitUntil?(promise: Promise<unknown>): void;
}

export const MAX_FETCHES: number;
export const MAX_LEAGUES: number;

export function trimEvent(event: unknown): unknown;
export function trimScoreboard(json: unknown): unknown[];
export function d1FeedStore(db: unknown, options?: { now?: () => number }): FeedStore;
export function handleFeed(request: Request, ctx?: FeedContext, deps?: FeedDeps): Promise<Response>;

/** The Lisbon calendar day the app opens on, as `YYYYMMDD`. */
export function feedDayKey(now?: number): string;

export interface WarmResult {
  day: string;
  /** Scoreboards this call asked ESPN for. */
  fetched: number;
  /** Competitions that changed and were stored (absent when nothing was due). */
  saved?: number;
  /** Competitions the day has stored now. */
  leagues: number;
}

/** Fills a day before anyone asks for it, within one invocation's budget. */
export function warmFeed(
  store: FeedStore | null | undefined,
  options?: FeedDeps & { day?: string; leagues?: string[] },
): Promise<WarmResult>;
