import { useEffect, useRef, useState } from 'react';
import type { WeekRecap } from '../lib/account';
import { oddText, pts, signed, timeOfDay, xpFmt } from '../lib/format';
import { legLabel } from '../lib/espn';
import { t } from '../lib/i18n';
import {
  ApiError,
  cashoutConfirm,
  cashoutQuote,
  useAccount,
  type SweepHeartbeat,
} from '../lib/account';
import { hapticsEnabled, pasteText, requestNotifications, setHaptics } from '../lib/native';
import { PushAvisos } from './PushAvisos';
import {
  deleteAccount,
  keepLocal,
  keepRemote,
  signOut,
  syncNow,
  useSyncStatus,
  type SyncOutcome,
} from '../lib/sync';

import { openRepriceDetail, partialVoidDetail, refundDetail } from '../lib/refund';
import {
  ACHIEVEMENTS,
  MISSIONS,
  missionClaimed,
  missionCount,
  useProgress,
  type Mission,
} from '../lib/progress';
import { openTour } from '../lib/tour';
import { START_BALANCE, awaitingResult, betTitle, type Stats, type Wallet } from '../lib/wallet';
import { loadLeaderboard, weekZoneLines, zoneOf, type ZoneLine } from '../lib/ranking';
import { IconInfo, IconRefresh } from './Icons';

function statusLabel(status: 'pending' | 'won' | 'lost' | 'cashed' | 'void') {
  if (status === 'won') return { cls: 'badge won', txt: 'Ganha' };
  if (status === 'lost') return { cls: 'badge lost', txt: 'Perdida' };
  if (status === 'cashed') return { cls: 'badge cashed', txt: 'Fechada' };
  if (status === 'void') return { cls: 'badge cashed', txt: 'Devolvida' };
  return { cls: 'badge pend', txt: 'Aberta' };
}

/** "1 grupo" / "3 grupos", so the sweep counts read like Portuguese. */
function countOf(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** The week a close belongs to, as day/month: `2026-12-07` becomes `07/12`. */
function weekLabel(key: string) {
  const [, month, day] = key.split('-');
  return month && day ? `${day}/${month}` : key;
}

/** What the week end did with the division, in the words the push uses. */
function weekChange(row: WeekRecap) {
  if (row.newDivision < row.oldDivision)
    return t('Subiste para a {n}ª divisão', { n: row.newDivision });
  if (row.newDivision > row.oldDivision)
    return t('Desceste para a {n}ª divisão', { n: row.newDivision });
  return t('Ficaste na {n}ª divisão', { n: row.newDivision });
}

function BankrollChart({ timeline }: { timeline: Array<{ t: number; balance: number }> }) {
  if (timeline.length < 2) return null;
  const w = 300;
  const h = 76;
  const pad = 6;
  const values = timeline.map((p) => p.balance);
  const min = Math.min(...values, START_BALANCE);
  const max = Math.max(...values, START_BALANCE);
  const span = max - min || 1;
  const step = (w - pad * 2) / (timeline.length - 1);
  const y = (v: number) => h - pad - ((v - min) / span) * (h - pad * 2);
  const line = timeline
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${(pad + i * step).toFixed(1)},${y(p.balance).toFixed(1)}`)
    .join(' ');
  const area = `${line} L${(pad + (timeline.length - 1) * step).toFixed(1)},${h} L${pad},${h} Z`;
  const last = values[values.length - 1];
  const up = last >= START_BALANCE;

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={t('Evolução da banca')}>
        <defs>
          <linearGradient id="bankFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={up ? 'rgba(201,251,75,.35)' : 'rgba(255,85,51,.3)'} />
            <stop offset="100%" stopColor="rgba(0,0,0,0)" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#bankFill)" />
        <path d={line} fill="none" stroke={up ? 'var(--lime)' : 'var(--ember)'} strokeWidth="1.8" />
        <line
          x1={pad}
          x2={w - pad}
          y1={y(START_BALANCE)}
          y2={y(START_BALANCE)}
          stroke="rgba(255,255,255,.16)"
          strokeDasharray="3 4"
        />
      </svg>
      <div className="chart__foot">
        <span>{t('Início {n} pts', { n: START_BALANCE })}</span>
        <b style={{ color: up ? 'var(--lime)' : '#ff8a70' }}>{pts(last)} pts</b>
      </div>
    </div>
  );
}

export function Account({
  wallet,
  stats,
  today,
  checking,
  resultsLabel,
  oddsNote,
  lastSweep,
  focusBetId,
  onCheck,
  onCashOut,
  onClaim,
  onExport,
  onRestore,
  onBankReplaced,
  onReset,
}: {
  wallet: Wallet;
  stats: Stats;
  today: string;
  checking: boolean;
  /** How fresh the referee's verdicts are, already as text. */
  resultsLabel: string;
  /** The line that says why the odds cannot be trusted, or null. */
  oddsNote: string | null;
  /** What the last sweep found: how many groups answered and how many failed. */
  lastSweep: SweepHeartbeat['lastSweep'];
  /** The ticket a notification opened the app for, highlighted once. */
  focusBetId?: string | null;
  onCheck: () => void;
  onCashOut: (id: string, value: number, at?: number) => void;
  onClaim: (mission: Mission) => void;
  onExport: () => void;
  onRestore: (text: string) => boolean;
  onBankReplaced: () => void;
  onReset: () => void;
}) {
  const progress = useProgress();
  const [haptics, setHapticsState] = useState(() => hapticsEnabled());
  const [backupText, setBackupText] = useState('');
  const syncAccount = useAccount();
  const [syncBusy, setSyncBusy] = useState(false);
  const syncStatus = useSyncStatus();
  const xp = syncAccount?.player.xp ?? 0;
  const division = syncAccount?.player.division ?? 1;
  const weeklyXp = syncAccount?.player.weeklyXp ?? 0;
  const monthlyXp = syncAccount?.player.monthlyXp ?? 0;
  const trophies = syncAccount?.player.trophies ?? 0;
  const prizePoints = syncAccount?.player.prizePoints ?? 0;
  // The week ends, kept on the server: a missed push still has a place.
  const weekRecaps = syncAccount?.player.weekRecaps ?? [];
  // What the server paid each closed ticket, as the public card shows it.
  const claims = syncAccount?.claims ?? {};
  // The same two cut lines the week end applies, read from the server.
  const [zoneLines, setZoneLines] = useState<ZoneLine[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [cashoutQuoteFor, setCashoutQuoteFor] = useState<{
    betId: string;
    offerId: string;
    value: number;
  } | null>(null);
  const [cashoutBusy, setCashoutBusy] = useState('');
  const [cashoutError, setCashoutError] = useState<{ betId: string; text: string } | null>(null);
  const askCashout = async (betId: string) => {
    setCashoutError(null);
    setCashoutQuoteFor(null);
    setCashoutBusy(betId);
    try {
      const quote = await cashoutQuote(betId);
      setCashoutQuoteFor({ betId, offerId: quote.offerId, value: quote.value });
    } catch (error) {
      setCashoutError({
        betId,
        text: error instanceof ApiError ? error.message : t('Fecho indisponível agora. Tenta outra vez.'),
      });
    } finally {
      setCashoutBusy('');
    }
  };
  const confirmCashout = async (betId: string, offerId: string) => {
    setCashoutError(null);
    setCashoutBusy(betId);
    try {
      const result = await cashoutConfirm(betId, offerId);
      setCashoutQuoteFor(null);
      onCashOut(betId, result.value, result.at);
    } catch (error) {
      setCashoutQuoteFor(null);
      setCashoutError({
        betId,
        text: error instanceof ApiError ? error.message : t('Fecho indisponível agora. Tenta outra vez.'),
      });
    } finally {
      setCashoutBusy('');
    }
  };
  const weeklyXpKey = syncAccount?.player.weeklyXp ?? null;
  const nickname = syncAccount?.player.nickname ?? '';
  useEffect(() => {
    if (!nickname) {
      setZoneLines([]);
      return;
    }
    let alive = true;
    loadLeaderboard()
      .then((board) => {
        if (!alive) return;
        const division = board.you?.division ?? syncAccount?.player.division ?? 1;
        setZoneLines(weekZoneLines(board.you, zoneOf(board, division)));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nickname, weeklyXpKey]);

  const withBusy = async (job: () => Promise<void>) => {
    setSyncBusy(true);
    try {
      await job();
    } finally {
      setSyncBusy(false);
    }
  };

  const runSync = (job: () => Promise<SyncOutcome>) =>
    withBusy(async () => {
      const outcome = await job();
      if (outcome.step === 'pull') onBankReplaced();
    });
  const inPlay = wallet.bets
    .filter((b) => b.status === 'pending')
    .reduce((sum, b) => sum + b.stake, 0);
  const settledCount = stats.won + stats.lost;
  const open = wallet.bets.filter((b) => b.status === 'pending');
  /** The ticket the notification named, so a long list cannot hide it. */
  const focusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focusBetId) focusRef.current?.scrollIntoView({ block: 'center' });
  }, [focusBetId]);

  return (
    <div>
      <section className="hero" style={{ marginTop: 4 }}>
        <div className="hero__top">
          <span className="kicker">{t('A TUA BANCA')}</span>
          <span className="kicker" style={{ color: '#8b98a5' }}>
            <span className={`div-chip div-${division}`}>{t('Divisão {n}', { n: division })}</span>
          </span>
        </div>
        <div className="hero__bal">
          <b>{pts(wallet.balance)}</b>
          <span>{t('PONTOS')}</span>
        </div>
        <div className="hero__bar">
          <i
            style={{
              width: `${Math.min(100, (wallet.balance / Math.max(wallet.peak, START_BALANCE)) * 100)}%`,
            }}
          />
        </div>
        <div className="hero__foot">
          <span>
            {t('EM JOGO')} <b>{pts(inPlay)}</b>
          </span>
          <span>
            {t('PICO')} <b>{pts(wallet.peak)}</b>
          </span>
          <span>
            XP <b>{xpFmt(xp)}</b>
          </span>
        </div>
      </section>

      {zoneLines.length > 0 && (
        <div className="zone-lines">
          {zoneLines.map((line) => (
            <span key={line.text} className={`zone-line ${line.tone}`}>
              {line.text}
            </span>
          ))}
          {zoneLines.some((line) => line.tone !== 'idle') && (
            <span className="zone-line when">{t('Fecho: domingo às 23:59, hora de Lisboa.')}</span>
          )}
        </div>
      )}

      {open.length > 0 && (
        <>
          <div className="sec">
            <h2>{t('Apostas abertas')}</h2>
            <span className="line" />
            <span className="count">{open.length}</span>
          </div>
          {open.slice(0, 6).map((bet) => {
            const quote = cashoutQuoteFor?.betId === bet.id ? cashoutQuoteFor : null;
            // A multiple that already lost a selection no longer pays what its
            // card says: the annulment is named here before it settles.
            const reprice = openRepriceDetail(bet);
            return (
              <div
                className={`open-bet${bet.id === focusBetId ? ' is-focus' : ''}`}
                key={bet.id}
                ref={bet.id === focusBetId ? focusRef : undefined}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="hist__t">{betTitle(bet)}</div>
                  <div className="hist__s">
                    {t('odd {odd} · {stake} pts · potencial {potential}', {
                      odd: oddText(bet.odds),
                      stake: bet.stake,
                      potential: pts(bet.potential),
                    })}
                  </div>
                  {reprice && <div className="hist__s">{reprice}</div>}
                  {bet.oddsUnconfirmed && (
                    <span className="badge unco" style={{ marginTop: 4 }}>
                      {t('Odds por confirmar')}
                    </span>
                  )}
                </div>
                {quote ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                    <button
                      type="button"
                      className="cashout"
                      disabled={cashoutBusy === bet.id}
                      onClick={() => void confirmCashout(bet.id, quote.offerId)}
                    >
                      {cashoutBusy === bet.id ? t('A fechar…') : t('Confirmar')}
                      <b>+{pts(quote.value)}</b>
                    </button>
                    <button
                      type="button"
                      className="kicker"
                      disabled={cashoutBusy === bet.id}
                      onClick={() => setCashoutQuoteFor(null)}
                    >
                      {t('Cancelar')}
                    </button>
                  </div>
                ) : awaitingResult(bet) && cashoutBusy !== bet.id && cashoutError?.betId !== bet.id ? (
                  <span className="kicker" style={{ maxWidth: 84, textAlign: 'right', lineHeight: 1.4 }}>
                    {t('A CONFIRMAR RESULTADO')}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="cashout"
                    disabled={cashoutBusy === bet.id}
                    onClick={() => void askCashout(bet.id)}
                  >
                    {cashoutBusy === bet.id ? t('A pedir…') : t('Fechar')}
                  </button>
                )}
                {cashoutError?.betId === bet.id && (
                  <div className="hist__s" style={{ width: '100%', marginTop: 4 }}>
                    {cashoutError.text}
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}

      {oddsNote ? (
        <span className="results__warn">
        {oddsNote}
        </span>
      ) : null}
      <span className="kicker" style={{ display: 'block', marginTop: 8 }}>
        {resultsLabel}
      </span>
      {lastSweep && !lastSweep.running ? (
        <span className="kicker" style={{ display: 'block', marginTop: 6, letterSpacing: '0.08em' }}>
          {lastSweep.ok === false
            ? t('Última varredura falhou antes de pedir resultados')
            : t('Última varredura · {groups} · {fetched} · {failed}', {
                groups: countOf(lastSweep.groups ?? 0, t('{n} grupo'), t('{n} grupos')),
                fetched: countOf(
                  lastSweep.fetched ?? 0,
                  t('{n} respondeu'),
                  t('{n} responderam'),
                ),
                failed: countOf(lastSweep.failed ?? 0, t('{n} falhou'), t('{n} falharam')),
              })}
        </span>
      ) : null}
      <button type="button" className="cta ghost" style={{ marginTop: 8 }} onClick={onCheck} disabled={checking}>
        <span className="row" style={{ justifyContent: 'center' }}>
          <IconRefresh />
          {checking ? t('A atualizar…') : t('Actualizar resultados')}
        </span>
      </button>

      <div className="sec">
        <h2>{t('Desempenho')}</h2>
        <span className="line" />
        <span className="count">{t('{n} apostas', { n: stats.total })}</span>
      </div>

      <div className="stat-grid">
        <div className={`stat ${stats.profit >= 0 ? 'good' : 'bad'}`}>
          <b>{stats.staked > 0 ? signed(stats.profit) : '—'}</b>
          <span>{t('Lucro / prejuízo')}</span>
        </div>
        <div className="stat">
          <b>{settledCount > 0 ? `${stats.won}–${stats.lost}` : '—'}</b>
          <span>{t('Acertos / falhas')}</span>
        </div>
        <div className="stat">
          <b>{settledCount > 0 ? `${stats.winRate.toFixed(0)}%` : '—'}</b>
          <span>{t('Taxa de acerto')}</span>
        </div>
        <div className="stat">
          <b>{settledCount > 0 ? pts(stats.biggestWin) : '—'}</b>
          <span>{t('Melhor aposta (pts)')}</span>
        </div>
        <div className="stat">
          <b>{stats.pending}</b>
          <span>{t('Em aberto')}</span>
        </div>
        <div className="stat">
          <b>{stats.bestWinStreak}</b>
          <span>{t('Melhor sequência')}</span>
        </div>
      </div>

      <BankrollChart timeline={stats.timeline} />

      <div className="sec">
        <h2>{t('Missões de hoje')}</h2>
        <span className="line" />
        <span className="count">+{MISSIONS.reduce((s, m) => s + m.reward, 0)} pts</span>
      </div>
      {MISSIONS.map((mission) => {
        const count = Math.min(missionCount(mission.id, wallet.bets, today), mission.need);
        const done = count >= mission.need;
        const claimed = missionClaimed(mission.id, today);
        return (
          <div className={`mission ${done ? 'done' : ''}`} key={mission.id}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="mission__t">{t(mission.label)}</div>
              <div className="mission__bar">
                <i style={{ width: `${(count / mission.need) * 100}%` }} />
              </div>
            </div>
            <span className="mission__n">
              {count}/{mission.need}
            </span>
            <button
              type="button"
              className="mission__b"
              disabled={!done || claimed}
              onClick={() => onClaim(mission)}
            >
              {claimed ? t('Feita') : `+${mission.reward}`}
            </button>
          </div>
        );
      })}

      <div className="sec">
        <h2>{t('Conquistas')}</h2>
        <span className="line" />
        <span className="count">
          {ACHIEVEMENTS.filter((a) => progress.achievements.includes(a.id)).length}/{ACHIEVEMENTS.length}
        </span>
      </div>
      <div className="achv-grid">
        {ACHIEVEMENTS.map((a) => {
          const earned = progress.achievements.includes(a.id);
          return (
            <div className={`achv ${earned ? 'on' : ''}`} key={a.id}>
              <b>{t(a.label)}</b>
              <span>{earned ? `+${a.reward} pts` : t(a.hint)}</span>
            </div>
          );
        })}
      </div>

      {stats.byLeague.length > 0 && (
        <>
          <div className="sec">
            <h2>{t('Por liga')}</h2>
            <span className="line" />
          </div>
          <div className="tbl">
            {stats.byLeague.slice(0, 6).map((row) => (
              <div className="tbl__row" key={row.key}>
                <b>{t(row.key)}</b>
                <span>{t('{n} ap.', { n: row.bets })}</span>
                <span className={row.profit >= 0 ? 'up' : 'down'}>
                  {row.profit >= 0 ? '+' : ''}
                  {row.profit}
                </span>
                <span>{row.staked > 0 ? `${row.roi.toFixed(0)}%` : '—'}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {stats.byMarket.length > 0 && (
        <>
          <div className="sec">
            <h2>{t('Por mercado')}</h2>
            <span className="line" />
          </div>
          <div className="tbl">
            {stats.byMarket.slice(0, 6).map((row) => (
              <div className="tbl__row" key={row.key}>
                <b>{t(row.key)}</b>
                <span>{t('{n} ap.', { n: row.bets })}</span>
                <span className={row.profit >= 0 ? 'up' : 'down'}>
                  {row.profit >= 0 ? '+' : ''}
                  {row.profit}
                </span>
                <span>{row.staked > 0 ? `${row.roi.toFixed(0)}%` : '—'}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="sec">
        <h2>{t('Histórico')}</h2>
        <span className="line" />
      </div>

      {wallet.bets.length === 0 ? (
        <div className="empty">
          <IconInfo />
          <h3>{t('Ainda sem apostas')}</h3>
          <p>{t('Quando confirmares o primeiro bilhete, ele aparece aqui com o resultado assim que o jogo terminar.')}</p>
        </div>
      ) : (
        <div>
          {wallet.bets.slice(0, 40).map((bet) => {
            const badge =
              bet.status === 'pending' && awaitingResult(bet)
                ? { cls: 'badge pend', txt: 'A confirmar' }
                : statusLabel(bet.status);
            const detail = bet.legs
              .map((leg) => `${legLabel(leg)} @ ${oddText(leg.odds)}${leg.status === 'void' ? t(' · devolvida') : ''}`)
              .join(' · ');
            // What the ticket came back as: a refund, or a multiple re-priced
            // because one of its selections was annulled.
            const note = bet.status === 'void' ? refundDetail(bet) : partialVoidDetail(bet);
            const xp = claims[bet.id];
            return (
              <div
                className={`hist${bet.id === focusBetId ? ' is-focus' : ''}`}
                key={bet.id}
                ref={bet.id === focusBetId ? focusRef : undefined}
              >
                <div className="hist__main">
                  <div className="hist__t">{betTitle(bet)}</div>
                  <div className="hist__s">
                    {detail} · {bet.stake} pts
                    {bet.finalScore
                      ? ` · ${bet.finalScore}`
                      : bet.legs[0]
                        ? ` · ${timeOfDay(bet.legs[0].kickoff)}`
                        : ''}
                  </div>
                  {note && <div className="hist__s">{note}</div>}
                  {bet.status !== 'pending' && typeof xp === 'number' && (
                    <div className="hist__s">
                      {xp !== 0
                        ? t('{xp} XP no ranking', { xp: `${xp > 0 ? '+' : ''}${xpFmt(xp)}` })
                        : t('Não contou para o ranking')}
                    </div>
                  )}
                </div>
                <div className="hist__r">
                  <b
                    style={{
                      color:
                        bet.status === 'won'
                          ? 'var(--lime)'
                          : bet.status === 'lost'
                            ? '#ff8a70'
                            : '#c3d0da',
                    }}
                  >
                    {bet.status === 'won'
                      ? `+${bet.payout}`
                      : bet.status === 'lost'
                        ? `-${bet.stake}`
                        : bet.status === 'cashed' || bet.status === 'void'
                          ? `+${bet.payout}`
                          : '—'}
                  </b>
                  <span className={badge.cls}>{t(badge.txt)}</span>
                  {bet.oddsUnconfirmed && (
                    <span className="badge unco">{t('Odds por confirmar')}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="sec">
        <h2>{t('Conta')}</h2>
        <span className="line" />
      </div>
      <p className="muted">
        {syncAccount
          ? t(
              'Sessão de @{nick}{name}. A banca vai para o servidor e o XP vem dos bilhetes que ele fecha: entra com o nickname e o PIN em qualquer telemóvel.',
              {
                nick: syncAccount.player.nickname,
                name: syncAccount.player.name ? ` · ${syncAccount.player.name}` : '',
              },
            )
          : t('Entra com o teu nickname e o teu PIN.')}
      </p>
      {syncAccount && (
        <>
          <div className="sync-row">
            <span className="kicker">{t('CONTA LIGADA · REV {n}', { n: syncAccount.revision })}</span>
            <button type="button" className="cta ghost sync-btn" disabled={syncBusy} onClick={() => void runSync(syncNow)}>
              {syncBusy ? t('A sincronizar…') : t('Sincronizar')}
            </button>
          </div>
          <div className="xp-strip">
            <span className={`div-chip div-${division}`}>{t('Divisão {n}', { n: division })}</span>
            <b>{xpFmt(xp)} XP</b>
            <span>
              {t(' semana {week} · mês {month} · {trophies} troféus · {prize} pts prémio', {
                week: xpFmt(weeklyXp),
                month: xpFmt(monthlyXp),
                trophies,
                prize: pts(prizePoints),
              })}
            </span>
          </div>
          {weekRecaps.length > 0 && (
            <div className="week-recap">
              <span className="kicker">{t('Fechos das semanas')}</span>
              {weekRecaps.map((row) => (
                <div className="week-recap__row" key={row.week ?? JSON.stringify(row)}>
                  <div className="week-recap__top">
                    <b>{row.week ? weekLabel(row.week) : t('Semana')}</b>
                    <span>{row.rank ? t('#{rank} na divisão', { rank: row.rank }) : t('Divisão')}</span>
                    <span>
                      {xpFmt(row.weeklyXp)} XP
                      {row.prizePoints > 0 ? ` · +${pts(row.prizePoints)} pts` : ''}
                    </span>
                  </div>
                  <span>{weekChange(row)}</span>
                </div>
              ))}
            </div>
          )}
          <button
            type="button"
            className="cta ghost sync-btn"
            style={{ color: '#ff9b84', borderColor: 'rgba(255,85,51,.35)' }}
            onClick={() => void signOut()}
          >
            {t('Sair da conta')}
          </button>
          {confirmDelete ? (
            <div className="sync-conflict">
              <b>{t('Apagar a conta?')}</b>
              <span>
                {t(
                  'A conta e a banca que está no servidor são apagadas e os outros dispositivos perdem a ligação. A banca deste dispositivo fica como está. Não há como desfazer.',
                )}
              </span>
              <div className="backup-row">
                <button
                  type="button"
                  className="cta ghost sync-btn"
                  disabled={syncBusy}
                  onClick={() => setConfirmDelete(false)}
                >
                  {t('Cancelar')}
                </button>
                <button
                  type="button"
                  className="cta"
                  style={{ marginTop: 0, background: 'var(--ember)', color: '#fff' }}
                  disabled={syncBusy}
                  onClick={() =>
                    void withBusy(async () => {
                      await deleteAccount();
                      setConfirmDelete(false);
                    })
                  }
                >
                  {syncBusy ? t('A apagar…') : t('Apagar conta')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="cta ghost sync-btn"
              style={{ color: '#ff9b84', borderColor: 'rgba(255,85,51,.35)' }}
              onClick={() => setConfirmDelete(true)}
            >
              {t('Apagar conta')}
            </button>
          )}
        </>
      )}

      {syncStatus.conflict && (
        <div className="sync-conflict">
          <b>{t('Duas versões desta banca')}</b>
          <span>{t('Escolhe qual fica; a outra é substituída.')}</span>
          <div className="backup-row">
            <button type="button" className="cta ghost sync-btn" disabled={syncBusy} onClick={() => void runSync(keepRemote)}>
              {t('Usar a da conta')}
            </button>
            <button type="button" className="cta" disabled={syncBusy} onClick={() => void runSync(keepLocal)}>
              {t('Ficar com esta')}
            </button>
          </div>
        </div>
      )}
      {syncStatus.note && <p className="muted">{syncStatus.note}</p>}

      <PushAvisos />

      <div className="sec">
        <h2>Backup</h2>
        <span className="line" />
      </div>
      <p className="muted">
        {t(
          'Exporta a banca, o histórico, as missões e as conquistas num ficheiro de texto. Serve para mudar de telemóvel ou recuperar depois de limpar os dados da app.',
        )}
      </p>
      <button type="button" className="cta ghost" style={{ marginTop: 10 }} onClick={onExport}>
        {t('Exportar backup')}
      </button>
      <textarea
        className="inp backup-box"
        placeholder={t('Cola aqui um backup (JSON) para restaurar')}
        value={backupText}
        onChange={(e) => setBackupText(e.target.value)}
        spellCheck={false}
        aria-label={t('Conteúdo do backup')}
      />
      <div className="backup-row">
        <button
          type="button"
          className="cta ghost"
          style={{ marginTop: 0 }}
          onClick={() => setBackupText(pasteText())}
        >
          {t('Colar')}
        </button>
        <button
          type="button"
          className="cta"
          disabled={backupText.trim().length === 0}
          onClick={() => {
            if (!window.confirm(t('Restaurar este backup? A banca e o histórico atuais são substituídos.'))) {
              return;
            }
            if (onRestore(backupText)) setBackupText('');
          }}
        >
          {t('Restaurar')}
        </button>
      </div>

      <div className="sec">
        <h2>{t('Definições')}</h2>
        <span className="line" />
      </div>
      <button type="button" className="cta ghost" onClick={requestNotifications}>
        {t('Ativar alertas de golos')}
      </button>
      <button type="button" className="cta ghost" onClick={openTour}>
        {t('Ver as explicações outra vez')}
      </button>
      <label className="toggle">
        <span>{t('Vibração ao apostar')}</span>
        <input
          type="checkbox"
          checked={haptics}
          onChange={(e) => {
            setHaptics(e.target.checked);
            setHapticsState(e.target.checked);
          }}
        />
        <i />
      </label>

      <div className="sec">
        <h2>{t('Sobre a app')}</h2>
        <span className="line" />
      </div>
      <p className="muted">
        {t(
          'BetBet é um simulador: apostas feitas com pontos, sem dinheiro real, entre amigos que criam conta com nome, nickname e PIN. Os jogos, resultados e odds chegam da API pública da ESPN; as odds 1X2 e de golos são as do mercado (DraftKings) e as restantes — ao vivo, dupla chance, ambas marcam, handicap e golos por equipa — são calculadas a partir dessas expectativas, do resultado e do minuto de jogo.',
        )}
      </p>
      <p className="muted" style={{ marginTop: 8 }}>
        {t(
          'A banca, o histórico, as missões e as conquistas ficam neste dispositivo e sobem para a conta sempre que mudam. O XP que aparece no ranking é calculado no servidor a partir dessa banca; «Apagar conta» remove a cópia guardada.',
        )}
      </p>

      <button
        type="button"
        className="cta ghost"
        style={{ marginTop: 14, color: '#ff9b84', borderColor: 'rgba(255,85,51,.35)' }}
        onClick={onReset}
      >
        {t('Reiniciar banca com {n} pontos', { n: START_BALANCE })}
      </button>
    </div>
  );
}
