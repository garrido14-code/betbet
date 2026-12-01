/** Type surface for the plain-JS feed module, used by the Vite dev middleware. */

/** The subset of the Workers cache API the feed needs. */
export interface FeedCache {
  match(key: string): Promise<Response | null | undefined>;
  put(key: string, response: Response): Promise<void>;
}

export interface FeedDeps {
  cache?: FeedCache | null;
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
export function defaultCache(): FeedCache | null;
export function d1Cache(db: unknown): FeedCache;
export function handleFeed(request: Request, ctx?: FeedContext, deps?: FeedDeps): Promise<Response>;
