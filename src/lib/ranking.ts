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
  division: number;
  weeklyXp: number;
  monthlyXp: number;
  trophies: number;
  prizePoints: number;
  you: boolean;
}

export interface Leaderboard {
  players: LeaderRow[];
  you: LeaderRow | null;
  total: number;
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
  player: Pick<LeaderRow, 'nickname' | 'name' | 'xp' | 'wins' | 'settled' | 'division' | 'trophies'>;
  settled: PublicBet[];
  open: PublicBet[];
}

/** One player's card, opened from a row of the ranking. */
export const loadPlayer = (nickname: string) =>
  apiGet<PlayerCard>(`/players/${encodeURIComponent(nickname)}`);
