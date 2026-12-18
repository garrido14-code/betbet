/**
 * The competition between the participants.
 *
 * XP is not typed in: the server computes it from the tickets it closes
 * (from 21 December 2026, the ticket's profit divided by 10), never from the
 * synced bank.
 * Divisions turn that number into a ladder, so every week has a target even
 * when the top of the board is far away.
 */

import { apiGet } from './account';
import { xpFmt } from './format';
import { t } from './i18n';

export interface LeaderRow {
  rank: number;
  nickname: string;
  name: string;
  xp: number;
  wins: number;
  settled: number;
  division: number;
  weeklyXp: number;
  monthlyXp: number;
  /** Tickets the server closed this week: without one, the week cannot move you. */
  weeklySettled: number;
  trophies: number;
  prizePoints: number;
  you: boolean;
}

/**
 * Where the week end moves in one division: the XP of the last place that goes
 * up, and the XP of the last place that stays. Both come from the server, which
 * applies the same rule at the end of the week.
 */
export interface DivisionZone {
  division: number;
  players: number;
  up: { places: number; xp: number } | null;
  down: { places: number; xp: number } | null;
}

export interface Leaderboard {
  players: LeaderRow[];
  you:
    | (LeaderRow & {
        weeklyRank: number | null;
        /** What the week end does to this player: up, down, or nothing. */
        weeklyZone: 'up' | 'down' | null;
      })
    | null;
  /** The player's own division, as before. */
  zone: DivisionZone;
  /** The cut lines of every division, read with the same rule as the week end. */
  zones: DivisionZone[];
  total: number;
}

/** The cut lines of one division, last division and first division included. */
export function zoneOf(board: Leaderboard | null, division: number): DivisionZone | null {
  if (!board) return null;
  return (
    board.zones?.find((zone) => zone.division === division) ??
    (board.zone?.division === division ? board.zone : null)
  );
}


export const loadLeaderboard = () => apiGet<Leaderboard>('/leaderboard');

export interface ZoneLine {
  tone: 'up' | 'down' | 'safe' | 'idle';
  text: string;
}

/** Where the two cut lines sit in a weekly list, as row indexes. */
export interface WeekCuts {
  up: { after: number; places: number } | null;
  down: { before: number; places: number } | null;
}

/** What the week end does to one row of the weekly list. */
export type WeekMove = 'up' | 'down' | 'stay';

/**
 * The rows the lines split in a weekly list already sorted with active players
 * first and inactive players at the bottom. The promotion line is after the
 * last active place that goes up; the descent line is before the last `down`
 * rows, which include the inactive players at the bottom.
 */
export function weekCutIndexes(rows: LeaderRow[], zone: DivisionZone | null): WeekCuts {
  const none: WeekCuts = { up: null, down: null };
  if (!zone) return none;
  const active = rows
    .map((row, i) => ((Number(row.weeklySettled) || 0) >= 1 ? i : -1))
    .filter((i) => i >= 0);
  const up = zone.up?.places ?? 0;
  const down = zone.down?.places ?? 0;
  // Zones that would overlap are not drawn: a short list has no middle to mark.
  if (up > active.length || up + down > rows.length) return none;
  return {
    up: up > 0 ? { after: active[up - 1], places: up } : null,
    down: down > 0 ? { before: rows.length - down, places: down } : null,
  };
}

/**
 * The destination label of every row in a sorted weekly list: the top active
 * places go up, the bottom places (including inactive players) go down, and
 * everyone else stays.
 */
export function weekDestinations(rows: LeaderRow[], zone: DivisionZone | null): WeekMove[] {
  const moves: WeekMove[] = rows.map(() => 'stay');
  const cuts = weekCutIndexes(rows, zone);
  if (cuts.up) {
    let left = cuts.up.places;
    for (let i = 0; i < rows.length && left > 0; i += 1) {
      if ((Number(rows[i].weeklySettled) || 0) >= 1) {
        moves[i] = 'up';
        left -= 1;
      }
    }
  }
  if (cuts.down) {
    for (let i = Math.max(0, rows.length - cuts.down.places); i < rows.length; i += 1) {
      moves[i] = 'down';
    }
  }
  return moves;
}

/**
 * What this week can still do to the player, in the words the screen shows: how
 * far the last promotion place is, or how much room is left above the relegation
 * zone. The rank comes from the server, so the client never re-ranks.
 */
export function weekZoneLines(
  you: (LeaderRow & { weeklyRank: number | null; weeklyZone: 'up' | 'down' | null }) | null,
  zone: DivisionZone | null,
): ZoneLine[] {
  if (!you || !zone) return [];
  if ((Number(you.weeklySettled) || 0) < 1) {
    if (you.weeklyZone === 'down') {
      return [{ tone: 'down', text: t('Sem bilhetes fechados esta semana: desces de divisão.') }];
    }
    return [{ tone: 'idle', text: t('Sem bilhetes fechados esta semana: ficas na divisão.') }];
  }
  const lines: ZoneLine[] = [];
  if (you.weeklyZone === 'up') {
    lines.push({ tone: 'up', text: t('Zona de subida: sobes se a semana acabar agora.') });
  } else if (zone.up) {
    const gap = zone.up.xp - you.weeklyXp;
    lines.push({
      tone: 'safe',
      text:
        gap > 0
          ? t('Faltam {gap} XP para o último lugar de subida.', { gap: xpFmt(gap) })
          : t('Estás empatado com o último lugar de subida. O desempate decide.'),
    });
  }
  if (you.weeklyZone === 'down') {
    const gap = zone.down ? zone.down.xp - you.weeklyXp : 0;
    lines.push({
      tone: 'down',
      text:
        gap > 0
          ? t('Zona de descida: faltam {gap} XP para sair.', { gap: xpFmt(gap) })
          : t('Zona de descida: precisas de mais XP do que o último lugar seguro.'),
    });
  } else if (zone.down) {
    lines.push({
      tone: 'safe',
      text: t('Tens {margin} XP de margem para a descida.', {
        margin: xpFmt(Math.max(0, you.weeklyXp - zone.down.xp)),
      }),
    });
  }
  return lines;
}

/** A leg of someone else's ticket, as the card shows it. */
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

/** A bet of someone else's card: the picks, never the bank behind them. */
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

export interface PlayerCard {
  player: Pick<LeaderRow, 'nickname' | 'name' | 'xp' | 'wins' | 'settled' | 'division' | 'trophies'>;
  settled: PublicBet[];
  open: PublicBet[];
}

/** One player's card, opened from a row of the ranking. */
export const loadPlayer = (nickname: string) =>
  apiGet<PlayerCard>(`/players/${encodeURIComponent(nickname)}`);
