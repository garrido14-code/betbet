import { beforeEach, describe, expect, it } from 'vitest';
import { createBackup, fingerprint, restoreBackup } from './backup';
import {
  adoptNotices,
  markNoticesRead,
  noticesSnapshot,
  resetNotices,
  syncNotices,
  unreadCount,
  type StoredNotice,
} from './notices';
import type { Bet, Leg } from './wallet';

function leg(overrides: Partial<Leg> = {}): Leg {
  return {
    matchId: '401',
    market: 'home',
    label: 'Casa',
    odds: 2,
    homeName: 'A',
    awayName: 'B',
    league: 'POR',
    kickoff: '2026-12-03T20:00:00.000Z',
    day: '2026-12-03',
    status: 'won',
    ...overrides,
  };
}

function bet(overrides: Partial<Bet> = {}): Bet {
  return {
    id: 'b-1',
    type: 'single',
    legs: [leg()],
    odds: 2,
    stake: 10,
    potential: 20,
    placedAt: 1,
    status: 'won',
    payout: 20,
    settledAt: 100,
    finalScore: '2-1',
    ...overrides,
  };
}

/** What actually reached the disk: the box must survive a reload. */
const stored = (): { since: number; items: Array<Record<string, unknown>> } =>
  JSON.parse(localStorage.getItem('betbet.notices.v1') ?? '{}');

beforeEach(() => {
  localStorage.clear();
  resetNotices(0);
});

describe('notice box', () => {
  it('does not turn the history that existed before the box into news', () => {
    resetNotices(1000);
    syncNotices([
      bet({ settledAt: 900 }),
      bet({ id: 'b-2', settledAt: 1000 }),
      bet({ id: 'b-3', settledAt: 1200 }),
    ]);
    expect(unreadCount()).toBe(1);
    expect(stored().items).toHaveLength(1);
  });

  it('keeps one notice per result, even when the wallet is reconciled twice', () => {
    const won = bet();
    const lost = bet({ id: 'b-2', status: 'lost', payout: 0, settledAt: 120 });
    syncNotices([won, lost]);
    syncNotices([won, lost]);

    const items = stored().items;
    expect(items).toHaveLength(2);
    expect(items.map((notice) => notice.title)).toEqual(['Bilhete perdido', 'Bilhete ganho']);
    expect(items[1].body).toBe('A vs B · +20 pts');
    expect(unreadCount()).toBe(2);
  });

  it('names the cause when a ticket came back', () => {
    syncNotices([
      bet({ status: 'void', payout: 10, legs: [leg({ status: 'void', voidReason: 'postponed' })] }),
    ]);
    const [notice] = stored().items;
    expect(notice.kind).toBe('void');
    expect(notice.title).toBe('Bilhete devolvido');
    expect(notice.body).toBe('A vs B · o jogo foi adiado · 10 pts devolvidos');
  });

  it('keeps the odd before and after for an annulled leg', () => {
    const repriced: Bet = bet({
      id: 'm-1',
      type: 'multiple',
      odds: 6,
      payout: 30,
      legs: [
        leg({ odds: 3 }),
        leg({ matchId: '402', status: 'void', voidReason: 'postponed', odds: 2 }),
      ],
      reprice: { before: 6, after: 3, count: 1, causes: ['postponed'], at: 90 },
    });

    // Still open: the box already says the price changed.
    syncNotices([{ ...repriced, status: 'pending', payout: 0, settledAt: null }]);
    expect(stored().items[0]).toMatchObject({ kind: 'reprice', title: 'Odd nova' });
    expect(stored().items[0].body).toContain('odd 6,00 → 3,00');

    // It settles: the result is a second notice, and it restates the annulment.
    syncNotices([repriced]);
    const items = stored().items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'result', title: 'Bilhete ganho' });
    expect(items[0].body).toContain('odd 6,00 → 3,00');
    expect(items[1].kind).toBe('reprice');
  });

  it('never lists a ticket the player closed on purpose', () => {
    syncNotices([bet({ status: 'cashed', payout: 18, settledAt: 110 })]);
    expect(stored().items).toEqual([]);
  });

  it('clears the counter when the box is opened, and keeps the list', () => {
    syncNotices([bet()]);
    expect(unreadCount()).toBe(1);

    markNoticesRead();
    expect(unreadCount()).toBe(0);
    expect(stored().items).toHaveLength(1);
    expect(stored().items[0].read).toBe(true);
  });

  it('turns a corrected result back into unread instead of keeping the old wording', () => {
    const won = bet();
    syncNotices([won]);
    markNoticesRead();
    expect(unreadCount()).toBe(0);

    const corrected: Bet = { ...won, payout: 10 };
    syncNotices([corrected]);
    const items = stored().items;
    expect(items).toHaveLength(1);
    expect(items[0].read).toBe(false);
    expect(items[0].body).toBe('A vs B · +10 pts');
    expect(unreadCount()).toBe(1);
  });

  it('treats a correction on a days-old ticket as news', () => {
    resetNotices(500);
    const old = bet({ settledAt: 100 });
    syncNotices([old]);
    expect(stored().items).toEqual([]);

    const corrected: Bet = {
      ...old,
      status: 'void',
      payout: 10,
      legs: [leg({ status: 'void', voidReason: 'late' })],
      reprice: { before: 2, after: 1, count: 1, causes: ['late'], at: 900 },
    };
    syncNotices([corrected]);
    const items = stored().items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'void', title: 'Bilhete devolvido' });
    expect(items[0].at).toBe(900);
  });

  it('keeps the newest sixty and drops the rest', () => {
    const many = Array.from({ length: 70 }, (_, i) =>
      bet({ id: `b-${i}`, settledAt: 100 + i, payout: i }),
    );
    syncNotices(many);
    const items = stored().items;
    expect(items).toHaveLength(60);
    expect(items[0].at).toBe(169);
    expect(items[59].at).toBe(110);
  });
});

describe('notice box in the account', () => {
  it('travels in the backup and comes back on a fresh install', () => {
    syncNotices([bet()]);
    expect(noticesSnapshot()).toHaveLength(1);
    // Read marks are this device's business, not the account's.
    expect(JSON.stringify(noticesSnapshot())).not.toContain('"read"');

    // The account's bank holds the ticket the notice is about.
    const payload = JSON.parse(createBackup(new Date('2026-12-05T10:00:00Z')));
    payload.wallet.bets = [bet()];
    const text = JSON.stringify(payload);
    expect(text).toContain('Bilhete ganho');

    resetNotices(); // a reinstall
    expect(noticesSnapshot()).toHaveLength(0);

    expect(restoreBackup(text).ok).toBe(true);
    expect(noticesSnapshot()).toHaveLength(1);
    expect(noticesSnapshot()[0].title).toBe('Bilhete ganho');
    // Old news is not handed out as a badge on a new phone.
    expect(unreadCount()).toBe(0);
  });

  it('opening the box does not look like a change to the bank', () => {
    syncNotices([bet()]);
    const before = fingerprint(createBackup());
    expect(unreadCount()).toBe(1);

    markNoticesRead();

    expect(unreadCount()).toBe(0);
    expect(fingerprint(createBackup())).toBe(before);
  });

  it('keeps the read mark of news the device already had', () => {
    syncNotices([bet()]);
    markNoticesRead();
    const kept = JSON.parse(createBackup()).notices as StoredNotice[];

    adoptNotices(kept);

    expect(noticesSnapshot()).toHaveLength(1);
    expect(unreadCount()).toBe(0);
  });

  it('leaves the box alone when the backup predates it', () => {
    syncNotices([bet()]);
    const parsed = JSON.parse(createBackup());
    delete parsed.notices;

    expect(restoreBackup(JSON.stringify(parsed)).ok).toBe(true);

    expect(noticesSnapshot()).toHaveLength(1);
  });

  it('ignores entries that no longer parse and keeps the newest sixty', () => {
    const many: StoredNotice[] = Array.from({ length: 70 }, (_, i) => ({
      id: `result:b-${i}`,
      kind: 'result',
      betId: `b-${i}`,
      title: 'Bilhete ganho',
      body: `Bilhete ${i}`,
      at: 1000 + i,
    }));

    adoptNotices([...many, { id: 'broken' }, null]);

    expect(noticesSnapshot()).toHaveLength(60);
    expect(noticesSnapshot()[0].at).toBe(1069);
    expect(noticesSnapshot()[59].at).toBe(1010);
  });

  it('does not let a device with an empty box clear another one\'s news', () => {
    syncNotices([bet()]);

    adoptNotices([], new Set(['b-1']));

    expect(noticesSnapshot()).toHaveLength(1);
    expect(unreadCount()).toBe(1);
  });

  it('drops news for a ticket the restored bank no longer has', () => {
    syncNotices([bet()]);

    adoptNotices([], new Set(['outro-bilhete']));

    expect(noticesSnapshot()).toHaveLength(0);
  });
});
