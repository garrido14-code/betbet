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
export function d1FeedStore(db: unknown): FeedStore;
export function handleFeed(request: Request, ctx?: FeedContext, deps?: FeedDeps): Promise<Response>;
