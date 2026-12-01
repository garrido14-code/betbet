import { fetchDay, fetchLive } from './espn';
import type { Match } from './types';

const CACHE_KEY = 'pulso.feed.v1';
const TTL = 12 * 60 * 1000;

export type MatchMap = Record<string, Match>;

export function merge(into: MatchMap, list: Match[]): MatchMap {
  const next = { ...into };
  for (const match of list) {
    const prev = next[match.id];
    // Keep the freshest snapshot: a live/finished state always wins over scheduled.
    if (!prev || prev.state !== match.state || Date.parse(match.kickoff) >= Date.parse(prev.kickoff)) {
      next[match.id] = match;
    }
  }
  return next;
}

export function sortMatches(list: Match[]): Match[] {
  return [...list].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
}

export function readCache(): { matches: MatchMap; at: number } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; matches: MatchMap };
    if (!parsed?.matches) return null;
    if (Date.now() - parsed.at > TTL) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCache(matches: MatchMap) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), matches }));
  } catch {
    /* ignore quota errors */
  }
}

/** Loads a window of days (yyyy-mm-dd) with every league. */
export async function loadWindow(days: string[], signal?: AbortSignal): Promise<Match[]> {
  const results = await Promise.allSettled(days.map((day) => fetchDay(day.replace(/-/g, ''), signal)));
  const out: Match[] = [];
  for (const r of results) if (r.status === 'fulfilled') out.push(...r.value);
  if (out.length === 0 && results.every((r) => r.status === 'rejected')) {
    throw new Error('feed indisponível');
  }
  return out;
}

/** Live refresh: today's scoreboards, narrowed to the leagues that play today. */
export async function refreshToday(signal?: AbortSignal, slugs?: string[]): Promise<Match[]> {
  return fetchLive(signal, slugs);
}

export async function loadSpecificDays(days: string[]): Promise<Match[]> {
  return loadWindow([...new Set(days)]);
}
