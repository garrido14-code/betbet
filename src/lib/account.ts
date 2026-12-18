/**
 * The player signed in on this device.
 *
 * Registering needs a name, a unique nickname and a 4–6 digit PIN; logging in
 * is that nickname and PIN. The server answers with a device token, which every
 * other call carries — no email, no redirects and no third-party cookies, so it
 * keeps working inside the Android WebView.
 */

import { useSyncExternalStore } from 'react';
import { fingerprint } from './backup';
import { getLang, t } from './i18n';

const KEY = 'betbet.account.v2';

/** One closed week, as the server keeps it for the player who missed the push. */
export interface WeekRecap {
  /** The Monday of that week, as `YYYY-MM-DD`. */
  week: string | null;
  /** Where the player finished inside the division. */
  rank: number | null;
  weeklyXp: number;
  oldDivision: number;
  newDivision: number;
  prizePoints: number;
}

export interface Player {
  name: string;
  nickname: string;
  /** Ranking points, accumulated by the server from the tickets it closes. */
  xp: number;
  wins: number;
  settled: number;
  /** Persisted division (1 = top). */
  division: number;
  weeklyXp: number;
  monthlyXp: number;
  trophies: number;
  prizePoints: number;
  /** The recent week ends, newest first; empty when no week closed yet. */
  weekRecaps: WeekRecap[];
}

function weekRecapOf(raw: any): WeekRecap | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    week: typeof raw.week === 'string' ? raw.week : null,
    rank: Number(raw.rank) || null,
    weeklyXp: Number(raw.weeklyXp) || 0,
    oldDivision: Number(raw.oldDivision) || 1,
    newDivision: Number(raw.newDivision) || 1,
    prizePoints: Number(raw.prizePoints) || 0,
  };
}

function weekRecapsOf(raw: any): WeekRecap[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(weekRecapOf).filter((row): row is WeekRecap => row !== null);
}

export interface AccountState {
  accountId: string;
  token: string;
  player: Player;
  /** Server revision this device last saw. */
  revision: number;
  /** Fingerprint of the payload the server confirmed, to spot local edits. */
  synced: string | null;
  /** XP the server gave each closed ticket, by bet id. */
  claims: Record<string, number>;
  /** Cash-out value the server paid each bet it closed early, by bet id. */
  cashouts: Record<string, number>;
}

export interface RemoteSnapshot {
  revision: number;
  updatedAt: number;
  payload: string | null;
  player?: Player;
  claims?: Record<string, number>;
  cashouts?: Record<string, number>;
  /** Tickets the server would not register: their cash-out and XP stay at zero. */
  unregistered?: string[];
  /** Tickets left for the next sync because the feed budget ran out. */
  deferred?: string[];
}

export class ApiError extends Error {
  status: number;
  /** Machine code some refusals carry, e.g. a cash-out whose match changed. */
  code?: string;
  /** Server copy, present on a 409 so the UI can offer it. */
  remote?: RemoteSnapshot;

  constructor(message: string, status: number, remote?: RemoteSnapshot, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.remote = remote;
    this.code = code;
  }
}

function playerOf(raw: any): Player {
  return {
    name: typeof raw?.name === 'string' ? raw.name : '',
    nickname: typeof raw?.nickname === 'string' ? raw.nickname : '',
    xp: Number(raw?.xp) || 0,
    wins: Number(raw?.wins) || 0,
    settled: Number(raw?.settled) || 0,
    division: Number(raw?.division) || 1,
    weeklyXp: Number(raw?.weeklyXp) || 0,
    monthlyXp: Number(raw?.monthlyXp) || 0,
    trophies: Number(raw?.trophies) || 0,
    prizePoints: Number(raw?.prizePoints) || 0,
    weekRecaps: weekRecapsOf(raw?.weekRecaps),
  };
}

/** Claims come from the server as a map of bet id to XP; ignore anything else. */
function claimsOf(raw: any): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [betId, xp] of Object.entries(raw)) {
    if (betId.length === 0) continue;
    const value = Number(xp);
    if (Number.isFinite(value)) out[betId] = value;
  }
  return out;
}

function load(): AccountState | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AccountState;
    if (typeof parsed?.accountId !== 'string' || typeof parsed.token !== 'string') return null;
    if (typeof parsed.player?.nickname !== 'string' || parsed.player.nickname.length === 0) return null;
    return {
      accountId: parsed.accountId,
      token: parsed.token,
      player: playerOf(parsed.player),
      revision: Number(parsed.revision) || 0,
      synced: typeof parsed.synced === 'string' ? parsed.synced : null,
      claims: claimsOf(parsed.claims),
      cashouts: claimsOf(parsed.cashouts),
    };
  } catch {
    return null;
  }
}

let state = load();
const listeners = new Set<() => void>();

function commit(next: AccountState | null) {
  state = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage might be unavailable; the session still works */
  }
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const snapshot = () => state;

export function account(): AccountState | null {
  return state;
}

export function useAccount(): AccountState | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Leaves the account on this device; the bank stays local. */
export function logout() {
  commit(null);
}

/**
 * Deletes the account on the server — its bank, its ranking row and the key of
 * every device signed in to it. The token of an account that no longer exists
 * is worthless, so a 401 clears it here too instead of leaving a dead session.
 */
export async function removeAccount(): Promise<void> {
  try {
    await call<null>('/account', {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token()}` },
    });
  } catch (error) {
    // A 401 means the account is already gone (deleted from another device), so
    // the local session is dead either way and the caller can report success.
    if (!(error instanceof ApiError && error.status === 401)) throw error;
  }
  commit(null);
}

/** Same-origin on the website; the Android shell points this at the site. */
export function apiUrl(path: string): string {
  const raw = import.meta.env.VITE_API_BASE;
  const base = typeof raw === 'string' ? raw.replace(/\/+$/, '') : '';
  return `${base}/api${path}`;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-betbet-lang': getLang(),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new ApiError(t('Sem ligação ao servidor'), 0);
  }

  const body = (await response.json().catch(() => null)) as any;
  if (!response.ok) {
    const remote: RemoteSnapshot | undefined =
      response.status === 409 && body && typeof body.revision === 'number'
        ? {
            revision: body.revision,
            updatedAt: Number(body.updatedAt) || 0,
            payload: typeof body.payload === 'string' ? body.payload : null,
          }
        : undefined;
    throw new ApiError(
      typeof body?.error === 'string' ? body.error : t('O servidor recusou o pedido'),
      response.status,
      remote,
      typeof body?.code === 'string' ? body.code : undefined,
    );
  }
  return body as T;
}

function token(): string {
  const current = state;
  if (!current) throw new ApiError(t('Sem sessão neste dispositivo'), 401);
  return current.token;
}

/** Authenticated GET, for read-only screens such as the ranking. */
export function apiGet<T>(path: string): Promise<T> {
  return call<T>(path, { headers: { authorization: `Bearer ${token()}` } });
}

/** Authenticated POST, for the screens that send a small body and nothing else. */
export function apiPost<T>(path: string, body: unknown): Promise<T> {
  return call<T>(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}` },
    body: JSON.stringify(body),
  });
}

interface SessionBody {
  accountId: string;
  token: string;
  revision: number;
  player: Player;
  claims?: Record<string, number>;
  cashouts?: Record<string, number>;
  payload?: string | null;
}

function adopt(body: SessionBody, payload: string | null): AccountState {
  const next: AccountState = {
    accountId: body.accountId,
    token: body.token,
    player: playerOf(body.player),
    revision: Number(body.revision) || 0,
    synced: payload === null ? null : fingerprint(payload),
    claims: claimsOf(body.claims),
    cashouts: claimsOf(body.cashouts),
  };
  commit(next);
  return next;
}

/** Creates the player and uploads this device's bank: the first-login claim. */
export async function register(name: string, nickname: string, pin: string, payload: string): Promise<void> {
  const body = await call<SessionBody>('/register', {
    method: 'POST',
    body: JSON.stringify({ name, nickname, pin, payload }),
  });
  adopt(body, payload);
}

/** Logs in and hands back the account's bank, or null when it has none yet. */
export async function login(nickname: string, pin: string): Promise<string | null> {
  const body = await call<SessionBody>('/login', {
    method: 'POST',
    body: JSON.stringify({ nickname, pin }),
  });
  const payload = typeof body.payload === 'string' ? body.payload : null;
  adopt(body, payload);
  return payload;
}

export interface ServerSettlement {
  betId: string;
  matchId: string;
  /** `void` means the leg was annulled: the stake comes back. */
  status: 'won' | 'lost' | 'void';
  /** Final score as `home-away`; null for an annulled leg. */
  score: string | null;
  settledAt: number;
  /** Why an annulled leg was annulled, so the player can be told. */
  reason?: string | null;
}

/** Legs the server already decided for this account, oldest first. */
export function settlements(
  after: number,
  signal?: AbortSignal,
): Promise<{ legs: ServerSettlement[]; cursor: number }> {
  const cursor = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
  return call(`/settlements?after=${cursor}`, { headers: { authorization: `Bearer ${token()}` }, signal });
}

export interface SweepHeartbeat {
  /** When the referee last looked for results, or null if it never ran. */
  lastSweepAt: number | null;
  lastSweepIso: string | null;
  /** When the feed last answered cleanly; the clock the app trusts for results. */
  lastConfirmedAt: number | null;
  lastConfirmedIso: string | null;
  lastSweep: {
    ok?: boolean;
    trigger?: string;
    groups?: number;
    /** Groups whose scoreboard was fetched in this run. */
    fetched?: number;
    /** Groups the feed refused in this run. */
    failed?: number;
    /** Legs decided in this run. */
    settled?: number;
    voided?: number;
    running?: boolean;
    error?: string;
  } | null;
  /** The server's clock when the reply was built. */
  now: number;
}

/** When results were last checked. Public: it needs no session. */
export function heartbeat(signal?: AbortSignal): Promise<SweepHeartbeat> {
  return call<SweepHeartbeat>('/heartbeat', { signal });
}

/** The VAPID key this browser subscribes with; empty when the server has none. */
export function pushKey(): Promise<{ key: string }> {
  return call<{ key: string }>('/push/key');
}

/** Stores one browser's push subscription on the account. */
export function pushSubscribe(subscription: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}): Promise<{ ok: boolean }> {
  return call<{ ok: boolean }>('/push', {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}` },
    body: JSON.stringify({ subscription, lang: getLang() }),
  });
}

/**
 * How this account's notifications are doing, as the server saw them: how many
 * browsers are registered and how the last send ended. The browser's own state
 * cannot answer this, and a stale registration is exactly what loses news.
 */
export function pushStatus(): Promise<{
  devices: number;
  lastAttemptAt: number | null;
  lastStatus: 'sent' | 'failed' | 'gone' | null;
  failures: number;
}> {
  return call('/push/status', { headers: { authorization: `Bearer ${token()}` } });
}

/** Removes this browser from the account's notifications. */
export function pushUnsubscribe(endpoint: string): Promise<null> {
  return call<null>(`/push?endpoint=${encodeURIComponent(endpoint)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token()}` },
  });
}

/**
 * Rehearses the quiet night on this account's own devices: `queue` keeps three
 * sample notices without sending anything, `flush` sends the single summary
 * they add up to, now instead of at 08:00.
 */
export function pushTest(step: 'queue' | 'flush'): Promise<{
  ok: boolean;
  step: 'queue' | 'flush';
  /** `queue`: how many sample notices this account is now holding. */
  queued?: number;
  /** `flush`: devices a summary reached, failed, or that were forgotten. */
  sent?: number;
  failed?: number;
  gone?: number;
}> {
  return call('/push/test', {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}` },
    body: JSON.stringify({ step }),
  });
}

export async function pull(): Promise<RemoteSnapshot> {
  const body = await call<RemoteSnapshot>('/sync', { headers: { authorization: `Bearer ${token()}` } });
  return {
    ...body,
    unregistered: Array.isArray(body.unregistered)
      ? body.unregistered.filter((betId) => typeof betId === 'string')
      : [],
    deferred: Array.isArray(body.deferred)
      ? body.deferred.filter((betId) => typeof betId === 'string')
      : [],
  };
}

/** The server prices a pending ticket from a fresh scoreboard. */
export function cashoutQuote(betId: string): Promise<{
  ok: boolean;
  betId: string;
  offerId: string;
  value: number;
  expiresAt: number;
}> {
  return apiPost('/cashout/quote', { betId });
}

/** Confirms the quoted cash-out; the server pays only if the match state held. */
export function cashoutConfirm(
  betId: string,
  offerId: string,
): Promise<{ ok: boolean; betId: string; value: number; xp: number; already?: boolean; at?: number }> {
  return apiPost('/cashout/confirm', { betId, offerId });
}

export async function push(payload: string, baseRevision: number): Promise<RemoteSnapshot> {
  const body = await call<{
    revision: number;
    updatedAt: number;
    player?: Player;
    claims?: Record<string, number>;
    cashouts?: Record<string, number>;
    unregistered?: string[];
    deferred?: string[];
  }>('/sync', {
    method: 'PUT',
    headers: { authorization: `Bearer ${token()}` },
    body: JSON.stringify({ payload, baseRevision }),
  });
  const current = state;
  if (current) {
    // The ranking only moves when the server closes a ticket, so the score of
    // the session comes back with every sync instead of from the local bank.
    commit({
      ...current,
      revision: body.revision,
      synced: fingerprint(payload),
      player: body.player ? playerOf(body.player) : current.player,
      claims: body.claims ? claimsOf(body.claims) : current.claims,
      cashouts: body.cashouts ? claimsOf(body.cashouts) : current.cashouts,
    });
  }
  return {
    revision: body.revision,
    updatedAt: body.updatedAt,
    payload,
    unregistered: Array.isArray(body.unregistered) ? body.unregistered : [],
    deferred: Array.isArray(body.deferred) ? body.deferred : [],
  };
}

/**
 * Keeps this device's bank but drops the synced ancestor, so the next sync asks
 * which side wins instead of overwriting the local bets.
 */
export function holdSession() {
  const current = state;
  if (!current) return;
  commit({ ...current, synced: null });
}

/** Records that this device now mirrors the given snapshot. */
export function adoptRemote(remote: RemoteSnapshot) {
  const current = state;
  if (!current) return;
  commit({
    ...current,
    revision: remote.revision,
    synced: remote.payload === null ? null : fingerprint(remote.payload),
    player: remote.player ? playerOf(remote.player) : current.player,
    claims: remote.claims ? claimsOf(remote.claims) : current.claims,
    cashouts: remote.cashouts ? claimsOf(remote.cashouts) : current.cashouts,
  });
}
