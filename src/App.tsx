import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Account } from './components/Account';
import { BetSlip, type SlipItem } from './components/BetSlip';
import { BottomNav } from './components/BottomNav';
import type { Tab } from './lib/tabs';
import { ConfirmOdds } from './components/ConfirmOdds';
import { IconBell, IconInfo, IconLive, IconSlip } from './components/Icons';
import { LangSwitch } from './components/LangSwitch';
import { MatchCard } from './components/MatchCard';
import { MatchSheet } from './components/MatchSheet';
import { NoticesSheet } from './components/NoticesSheet';
import { Ranking } from './components/Ranking';
import { Chat } from './components/Chat';
import { ReceiptCard, type ReceiptData } from './components/ReceiptCard';
import { account, heartbeat, useAccount, type SweepHeartbeat } from './lib/account';
import { createBackup, restoreBackup } from './lib/backup';
import { LEAGUES, bettingOpen, buildMarkets, feedConfirmedAt, feedStale, forcedWasHeldBack, legLabel, marketLabel } from './lib/espn';
import { dayState, fixturesOn, latestResults, leagueFor, leaguesOn, listed, splitFixtures } from './lib/filters';
import { clearMarks, scoreKey, scoredSince } from './lib/live';
import type { GoalMark } from './lib/live';
import { addDays, dayChip, pts, signed, sinceLabel, timeOfDay, todayLocal } from './lib/format';
import { t, useLang } from './lib/i18n';
import { HELD_BACK_WARNING, feedState, oddsWarning } from './lib/freshness';
import {
  loadWindow,
  merge,
  pruneMatches,
  readCache,
  refreshToday,
  sortMatches,
  writeCache,
  type MatchMap,
} from './lib/feed';
import { buzz, copyText, shareText, systemNotify } from './lib/native';
import { betIdFrom } from './lib/deeplink';
import { markNoticesRead, resetNotices, syncNotices, useNotices } from './lib/notices';
import { createIdleSweep, livePollMs, sweepSize } from './lib/poll';
import {
  RESCUE_POINTS,
  claimDailyBonus,
  claimMission,
  claimRescue,
  noteMatchSeen,
  noteOddsRefresh,
  resetProgress,
  unlockAchievements,
  useProgress,
  type Mission,
} from './lib/progress';
import { awaitingTargets, pendingTargets, resolveTargets } from './lib/resolve';
import { correctionToast, refundToast } from './lib/refund';
import { observeServerNow } from './lib/clock';
import { betsByMatch } from './lib/cardbet';
import { loadInterest } from './lib/interest';
import { applyServerSettlements, recheckVerdicts } from './lib/settle';
import { retireUnlistedBets } from './lib/retire';
import { flushPush, keepRemote, pushSoon, syncNow, useSyncStatus } from './lib/sync';
import type { MarketKey, Match } from './lib/types';
import { reconcilePush } from './lib/webpush';
import {
  applyCashout,
  placeBets,
  resetWallet,
  settleMatches,
  stats as computeStats,
  type Bet,
  useWallet,
} from './lib/wallet';

interface Picked {
  matchId: string;
  market: MarketKey;
}

interface ToastState {
  msg: string;
  kind: 'ok' | 'win' | 'err';
}

/** How often a result pass runs while bets are still open. */
const RESOLVE_EVERY_MS = 5 * 60 * 1000;
/** A match that came back without a result is not asked again before this. */
const RESOLVE_COOLDOWN_MS = 10 * 60 * 1000;
/**
 * A manual results pull waits longer than the background one: the request is
 * what wakes the referee, so the answer can take a sweep of two scoreboards.
 */
const RESULTS_TIMEOUT_MS = 8000;

/** Scoreboards a manual results check may follow; still far from a whole day. */
const MANUAL_RESOLVE_LIMIT = 40;
/**
 * Verdict poll cadence. The worker's reactive sweep runs at most once a minute
 * (REACTIVE_SWEEP_MS), so polling faster would only re-read the same legs.
 *
 * It sits a few seconds past that window on purpose: a poll landing a handful
 * of milliseconds early is seen as "not due" and pushes the result back a whole
 * minute, so the margin absorbs clock and network jitter.
 */
const SETTLE_POLL_MS = 65 * 1000;

/** How many results the tail of the list shows before it is opened. */
const RESULTS_PREVIEW = 6;
/** How long a goal stays announced on the card that scored it. */
const GOAL_FLASH_MS = 9000;

function groupByLeague(list: Match[]) {
  const map = new Map<string, { name: string; matches: Match[] }>();
  for (const match of list) {
    const group = map.get(match.league) ?? { name: match.leagueName, matches: [] };
    group.matches.push(match);
    map.set(match.league, group);
  }
  return [...map.values()];
}

export default function App() {
  const lang = useLang();
  const wallet = useWallet();
  const session = useAccount();
  const progress = useProgress();
  const noticeLog = useNotices();
  const unreadNotices = noticeLog.items.filter((notice) => !notice.read).length;
  const st = useMemo(() => computeStats(wallet), [wallet]);

  /** Days already fetched this session, so a day chip loads once. */
  const loadedDays = useRef(new Set<string>());
  /** Leagues with a match today: the only ones the live poll has to ask. */
  const todayLeagues = useRef(new Set<string>());
  const [matches, setMatches] = useState<MatchMap>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [tab, setTab] = useState<Tab>('jogos');
  const [day, setDay] = useState(() => todayLocal());
  /** Today as a value, re-read every minute so the chips survive midnight. */
  const [today, setToday] = useState(() => todayLocal());
  /** The day on screen is fetched, not empty: the empty state must not lie. */
  const [dayLoad, setDayLoad] = useState({ day: '', loading: false, failed: false });
  const [dayTry, setDayTry] = useState(0);
  /** The day on screen, for callbacks that must keep a stable identity. */
  const dayRef = useRef(day);
  dayRef.current = day;
  const [league, setLeague] = useState<string | null>(null);
  const [slip, setSlip] = useState<Picked[]>([]);
  const [slipMode, setSlipMode] = useState<'single' | 'multiple'>('single');
  const [stakes, setStakes] = useState<Record<string, string>>({});
  const [multiStake, setMultiStake] = useState('20');
  const [openId, setOpenId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [noticesOpen, setNoticesOpen] = useState(false);
  /** The ticket the notice box opened, so Conta can scroll straight to it. */
  const [noticeBet, setNoticeBet] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [checking, setChecking] = useState(false);
  /** When the referee last looked for results, from the public heartbeat. */
  const [resultsAt, setResultsAt] = useState<number | null>(null);
  /** What the last sweep asked the feed and how much of it answered. */
  const [lastSweep, setLastSweep] = useState<SweepHeartbeat['lastSweep']>(null);
  /** A heartbeat attempt failed: offline, or the server could not answer. */
  const [heartbeatFailed, setHeartbeatFailed] = useState(false);
  /** Ages the relative label ("há 3 min") without re-fetching anything. */
  const [clock, setClock] = useState(() => Date.now());
  /** How many people hold an open ticket on each game on screen. */
  const [interest, setInterest] = useState<Record<string, number>>({});
  /** The confirmation step before a bet is accepted with unconfirmed odds. */
  const [askOdds, setAskOdds] = useState(false);
  /** The odds on screen come from a feed the server has not confirmed. */
  const confirmedAt = Math.max(resultsAt ?? 0, feedConfirmedAt()) || null;
  const oddsState = feedState(confirmedAt, heartbeatFailed, clock);
  /** Why the odds cannot be trusted right now, or null while they can. */
  const oddsNote = oddsWarning(oddsState, feedStale());
  const oddsUnconfirmed = oddsNote !== null;
  const [pull, setPull] = useState(0);
  /** The last refresh was answered from the cache: the odds were not confirmed. */
  const [heldBack, setHeldBack] = useState(false);
  /** The ticket a result notification points at, until it is on screen. */
  const [focusBet] = useState<string | null>(() => betIdFrom(window.location.search));
  const toastTimer = useRef<number | undefined>(undefined);
  // Refs mirrored for the Android back button, which asks the page from native code.
  const openIdRef = useRef<string | null>(null);
  const receiptRef = useRef<ReceiptData | null>(null);
  const noticesOpenRef = useRef(false);
  const serverSyncOpenRef = useRef(false);
  const askOddsRef = useRef(false);
  openIdRef.current = openId;
  receiptRef.current = receipt;
  noticesOpenRef.current = noticesOpen;
  askOddsRef.current = askOdds;

  // A tap on a result notification opens the app at `/?bet=<id>`: that ticket is
  // what the player came to see, so the account tab is where they land.
  useEffect(() => {
    if (!focusBet) return;
    setTab('conta');
    // The address bar loses the id, so a reload does not jump here again.
    window.history.replaceState(null, '', '/');
  }, [focusBet]);
  const pullStart = useRef<number | null>(null);
  const scores = useRef<Map<string, string>>(new Map());
  const resolving = useRef<Set<string>>(new Set());
  const resolveAttempts = useRef<Map<string, number>>(new Map());
  const matchesRef = useRef<MatchMap>({});
  const syncStarted = useRef(false);
  const bankSeen = useRef(false);

  // Expose a back handler to the Android shell: closing an open sheet counts as
  // "handled", so a single press never exits the app.
  useEffect(() => {
    (window as any).__betbetHandleBack = () => {
      if (openIdRef.current) { setOpenId(null); return true; }
      if (receiptRef.current) { setReceipt(null); return true; }
      if (noticesOpenRef.current) { setNoticesOpen(false); return true; }
      if (serverSyncOpenRef.current) { setServerSyncOpen(false); return true; }
      if (askOddsRef.current) { setAskOdds(false); return true; }
      return false;
    };
    return () => { delete (window as any).__betbetHandleBack; };
  }, []);
  const [serverSyncOpen, setServerSyncOpen] = useState(false);
  serverSyncOpenRef.current = serverSyncOpen;
  const [serverSyncBusy, setServerSyncBusy] = useState(false);

  const notify = useCallback((msg: string, kind: ToastState['kind'] = 'ok') => {
    setToast({ msg, kind });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  // A ticket the server would not register is a warning the player must see:
  // its cash-out and its XP stay at zero.
  const syncStatus = useSyncStatus();
  useEffect(() => {
    if (syncStatus.warning && syncStatus.note) notify(syncStatus.note, 'err');
  }, [syncStatus.note, syncStatus.warning, notify]);

  /** Tells the player what a settlement did, a refund included. */
  const announce = useCallback(
    (settled: Bet[]) => {
      if (settled.length === 0) return;
      // A correction annuls a leg of a ticket this phone had already paid: its
      // payout is restated, and the points follow it in either direction.
      if (settled.some((b) => b.adjustment !== undefined)) {
        const moved = settled.reduce((sum, b) => sum + (b.adjustment ?? 0), 0);
        const corrected = settled.find((b) => b.adjustment !== undefined) ?? settled[0];
        notify(correctionToast(corrected, moved), moved < 0 ? 'err' : 'win');
        buzz(16);
        return;
      }
      const voided = settled.filter((b) => b.status === 'void');
      if (voided.length > 0) {
        notify(refundToast(voided), 'win');
        buzz(16);
        return;
      }
      const won = settled.filter((b) => b.status === 'won');
      if (won.length > 0) {
        const payout = won.reduce((sum, b) => sum + b.payout, 0);
        notify(t('Bilhete ganho · +{n} pts', { n: payout }), 'win');
        buzz(30);
        return;
      }
      notify(
        settled.length === 1
          ? t('Aposta perdida · {n} resolvida', { n: settled.length })
          : t('Aposta perdida · {n} resolvidas', { n: settled.length }),
        'err',
      );
    },
    [notify],
  );

  /**
   * The last whole list of each day: the fixtures it carried. A day that came
   * whole and does not carry a scheduled fixture is how the feed says that
   * fixture is gone. Anything that arrives afterwards joins the set, so a
   * top-up is never mistaken for a disappearance.
   */
  const wholeRef = useRef(new Map<string, Set<string>>());

  /** Matches an open ticket still needs, whatever day they belong to. */
  const pinnedRef = useRef(new Set<string>());
  pinnedRef.current = new Set(
    wallet.bets
      .filter((bet) => bet.status === 'pending')
      .flatMap((bet) => bet.legs.map((leg) => leg.matchId)),
  );

  /** Merges fresh matches into the feed and persists them; every load path uses it. */
  const store = useCallback((list: Match[], whole?: Map<string, Set<string>>) => {
    const today = todayLocal();
    for (const match of list) if (match.day === today) todayLeagues.current.add(match.league);
    // A load that answered a day whole replaces that day's list; one that did
    // not leaves the day it could not answer as it was.
    if (whole) for (const [done, ids] of whole) wholeRef.current.set(done, ids);
    for (const match of list) wholeRef.current.get(match.day)?.add(match.id);
    setMatches((prev) => {
      // The feed rarely says a fixture is gone and the merge never deletes, so
      // pruning keeps the store and the cache to the days the page can show —
      // plus anything an open ticket or a match in play still needs — and takes
      // out what a whole list has stopped carrying.
      const next = pruneMatches(
        merge(prev, list),
        today,
        Date.now(),
        pinnedRef.current,
        wholeRef.current,
      );
      writeCache(next);
      return next;
    });
  }, []);

  /**
   * One silent pass over the feed: the day on screen and today. Opening the app,
   * coming back to it and pulling to refresh all end here, so a cached number
   * never stands in for the live one.
   */
  const syncFeed = useCallback(
    async (signal?: AbortSignal) => {
      const wanted = [...new Set([todayLocal(), dayRef.current])];
      const { matches: list, whole, answered } = await loadWindow(wanted, signal);
      // Only a day that answered counts as loaded: a day the feed refused must
      // still be asked for when the player opens it, not painted as empty.
      for (const done of answered) loadedDays.current.add(done);
      store(list, whole);
      setUpdatedAt(Date.now());
      setOffline(false);
      noteOddsRefresh(todayLocal());
    },
    [store],
  );

  // ---------------------------------------------------------------- loading
  useEffect(() => {
    const cached = readCache();
    if (cached) {
      const today = todayLocal();
      for (const match of Object.values(cached.matches)) {
        if (match.day === today) todayLeagues.current.add(match.league);
      }
      // A cache written before the prune existed can still carry days the page
      // cannot show; it is cleaned on the way in, not only on the way out.
      const pinned = pinnedRef.current;
      setMatches(pruneMatches(cached.matches, today, Date.now(), pinned));
      setUpdatedAt(cached.at);
      setLoading(false);
    }
    const controller = new AbortController();
    // Every open updates: the cache is only there to paint something while the
    // scoreboards come back, never to stand in for them.
    loadedDays.current.add(todayLocal());
    (async () => {
      try {
        await syncFeed(controller.signal);
      } catch {
        loadedDays.current.delete(todayLocal());
        if (!controller.signal.aborted) {
          setOffline(true);
          // Without this the screen would keep the skeleton of a load that
          // already failed; the day says so and offers another try instead.
          setDayLoad({ day: todayLocal(), loading: false, failed: true });
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [syncFeed]);

  // Opening the app, or coming back to it, asks the feed again: the screen never
  // keeps a number it did not just check. Focus and visibilitychange arrive
  // together, so the two land on a single refresh.
  useEffect(() => {
    let last = 0;
    const onOpen = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - last < 3_000) return;
      last = now;
      void syncFeed().catch(() => setOffline(true));
    };
    document.addEventListener('visibilitychange', onOpen);
    window.addEventListener('focus', onOpen);
    return () => {
      document.removeEventListener('visibilitychange', onOpen);
      window.removeEventListener('focus', onOpen);
    };
  }, [syncFeed]);

  // A day the player opens is fetched then, once per session; a day that never
  // answered can be asked again.
  useEffect(() => {
    if (loadedDays.current.has(day)) return;
    let alive = true;
    const controller = new AbortController();
    setDayLoad({ day, loading: true, failed: false });
    (async () => {
      try {
        const { matches: list, whole } = await loadWindow([day], controller.signal);
        if (!alive) return;
        loadedDays.current.add(day);
        store(list, whole);
        setOffline(false);
        setDayLoad({ day, loading: false, failed: false });
      } catch {
        if (alive) {
          setOffline(true);
          setDayLoad({ day, loading: false, failed: true });
        }
      }
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [day, store, dayTry]);

  // Midnight moves the chips even when nothing else re-renders the page.
  useEffect(() => {
    const id = window.setInterval(() => setToday(todayLocal()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  /** A day that did not answer is not a day without games: ask again. */
  const retryDay = useCallback(() => {
    loadedDays.current.delete(day);
    setDayTry((n) => n + 1);
  }, [day]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    // Ask the referee for this account’s legs first: a pull-to-refresh settles
    // even when the feed is stale and the external scheduler has not run.
    const settled = await applyServerSettlements().catch(() => []);
    try {
      const base = todayLocal();
      const wanted = [...new Set([base, day])];
      // The live board has a thirty-second copy on the server. Only the live
      // screen asks past it: there the score is the whole point, and the same
      // copy coming back makes the button look broken. Every other screen shows
      // the day, so forcing twenty live boards there would spend the writes we
      // just saved for a board nobody is looking at.
      const liveSlugs = [...todayLeagues.current];
      const [loaded, forced] = await Promise.all([
        loadWindow(wanted),
        tab === 'vivo'
          ? refreshToday(undefined, liveSlugs.length > 0 ? liveSlugs : undefined, true).catch(
              () => [] as Match[],
            )
          : Promise.resolve([] as Match[]),
      ]);
      const { matches: list, whole, answered } = loaded;
      for (const done of answered) loadedDays.current.add(done);
      store(list, whole);
      if (forced.length > 0) store(forced);
      setUpdatedAt(Date.now());
      setOffline(false);
      noteOddsRefresh(todayLocal());
      // The guard closed the day: the board that came back is the one already on
      // screen, so say it instead of announcing fresh odds nobody got.
      const cached = tab === 'vivo' && forcedWasHeldBack();
      setHeldBack(cached);
      if (cached) {
        notify(t(HELD_BACK_WARNING), 'err');
      } else {
        buzz(10);
        notify(t('Odds atualizadas'));
      }
    } catch {
      setOffline(true);
      notify(t('Sem ligação à ESPN'), 'err');
    } finally {
      setRefreshing(false);
      announce(settled);
    }
  }, [announce, day, notify, store, tab]);

  // ----------------------------------------------- server settlement (referee)
  useEffect(() => {
    let alive = true;
    const run = () => {
      if (!alive) return;
      void applyServerSettlements()
        .then(announce)
        .catch(() => undefined);
    };
    // The ordinary pull never waits for the review: a slow network on the
    // history walk must not hold up today's verdicts.
    run();
    // A device that consumed a verdict on an older bundle pays it back here,
    // once per build, beside the pull.
    void recheckVerdicts()
      .then((fixed) => {
        if (alive) announce(fixed);
      })
      .catch(() => undefined);
    const id = window.setInterval(run, SETTLE_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // --------------------------------------- how fresh the results on screen are
  // The heartbeat is public and costs one small read: it says when the referee
  // last looked, whether that run happened on this device or on another one.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const beat = await heartbeat();
        // Betting closes by the referee's clock, not this phone's.
        observeServerNow(beat.now);
        if (alive) {
          setResultsAt(beat.lastConfirmedAt ?? beat.lastSweepAt ?? null);
          setLastSweep(beat.lastSweep ?? null);
          setHeartbeatFailed(false);
        }
      } catch {
        // Offline or a server that refused: the odds cannot be confirmed, so
        // say so instead of keeping the last happy answer forever.
        if (alive) setHeartbeatFailed(true);
      }
    };
    void load();
    const id = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 60000);
    const tick = window.setInterval(() => setClock(Date.now()), 30000);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(id);
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // ------------------------------------------------------------ live polling
  useEffect(() => {
    let alive = true;
    /** Today's leagues plus the next slice of the ones with no match yet. */
    const idleSweep = createIdleSweep(sweepSize(LEAGUES.length));
    const polledSlugs = () => {
      const idle = LEAGUES.map((league) => league.slug).filter((slug) => !todayLeagues.current.has(slug));
      return [...todayLeagues.current, ...idleSweep(idle)];
    };
    const tick = async () => {
      if (document.hidden) return;
      try {
        const slugs = polledSlugs();
        const list = await refreshToday(undefined, slugs.length > 0 ? slugs : undefined);
        if (!alive) return;
        store(list);
        setUpdatedAt(Date.now());
        setOffline(false);
        // The warning is about a held-back refresh; the guard opens again on its
        // own, so the notice goes away with it.
        if (!feedStale()) setHeldBack(false);
      } catch {
        if (alive) setOffline(true);
      }
    };
    // The live screen asks three times as often: a goal there is the whole
    // point, and half a minute of stale score is the difference between seeing
    // it and missing it. Opening the tab also asks straight away.
    const id = window.setInterval(tick, livePollMs(tab === 'vivo'));
    void tick();
    const onVisible = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [store, tab]);

  // A priced fixture is what the list is for. A finished one stays even after
  // the feed drops its prices: the result is what the list is asked for then.
  const all = useMemo(() => sortMatches(Object.values(matches).filter(listed)), [matches]);

  /**
   * The games still to come, asked about together so one request covers them.
   * A match under way is left out: the server drops it from the count anyway.
   */
  const watched = useMemo(
    () => all.filter((match) => bettingOpen(match)).map((match) => match.id),
    [all, Math.floor(clock / 60000)],
  );
  useEffect(() => {
    let alive = true;
    loadInterest(watched)
      .then((counts) => {
        if (alive) setInterest(counts);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [watched, Math.floor(clock / 60000)]);
  const rescueLeft = progress.lastRescue !== today;
  const days = useMemo(() => [-1, 0, 1, 2, 3].map((n) => addDays(today, n)), [today]);
  const live = useMemo(() => all.filter((m) => m.state === 'in'), [all]);

  // A goal detected by the alerts below also lights up the card it happened on.
  const goalTimers = useRef<number[]>([]);
  const [goals, setGoals] = useState<Record<string, GoalMark>>({});
  useEffect(
    () => () => {
      for (const timer of goalTimers.current) window.clearTimeout(timer);
    },
    [],
  );
  // The render right after a tap still sees yesterday's load state; the day is
  // pending until its fixtures are in, so the screen never flashes "Sem jogos".
  // A loading flag left by an abandoned fetch does not count: only an answer
  // does, and `loaded` is the record of it.
  const dayPending = loading || !loadedDays.current.has(day);
  const dayFixtures = useMemo(() => fixturesOn(all, day), [all, day]);
  // A league picked on another day is not a filter, it is a blank screen: the
  // choice only stands while that league plays the day on screen, and it waits
  // for a day that has not answered yet instead of being dropped by it.
  const leagueFilter = leagueFor(league, dayFixtures, dayPending);
  const visible = useMemo(
    () => (leagueFilter ? dayFixtures.filter((m) => m.league === leagueFilter) : dayFixtures),
    [dayFixtures, leagueFilter],
  );
  const activeLeagues = useMemo(() => leaguesOn(dayFixtures), [dayFixtures]);

  // What can still be picked comes first; what already has a result sits in
  // its own section below, so a morning of finished matches does not bury the
  // afternoon's fixtures. A match being played is the live screen's alone.
  const { upcoming, unplayed, finished } = useMemo(() => splitFixtures(visible), [visible]);
  const groups = useMemo(() => groupByLeague(upcoming), [upcoming]);
  // The bottom blocks are flat on purpose: a league with matches in both gets
  // one heading up top and its results below, never the same heading twice —
  // every card already names its own competition.
  const [allResults, setAllResults] = useState(false);
  const results = useMemo(
    () => latestResults(finished, allResults ? undefined : RESULTS_PREVIEW),
    [finished, allResults],
  );
  // A new day starts collapsed: the results are a tail to skim, not the page.
  useEffect(() => setAllResults(false), [day]);

  // A match being played belongs to the live screen alone: the games list is
  // for what can still be picked and for what already has a result.
  // Fixtures win over both the skeleton and the failure: what is on screen is
  // never blanked by a refresh, and only a day that answered with nothing is
  // "no games".
  const dayView = dayState(
    day,
    dayLoad,
    loadedDays.current.has(day),
    visible.length,
    loading,
  );

  // Keep the stored choice honest, so the chips and the toggle agree with it.
  useEffect(() => {
    if (league && leagueFilter === null) setLeague(null);
  }, [league, leagueFilter]);

  const inPlay = useMemo(
    () => wallet.bets.filter((b) => b.status === 'pending').reduce((sum, b) => sum + b.stake, 0),
    [wallet.bets],
  );

  const slipItems = useMemo<SlipItem[]>(() => {
    const out: SlipItem[] = [];
    for (const picked of slip) {
      const match = matches[picked.matchId];
      if (!match) continue;
      const mk = buildMarkets(match);
      const odds = mk[picked.market];
      out.push({
        key: `${picked.matchId}:${picked.market}`,
        match,
        market: picked.market,
        odds,
        label: marketLabel(match, picked.market),
        closed: odds === null || match.state === 'post' || !mk.accepting,
      });
    }
    return out;
  }, [slip, matches]);

  /** What the slip would stake, so the confirmation step can name it. */
  const slipTotal = useMemo(() => {
    if (slipMode === 'multiple') return Math.round(Number(multiStake.replace(',', '.')) || 0);
    return slipItems.reduce(
      (sum, item) => sum + Math.round(Number((stakes[item.key] ?? '0').replace(',', '.')) || 0),
      0,
    );
  }, [multiStake, slipItems, slipMode, stakes]);

  // A cash-out the server already paid but this phone did not save (it closed
  // or lost the reply): the next sync carries the value, so the ticket closes
  // with the same payout instead of staying open forever.
  useEffect(() => {
    const cashouts = session?.cashouts;
    if (!cashouts) return;
    for (const bet of wallet.bets) {
      if (bet.status !== 'pending') continue;
      const value = cashouts[bet.id];
      if (typeof value === 'number') applyCashout(bet.id, value);
    }
  }, [session?.cashouts, wallet.bets]);

  // A competition removed from the approved list retires its pending bets on
  // this load: the stake comes back on a single, and a multiple is re-priced
  // (or becomes a single when only one selection survives). Watching the bets
  // also covers a bank restored from the account after the first render; the
  // second pass over the same bets changes nothing and stops the effect.
  useEffect(() => {
    const retired = retireUnlistedBets();
    if (retired.length === 0) return;
    const refunded = retired.filter((bet) => bet.status === 'void');
    if (refunded.length > 0) announce(refunded);
    else notify(t('Múltipla ajustada: uma competição saiu da lista'));
  }, [wallet.bets, announce, notify]);

  // -------------------------------------------------------------- settlement
  useEffect(() => {
    // Runs even with no match loaded: a ticket the old build took after its match
    // had started is annulled — and its stake returned — without the feed.
    announce(settleMatches(Object.values(matches)));
  }, [matches, announce]);

  useEffect(() => {
    matchesRef.current = matches;
  }, [matches]);

  // ----------------------------------------------- results outside the window
  // Deliberately independent of the feed: a request started here must not be
  // cancelled just because the scoreboard polled again in the meantime.
  useEffect(() => {
    const run = async () => {
      const known = new Map(Object.entries(matchesRef.current));
      const now = Date.now();
      const targets = awaitingTargets(wallet.bets, known, now).filter((target) => {
        const last = resolveAttempts.current.get(target.id) ?? 0;
        return now - last > RESOLVE_COOLDOWN_MS && !resolving.current.has(target.id);
      });
      if (targets.length === 0) return;

      for (const target of targets) resolving.current.add(target.id);
      try {
        const found = await resolveTargets(targets);
        for (const target of targets) resolveAttempts.current.set(target.id, Date.now());
        // Merging is idempotent, so a result that arrives after the effect was
        // cleaned up (StrictMode remounts, bet changes) is still useful.
        if (found.length > 0) store(found);
      } catch {
        /* offline: the next pass retries once the cooldown expires */
      } finally {
        for (const target of targets) resolving.current.delete(target.id);
      }
    };

    void run();
    const id = window.setInterval(() => {
      if (!document.hidden) void run();
    }, RESOLVE_EVERY_MS);
    const onVisible = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [wallet.bets, store]);

  // ------------------------------------------------------------ goal alerts
  // The feed is asked every half minute, so a goal shows up here as a score
  // that went up. It is announced twice: a toast (and a push, if allowed) for
  // the moment it happened, and a badge on the card for the few seconds after,
  // so a glance at the list is enough even when the toast was missed.
  useEffect(() => {
    const next = new Map<string, string>();
    const fresh: Record<string, GoalMark> = {};
    for (const match of all) {
      if (match.state !== 'in') continue;
      if (scoredSince(scores.current.get(match.id), match)) {
        const line = `${match.home.abbr} ${match.home.score ?? 0}–${match.away.score ?? 0} ${match.away.abbr}`;
        const when = match.clockText || `${match.minute}'`;
        notify(t('Golo · {line}', { line }), 'win');
        systemNotify(t('Golo!'), `${line} · ${match.leagueAbbr} ${when}`);
        buzz(24);
        fresh[match.id] = { label: t('GOLO {when}', { when }), at: Date.now() };
      }
      next.set(match.id, scoreKey(match));
    }
    scores.current = next;
    if (Object.keys(fresh).length === 0) return;
    setGoals((old) => ({ ...old, ...fresh }));
    goalTimers.current.push(
      window.setTimeout(() => setGoals((old) => clearMarks(old, fresh)), GOAL_FLASH_MS),
    );
  }, [all, notify]);

  // ------------------------------------------------------- bonus & medals
  useEffect(() => {
    const gift = claimDailyBonus(todayLocal());
    if (!gift) return;
    buzz(16);
    const timer = window.setTimeout(
      () => notify(t('Bónus diário +{n} pts · dia {streak}', { n: gift.amount, streak: gift.streak }), 'win'),
      900,
    );
    return () => window.clearTimeout(timer);
  }, [notify]);

  useEffect(() => {
    const earned: string[] = [];
    if (wallet.bets.length > 0) earned.push('first');
    if (wallet.bets.some((b) => b.type === 'multiple')) earned.push('multiple');
    if (wallet.bets.some((b) => b.status === 'won' && b.odds >= 5)) earned.push('odd5');
    if (wallet.peak >= 150) earned.push('bank150');
    if (wallet.bets.some((b) => b.status === 'cashed')) earned.push('cashout');
    if (st.bestWinStreak >= 3) earned.push('streak3');
    const gain = unlockAchievements(earned);
    if (gain > 0) notify(t('Conquista desbloqueada · +{n} pts', { n: gain }), 'win');
  }, [wallet, st.bestWinStreak, notify]);

  const isSelected = useCallback(
    (matchId: string, market: MarketKey) => slip.some((s) => s.matchId === matchId && s.market === market),
    [slip],
  );

  const toggle = useCallback(
    (match: Match, market: MarketKey) => {
      const mk = buildMarkets(match);
      if (!mk.accepting) {
        notify(t(mk.closedReason ?? 'As apostas fecharam ao apito inicial'), 'err');
        return;
      }
      if (mk[market] === null) {
        notify(t(mk.closedReason ?? 'Mercado indisponível'), 'err');
        return;
      }
      const exists = slip.some((s) => s.matchId === match.id && s.market === market);
      if (exists) {
        setSlip((prev) => prev.filter((s) => !(s.matchId === match.id && s.market === market)));
        notify(t('Removido do bilhete'));
        return;
      }
      const key = `${match.id}:${market}`;
      setSlip((prev) =>
        prev.some((s) => s.matchId === match.id && s.market === market)
          ? prev
          : [...prev, { matchId: match.id, market }],
      );
      setStakes((prev) => (prev[key] ? prev : { ...prev, [key]: '10' }));
      buzz(8);
      notify(t('Adicionado ao bilhete'));
    },
    [notify, slip],
  );

  const submitBets = useCallback((unconfirmed: boolean) => {
    // The slip disables the button; this keeps a stale slip from being taken.
    if (slipItems.some((item) => !bettingOpen(item.match))) {
      notify(t('Jogo já começou — remove essa seleção do bilhete'), 'err');
      return;
    }
    const valid = slipItems.filter((item) => !item.closed && item.odds !== null);
    if (valid.length === 0) {
      notify(t('Define um valor para apostar'), 'err');
      return;
    }

    if (slipMode === 'multiple') {
      const stake = Math.round(Number(multiStake.replace(',', '.')) || 0);
      if (stake <= 0) {
        notify(t('Define o valor da múltipla'), 'err');
        return;
      }
      const picks = valid.map((item) => ({
        match: item.match,
        market: item.market,
        odds: item.odds as number,
        label: item.label,
        stake,
      }));
      const result = placeBets('multiple', picks, { unconfirmedOdds: unconfirmed });
      if (!result.ok) {
        notify(result.error ? t(result.error) : t('Não foi possível registar a aposta'), 'err');
        return;
      }
      setReceipt({
        items: picks.map((p) => ({
          label: p.label,
          league: p.match.leagueAbbr,
          home: p.match.home.abbr,
          away: p.match.away.abbr,
          odds: p.odds,
          stake: 0,
        })),
        total: result.total,
        potential: Math.round(result.total * result.combined),
        combined: result.combined,
        unconfirmed,
      });
      setSlip([]);
      setStakes({});
      buzz(20);
      notify(t('Múltipla confirmada'), 'win');
      return;
    }

    const chosen = valid
      .map((item) => ({
        match: item.match,
        market: item.market,
        odds: item.odds as number,
        label: item.label,
        stake: Math.round(Number((stakes[item.key] ?? '0').replace(',', '.')) || 0),
      }))
      .filter((item) => item.stake > 0);

    if (chosen.length === 0) {
      notify(t('Define um valor para apostar'), 'err');
      return;
    }

    const result = placeBets('single', chosen, { unconfirmedOdds: unconfirmed });
    if (!result.ok) {
      notify(result.error ? t(result.error) : t('Não foi possível registar a aposta'), 'err');
      return;
    }

    setReceipt({
      items: chosen.map((c) => ({
        label: c.label,
        league: c.match.leagueAbbr,
        home: c.match.home.abbr,
        away: c.match.away.abbr,
        odds: c.odds,
        stake: c.stake,
      })),
      total: result.total,
      potential: chosen.reduce((sum, c) => sum + c.stake * c.odds, 0),
      unconfirmed,
    });
    setSlip([]);
    setStakes({});
    buzz(20);
    notify(t('Apostas confirmadas'), 'win');
  }, [multiStake, notify, slipItems, slipMode, stakes]);

  /**
   * Unconfirmed odds are still playable, but only after the player says so: the
   * acceptance goes through a confirmation step instead of the one-tap bet.
   */
  const place = useCallback(() => {
    if (oddsUnconfirmed) {
      setAskOdds(true);
      return;
    }
    submitBets(false);
  }, [oddsUnconfirmed, submitBets]);

  /**
   * Results, by hand: asking the server is what wakes the referee, so the
   * verdicts arrive first; the ESPN days stay as the fallback for a result it
   * has not managed to fetch yet.
   */
  const checkResults = useCallback(async () => {
    if (checking) return;
    setChecking(true);
    const settled = await applyServerSettlements(RESULTS_TIMEOUT_MS).catch(() => [] as Bet[]);
    // ESPN answers only for the leagues and days the pending legs are on: asking
    // for whole days here pulled 220 scoreboards to settle a handful of bets. Every
    // pending leg is fair game, including matches that ended minutes ago.
    const targets = pendingTargets(wallet.bets, new Map(Object.entries(matches)));
    try {
      const list = targets.length > 0 ? await resolveTargets(targets, undefined, MANUAL_RESOLVE_LIMIT) : [];
      if (list.length > 0) store(list);
    } catch {
      /* offline: the verdicts above already closed what the server knew */
    }
    setChecking(false);
    void heartbeat()
      .then((beat) => {
        setResultsAt(beat.lastConfirmedAt ?? beat.lastSweepAt ?? null);
        setLastSweep(beat.lastSweep ?? null);
        setHeartbeatFailed(false);
      })
      .catch(() => setHeartbeatFailed(true));
    if (settled.length > 0) announce(settled);
    else notify(t('Sem resultados novos'));
  }, [announce, checking, matches, notify, store, wallet.bets]);

  const closeBet = useCallback(
    (id: string, value: number, at?: number) => {
      if (!applyCashout(id, value, at)) {
        notify(t('Fecho indisponível'), 'err');
        return;
      }
      buzz(18);
      notify(t('Aposta fechada · +{n} pts', { n: value }), 'win');
    },
    [notify],
  );

  const exportData = useCallback(() => {
    const data = createBackup();
    if (shareText(data, 'Backup BetBet')) {
      notify(t('Backup pronto para guardar'));
      return;
    }
    if (copyText(data)) {
      notify(t('Backup copiado'));
      return;
    }
    notify(t('Não foi possível exportar o backup'), 'err');
  }, [notify]);

  const restoreData = useCallback(
    (text: string) => {
      const result = restoreBackup(text);
      if (!result.ok) {
        notify(result.error ? t(result.error) : t('Backup inválido'), 'err');
        return false;
      }
      setSlip([]);
      setStakes({});
      setToast(null);
      notify(t('Backup restaurado · {n} apostas', { n: result.bets ?? 0 }), 'win');
      return true;
    },
    [notify],
  );

  /** Drops whatever was half-built for the previous bank. */
  const bankReplaced = useCallback(() => {
    setSlip([]);
    setStakes({});
    setReceipt(null);
    setOpenId(null);
  }, []);

  // One sync per launch: brings in a bank left on another device.
  useEffect(() => {
    if (syncStarted.current || !account()) return;
    syncStarted.current = true;
    // A browser that rotated its subscription while the app was closed
    // still reaches the server here, so the next result is not lost.
    void reconcilePush().catch(() => undefined);
    void syncNow().then((outcome) => {
      if (outcome.step === 'pull') {
        bankReplaced();
        // A refused ticket is already shown as a red warning by the sync status.
        if (!outcome.warning) notify(outcome.message, 'win');
        return;
      }
      if (outcome.step === 'conflict') {
        setServerSyncOpen(true);
      }
    });
  }, [bankReplaced, notify]);

  // Every change to the bank (a bet, a settlement, a cash out, a bonus, a
  // rescue) is pushed once it settles down, so points earned without betting
  // reach the account too. The first render is the launch sync's job.
  useEffect(() => {
    if (!bankSeen.current) {
      bankSeen.current = true;
      return;
    }
    pushSoon();
  }, [wallet.bets, wallet.balance]);

  // The box is reconciled from the wallet, so a result this phone learned from
  // a pull, a server verdict or a backup lands here too — not only the ones a
  // notification managed to deliver.
  useEffect(() => {
    syncNotices(wallet.bets);
  }, [wallet.bets, lang]);

  // Leaving the app must not lose a push that is still waiting out its delay.
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) flushPush();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  const grantRescue = useCallback(() => {
    const gain = claimRescue(wallet.balance, todayLocal());
    if (gain === null) {
      notify(t('A banca de recurso já foi usada hoje'), 'err');
      return;
    }
    buzz(20);
    notify(t('Banca de recurso · +{n} pts', { n: gain }), 'win');
  }, [notify, wallet.balance]);

  /** Opening a match also counts towards the missions that need no stake. */
  const openCard = useCallback((id: string) => {
    setOpenId(id);
    noteMatchSeen(id, todayLocal());
  }, []);

  const claim = useCallback(
    (mission: Mission) => {
      if (claimMission(mission, todayLocal())) {
        buzz(16);
        notify(t('Missão completa · +{n} pts', { n: mission.reward }), 'win');
      }
    },
    [notify],
  );

  const openMatch = openId ? matches[openId] : null;
  const updatedLabel = updatedAt ? timeOfDay(new Date(updatedAt).toISOString()) : '—';
  const resultsLabel = resultsAt
    ? t('Resultados actualizados {when}', { when: sinceLabel(resultsAt, clock) })
    : t('Resultados por confirmar');
  const balancePct = Math.min(100, (wallet.balance / Math.max(wallet.peak, 100)) * 100);
  const nextMatch = all.find((m) => m.state === 'pre');

  /** Each card reads its own line from the wallet, without scanning it per match. */
  const mine = useMemo(() => betsByMatch(wallet.bets), [wallet.bets]);

  /** A ticket already on the wallet, read back as the receipt it was issued as. */
  const receiptOf = (bet: Bet): ReceiptData => ({
    items: bet.legs.map((leg) => ({
      label: legLabel(leg),
      league: leg.league,
      home: leg.homeName,
      away: leg.awayName,
      odds: leg.odds,
      stake: bet.type === 'single' ? bet.stake : 0,
    })),
    total: bet.stake,
    potential: bet.status === 'pending' ? bet.potential : bet.payout,
    combined: bet.type === 'multiple' ? bet.odds : undefined,
    at: bet.placedAt,
    status: bet.status,
  });

  const renderCard = (match: Match, goal?: string | null) => (
    <MatchCard
      key={match.id}
      match={match}
      isSelected={(market) => isSelected(match.id, market)}
      onPick={toggle}
      onOpen={openCard}
      unconfirmed={oddsUnconfirmed}
      goal={goal}
      bets={mine.get(match.id)}
      onOpenBet={(bet) => setReceipt(receiptOf(bet))}
      people={bettingOpen(match) ? interest[match.id] : undefined}
    />
  );

  return (
    <div className="app">
      <header className="top">
        <div className="top__row">
          <div className="brand">
            <span className="brand__mark">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M2 13h4l2.5-6.5L13 20l3-9 2 2h4"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="brand__txt">
              <span className="brand__name">BetBet</span>
              <span className="brand__sub">{t('APOSTAS SIMULADAS')}</span>
            </span>
          </div>
          <div className="top__actions">
            <LangSwitch className="lang" />
            <button
              type="button"
              className="bell"
              aria-label={
                unreadNotices > 0
                  ? t('Avisos · {n} por ler', { n: unreadNotices })
                  : t('Avisos')
              }
              onClick={() => {
                setNoticesOpen(true);
                markNoticesRead();
              }}
            >
              <IconBell />
              {unreadNotices > 0 && (
                <span className="bell__n">{unreadNotices > 9 ? '9+' : unreadNotices}</span>
              )}
            </button>
            <button type="button" className="bal" onClick={() => setTab('conta')}>
              <b>{pts(wallet.balance)}</b>
              <span>PTS</span>
            </button>
          </div>
        </div>
      </header>

      <main
        className="main"
        onTouchStart={(e) => {
          if (window.scrollY <= 2) pullStart.current = e.touches[0].clientY;
        }}
        onTouchMove={(e) => {
          if (pullStart.current === null) return;
          const delta = e.touches[0].clientY - pullStart.current;
          if (delta > 0) setPull(Math.min(delta * 0.45, 70));
        }}
        onTouchEnd={() => {
          const delta = pull;
          pullStart.current = null;
          setPull(0);
          if (delta > 45 && !refreshing) void refresh();
        }}
      >
        <div className={`pull ${pull > 45 ? 'ready' : ''}`} style={{ height: pull }}>
          {pull > 45 ? t('Larga para atualizar') : pull > 4 ? t('Puxa para atualizar') : ''}
          {refreshing && pull <= 4 ? t('A atualizar…') : ''}
        </div>

        {heldBack && (
          <div className="held-back" role="status">
            {t(HELD_BACK_WARNING)}
          </div>
        )}

        {wallet.balance <= 0 && (
          <div className="rescue">
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{t('Ficaste sem pontos')}</b>
              <span>
                {rescueLeft
                  ? t(
                      'Recebe {n} pts para voltares a apostar. As missões de hoje também dão pontos e não pedem banca.',
                      { n: RESCUE_POINTS },
                    )
                  : t(
                      'Já recebeste a banca de recurso hoje. Volta amanhã ou ganha pontos com as missões de hoje.',
                    )}
              </span>
            </div>
            {rescueLeft && (
              <button type="button" className="rescue__b" onClick={grantRescue}>
                +{RESCUE_POINTS} PTS
              </button>
            )}
          </div>
        )}

        {tab === 'jogos' && (
          <>
            <section className="hero">
              <div className="hero__top">
                <span className="kicker">{t('A TUA BANCA')}</span>
                <span className="kicker" style={{ color: 'var(--lime)' }}>
                  {t('ODDS REAIS')}
                </span>
              </div>
              <div className="hero__bal">
                <b>{pts(wallet.balance)}</b>
                <span>{t('PONTOS')}</span>
              </div>
              <div className="hero__bar">
                <i style={{ width: `${balancePct}%` }} />
              </div>
              <div className="hero__foot">
                <span>
                  {t('EM JOGO')} <b>{pts(inPlay)}</b>
                </span>
                <span>
                  {t('APOSTAS')} <b>{st.total}</b>
                </span>
                <span>
                  ROI <b>{st.staked > 0 ? `${signed(st.roi, 1)}%` : '—'}</b>
                </span>
              </div>
            </section>

            <div className="row kicker" style={{ marginTop: 13 }}>
              <button type="button" className="kicker__btn" onClick={() => void refresh()}>
                {offline
                  ? t('SEM LIGAÇÃO · DADOS EM CACHE')
                  : t('ATUALIZADO {time}', { time: updatedLabel })}
              </button>
              <span className="spacer" />
              <span>{t('{n} EM DIRETO', { n: live.length })}</span>
            </div>

            <div className="results">
              <span className="results__when">{resultsLabel}</span>
              <button
                type="button"
                className="results__btn"
                onClick={() => void checkResults()}
                disabled={checking}
              >
                {checking ? t('A atualizar…') : t('Actualizar resultados')}
              </button>
              {oddsNote && (
                <span className="results__warn">
                  {oddsNote}
                </span>
              )}
            </div>

            <div className="days">
              {days.map((d) => (
                <button
                  type="button"
                  key={d}
                  className={`day ${d === day ? 'on' : ''}`}
                  onClick={() => setDay(d)}
                >
                  {dayChip(d)}
                </button>
              ))}
            </div>

            {activeLeagues.length > 1 && (
              <div className="leagues">
                <button
                  type="button"
                  className={`lg-chip ${leagueFilter === null ? 'on' : ''}`}
                  onClick={() => setLeague(null)}
                >
                  {t('TODAS')}
                </button>
                {activeLeagues.map((l) => (
                  <button
                    type="button"
                    key={l.slug}
                    className={`lg-chip ${leagueFilter === l.slug ? 'on' : ''}`}
                    onClick={() => setLeague(leagueFilter === l.slug ? null : l.slug)}
                    title={l.name}
                  >
                    {l.name.length > 20 ? `${l.name.slice(0, 19)}…` : l.name}
                  </button>
                ))}
              </div>
            )}

            {dayView === 'loading' && (
              <div className="list" style={{ marginTop: 16 }}>
                <div className="sk" />
                <div className="sk" />
                <div className="sk" />
              </div>
            )}

            {dayView === 'empty' && (
              <div className="empty" style={{ marginTop: 16 }}>
                <IconInfo />
                <h3>{t('Sem jogos')}</h3>
                <p>{t('Não há partidas neste dia. Experimenta outro dia.')}</p>
              </div>
            )}

            {dayView === 'failed' && (
              <div className="empty" style={{ marginTop: 16 }}>
                <IconInfo />
                <h3>{t('Não deu para carregar')}</h3>
                <p>{t('O feed não respondeu para este dia. Tenta outra vez.')}</p>
                <button type="button" className="cta" style={{ marginTop: 12 }} onClick={retryDay}>
                  {t('Tentar de novo')}
                </button>
              </div>
            )}

            {groups.map((group) => (
              <section key={group.name}>
                <div className="sec">
                  <h2>{group.name}</h2>
                  <span className="line" />
                  <span className="count">{group.matches.length}</span>
                </div>
                <div className="list">{group.matches.map((match) => renderCard(match))}</div>
              </section>
            ))}

            {unplayed.length > 0 && (
              <>
                <div className="sec" style={{ marginTop: 18 }}>
                  <h2>{t('Sem resultado')}</h2>
                  <span className="line" />
                  <span className="count">{unplayed.length}</span>
                </div>
                <div className="list">{unplayed.map((match) => renderCard(match))}</div>
              </>
            )}

            {finished.length > 0 && (
              <>
                <div className="sec" style={{ marginTop: 18 }}>
                  <h2>{t('Terminados')}</h2>
                  <span className="line" />
                  <span className="count">{finished.length}</span>
                </div>
                <div className="list">{results.map((match) => renderCard(match))}</div>
                {finished.length > RESULTS_PREVIEW && (
                  <button
                    type="button"
                    className="cta ghost"
                    style={{ marginTop: 10 }}
                    onClick={() => setAllResults((open) => !open)}
                  >
                    {allResults ? t('Ver menos') : t('Ver os {n} terminados', { n: finished.length })}
                  </button>
                )}
              </>
            )}
          </>
        )}

        {tab === 'vivo' && (
          <>
            <div className="sec" style={{ marginTop: 6 }}>
              <h2>{t('Ao vivo')}</h2>
              <span className="line" />
              <span className="count">{live.length}</span>
            </div>
            <p className="muted" style={{ marginBottom: 12 }}>
              {t(
                'As odds ao vivo recalculam a cada 30 segundos com o resultado e o minuto de jogo. Com os alertas ativos, cada golo avisa-te.',
              )}
            </p>
            {live.length === 0 ? (
              <div className="empty">
                <IconLive />
                <h3>{t('Nenhum jogo em curso')}</h3>
                <p>
                  {nextMatch
                    ? dayChip(nextMatch.day) === t('HOJE')
                      ? t('O próximo arranca hoje às {time} — {home} vs {away}.', {
                          time: timeOfDay(nextMatch.kickoff),
                          home: nextMatch.home.short,
                          away: nextMatch.away.short,
                        })
                      : t('O próximo arranca em breve às {time} — {home} vs {away}.', {
                          time: timeOfDay(nextMatch.kickoff),
                          home: nextMatch.home.short,
                          away: nextMatch.away.short,
                        })
                    : t('Assim que houver jogos em curso, aparecem aqui com mercados a mexer.')}
                </p>
              </div>
            ) : (
              <div className="list">{live.map((match) => renderCard(match, goals[match.id]?.label))}</div>
            )}
          </>
        )}

        {tab === 'bilhete' && (
          <BetSlip
            items={slipItems}
            stakes={stakes}
            balance={wallet.balance}
            mode={slipMode}
            multiStake={multiStake}
            onMode={setSlipMode}
            onMultiStake={setMultiStake}
            onStake={(key, value) => setStakes((prev) => ({ ...prev, [key]: value }))}
            onRemove={(key) => {
              setSlip((prev) => prev.filter((s) => `${s.matchId}:${s.market}` !== key));
            }}
            onPlace={place}
            onBrowse={() => setTab('jogos')}
            unconfirmed={oddsUnconfirmed}
          />
        )}

        {tab === 'ranking' && <Ranking />}

        {tab === 'sala' && <Chat />}

        {tab === 'conta' && (
          <Account
            wallet={wallet}
            stats={st}
            today={today}
            checking={checking}
            resultsLabel={resultsLabel}
            oddsNote={oddsNote}
            lastSweep={lastSweep}
            focusBetId={noticeBet ?? focusBet}
            onCheck={checkResults}
            onCashOut={closeBet}
            onClaim={claim}
            onExport={exportData}
            onRestore={restoreData}
            onBankReplaced={bankReplaced}
            onReset={() => {
              if (
                window.confirm(
                  t('Reiniciar a banca com 100 pontos? O histórico, missões e conquistas são apagados.'),
                )
              ) {
                resetWallet();
                resetProgress();
                resetNotices();
                setSlip([]);
                setStakes({});
                notify(t('Banca reiniciada'));
              }
            }}
          />
        )}
      </main>

      {slip.length > 0 && tab !== 'bilhete' && (
        <button
          type="button"
          className={`slipbar ${openMatch ? 'is-above' : ''}`}
          onClick={() => {
            setOpenId(null);
            setTab('bilhete');
          }}
        >
          <span className="row" style={{ gap: 8 }}>
            <IconSlip />
            <span className="slipbar__txt">
              {slip.length === 1
                ? t('{n} seleção', { n: slip.length })
                : t('{n} seleções', { n: slip.length })}
            </span>
          </span>
          <span className="slipbar__cta">{t('Abrir bilhete ›')}</span>
        </button>
      )}

      <BottomNav tab={tab} onChange={setTab} slipCount={slip.length} />

      {openMatch && (
        <MatchSheet
          match={openMatch}
          isSelected={(market) => isSelected(openMatch.id, market)}
          onPick={(market) => toggle(openMatch, market)}
          onClose={() => setOpenId(null)}
          unconfirmed={oddsUnconfirmed}
        />
      )}

      {askOdds && (
        <ConfirmOdds
          total={slipTotal}
          onCancel={() => setAskOdds(false)}
          onAccept={() => {
            setAskOdds(false);
            submitBets(true);
          }}
        />
      )}

      {serverSyncOpen && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="server-sync-title">
          <div className="backdrop" />
          <div className="sheet">
            <div className="grab" />
            <h3 className="confirm__title" id="server-sync-title">
              {t('Sincronizar com o servidor?')}
            </h3>
            <p className="confirm__body">
              {t(
                'A banca da conta é diferente da deste dispositivo. Ao sincronizar, a versão do servidor substitui a local.',
              )}
            </p>
            <button
              type="button"
              className="cta"
              disabled={serverSyncBusy}
              onClick={async () => {
                setServerSyncBusy(true);
                try {
                  await keepRemote();
                  bankReplaced();
                } catch {
                  /* ignore */
                } finally {
                  setServerSyncBusy(false);
                  setServerSyncOpen(false);
                }
              }}
            >
              {serverSyncBusy ? t('A sincronizar…') : t('Sim')}
            </button>
          </div>
        </div>
      )}

      {receipt && <ReceiptCard data={receipt} onClose={() => setReceipt(null)} />}

      {noticesOpen && (
        <NoticesSheet
          items={noticeLog.items}
          onClose={() => setNoticesOpen(false)}
          onOpenBet={(betId) => {
            setNoticesOpen(false);
            setNoticeBet(betId);
            setTab('conta');
          }}
        />
      )}

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
