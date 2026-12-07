import { apiUrl } from './account';

/** The card list asks about one screenful at a time. */
export const WATCH_MAX = 60;
/** One request a minute is enough for a count that moves when people bet. */
const TTL = 60 * 1000;

let cache: { key: string; at: number; counts: Record<string, number> } | null = null;

/** The ids worth asking about: real ids, once each, capped. */
export function watchedIds(ids: string[]): string[] {
  return [...new Set(ids)].filter((id) => /^[A-Za-z0-9_-]{1,40}$/.test(id)).slice(0, WATCH_MAX);
}

/**
 * People with an open ticket per game, from the server.
 *
 * The server drops counts below its own minimum, so an id missing from the
 * answer means no crowd to show — never that nobody bet. A minute of cache
 * keeps a re-render from asking again, and a failed request is the caller's to
 * ignore: the card simply shows no counter.
 */
export async function loadInterest(ids: string[], now = Date.now()): Promise<Record<string, number>> {
  const key = watchedIds(ids).join(',');
  if (!key) return {};
  if (cache && cache.key === key && now - cache.at < TTL) return cache.counts;

  const response = await fetch(apiUrl(`/interest?ids=${encodeURIComponent(key)}`));
  if (!response.ok) throw new Error(`interest ${response.status}`);
  const body = (await response.json()) as { counts?: Record<string, number> };
  const counts = body && body.counts ? body.counts : {};
  cache = { key, at: now, counts };
  return counts;
}
