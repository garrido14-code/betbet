import { useSyncExternalStore } from 'react';
import { bettingOpen, buildMarkets, marketGroupLabel } from './espn';
import type { Match, MarketKey } from './types';
import { t } from './i18n';

const KEY = 'betbet.wallet.v1';
const LEGACY_KEY = 'pulso.wallet.v1';
export const START_BALANCE = 100;
/** Share of the fair value paid when a bet is closed before the final whistle. */
const CASH_OUT_RATE = 0.9;

/**
 * How late a bet may be placed for its match and still be a bet on that match.
 * This is clock tolerance, not a betting window: betting now closes at
 * kick-off, so a ticket written after the ball had rolled is annulled with the
 * stake back instead of paying a result already on screen. The referee reads
 * the same rule, so the ranking never disagrees with the phone.
 */
const LATE_BET_GRACE_MS = 5 * 60 * 1000;

export type BetStatus = 'pending' | 'won' | 'lost' | 'cashed' | 'void';
export type BetType = 'single' | 'multiple';
export type LegStatus = 'pending' | 'won' | 'lost' | 'void';
/** Why a leg was annulled, as the server said: without it the app cannot explain the refund. */
export type VoidReason = 'late' | 'placed' | 'postponed' | 'missing' | 'expired' | 'removed';

export function isVoidReason(value: unknown): value is VoidReason {
  return (
    value === 'late' ||
    value === 'placed' ||
    value === 'postponed' ||
    value === 'missing' ||
    value === 'expired' ||
    value === 'removed'
  );
}

/**
 * A ticket re-priced because one of its selections was annulled, kept on the
 * bet itself: the odd it was accepted at, the one it pays now, and the cause.
 * The receipt reads this even when the legs no longer carry the annulment.
 */
export interface BetReprice {
  /** The combined odd the ticket was accepted at. */
  before: number;
  /** What it pays with the annulled selections worth odds 1. */
  after: number;
  /** How many selections were annulled. */
  count: number;
  /** Why they were annulled, as the server said, without repeats. */
  causes: VoidReason[];
  /** When the annulment was first seen. */
  at: number;
}

export interface Leg {
  matchId: string;
  market: MarketKey;
  label: string;
  odds: number;
  homeName: string;
  awayName: string;
  league: string;
  /** ESPN league slug — lets a leg be resolved after it leaves the feed window. */
  leagueSlug?: string;
  kickoff: string;
  day: string;
  status: LegStatus;
  /** Why this leg was annulled, when the server said. */
  voidReason?: VoidReason;
}

export interface Bet {
  id: string;
  type: BetType;
  legs: Leg[];
  odds: number;
  stake: number;
  potential: number;
  placedAt: number;
  status: BetStatus;
  payout: number;
  settledAt: number | null;
  finalScore: string | null;
  /** Accepted through the confirmation step for odds the feed had not confirmed. */
  oddsUnconfirmed?: boolean;
  /**
   * What a server verdict moved on a ticket this phone had already paid: negative
   * when it took a payout back, positive when it refunded one.
   */
  adjustment?: number;
  /**
   * The annulment that re-priced the ticket. Kept here, not derived from the
   * legs, so the explanation survives the legs being rewritten or synced.
   */
  reprice?: BetReprice;
}

export interface Wallet {
  balance: number;
  bets: Bet[];
  createdAt: number;
  peak: number;
}

const fresh = (): Wallet => ({
  balance: START_BALANCE,
  bets: [],
  createdAt: Date.now(),
  peak: START_BALANCE,
});

function statusOf(value: unknown): BetStatus {
  return value === 'won' || value === 'lost' || value === 'cashed' || value === 'void' ? value : 'pending';
}

function legStatusOf(value: unknown): LegStatus {
  return value === 'won' || value === 'lost' || value === 'void' ? value : 'pending';
}

/** A stored re-pricing, when it still has the numbers the receipt needs. */
function repriceOfRaw(value: any): BetReprice | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const before = Number(value.before);
  const after = Number(value.after);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return undefined;
  const causes: VoidReason[] = Array.isArray(value.causes)
    ? value.causes.filter((cause: unknown): cause is VoidReason => isVoidReason(cause))
    : [];
  return {
    before,
    after,
    count: Math.max(0, Math.round(Number(value.count) || 0)),
    causes: [...new Set(causes)],
    at: Number(value.at) || 0,
  };
}

/** Accepts both the current shape and the singles-only shape stored by older versions. */
function normalizeBet(raw: any): Bet | null {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.legs) && raw.legs.length > 0) {
    return {
      ...raw,
      type: raw.type === 'multiple' ? 'multiple' : 'single',
      status: statusOf(raw.status),
      oddsUnconfirmed: raw.oddsUnconfirmed === true || undefined,
      adjustment: typeof raw.adjustment === 'number' ? raw.adjustment : undefined,
      reprice: repriceOfRaw(raw.reprice),
      legs: raw.legs.map((l: any) => ({
        ...l,
        leagueSlug: typeof l.leagueSlug === 'string' ? l.leagueSlug : undefined,
        status: legStatusOf(l.status),
      })),
    } as Bet;
  }
  if (!raw.matchId || !raw.market) return null;
  const stake = Number(raw.stake) || 0;
  const odds = Number(raw.odds) || 0;
  return {
    id: String(raw.id ?? `${raw.matchId}-${raw.market}`),
    type: 'single',
    legs: [
      {
        matchId: String(raw.matchId),
        market: raw.market,
        label: String(raw.label ?? ''),
        odds,
        homeName: String(raw.homeName ?? ''),
        awayName: String(raw.awayName ?? ''),
        league: String(raw.league ?? ''),
        kickoff: String(raw.kickoff ?? ''),
        day: String(raw.day ?? ''),
        status: legStatusOf(raw.status),
      },
    ],
    odds,
    stake,
    potential: stake * odds,
    placedAt: Number(raw.placedAt) || Date.now(),
    status: statusOf(raw.status),
    payout: Number(raw.payout) || 0,
    settledAt: typeof raw.settledAt === 'number' ? raw.settledAt : null,
    finalScore: typeof raw.finalScore === 'string' ? raw.finalScore : null,
    oddsUnconfirmed: raw.oddsUnconfirmed === true || undefined,
    adjustment: typeof raw.adjustment === 'number' ? raw.adjustment : undefined,
    reprice: repriceOfRaw(raw.reprice),
  };
}

function load(): Wallet {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (!raw) return fresh();
    const parsed = JSON.parse(raw) as Wallet;
    if (typeof parsed?.balance !== 'number' || !Array.isArray(parsed.bets)) return fresh();
    const bets = parsed.bets.map(normalizeBet).filter((b): b is Bet => b !== null);
    return {
      ...fresh(),
      balance: parsed.balance,
      bets,
      peak: Math.max(parsed.peak ?? START_BALANCE, parsed.balance),
      createdAt: parsed.createdAt ?? Date.now(),
    };
  } catch {
    return fresh();
  }
}

let state: Wallet = load();
const listeners = new Set<() => void>();

function commit(next: Wallet) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage might be unavailable; the session still works */
  }
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useWallet(): Wallet {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function getWallet(): Wallet {
  return state;
}

/** Settlement rules for every market the app offers. */
export function wins(market: MarketKey, gh: number, ga: number): boolean {
  switch (market) {
    case 'home':
      return gh > ga;
    case 'draw':
      return gh === ga;
    case 'away':
      return ga > gh;
    case 'over25':
      return gh + ga >= 3;
    case 'under25':
      return gh + ga <= 2;
    case 'btts':
      return gh > 0 && ga > 0;
    case 'bttsNo':
      return gh === 0 || ga === 0;
    case 'dc1x':
      return gh >= ga;
    case 'dcx2':
      return ga >= gh;
    case 'dc12':
      return gh !== ga;
    case 'hcpHome':
      return gh - ga >= 2;
    case 'hcpAway':
      return gh - ga <= 1;
    case 'homeOver15':
      return gh >= 2;
    case 'awayOver15':
      return ga >= 2;
    default:
      return false;
  }
}

export interface PickInput {
  match: Match;
  market: MarketKey;
  odds: number;
  label: string;
  stake: number;
}

export function combinedOdds(picks: PickInput[]): number {
  return Math.round(picks.reduce((acc, p) => acc * p.odds, 1) * 100) / 100;
}

function legOf(pick: PickInput): Leg {
  return {
    matchId: pick.match.id,
    market: pick.market,
    label: pick.label,
    odds: pick.odds,
    homeName: pick.match.home.short,
    awayName: pick.match.away.short,
    league: pick.match.leagueAbbr,
    leagueSlug: pick.match.league,
    kickoff: pick.match.kickoff,
    day: pick.match.day,
    status: 'pending',
  };
}

export interface TicketResult {
  ok: boolean;
  error?: string;
  total: number;
  combined: number;
}

export function placeBets(
  mode: BetType,
  picks: PickInput[],
  options: { unconfirmedOdds?: boolean } = {},
): TicketResult {
  const now = Date.now();
  const unconfirmed = options.unconfirmedOdds || undefined;
  if (picks.length === 0) return { ok: false, error: t('Bilhete vazio'), total: 0, combined: 0 };
  // The ticket window shuts at kick-off, checked again here so a slip left open
  // across the start of a match cannot be confirmed.
  if (picks.some((p) => !bettingOpen(p.match))) {
    return { ok: false, error: t('Um dos jogos já começou — remove essa seleção'), total: 0, combined: 0 };
  }
  if (picks.some((p) => p.stake <= 0 || !isFinite(p.stake))) {
    return { ok: false, error: t('Define um valor por aposta'), total: 0, combined: 0 };
  }

  if (mode === 'multiple') {
    if (picks.length < 2) {
      return { ok: false, error: t('Uma múltipla precisa de 2 seleções'), total: 0, combined: 0 };
    }
    if (new Set(picks.map((p) => p.match.id)).size !== picks.length) {
      return { ok: false, error: t('Seleções do mesmo jogo não podem combinar'), total: 0, combined: 0 };
    }
    const stake = picks[0].stake;
    const odds = combinedOdds(picks);
    if (stake > state.balance) return { ok: false, error: t('Pontos insuficientes'), total: stake, combined: odds };
    const bet: Bet = {
      id: `m-${now}-${Math.random().toString(36).slice(2, 7)}`,
      type: 'multiple',
      legs: picks.map(legOf),
      odds,
      stake,
      potential: Math.round(stake * odds),
      placedAt: now,
      status: 'pending',
      payout: 0,
      settledAt: null,
      finalScore: null,
      oddsUnconfirmed: unconfirmed,
    };
    commit({
      ...state,
      balance: state.balance - stake,
      bets: [bet, ...state.bets],
      peak: Math.max(state.peak, state.balance - stake),
    });
    return { ok: true, total: stake, combined: odds };
  }

  const total = picks.reduce((sum, p) => sum + p.stake, 0);
  if (total > state.balance) return { ok: false, error: t('Pontos insuficientes'), total, combined: 0 };

  const bets: Bet[] = picks.map((pick) => ({
    id: `${pick.match.id}-${pick.market}-${now}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'single',
    legs: [legOf(pick)],
    odds: pick.odds,
    stake: pick.stake,
    potential: Math.round(pick.stake * pick.odds),
    placedAt: now,
    status: 'pending',
    payout: 0,
    settledAt: null,
    finalScore: null,
    oddsUnconfirmed: unconfirmed,
  }));

  commit({
    ...state,
    balance: state.balance - total,
    bets: [...bets, ...state.bets],
    peak: Math.max(state.peak, state.balance - total),
  });
  return { ok: true, total, combined: 0 };
}

/** True when the ticket was placed once that leg's match was already on. */
function placedAfterStart(bet: Bet, leg: Leg): boolean {
  const start = Date.parse(leg.kickoff);
  return Number.isFinite(start) && bet.placedAt > start + LATE_BET_GRACE_MS;
}

function settledLeg(leg: Leg, match: Match): Leg {
  const gh = match.home.score;
  const ga = match.away.score;
  if (gh === null || ga === null) return leg;
  return { ...leg, status: wins(leg.market, gh, ga) ? 'won' : 'lost' };
}

/**
 * What a ticket pays once its legs are decided: a lost leg kills it and an
 * annulled one is worth odds 1, so an all-void ticket refunds the stake.
 */
export function payment(bet: Bet, legs: Leg[]): { status: BetStatus; payout: number } {
  const anyLost = legs.some((l) => l.status === 'lost');
  const live = legs.filter((l) => l.status !== 'void');
  const odds =
    live.length === legs.length ? bet.odds : Math.round(live.reduce((acc, l) => acc * l.odds, 1) * 100) / 100;
  return {
    status: anyLost ? 'lost' : live.length === 0 ? 'void' : 'won',
    payout: anyLost ? 0 : Math.round(bet.stake * odds),
  };
}

/** The combined odd of the selections that still count. */
function combination(legs: Leg[]): number {
  const live = legs.filter((leg) => leg.status !== 'void');
  return Math.round(live.reduce((acc, leg) => acc * leg.odds, 1) * 100) / 100;
}

/**
 * The re-pricing a ticket earned when a selection was annulled: the odd it was
 * accepted at, the one it pays now, and why. A second annulment adds its cause
 * instead of replacing the first, and the accepted odd never moves.
 */
function repriceOf(bet: Bet, legs: Leg[], now: number): BetReprice | undefined {
  const voided = legs.filter((leg) => leg.status === 'void');
  if (voided.length === 0) return undefined;
  const causes = voided.map((leg) => leg.voidReason).filter(isVoidReason);
  const prior = bet.reprice;
  return {
    before: prior?.before ?? bet.odds,
    after: combination(legs),
    // Never fewer than an earlier record saw: a rewritten leg must not make
    // the receipt count one annulment while naming two causes.
    count: Math.max(prior?.count ?? 0, voided.length),
    causes: [...new Set([...(prior?.causes ?? []), ...causes])],
    at: prior?.at ?? now,
  };
}

/**
 * Settles every pending bet whose legs already have a final score. Matches in
 * `voidIds` were postponed or cancelled: their legs are annulled (odds 1), so a
 * multiple pays with the selections that survived and an all-void bet refunds.
 */
export function settleMatches(
  matches: Match[],
  voidIds?: Iterable<string>,
  reasons?: Map<string, VoidReason>,
): Bet[] {
  const byId = new Map(matches.map((m) => [m.id, m]));
  const annulled = new Set(voidIds ?? []);
  const settled: Bet[] = [];
  let balance = state.balance;
  let changed = false;

  const bets = state.bets.map((bet) => {
    if (bet.status !== 'pending') return bet;
    // A ticket placed after one of its matches had started was priced on a game
    // in progress: every leg is annulled, so the ticket closes as a refund below
    // (an empty product is 1) instead of paying a result the player already knew.
    const late = bet.legs.some((leg) => placedAfterStart(bet, leg));
    const legs = bet.legs.map((leg) => {
      if (late) return { ...leg, status: 'void' as const, voidReason: 'placed' as const };
      if (leg.status !== 'pending') return leg;
      if (annulled.has(leg.matchId))
        return { ...leg, status: 'void' as const, voidReason: reasons?.get(leg.matchId) };
      const match = byId.get(leg.matchId);
      // A postponed fixture is not a 0–0 result; the server annuls it instead.
      if (!match || match.state !== 'post' || match.postponed) return leg;
      return settledLeg(leg, match);
    });

    const anyLost = legs.some((l) => l.status === 'lost');
    const live = legs.filter((l) => l.status !== 'void');
    // With every leg annulled the ticket still settles now: it is a refund.
    const allWon = live.length === 0 || live.every((l) => l.status === 'won');
    if (!anyLost && !allWon) {
      // A leg can be decided before the whole ticket is: keep that progress.
      if (legs.some((l, i) => l !== bet.legs[i])) {
        changed = true;
        return { ...bet, legs, reprice: repriceOf(bet, legs, Date.now()) ?? bet.reprice };
      }
      return bet;
    }

    const { status, payout } = payment(bet, legs);
    balance += payout;
    changed = true;
    const score = bet.legs.length === 1 ? byId.get(bet.legs[0].matchId) : null;
    const next: Bet = {
      ...bet,
      legs,
      status,
      payout,
      settledAt: Date.now(),
      reprice: repriceOf(bet, legs, Date.now()) ?? bet.reprice,
      finalScore:
        !anyLost && live.length > 0 && score && score.home.score !== null && score.away.score !== null
          ? `${score.home.score}–${score.away.score}`
          : null,
    };
    settled.push(next);
    return next;
  });

  if (changed) {
    commit({ ...state, balance, bets, peak: Math.max(state.peak, balance) });
  }
  return settled;
}

/**
 * Applies a verdict that annuls a leg of a ticket this phone had already closed.
 *
 * The phone grades what the feed shows it, and the referee can know something
 * the feed cannot: a leg that only reached the server long after its match
 * began. The ticket is then re-priced by the same rule as any other settlement,
 * with the annulled leg worth odds 1, and the balance moves by the difference —
 * down when the phone had paid more, up when it had paid less than the refund.
 * The same verdict arriving twice changes nothing.
 */
export function applyVoidCorrections(voidIds: Iterable<string>, reasons?: Map<string, VoidReason>): Bet[] {
  const ids = new Set(voidIds);
  if (ids.size === 0) return [];

  const corrected: Bet[] = [];
  let balance = state.balance;
  let changed = false;

  const bets = state.bets.map((bet) => {
    // Pending tickets are settleMatches()'s business.
    if (bet.status === 'pending' || !bet.legs.some((leg) => ids.has(leg.matchId))) return bet;

    const legs = bet.legs.map((leg) =>
      ids.has(leg.matchId) && leg.status !== 'void'
        ? { ...leg, status: 'void' as const, voidReason: reasons?.get(leg.matchId) }
        : leg,
    );
    const { status, payout } = payment(bet, legs);
    const untouched = status === bet.status && payout === bet.payout && legs.every((l, i) => l === bet.legs[i]);
    if (untouched) return bet;

    // The balance always follows the payout, so the card and the wallet agree.
    const adjustment = payout - bet.payout;
    balance += adjustment;
    changed = true;
    const next: Bet = {
      ...bet,
      legs,
      status,
      payout,
      finalScore: null,
      adjustment,
      reprice: repriceOf(bet, legs, Date.now()) ?? bet.reprice,
    };
    corrected.push(next);
    return next;
  });

  if (changed) {
    commit({ ...state, balance, bets, peak: Math.max(state.peak, balance) });
  }
  return corrected;
}

/**
 * Removes the selections of competitions the app no longer offers.
 *
 * A single on one of them is annulled and its stake refunded. A multiple loses
 * the selection and is re-priced at the legs that survive; when only one leg
 * survives it becomes a single, because a one-leg multiple is not a ticket the
 * app can place again. The removed legs stay as `void` on a multiple so the
 * history can explain the change; the conversion drops them, keeping the old
 * odd in `reprice`.
 */
export function retireLegs(
  isRetired: (leg: Leg) => boolean,
  reason: VoidReason = 'removed',
): Bet[] {
  const retired: Bet[] = [];
  let balance = state.balance;
  let changed = false;

  const bets = state.bets.map((bet) => {
    if (bet.status !== 'pending') return bet;
    const doomed = bet.legs.filter((leg) => leg.status !== 'void' && isRetired(leg));
    if (doomed.length === 0) return bet;

    const now = Date.now();
    const gone = new Set(doomed);
    const legs = bet.legs.map((leg) =>
      gone.has(leg) ? { ...leg, status: 'void' as const, voidReason: reason } : leg,
    );
    const remaining = legs.filter((leg) => leg.status !== 'void');

    if (remaining.length === 0) {
      const { status, payout } = payment(bet, legs);
      balance += payout;
      changed = true;
      const next: Bet = {
        ...bet,
        legs,
        status,
        payout,
        settledAt: now,
        finalScore: null,
        reprice: repriceOf(bet, legs, now) ?? bet.reprice,
      };
      retired.push(next);
      return next;
    }

    const odds = Math.round(remaining.reduce((acc, leg) => acc * leg.odds, 1) * 100) / 100;
    const next: Bet = {
      ...bet,
      type: remaining.length === 1 ? 'single' : 'multiple',
      legs: remaining.length === 1 ? remaining : legs,
      odds,
      potential: Math.round(bet.stake * odds),
      settledAt: null,
      finalScore: null,
      reprice: {
        before: bet.reprice?.before ?? bet.odds,
        after: odds,
        count: Math.max(bet.reprice?.count ?? 0, doomed.length),
        causes: [...new Set([...(bet.reprice?.causes ?? []), reason])],
        at: bet.reprice?.at ?? now,
      },
    };
    // A selection that was already decided before the removal can leave the
    // ticket fully decided: settle it now instead of leaving it pending for a
    // match no feed will mention again.
    if (remaining.every((leg) => leg.status !== 'pending')) {
      const { status, payout } = payment(next, remaining);
      balance += payout;
      next.status = status;
      next.payout = payout;
      next.settledAt = now;
    }
    changed = true;
    retired.push(next);
    return next;
  });

  if (changed) commit({ ...state, balance, bets, peak: Math.max(state.peak, balance) });
  return retired;
}

/** What the house would pay right now to close a pending bet, or null if unavailable. */
export function cashOutOffer(bet: Bet, byId: Map<string, Match>): number | null {
  if (bet.status !== 'pending' || bet.legs.length === 0) return null;
  // Never quote a ticket that should not have been taken: it is on its way to
  // being annulled and refunded.
  if (bet.legs.some((leg) => placedAfterStart(bet, leg))) return null;
  let probability = 1;

  for (const leg of bet.legs) {
    if (leg.status === 'lost') return null;
    if (leg.status === 'won' || leg.status === 'void') continue;
    const match = byId.get(leg.matchId);
    if (!match) return null;
    if (match.state === 'post') {
      const gh = match.home.score;
      const ga = match.away.score;
      if (gh === null || ga === null) return null;
      if (!wins(leg.market, gh, ga)) return null;
      continue;
    }
    const price = buildMarkets(match)[leg.market];
    if (price === null || price <= 1) return null;
    probability *= 1 / price;
  }

  const value = Math.min(bet.potential * probability * CASH_OUT_RATE, bet.potential * 0.97);
  if (!isFinite(value) || value < 1) return null;
  return Math.round(value);
}

export function cashOut(id: string, byId: Map<string, Match>): { ok: boolean; value: number; error?: string } {
  const bet = state.bets.find((b) => b.id === id);
  if (!bet) return { ok: false, value: 0, error: t('Aposta não encontrada') };
  const value = cashOutOffer(bet, byId);
  if (value === null) return { ok: false, value: 0, error: t('Fecho indisponível') };
  commit({
    ...state,
    balance: state.balance + value,
    bets: state.bets.map((b) =>
      b.id === id ? { ...b, status: 'cashed', payout: value, settledAt: Date.now() } : b,
    ),
    peak: Math.max(state.peak, state.balance + value),
  });
  return { ok: true, value };
}

/** Adds points to the balance (daily bonus, missions, achievements). */
/**
 * Closes a ticket with the value the server paid for it. The app never
 * computes that value: it only stores the payout the server confirmed, adds it
 * to the balance and marks the ticket closed.
 */
export function applyCashout(id: string, value: number, at = Date.now()): boolean {
  const bet = state.bets.find((b) => b.id === id);
  if (!bet || bet.status !== 'pending') return false;
  const payout = Math.round(Number(value) || 0);
  if (!isFinite(payout) || payout <= 0) return false;
  commit({
    ...state,
    balance: state.balance + payout,
    bets: state.bets.map((b) =>
      b.id === id ? { ...b, status: 'cashed', payout, settledAt: at } : b,
    ),
    peak: Math.max(state.peak, state.balance + payout),
  });
  return true;
}

export function credit(amount: number, reason?: string) {
  const value = Math.round(amount);
  if (!isFinite(value) || value <= 0) return;
  commit({ ...state, balance: state.balance + value, peak: Math.max(state.peak, state.balance + value) });
  if (reason) {
    try {
      localStorage.setItem('betbet.lastCredit', JSON.stringify({ amount: value, reason, at: Date.now() }));
    } catch {
      /* ignore */
    }
  }
}

export function resetWallet() {
  commit(fresh());
}

export function walletSnapshot(): Wallet {
  return state;
}

/** Validates an untrusted wallet payload (e.g. a restored backup) without touching state. */
export function validateWallet(raw: unknown): Wallet | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Wallet;
  if (typeof parsed.balance !== 'number' || !isFinite(parsed.balance) || parsed.balance < 0) return null;
  if (!Array.isArray(parsed.bets)) return null;
  const bets = parsed.bets.map(normalizeBet).filter((b): b is Bet => b !== null);
  if (bets.length !== parsed.bets.length) return null;
  return {
    ...fresh(),
    balance: Math.round(parsed.balance),
    bets,
    peak: Math.max(parsed.peak ?? START_BALANCE, parsed.balance),
    createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
  };
}

/** Replaces the whole wallet, e.g. when restoring a backup. */
export function adoptWallet(next: Wallet) {
  commit(next);
}

/**
 * How long after kick-off a match counts as over. Shared by the "A confirmar"
 * badge (awaitingResult) and by the result fetcher in resolve.ts, so the badge
 * appears exactly when the app starts asking ESPN for the final score.
 */
export const MATCH_ENDED_AFTER_MS = 150 * 60 * 1000;

/** A pending bet whose match should already be over: results are still being confirmed. */
export function awaitingResult(bet: Bet, now = Date.now()): boolean {
  if (bet.status !== 'pending') return false;
  return bet.legs.some(
    (leg) => leg.status === 'pending' && now - Date.parse(leg.kickoff) > MATCH_ENDED_AFTER_MS,
  );
}

export function betTitle(bet: Bet): string {
  if (bet.legs.length === 1) return `${bet.legs[0].homeName} vs ${bet.legs[0].awayName}`;
  return t('Múltipla · {n} seleções', { n: bet.legs.length });
}

export interface Breakdown {
  key: string;
  bets: number;
  won: number;
  lost: number;
  staked: number;
  returned: number;
  profit: number;
  roi: number;
}

export interface Stats {
  total: number;
  pending: number;
  won: number;
  lost: number;
  cashed: number;
  staked: number;
  returned: number;
  profit: number;
  roi: number;
  winRate: number;
  biggestWin: number;
  bestWinStreak: number;
  byLeague: Breakdown[];
  byMarket: Breakdown[];
  timeline: Array<{ t: number; balance: number }>;
}

export function stats(wallet: Wallet): Stats {
  const settledBets = wallet.bets.filter((b) => b.status !== 'pending');
  const won = settledBets.filter((b) => b.status === 'won').length;
  const lost = settledBets.filter((b) => b.status === 'lost').length;
  const cashed = settledBets.filter((b) => b.status === 'cashed').length;
  const staked = settledBets.reduce((s, b) => s + b.stake, 0);
  const returned = settledBets.reduce((s, b) => s + b.payout, 0);
  const biggestWin = settledBets.reduce((s, b) => Math.max(s, b.payout - b.stake), 0);

  let streak = 0;
  let best = 0;
  const chrono = [...settledBets].sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0));
  for (const bet of chrono) {
    if (bet.status === 'won') {
      streak += 1;
      best = Math.max(best, streak);
    } else {
      streak = 0;
    }
  }

  const byLeagueMap = new Map<string, Breakdown>();
  const byMarketMap = new Map<string, Breakdown>();
  const add = (map: Map<string, Breakdown>, key: string, bet: Bet, share: number) => {
    const entry = map.get(key) ?? {
      key,
      bets: 0,
      won: 0,
      lost: 0,
      staked: 0,
      returned: 0,
      profit: 0,
      roi: 0,
    };
    entry.bets += share;
    entry.staked += bet.stake * share;
    entry.returned += bet.payout * share;
    if (bet.status === 'won') entry.won += share;
    if (bet.status === 'lost') entry.lost += share;
    map.set(key, entry);
  };

  for (const bet of settledBets) {
    const share = bet.legs.length > 0 ? 1 / bet.legs.length : 1;
    for (const leg of bet.legs) {
      add(byLeagueMap, leg.league || '—', bet, share);
      add(byMarketMap, marketGroupLabel(leg.market), bet, share);
    }
  }

  const finish = (map: Map<string, Breakdown>): Breakdown[] =>
    [...map.values()]
      .map((e) => ({
        ...e,
        bets: Math.round(e.bets),
        won: Math.round(e.won),
        lost: Math.round(e.lost),
        staked: Math.round(e.staked),
        returned: Math.round(e.returned),
        profit: Math.round(e.returned - e.staked),
        roi: e.staked > 0 ? ((e.returned - e.staked) / e.staked) * 100 : 0,
      }))
      .sort((a, b) => b.staked - a.staked);

  const events: Array<{ t: number; d: number }> = [];
  for (const bet of wallet.bets) {
    events.push({ t: bet.placedAt, d: -bet.stake });
    if (bet.settledAt && bet.payout > 0) events.push({ t: bet.settledAt, d: bet.payout });
  }
  events.sort((a, b) => a.t - b.t);
  let running = START_BALANCE;
  const timeline: Array<{ t: number; balance: number }> = [{ t: wallet.createdAt, balance: START_BALANCE }];
  for (const event of events) {
    running += event.d;
    timeline.push({ t: event.t, balance: Math.round(running) });
  }

  return {
    total: wallet.bets.length,
    pending: wallet.bets.filter((b) => b.status === 'pending').length,
    won,
    lost,
    cashed,
    staked,
    returned,
    profit: returned - staked,
    roi: staked > 0 ? ((returned - staked) / staked) * 100 : 0,
    winRate: won + lost > 0 ? (won / (won + lost)) * 100 : 0,
    biggestWin,
    bestWinStreak: best,
    byLeague: finish(byLeagueMap),
    byMarket: finish(byMarketMap),
    timeline: timeline.slice(-80),
  };
}
