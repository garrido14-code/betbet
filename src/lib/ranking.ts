/**
 * The competition between the participants.
 *
 * XP is not typed in: the server computes it from the tickets it closes
 * (10 XP per ticket, 25 more when every leg won), never from the synced bank.
 * Divisions turn that number into a ladder, so every week has a target even
 * when the top of the board is far away.
 */

import { apiGet } from './account';

export interface LeaderRow {
  rank: number;
  nickname: string;
  name: string;
  xp: number;
  wins: number;
  settled: number;
  you: boolean;
}

export interface Leaderboard {
  players: LeaderRow[];
  you: LeaderRow | null;
  total: number;
}

export interface Division {
  id: string;
  label: string;
  min: number;
}

export const DIVISIONS: Division[] = [
  { id: 'bronze', label: 'Bronze', min: 0 },
  { id: 'prata', label: 'Prata', min: 150 },
  { id: 'ouro', label: 'Ouro', min: 400 },
  { id: 'platina', label: 'Platina', min: 800 },
  { id: 'diamante', label: 'Diamante', min: 1500 },
  { id: 'lenda', label: 'Lenda', min: 3000 },
];

export function divisionOf(xp: number): Division {
  let current = DIVISIONS[0];
  for (const division of DIVISIONS) {
    if (xp >= division.min) current = division;
  }
  return current;
}

/** The next division, or null once the player is a Lenda. */
export function nextDivision(xp: number): Division | null {
  return DIVISIONS.find((division) => division.min > xp) ?? null;
}

/** How far into the current division the player is, from 0 to 1. */
export function divisionProgress(xp: number): number {
  const current = divisionOf(xp);
  const next = nextDivision(xp);
  if (!next) return 1;
  return Math.max(0, Math.min(1, (xp - current.min) / (next.min - current.min)));
}

export const loadLeaderboard = () => apiGet<Leaderboard>('/leaderboard');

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
  player: Pick<LeaderRow, 'nickname' | 'name' | 'xp' | 'wins' | 'settled'>;
  settled: PublicBet[];
  open: PublicBet[];
}

/** One player's card, opened from a row of the ranking. */
export const loadPlayer = (nickname: string) =>
  apiGet<PlayerCard>(`/players/${encodeURIComponent(nickname)}`);
