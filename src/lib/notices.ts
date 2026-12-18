/**
 * The notice box inside the app.
 *
 * A push is best effort: the permission may be refused, the browser may drop
 * the subscription, the service may answer 5xx. The same news is therefore kept
 * here with an unread count — a ticket's result, a ticket that came back because
 * a leg was annulled, and a multiple whose odd changed while it is still open —
 * and it also travels in the account backup, so a reinstall keeps it.
 *
 * The box is not written at each settlement point: it is reconciled from the
 * wallet, so every path that closes or re-prices a ticket (this phone, a server
 * verdict, a restored backup) ends up here without a second copy of the rules.
 * Reconciling twice adds nothing, because every notice has an id.
 */

import { useSyncExternalStore } from 'react';
import { t } from './i18n';
import { betTitle, type Bet } from './wallet';
import { openRepriceDetail, partialVoidDetail, refundDetail } from './refund';

const KEY = 'betbet.notices.v1';
/** How many notices are kept: a couple of quiet weeks, and no endless list. */
const KEEP = 60;

export type NoticeKind = 'result' | 'void' | 'reprice';

export interface Notice {
  /** One per event and ticket, so reconciling the wallet twice adds nothing. */
  id: string;
  kind: NoticeKind;
  betId: string;
  title: string;
  body: string;
  /** When the news happened: the ticket's settlement or the re-pricing. */
  at: number;
  read: boolean;
}

interface Log {
  /**
   * A ticket that closed before the box existed is not news: without this the
   * first open after the update would list the whole history as unread. It also
   * keeps a restored backup from arriving as a pile of old results.
   */
  since: number;
  items: Notice[];
}

function isNotice(value: unknown): value is Notice {
  const row = value as Notice;
  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.id === 'string' &&
    typeof row.betId === 'string' &&
    typeof row.title === 'string' &&
    typeof row.body === 'string' &&
    Number.isFinite(row.at) &&
    (row.kind === 'result' || row.kind === 'void' || row.kind === 'reprice')
  );
}

function load(): Log {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { since: Date.now(), items: [] };
    const parsed = JSON.parse(raw) as Log;
    if (typeof parsed?.since !== 'number' || !Array.isArray(parsed.items)) {
      return { since: Date.now(), items: [] };
    }
    return {
      since: parsed.since,
      items: parsed.items.filter(isNotice).slice(0, KEEP),
    };
  } catch {
    return { since: Date.now(), items: [] };
  }
}

let log: Log = load();
const listeners = new Set<() => void>();

function write(next: Log) {
  log = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage may be unavailable; the box still works for this session */
  }
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Every notice kept, newest first. */
export function useNotices(): Log {
  return useSyncExternalStore(subscribe, () => log, () => log);
}

/** How many notices the player has not opened yet. */
export function unreadCount(): number {
  return log.items.reduce((count, notice) => count + (notice.read ? 0 : 1), 0);
}

/** Opening the box is reading it: the counter clears, the list stays. */
export function markNoticesRead(): void {
  if (log.items.every((notice) => notice.read)) return;
  write({ ...log, items: log.items.map((n) => (n.read ? n : { ...n, read: true })) });
}

/** Forgets everything, e.g. when the bank is reset or the tests start over. */
export function resetNotices(since = Date.now()): void {
  write({ since, items: [] });
}

/** The result of one ticket, in the same words the history uses. */
function resultNotice(bet: Bet): Notice | null {
  // An annulment can be newer than the result: a ticket paid days ago that a
  // server verdict re-priced is news today, not old news.
  const at = Math.max(bet.settledAt ?? 0, bet.reprice?.at ?? 0);
  const id = `result:${bet.id}`;
  if (bet.status === 'void') {
    return {
      id,
      kind: 'void',
      betId: bet.id,
      title: t('Bilhete devolvido'),
      body: [betTitle(bet), refundDetail(bet)].filter(Boolean).join(' · '),
      at,
      read: false,
    };
  }
  if (bet.status === 'won') {
    // A multiple that lost a leg says so here too: the payment is smaller than
    // the combined odd promised, and the ticket itself may be gone one day.
    return {
      id,
      kind: 'result',
      betId: bet.id,
      title: t('Bilhete ganho'),
      body: [betTitle(bet), `+${bet.payout} pts`, partialVoidDetail(bet)]
        .filter(Boolean)
        .join(' · '),
      at,
      read: false,
    };
  }
  if (bet.status === 'lost') {
    return {
      id,
      kind: 'result',
      betId: bet.id,
      title: t('Bilhete perdido'),
      body: `${betTitle(bet)} · -${bet.stake} pts`,
      at,
      read: false,
    };
  }
  return null;
}

/** A multiple still open whose odd changed because a selection was annulled. */
function repriceNotice(bet: Bet): Notice | null {
  const line = openRepriceDetail(bet);
  if (!line) return null;
  return {
    id: `reprice:${bet.id}`,
    kind: 'reprice',
    betId: bet.id,
    title: t('Odd nova'),
    body: [betTitle(bet), line].join(' · '),
    at: bet.reprice?.at ?? Date.now(),
    read: false,
  };
}

function wanted(bets: Bet[], since: number): Notice[] {
  const out: Notice[] = [];
  for (const bet of bets) {
    // A cash-out is the player's own move, not news about a result.
    if (bet.status === 'cashed') continue;
    if (bet.status !== 'pending') {
      const notice = resultNotice(bet);
      if (notice && notice.at > since) out.push(notice);
    }
    if (bet.status === 'pending' && bet.reprice) {
      const notice = repriceNotice(bet);
      if (notice && notice.at > since) out.push(notice);
    }
  }
  return out;
}

/**
 * Brings the box up to date with the wallet. Idempotent: a notice already kept
 * is left alone unless its wording changed — a later server correction can
 * re-price a ticket whose result was already told, and then the entry must say
 * so and go back to unread instead of keeping the older story.
 */
export function syncNotices(bets: Bet[]): void {
  const fresh = wanted(bets, log.since);
  if (fresh.length === 0) return;

  const items = [...log.items];
  const index = new Map(items.map((notice, i) => [notice.id, i]));
  let changed = false;
  for (const notice of fresh) {
    const at = index.get(notice.id);
    if (at === undefined) {
      items.push(notice);
      changed = true;
      continue;
    }
    if (items[at].body !== notice.body || items[at].title !== notice.title) {
      items[at] = { ...notice, read: false };
      changed = true;
    }
  }
  if (!changed) return;

  items.sort((a, b) => b.at - a.at);
  write({ ...log, items: items.slice(0, KEEP) });
}

/** The news alone, for the account: see `noticesSnapshot`. */
export type StoredNotice = Omit<Notice, 'read'>;

/**
 * What the account keeps of the box: the news itself, never the read marks.
 *
 * The read flag is this device's business. The account payload is also what
 * decides which bank wins a sync, so opening the bell must not make this phone
 * look like it changed the bank and force a choice on the next one.
 */
export function noticesSnapshot(): StoredNotice[] {
  return log.items.map(({ read, ...rest }) => rest);
}

/**
 * Takes the notices the account kept, after a reinstall or a pull.
 *
 * The list is merged, never replaced: a device whose box happens to be empty
 * must not clear the news another one already has. News that is already here
 * keeps its read mark; news from elsewhere arrives read, because a fresh
 * install is not the moment to hand out a badge for a week of results the
 * player already lived through. When the restored bank is known, a notice
 * pointing at a ticket it no longer has is dropped — it would open nothing.
 */
export function adoptNotices(raw: unknown, alive?: Set<string>): void {
  if (!Array.isArray(raw)) return;
  const items = new Map(log.items.map((notice) => [notice.id, notice]));
  for (const value of raw) {
    if (!isNotice(value)) continue;
    if (alive && !alive.has(value.betId)) continue;
    const local = items.get(value.id);
    items.set(value.id, local ? { ...value, read: local.read } : { ...value, read: true });
  }
  if (alive) {
    for (const [id, notice] of items) if (!alive.has(notice.betId)) items.delete(id);
  }
  const list = [...items.values()].sort((a, b) => b.at - a.at).slice(0, KEEP);
  write({ since: log.since, items: list });
}
