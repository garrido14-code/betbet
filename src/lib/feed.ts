import { fetchDay, fetchLive } from './espn';
import type { FeedTruth } from './espn';
import { addDays } from './format';
import type { Match } from './types';

const CACHE_KEY = 'pulso.feed.v1';
const TTL = 12 * 60 * 1000;

export type MatchMap = Record<string, Match>;

/** How far a fixture has moved: a stale reply must not walk it backwards. */
const STATE_RANK = { pre: 0, in: 1, post: 2 } as const;

export function merge(into: MatchMap, list: Match[]): MatchMap {
  const next = { ...into };
  for (const match of list) {
    const prev = next[match.id];
    // Keep the freshest snapshot: a live or finished state always wins over
    // scheduled, and a reply from a stale cache does not undo a kick-off the
    // app has already seen. Same state means newer numbers win.
    const ahead = !prev || STATE_RANK[match.state] > STATE_RANK[prev.state];
    const same =
      prev !== undefined &&
      STATE_RANK[match.state] === STATE_RANK[prev.state] &&
      Date.parse(match.kickoff) >= Date.parse(prev.kickoff);
    if (ahead || same) next[match.id] = match;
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

/** The days the games page can reach with its chips: yesterday to three ahead. */
const KEEP_BEFORE = 1;
const KEEP_AFTER = 3;
/** A fixture the feed still calls scheduled this long after kick-off is not real. */
const STALE_KICKOFF_MS = 3 * 60 * 60 * 1000;

/**
 * What the app is allowed to keep.
 *
 * `merge` never deletes and the feed rarely says a fixture is gone, so without a
 * prune every match ever seen would stay in memory and in the cache for good:
 * days long played, competitions the page cannot reach any more, and a fixture
 * the feed still calls scheduled hours after its kick-off — one that no longer
 * exists there. The window is the chips' own; an open ticket pins its matches
 * whatever day they are on, and a match in play is kept while it lasts.
 *
 * `truth` is the feed's own answer to that: a league that answered the day whole
 * and did not carry a scheduled fixture is saying it is gone, and the fixture
 * leaves now instead of waiting three hours for its kick-off to pass. Only a
 * whole list may say it — a partial one may simply not have got that far — and
 * only the last whole answer counts, so a fixture the feed later dropped leaves
 * even though an earlier answer had it.
 */
export function pruneMatches(
  matches: MatchMap,
  today: string,
  now = Date.now(),
  pinned: Set<string> = new Set(),
  truth?: FeedTruth,
): MatchMap {
  const first = addDays(today, -KEEP_BEFORE);
  const last = addDays(today, KEEP_AFTER);
  const out: MatchMap = {};
  for (const [id, match] of Object.entries(matches)) {
    if (pinned.has(id) || match.state === 'in') {
      out[id] = match;
      continue;
    }
    if (match.day < first || match.day > last) continue;
    if (match.state === 'pre' && truth) {
      const whole = truth.listed.get(`${match.day}|${match.league}`);
      if (whole && !whole.has(id)) continue;
    }
    if (match.state === 'pre') {
      const kickoff = Date.parse(match.kickoff);
      if (!Number.isFinite(kickoff) || kickoff < now - STALE_KICKOFF_MS) continue;
    }
    out[id] = match;
  }
  return out;
}

export function writeCache(matches: MatchMap) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), matches }));
  } catch {
    /* ignore quota errors */
  }
}

/** Loads a window of days (yyyy-mm-dd) with every league, and what came whole. */
export async function loadWindow(
  days: string[],
  signal?: AbortSignal,
): Promise<{ matches: Match[]; truth: FeedTruth }> {
  const results = await Promise.allSettled(days.map((day) => fetchDay(day.replace(/-/g, ''), signal)));
  const out: Match[] = [];
  const truth: FeedTruth = { listed: new Map() };
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    out.push(...r.value.matches);
    for (const [key, ids] of r.value.truth.listed) {
      const into = truth.listed.get(key);
      if (!into) truth.listed.set(key, new Set(ids));
      else for (const id of ids) into.add(id);
    }
  }
  if (out.length === 0 && results.every((r) => r.status === 'rejected')) {
    throw new Error('feed indisponível');
  }
  return { matches: out, truth };
}

/** Live refresh: today's scoreboards, narrowed to the leagues that play today. */
export async function refreshToday(signal?: AbortSignal, slugs?: string[]): Promise<Match[]> {
  return fetchLive(signal, slugs);
}

export async function loadSpecificDays(days: string[]): Promise<{ matches: Match[]; truth: FeedTruth }> {
  return loadWindow([...new Set(days)]);
}
