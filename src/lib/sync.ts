/**
 * Synchronization between this device and the account.
 *
 * The whole bank travels as the backup payload the app already exports, and
 * the last payload the server confirmed works as the common ancestor: if only
 * one side changed since then, that side wins; if both changed, the user picks.
 * Nothing is ever overwritten silently.
 */

import { useSyncExternalStore } from 'react';
import { t } from './i18n';
import { disablePush } from './webpush';
import {
  ApiError,
  account,
  adoptRemote,
  logout,
  pull,
  push,
  removeAccount,
  type RemoteSnapshot,
} from './account';
import { createBackup, fingerprint, restoreBackup } from './backup';

export type SyncStep = 'in-sync' | 'pull' | 'push' | 'conflict' | 'error';

export interface SyncOutcome {
  step: SyncStep;
  message: string;
  /** Remote payload when the two sides disagree. */
  remote?: string;
  /** The note is a warning the player must see, not a status line. */
  warning?: boolean;
}

export interface SyncStatus {
  /** The two sides hold different banks and the user has to choose one. */
  conflict: boolean;
  note: string;
  /** True when the note is a warning the player must see. */
  warning: boolean;
}

let status: SyncStatus = { conflict: false, note: '', warning: false };
const statusListeners = new Set<() => void>();

function subscribeStatus(fn: () => void) {
  statusListeners.add(fn);
  return () => {
    statusListeners.delete(fn);
  };
}

const statusSnapshot = () => status;

/** Result of the last sync attempt, shared by the launch check and the Conta panel. */
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeStatus, statusSnapshot, statusSnapshot);
}

/** Delay between the last change to the bank and the push that follows it. */
const PUSH_DELAY_MS = 4000;

/** Sync work runs one job at a time: a debounced push must never race the launch sync. */
let queue: Promise<unknown> = Promise.resolve();

function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;

function runScheduledPush() {
  pushTimer = null;
  // The account may have been deleted (or this device signed out) while the
  // timer was waiting; there is nothing to push to then.
  if (!account()) return;
  void syncNow();
}

/** Pushes once the bank has been quiet for a moment (a bet, a settlement, a cash out). */
export function pushSoon(delay = PUSH_DELAY_MS) {
  if (!account()) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(runScheduledPush, delay);
}

/** Sends a pending push now, e.g. when the app is sent to the background. */
export function flushPush() {
  if (!pushTimer) return;
  clearTimeout(pushTimer);
  runScheduledPush();
}

function publishSync(outcome: SyncOutcome) {
  status = {
    conflict: outcome.step === 'conflict',
    note: outcome.message,
    warning: Boolean(outcome.warning),
  };
  statusListeners.forEach((fn) => fn());
}

/** What the player reads when the server would not register a ticket. */
function unregisteredMessage(count: number): string {
  return count === 1
    ? t('Bilhete não registado · o servidor não confirmou a stake e as odds')
    : t('{n} bilhetes não registados · o servidor não confirmou a stake e as odds', { n: count });
}

/** What the player reads when a ticket waits for the next sync. */
function deferredMessage(count: number): string {
  return count === 1
    ? t('Bilhete em validação · o servidor confirma no próximo sync')
    : t('{n} bilhetes em validação · o servidor confirma no próximo sync', { n: count });
}

function finish(outcome: SyncOutcome): SyncOutcome {
  publishSync(outcome);
  return outcome;
}

/** The bet ids a bank holds and when it last moved; empty when unreadable. */
function bankFacts(payload: string | null): { bets: Set<string>; lastAt: number } {
  const facts = { bets: new Set<string>(), lastAt: 0 };
  if (!payload) return facts;
  try {
    const bets = JSON.parse(payload)?.wallet?.bets;
    if (!Array.isArray(bets)) return facts;
    for (const bet of bets) {
      if (typeof bet?.id === 'string' && bet.id.length > 0) facts.bets.add(bet.id);
      const at = Number(bet?.settledAt ?? bet?.placedAt);
      if (Number.isFinite(at) && at > facts.lastAt) facts.lastAt = at;
    }
  } catch {
    /* unreadable payload: nothing to protect */
  }
  return facts;
}

/**
 * What logging in does with the account's bank: adopt it, or stop and ask.
 *
 * An account without a bank has nothing to replace, and an account holding
 * every local ticket and at least as recent is simply the newer copy.
 *
 * Two situations are never resolved silently: a local bank with a ticket the
 * account does not have (placed while signed out), and a local bank whose last
 * move is newer than the account's. In both, the App's conflict panel asks
 * which side stays.
 */
export function loginBankDecision(local: string | null, remote: string | null): 'adopt' | 'ask' {
  if (!remote) return 'adopt';
  const mine = bankFacts(local);
  const theirs = bankFacts(remote);
  for (const id of mine.bets) if (!theirs.bets.has(id)) return 'ask';
  return mine.lastAt > theirs.lastAt ? 'ask' : 'adopt';
}

/** Flags the conflict without waiting for the launch sync to discover it. */
export function noteConflict() {
  publishSync({
    step: 'conflict',
    message: t('A banca deste dispositivo difere da conta · escolhe em Conta qual fica'),
  });
}

/** Which side has news, given fingerprints of local, last-synced and remote. */
export function describeSync(local: string, synced: string | null, remote: string | null): SyncStep {
  if (remote === local) return 'in-sync';
  if (remote === null) return 'push';
  if (synced !== null && local === synced) return 'pull';
  if (synced !== null && remote === synced) return 'push';
  return 'conflict';
}

function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : t('Não foi possível falar com o servidor');
}

async function syncNowRun(): Promise<SyncOutcome> {
  const current = account();
  if (!current) return { step: 'error', message: t('Sem conta neste dispositivo') };

  const local = createBackup();
  let remote: RemoteSnapshot;
  try {
    remote = await pull();
  } catch (error) {
    return { step: 'error', message: messageOf(error) };
  }

  const step = describeSync(
    fingerprint(local),
    current.synced,
    remote.payload === null ? null : fingerprint(remote.payload),
  );

  if (step === 'in-sync') {
    adoptRemote(remote);
    const refused = remote.unregistered ?? [];
    if (refused.length > 0) {
      return { step, message: unregisteredMessage(refused.length), warning: true };
    }
    const deferred = remote.deferred ?? [];
    if (deferred.length > 0) {
      return { step, message: deferredMessage(deferred.length), warning: true };
    }
    return { step, message: t('Tudo sincronizado') };
  }

  if (step === 'push') {
    try {
      const sent = await push(local, remote.revision);
      const refused = sent.unregistered?.length ? sent.unregistered : (remote.unregistered ?? []);
      if (refused.length > 0) {
        return { step, message: unregisteredMessage(refused.length), warning: true };
      }
      const deferred = sent.deferred?.length ? sent.deferred : (remote.deferred ?? []);
      if (deferred.length > 0) {
        return { step, message: deferredMessage(deferred.length), warning: true };
      }
      return { step, message: t('Banca enviada para a conta') };
    } catch (error) {
      if (error instanceof ApiError && error.remote) {
        return {
          step: 'conflict',
          message: error.message || t('Outro dispositivo escreveu entretanto'),
          remote: error.remote.payload ?? undefined,
        };
      }
      return { step: 'error', message: messageOf(error) };
    }
  }

  if (step === 'pull') {
    const restored = restoreBackup(remote.payload as string);
    if (!restored.ok) return { step: 'error', message: restored.error ?? t('Backup da conta inválido') };
    adoptRemote(remote);
    const refused = remote.unregistered ?? [];
    if (refused.length > 0) {
      return { step, message: unregisteredMessage(refused.length), warning: true };
    }
    const deferred = remote.deferred ?? [];
    if (deferred.length > 0) {
      return { step, message: deferredMessage(deferred.length), warning: true };
    }
    return { step, message: t('Banca atualizada · {n} apostas', { n: restored.bets ?? 0 }) };
  }

  return { step: 'conflict', message: t('Há duas versões desta banca'), remote: remote.payload ?? undefined };
}

/** Conflict choice: keep this device's bank and overwrite the account. */
async function keepLocalRun(): Promise<SyncOutcome> {
  try {
    const remote = await pull();
    const sent = await push(createBackup(), remote.revision);
    const refused = sent.unregistered?.length ? sent.unregistered : (remote.unregistered ?? []);
    if (refused.length > 0) {
      return { step: 'push', message: unregisteredMessage(refused.length), warning: true };
    }
    const deferred = sent.deferred?.length ? sent.deferred : (remote.deferred ?? []);
    if (deferred.length > 0) {
      return { step: 'push', message: deferredMessage(deferred.length), warning: true };
    }
    return { step: 'push', message: t('Banca deste dispositivo guardada na conta') };
  } catch (error) {
    if (error instanceof ApiError && error.remote) {
      return { step: 'conflict', message: error.message, remote: error.remote.payload ?? undefined };
    }
    return { step: 'error', message: messageOf(error) };
  }
}

/** Conflict choice: adopt the account's bank and discard this device's. */
async function keepRemoteRun(): Promise<SyncOutcome> {
  try {
    const remote = await pull();
    if (remote.payload === null) return { step: 'in-sync', message: t('A conta ainda não tem banca') };
    const restored = restoreBackup(remote.payload);
    if (!restored.ok) return { step: 'error', message: restored.error ?? t('Backup da conta inválido') };
    adoptRemote(remote);
    const refused = remote.unregistered ?? [];
    if (refused.length > 0) {
      return { step: 'pull', message: unregisteredMessage(refused.length), warning: true };
    }
    const deferred = remote.deferred ?? [];
    if (deferred.length > 0) {
      return { step: 'pull', message: deferredMessage(deferred.length), warning: true };
    }
    return { step: 'pull', message: t('Banca da conta aplicada · {n} apostas', { n: restored.bets ?? 0 }) };
  } catch (error) {
    return { step: 'error', message: messageOf(error) };
  }
}

// Every flow publishes its result, so a conflict found at launch shows up in Conta
// without the panel having to ask the server again.
export const syncNow = () => serial(async () => finish(await syncNowRun()));
export const keepLocal = () => serial(async () => finish(await keepLocalRun()));
export const keepRemote = () => serial(async () => finish(await keepRemoteRun()));

/** Deletes the account everywhere; the bank stays on this device, unsynced. */
async function deleteAccountRun(): Promise<SyncOutcome> {
  const done: SyncOutcome = { step: 'in-sync', message: t('Conta apagada · a banca fica neste dispositivo') };
  if (!account()) return done;
  try {
    await removeAccount();
    return done;
  } catch (error) {
    return { step: 'error', message: messageOf(error) };
  }
}

/** A pending push must not resurrect an account that is being deleted. */
export const deleteAccount = () =>
  serial(async () => {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    return finish(await deleteAccountRun());
  });

/** Leaves the account on this device; the bank stays local and unsynced. */
export const signOut = () =>
  serial(async () => {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    // A phone that is no longer signed in must stop receiving that account's
    // results, so the subscription goes before the session does.
    await disablePush().catch(() => undefined);
    logout();
    publishSync({ step: 'in-sync', message: t('Sessão terminada · a banca fica neste dispositivo') });
  });
