/**
 * Settles bets whose matches have fallen out of the feed window.
 *
 * The feed only loads a small window of days, so a bet placed on an older match
 * would otherwise stay pending forever. This module finds those legs, fetches
 * just the scoreboards they need (one request per league/day) and returns the
 * finished matches so the normal settlement path can close them.
 */

import { LEAGUES, fetchLeagueDay } from './espn';
import type { League, Match } from './types';
import { MATCH_ENDED_AFTER_MS, type Bet } from './wallet';

/** Cap the work of a single pass, so a backlog cannot flood the network. */
const MAX_REQUESTS = 8;

export interface ResolveTarget {
  id: string;
  slug: string;
  /** UTC day (yyyy-mm-dd) of the kick-off, which is what the scoreboard expects. */
  date: string;
}

/** Pending legs that are not covered by the current feed and should be over by now. */
export function awaitingTargets(bets: Bet[], known: Map<string, Match>, now = Date.now()): ResolveTarget[] {
  const out: ResolveTarget[] = [];
  const seen = new Set<string>();

  for (const bet of bets) {
    if (bet.status !== 'pending') continue;
    for (const leg of bet.legs) {
      if (leg.status !== 'pending' || seen.has(leg.matchId)) continue;
      const match = known.get(leg.matchId);
      if (match && match.state === 'post') continue;
      const kickoff = Date.parse(leg.kickoff);
      if (!isFinite(kickoff) || now - kickoff < MATCH_ENDED_AFTER_MS) continue;
      const slug = leg.leagueSlug ?? LEAGUES.find((l) => l.abbr === leg.league)?.slug;
      if (!slug) continue;
      seen.add(leg.matchId);
      out.push({ id: leg.matchId, slug, date: new Date(kickoff).toISOString().slice(0, 10) });
    }
  }

  return out;
}

/** Fetches the finished versions of the given matches, grouped by league/day. */
export async function resolveTargets(targets: ResolveTarget[], signal?: AbortSignal): Promise<Match[]> {
  const groups = new Map<string, { league: League; date: string; ids: Set<string> }>();

  for (const target of targets) {
    const league = LEAGUES.find((l) => l.slug === target.slug);
    if (!league) continue;
    const key = `${target.slug}|${target.date}`;
    const group = groups.get(key) ?? { league, date: target.date, ids: new Set<string>() };
    group.ids.add(target.id);
    groups.set(key, group);
  }

  const picked = [...groups.values()].slice(0, MAX_REQUESTS);
  if (picked.length === 0) return [];

  const settled = await Promise.allSettled(
    picked.map((group) => fetchLeagueDay(group.league, group.date.replace(/-/g, ''), signal)),
  );

  const out: Match[] = [];
  settled.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    const ids = picked[index].ids;
    for (const match of result.value) {
      if (ids.has(match.id) && !match.postponed) out.push(match);
    }
  });
  return out;
}
