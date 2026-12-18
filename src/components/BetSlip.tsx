import { useEffect, useState } from 'react';
import { serverNow } from '../lib/clock';
import { bettingOpen } from '../lib/espn';
import { oddText, pts, xpFmt } from '../lib/format';
import { t } from '../lib/i18n';
import type { MarketKey, Match } from '../lib/types';
import { UNCONFIRMED_ODDS_WARNING } from '../lib/freshness';
import { closeEstimate, ticketXp } from '../lib/xp';
import { IconClose, IconTicket } from './Icons';

export interface SlipItem {
  key: string;
  match: Match;
  market: MarketKey;
  odds: number | null;
  label: string;
  closed: boolean;
}

interface Props {
  items: SlipItem[];
  stakes: Record<string, string>;
  balance: number;
  mode: 'single' | 'multiple';
  multiStake: string;
  onMode: (mode: 'single' | 'multiple') => void;
  onMultiStake: (value: string) => void;
  onStake: (key: string, value: string) => void;
  onRemove: (key: string) => void;
  onPlace: () => void;
  onBrowse: () => void;
  /** The feed has not confirmed these odds: they must be accepted on purpose. */
  unconfirmed?: boolean;
}

const QUICK = [10, 25, 50];

const num = (value: string) => Number((value ?? '').replace(',', '.')) || 0;

export function BetSlip({
  items,
  stakes,
  balance,
  mode,
  multiStake,
  onMode,
  onMultiStake,
  onStake,
  onRemove,
  onPlace,
  onBrowse,
  unconfirmed,
}: Props) {
  // A slip left open across a kick-off has to close by itself: the clock is
  // watched while it is on screen, not only when the feed refreshes.
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const id = window.setInterval(() => setNow(serverNow()), 5000);
    return () => window.clearInterval(id);
  }, []);

  if (items.length === 0) {
    return (
      <div className="empty" style={{ marginTop: 24 }}>
        <IconTicket />
        <h3>{t('Bilhete vazio')}</h3>
        <p>
          {t(
            'Toca numa odd para adicionar uma seleção. Podes jogar cada seleção sozinha ou juntar tudo numa múltipla com odd combinada.',
          )}
        </p>
        <button type="button" className="cta" style={{ maxWidth: 220 }} onClick={onBrowse}>
          {t('Ver jogos')}
        </button>
      </div>
    );
  }

  // The feed can be a poll behind and this phone's clock may be off: a selection
  // whose kick-off has passed is out of the ticket now, so it is never confirmed
  // and then annulled by the referee.
  // A postponed or finished fixture is already a closed market; "started" is a
  // kick-off that passed while the slip was open.
  const kickedOff = (item: SlipItem) =>
    item.match.state !== 'post' && !item.match.postponed && !bettingOpen(item.match, now);
  const started = items.filter(kickedOff);
  const valid = items.filter((i) => !i.closed && i.odds !== null && !kickedOff(i));
  const singleStake = valid.reduce((sum, i) => sum + num(stakes[i.key] ?? ''), 0);
  const singlesPotential = valid.reduce((sum, i) => sum + num(stakes[i.key] ?? '') * (i.odds ?? 0), 0);
  const combined = valid.reduce((acc, i) => acc * (i.odds ?? 1), 1);
  const stake = num(multiStake);
  const potential = stake * combined;
  const multi = mode === 'multiple';
  const duplicates = new Set(valid.map((i) => i.match.id)).size !== valid.length;
  const totalStake = multi ? stake : singleStake;
  const overBalance = totalStake > balance;
  // XP the ticket will give or take from the ranking, by the rule of the week
  // it should close in (a match ends about three hours after kick-off).
  let xpWin = 0;
  let xpLose = 0;
  if (totalStake > 0 && valid.length > 0) {
    if (multi) {
      const at = closeEstimate(valid.map((i) => i.match.kickoff));
      xpWin = ticketXp('won', stake, combined, at);
      xpLose = ticketXp('lost', stake, combined, at);
    } else {
      for (const item of valid) {
        const value = num(stakes[item.key] ?? '');
        if (value <= 0 || item.odds === null) continue;
        const at = closeEstimate([item.match.kickoff]);
        xpWin += ticketXp('won', value, item.odds, at);
        xpLose += ticketXp('lost', value, item.odds, at);
      }
    }
  }
  const showXp = totalStake > 0 && valid.length > 0;
  // Nothing is confirmed while a selection has already kicked off: placing it
  // would only earn a refund a few minutes later.
  const one = started.length === 1;
  const canPlace =
    started.length === 0 &&
    (multi
      ? valid.length >= 2 && !duplicates && stake > 0 && !overBalance
      : valid.length > 0 && singleStake > 0 && !overBalance);

  return (
    <div style={{ marginTop: 8 }}>
      <div className="seg" role="tablist" aria-label={t('Tipo de aposta')}>
        <button
          type="button"
          role="tab"
          aria-selected={!multi}
          className={!multi ? 'on' : ''}
          onClick={() => onMode('single')}
        >
          {t('Simples')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={multi}
          className={multi ? 'on' : ''}
          onClick={() => onMode('multiple')}
        >
          {t('Múltipla')}
        </button>
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <span className="kicker">
          {items.length === 1
            ? t('{n} seleção', { n: items.length })
            : t('{n} seleções', { n: items.length })}
        </span>
        <span className="spacer" />
        <span className="kicker">{t('Saldo {n} pts', { n: pts(balance) })}</span>
      </div>

      {items.map((item) => (
        <div className="slip-item" key={item.key}>
          <div className="slip-item__top">
            <div style={{ minWidth: 0 }}>
              <div className="slip-item__match">
                {item.match.leagueAbbr} · {item.match.home.abbr} vs {item.match.away.abbr}
              </div>
              <div className="slip-item__sel">{item.label}</div>
            </div>
            <div className="slip-odd">
              <b className={unconfirmed ? 'unco' : undefined}>{oddText(item.odds)}</b>
              <span className={unconfirmed ? 'on' : undefined}>
                {unconfirmed ? t('POR CONFIRMAR') : 'ODD'}
              </span>
            </div>
            <button type="button" className="x-btn" onClick={() => onRemove(item.key)} aria-label={t('Remover')}>
              <IconClose />
            </button>
          </div>

          {!multi && (
            <div className="stake">
              <div style={{ position: 'relative', flex: 1 }}>
                <input
                  className="inp pts-unit"
                  inputMode="decimal"
                  placeholder="0"
                  value={stakes[item.key] ?? ''}
                  onChange={(e) => onStake(item.key, e.target.value.replace(/[^0-9.,]/g, ''))}
                  aria-label={t('Valor da aposta')}
                />
                <span className="unit">PTS</span>
              </div>
              {QUICK.map((q) => (
                <button type="button" key={q} className="q" onClick={() => onStake(item.key, String(q))}>
                  {q}
                </button>
              ))}
            </div>
          )}

          {kickedOff(item) ? (
            <p className="slip-warn" style={{ marginTop: 8 }} role="status">
              {t('Jogo já começou — remove esta seleção.')}
            </p>
          ) : (
            item.closed && (
              <p className="muted" style={{ marginTop: 8 }}>
                {t('Mercado fechado — remove esta seleção.')}
              </p>
            )
          )}
        </div>
      ))}

      {multi && (
        <>
          <div className="multi-odd">
            <div>
              <span className="kicker">{t('Odd combinada')}</span>
              <b>{valid.length > 0 ? oddText(combined) : '—'}</b>
            </div>
            <span className="kicker">{valid.length === 1 ? t('{n} jogo', { n: valid.length }) : t('{n} jogos', { n: valid.length })}</span>
          </div>

          <div className="stake">
            <div style={{ position: 'relative', flex: 1 }}>
              <input
                className="inp pts-unit"
                inputMode="decimal"
                placeholder="0"
                value={multiStake}
                onChange={(e) => onMultiStake(e.target.value.replace(/[^0-9.,]/g, ''))}
                aria-label={t('Valor da múltipla')}
              />
              <span className="unit">PTS</span>
            </div>
            {QUICK.map((q) => (
              <button type="button" key={q} className="q" onClick={() => onMultiStake(String(q))}>
                {q}
              </button>
            ))}
          </div>

          {duplicates && (
            <p className="muted" style={{ marginTop: 8 }}>
              {t('Duas seleções do mesmo jogo não podem combinar. Remove uma delas.')}
            </p>
          )}
        </>
      )}

      {unconfirmed && (
        <p className="slip-warn" role="status">
          {t(UNCONFIRMED_ODDS_WARNING)}
        </p>
      )}

      {started.length > 0 && (
        <p className="slip-warn" role="alert">
          {one
            ? t('Um jogo já começou — remove essa seleção para confirmar. Nenhum bilhete é aceite depois do apito.')
            : t(
                '{n} jogos já começaram — remove essas seleções para confirmar. Nenhum bilhete é aceite depois do apito.',
                { n: started.length },
              )}
        </p>
      )}

      <div className="summary">
        <div className="summary__row">
          <span>{t('Total apostado')}</span>
          <b>{pts(totalStake)} pts</b>
        </div>
        <div className={`summary__row big ${overBalance ? 'over' : ''}`}>
          <span>{overBalance ? t('Saldo insuficiente') : t('Retorno potencial')}</span>
          <b>{overBalance ? `${pts(balance)} pts` : `${pts(multi ? potential : singlesPotential)} pts`}</b>
        </div>
        {showXp && (
          <div className="xp-preview" aria-label={t('XP para o ranking')}>
            <div>
              <span className="kicker">{t('Se ganhar')}</span>
              <b>{xpWin > 0 ? '+' : ''}{xpFmt(xpWin)} XP</b>
            </div>
            <div>
              <span className="kicker">{t('Se perder')}</span>
              <b className={xpLose < 0 ? 'neg' : undefined}>{xpFmt(xpLose)} XP</b>
            </div>
          </div>
        )}
        <button type="button" className="cta" onClick={onPlace} disabled={!canPlace}>
          {multi ? t('Confirmar múltipla') : t('Confirmar apostas')}
        </button>
      </div>

      <p className="muted" style={{ marginTop: 12, textAlign: 'center' }}>
        {t('Odds bloqueadas no momento da confirmação. Sem dinheiro real — só pontos.')}
      </p>
    </div>
  );
}
