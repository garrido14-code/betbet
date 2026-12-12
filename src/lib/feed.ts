import { fetchDay, fetchLive } from './espn';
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
/** No football match is still being played this long after kick-off. */
const IN_PLAY_MAX_MS = 3 * 60 * 60 * 1000;

/**
 * Closes a match a reply left in play long after any plausible final whistle.
 *
 * A feed that never follows a fixture to its end leaves it `in` for good, and
 * the app paints it as being played days later — the thing a player notices as
 * `Jogo a decorrer` on a match that finished yesterday. Kick-off is the one
 * fact every reply carries, and nothing is still running three hours after it.
 */
export function closeStaleLive(match: Match, now = Date.now()): Match {
  if (match.state !== 'in') return match;
  const kickoff = Date.parse(match.kickoff);
  if (!Number.isFinite(kickoff) || now - kickoff <= IN_PLAY_MAX_MS) return match;
  return { ...match, state: 'post', minute: 90, clockText: 'FT', detail: 'FT' };
}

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
 * `whole` is the feed's own answer to that: the fixtures each day's whole list
 * carried. A scheduled fixture of a whole day that the list does not carry is
 * gone, and it leaves now instead of waiting three hours for its kick-off to
 * pass. A day still to be filled in is not in the map and may not say it.
 */
export function pruneMatches(
  matches: MatchMap,
  today: string,
  now = Date.now(),
  pinned: Set<string> = new Set(),
  whole?: Map<string, Set<string>>,
): MatchMap {
  const first = addDays(today, -KEEP_BEFORE);
  const last = addDays(today, KEEP_AFTER);
  const out: MatchMap = {};
  for (const [id, stale] of Object.entries(matches)) {
    // A match the feed abandoned in play is closed here, before anything else
    // reads its state: otherwise it is kept for ever as a fixture in progress.
    const match = closeStaleLive(stale, now);
    if (pinned.has(id) || match.state === 'in') {
      out[id] = match;
      continue;
    }
    if (match.day < first || match.day > last) continue;
    const listed = match.state === 'pre' ? whole?.get(match.day) : undefined;
    if (listed && !listed.has(id)) continue;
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

/**
 * Loads a window of days (yyyy-mm-dd) with every league, and the fixtures each
 * whole day carried. A day that did not answer with every competition is absent
 * from the map: its list may be missing fixtures rather than the feed having
 * dropped them.
 */
export async function loadWindow(
  days: string[],
  signal?: AbortSignal,
): Promise<{ matches: Match[]; whole: Map<string, Set<string>>; answered: Set<string> }> {
  // If the feed has to be read from ESPN directly, the leagues that had a
  // fixture on that day a moment ago are the ones worth the request.
  const cached = readCache();
  const prefer = (day: string) =>
    cached
      ? [
          ...new Set(
            Object.values(cached.matches)
              .filter((match) => match.day === day)
              .map((match) => match.league),
          ),
        ]
      : [];
  const results = await Promise.allSettled(
    days.map(async (day) => ({ day, feed: await fetchDay(day.replace(/-/g, ''), signal, prefer(day)) })),
  );
  const out: Match[] = [];
  const whole = new Map<string, Set<string>>();
  const answered = new Set<string>();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    answered.add(r.value.day);
    out.push(...r.value.feed.matches);
    if (r.value.feed.whole) whole.set(r.value.day, new Set(r.value.feed.matches.map((m) => m.id)));
  }
  if (out.length === 0 && results.every((r) => r.status === 'rejected')) {
    throw new Error('feed indisponível');
  }
  return { matches: out, whole, answered };
}

/**
 * Live refresh: today's scoreboards, narrowed to the leagues that play today.
 * `force` asks the server for the board now instead of the copy it keeps for
 * thirty seconds: it is what the refresh button sends.
 */
export async function refreshToday(
  signal?: AbortSignal,
  slugs?: string[],
  force = false,
): Promise<Match[]> {
  return fetchLive(signal, slugs, force);
}

export async function loadSpecificDays(days: string[]): Promise<{ matches: Match[]; whole: Map<string, Set<string>> }> {
  return loadWindow([...new Set(days)]);
}
