import { useSyncExternalStore } from 'react';
import { addDays, dayOf } from './format';
import { credit, type Bet } from './wallet';

const KEY = 'betbet.progress.v1';
const DAILY_BASE = 20;

export interface Progress {
  lastBonus: string;
  streak: number;
  claimed: string[];
  achievements: string[];
  /** Day the rescue bankroll was granted, so it stays one per day. */
  lastRescue: string;
  /** Activity that does not involve betting; emptied when the day changes. */
  today: DayActivity;
}

export interface DayActivity {
  day: string;
  /** Distinct matches opened today. */
  viewed: string[];
  /** Whether the odds were refreshed by hand today. */
  refreshed: boolean;
}

/** Points handed to an empty bank so it can play again, once a day. */
export const RESCUE_POINTS = 30;

export interface Mission {
  id: string;
  label: string;
  reward: number;
  need: number;
}

export interface Achievement {
  id: string;
  label: string;
  hint: string;
  reward: number;
}

export const MISSIONS: Mission[] = [
  { id: 'bets', label: 'Fazer 2 apostas hoje', reward: 15, need: 2 },
  { id: 'win', label: 'Ganhar uma aposta hoje', reward: 25, need: 1 },
  { id: 'leagues', label: 'Apostar em 2 ligas diferentes', reward: 10, need: 2 },
  { id: 'explore', label: 'Consultar 3 jogos', reward: 10, need: 3 },
  { id: 'refresh', label: 'Atualizar as odds', reward: 5, need: 1 },
];

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first', label: 'Primeira aposta', hint: 'Confirma o teu primeiro bilhete', reward: 5 },
  { id: 'multiple', label: 'Combinador', hint: 'Confirma uma múltipla', reward: 5 },
  { id: 'odd5', label: 'Odd alta', hint: 'Ganha uma aposta com odd 5,00 ou mais', reward: 40 },
  { id: 'bank150', label: 'Banca a crescer', hint: 'Chega aos 150 pontos', reward: 10 },
  { id: 'cashout', label: 'Sangue frio', hint: 'Fecha uma aposta antes do fim', reward: 5 },
  { id: 'streak3', label: 'Em chamada', hint: 'Ganha 3 apostas seguidas', reward: 10 },
];

const fresh = (): Progress => ({
  lastBonus: '',
  streak: 0,
  claimed: [],
  achievements: [],
  lastRescue: '',
  today: { day: '', viewed: [], refreshed: false },
});

function load(): Progress {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const parsed = JSON.parse(raw) as Progress;
    return {
      lastBonus: typeof parsed.lastBonus === 'string' ? parsed.lastBonus : '',
      streak: Number(parsed.streak) || 0,
      claimed: Array.isArray(parsed.claimed) ? parsed.claimed : [],
      achievements: Array.isArray(parsed.achievements) ? parsed.achievements : [],
      lastRescue: typeof parsed.lastRescue === 'string' ? parsed.lastRescue : '',
      today: {
        day: typeof parsed.today?.day === 'string' ? parsed.today.day : '',
        viewed: Array.isArray(parsed.today?.viewed)
          ? parsed.today.viewed.filter((id): id is string => typeof id === 'string')
          : [],
        refreshed: parsed.today?.refreshed === true,
      },
    };
  } catch {
    return fresh();
  }
}

let state: Progress = load();
const listeners = new Set<() => void>();

function commit(next: Progress) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useProgress(): Progress {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function getProgress(): Progress {
  return state;
}

/** Grants today's bonus once per day; consecutive days raise it. */
export function claimDailyBonus(today: string): { amount: number; streak: number } | null {
  if (!today || state.lastBonus === today) return null;
  const streak = state.lastBonus === addDays(today, -1) ? state.streak + 1 : 1;
  const amount = DAILY_BASE + Math.min(streak - 1, 4) * 5;
  commit({ ...state, lastBonus: today, streak });
  credit(amount);
  return { amount, streak };
}

export function dailyPending(today: string): boolean {
  return Boolean(today) && state.lastBonus !== today;
}

/** Bets confirmed today, regardless of the kick-off day they belong to. */
export function betsPlacedToday(bets: Bet[], today: string): Bet[] {
  return bets.filter((b) => dayOf(b.placedAt) === today);
}

/** Today's non-bet activity; a different day starts empty without writing anything. */
function activity(day: string): DayActivity {
  return state.today.day === day ? state.today : { day, viewed: [], refreshed: false };
}

export function missionCount(id: string, bets: Bet[], today: string): number {
  const todays = betsPlacedToday(bets, today);
  switch (id) {
    case 'bets':
      return todays.length;
    case 'win':
      return bets.filter((b) => b.status === 'won' && b.settledAt !== null && dayOf(b.settledAt) === today)
        .length;
    case 'leagues':
      return new Set(todays.flatMap((b) => b.legs.map((l) => l.league))).size;
    case 'explore':
      return activity(today).viewed.length;
    case 'refresh':
      return activity(today).refreshed ? 1 : 0;
    default:
      return 0;
  }
}

/** Records a match opened today; three of them complete the explore mission. */
export function noteMatchSeen(matchId: string, today: string) {
  if (!matchId || !today) return;
  const day = activity(today);
  if (day.viewed.includes(matchId)) return;
  commit({ ...state, today: { ...day, viewed: [...day.viewed, matchId] } });
}

/** Records a manual odds refresh today; repeating it in the same day changes nothing. */
export function noteOddsRefresh(today: string) {
  if (!today) return;
  const day = activity(today);
  if (day.refreshed) return;
  commit({ ...state, today: { ...day, refreshed: true } });
}

/**
 * Grants the rescue bankroll to an empty bank, once per day, so a bad run never
 * leaves the app unplayable and never forces a reset of the history.
 */
export function claimRescue(balance: number, today: string): number | null {
  if (!today || balance > 0 || state.lastRescue === today) return null;
  commit({ ...state, lastRescue: today });
  credit(RESCUE_POINTS);
  return RESCUE_POINTS;
}

export function missionClaimed(id: string, today: string): boolean {
  return state.claimed.includes(`${today}:${id}`);
}

export function claimMission(mission: Mission, today: string): boolean {
  const key = `${today}:${mission.id}`;
  if (state.claimed.includes(key)) return false;
  // Only today is ever asked again: yesterday's keys would grow the list for life.
  const kept = state.claimed.filter((other) => other.startsWith(`${today}:`));
  commit({ ...state, claimed: [...kept, key] });
  credit(mission.reward);
  return true;
}

/** Unlocks any achievement not yet earned and returns the points granted. */
export function unlockAchievements(ids: string[]): number {
  const fresh_ids = ids.filter((id) => !state.achievements.includes(id));
  if (fresh_ids.length === 0) return 0;
  commit({ ...state, achievements: [...state.achievements, ...fresh_ids] });
  const reward = fresh_ids.reduce(
    (sum, id) => sum + (ACHIEVEMENTS.find((a) => a.id === id)?.reward ?? 0),
    0,
  );
  credit(reward);
  return reward;
}

export function resetProgress() {
  commit(fresh());
}

export function progressSnapshot(): Progress {
  return state;
}

/** Validates an untrusted progress payload (e.g. a restored backup) without touching state. */
export function validateProgress(raw: unknown): Progress | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Progress;
  if (parsed.claimed !== undefined && !Array.isArray(parsed.claimed)) return null;
  if (parsed.achievements !== undefined && !Array.isArray(parsed.achievements)) return null;
  const clean = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
  return {
    lastBonus: typeof parsed.lastBonus === 'string' ? parsed.lastBonus : '',
    streak: Number(parsed.streak) || 0,
    claimed: clean(parsed.claimed),
    achievements: clean(parsed.achievements),
    lastRescue: typeof parsed.lastRescue === 'string' ? parsed.lastRescue : '',
    today: {
      day: typeof parsed.today?.day === 'string' ? parsed.today.day : '',
      viewed: clean(parsed.today?.viewed),
      refreshed: parsed.today?.refreshed === true,
    },
  };
}

export function adoptProgress(next: Progress) {
  commit(next);
}
