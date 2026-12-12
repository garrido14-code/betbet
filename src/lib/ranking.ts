/**
 * The competition between the participants.
 *
 * XP is not typed in: the server computes it from the tickets it closes
 * (10 XP per ticket, 25 more when every leg won), never from the synced bank.
 * Divisions turn that number into a ladder, so every week has a target even
 * when the top of the board is far away.
 */

import { apiGet } from './account';
import { xpFmt } from './format';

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
  zone: DivisionZone;
  total: number;
}


export const loadLeaderboard = () => apiGet<Leaderboard>('/leaderboard');

export interface ZoneLine {
  tone: 'up' | 'down' | 'safe' | 'idle';
  text: string;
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
    return [{ tone: 'idle', text: 'Sem bilhetes fechados esta semana: não sobes nem desces.' }];
  }
  const lines: ZoneLine[] = [];
  if (you.weeklyZone === 'up') {
    lines.push({ tone: 'up', text: 'Zona de subida: sobes se a semana acabar agora.' });
  } else if (zone.up) {
    const gap = zone.up.xp - you.weeklyXp;
    lines.push({
      tone: 'safe',
      text:
        gap > 0
          ? `Faltam ${xpFmt(gap)} XP para o último lugar de subida.`
          : 'Estás empatado com o último lugar de subida. O desempate decide.',
    });
  }
  if (you.weeklyZone === 'down') {
    const gap = zone.down ? zone.down.xp - you.weeklyXp : 0;
    lines.push({
      tone: 'down',
      text:
        gap > 0
          ? `Zona de descida: faltam ${xpFmt(gap)} XP para sair.`
          : 'Zona de descida: precisas de mais XP do que o último lugar seguro.',
    });
  } else if (zone.down) {
    lines.push({
      tone: 'safe',
      text: `Tens ${xpFmt(Math.max(0, you.weeklyXp - zone.down.xp))} XP de margem para a descida.`,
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
