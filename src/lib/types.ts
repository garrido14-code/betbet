export type MarketKey =
  | 'home'
  | 'draw'
  | 'away'
  | 'over25'
  | 'under25'
  | 'btts'
  | 'bttsNo'
  | 'dc1x'
  | 'dc12'
  | 'dcx2'
  | 'hcpHome'
  | 'hcpAway'
  | 'homeOver15'
  | 'awayOver15';

export type MatchState = 'pre' | 'in' | 'post';
export type SourceTag = 'REAL' | 'DERIVADO' | 'AO VIVO';

export interface Team {
  name: string;
  short: string;
  abbr: string;
  logo: string | null;
  score: number | null;
  form: string | null;
  id: string | null;
}

export interface RawOdds {
  home: number | null;
  draw: number | null;
  away: number | null;
  totalLine: number | null;
  over: number | null;
  under: number | null;
  provider: string;
}

export interface Match {
  id: string;
  league: string;
  leagueName: string;
  leagueAbbr: string;
  kickoff: string;
  day: string;
  state: MatchState;
  minute: number;
  clockText: string;
  detail: string;
  /**
   * ESPN says the fixture will not be played as scheduled (postponed, cancelled
   * or abandoned). The 0–0 it reports is a placeholder, not a result: nothing
   * may settle from it.
   */
  postponed?: boolean;
  home: Team;
  away: Team;
  venue: string | null;
  raw: RawOdds | null;
}

export interface MarketSet extends Record<MarketKey, number | null> {
  probs: { home: number; draw: number; away: number } | null;
  oneXtwo: SourceTag | null;
  totals: SourceTag | null;
  totalLine: number | null;
  closed: boolean;
  closedReason: string | null;
  /**
   * Whether the app still takes new bets on these prices. Betting closes at
   * kick-off; the prices themselves stay usable (a live cash-out needs them).
   */
  accepting: boolean;
  /** Edge (fraction) on markets where a real quote exists and the model is independent. */
  value: Partial<Record<MarketKey, number>>;
}

export interface League {
  slug: string;
  name: string;
  abbr: string;
  /** A competition the ESPN feed cannot serve; another Worker provider owns it. */
  external?: boolean;
  /** Which external endpoint answers it: the Portuguese feed or the cup feed. */
  provider?: 'pt' | 'cups';
}

export interface Standing {
  rank: number;
  points: number | null;
  played: number | null;
}

export interface MatchEvent {
  id: string;
  minute: string;
  kind: 'goal' | 'card' | 'other';
  text: string;
  team: string | null;
}
