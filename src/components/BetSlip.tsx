import { oddText, pts } from '../lib/format';
import type { MarketKey, Match } from '../lib/types';
import { UNCONFIRMED_ODDS_WARNING } from '../lib/freshness';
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
  if (items.length === 0) {
    return (
      <div className="empty" style={{ marginTop: 24 }}>
        <IconTicket />
        <h3>Bilhete vazio</h3>
        <p>
          Toca numa odd para adicionar uma seleção. Podes jogar cada seleção sozinha ou juntar tudo
          numa múltipla com odd combinada.
        </p>
        <button type="button" className="cta" style={{ maxWidth: 220 }} onClick={onBrowse}>
          Ver jogos
        </button>
      </div>
    );
  }

  const valid = items.filter((i) => !i.closed && i.odds !== null);
  const singleStake = valid.reduce((sum, i) => sum + num(stakes[i.key] ?? ''), 0);
  const singlesPotential = valid.reduce((sum, i) => sum + num(stakes[i.key] ?? '') * (i.odds ?? 0), 0);
  const combined = valid.reduce((acc, i) => acc * (i.odds ?? 1), 1);
  const stake = num(multiStake);
  const potential = stake * combined;
  const multi = mode === 'multiple';
  const duplicates = new Set(valid.map((i) => i.match.id)).size !== valid.length;
  const totalStake = multi ? stake : singleStake;
  const overBalance = totalStake > balance;
  const canPlace = multi
    ? valid.length >= 2 && !duplicates && stake > 0 && !overBalance
    : valid.length > 0 && singleStake > 0 && !overBalance;

  return (
    <div style={{ marginTop: 8 }}>
      <div className="seg" role="tablist" aria-label="Tipo de aposta">
        <button
          type="button"
          role="tab"
          aria-selected={!multi}
          className={!multi ? 'on' : ''}
          onClick={() => onMode('single')}
        >
          Simples
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={multi}
          className={multi ? 'on' : ''}
          onClick={() => onMode('multiple')}
        >
          Múltipla
        </button>
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <span className="kicker">
          {items.length} {items.length === 1 ? 'seleção' : 'seleções'}
        </span>
        <span className="spacer" />
        <span className="kicker">Saldo {pts(balance)} pts</span>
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
                {unconfirmed ? 'POR CONFIRMAR' : 'ODD'}
              </span>
            </div>
            <button type="button" className="x-btn" onClick={() => onRemove(item.key)} aria-label="Remover">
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
                  aria-label="Valor da aposta"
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

          {item.closed && <p className="muted" style={{ marginTop: 8 }}>Mercado fechado — remove esta seleção.</p>}
        </div>
      ))}

      {multi && (
        <>
          <div className="multi-odd">
            <div>
              <span className="kicker">Odd combinada</span>
              <b>{valid.length > 0 ? oddText(combined) : '—'}</b>
            </div>
            <span className="kicker">{valid.length} jogos</span>
          </div>

          <div className="stake">
            <div style={{ position: 'relative', flex: 1 }}>
              <input
                className="inp pts-unit"
                inputMode="decimal"
                placeholder="0"
                value={multiStake}
                onChange={(e) => onMultiStake(e.target.value.replace(/[^0-9.,]/g, ''))}
                aria-label="Valor da múltipla"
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
              Duas seleções do mesmo jogo não podem combinar. Remove uma delas.
            </p>
          )}
        </>
      )}

      {unconfirmed && (
        <p className="slip-warn" role="status">
          {UNCONFIRMED_ODDS_WARNING}
        </p>
      )}

      <div className="summary">
        <div className="summary__row">
          <span>Total apostado</span>
          <b>{pts(totalStake)} pts</b>
        </div>
        <div className={`summary__row big ${overBalance ? 'over' : ''}`}>
          <span>{overBalance ? 'Saldo insuficiente' : 'Retorno potencial'}</span>
          <b>{overBalance ? `${pts(balance)} pts` : `${pts(multi ? potential : singlesPotential)} pts`}</b>
        </div>
        <button type="button" className="cta" onClick={onPlace} disabled={!canPlace}>
          {multi ? 'Confirmar múltipla' : 'Confirmar apostas'}
        </button>
      </div>

      <p className="muted" style={{ marginTop: 12, textAlign: 'center' }}>
        Odds bloqueadas no momento da confirmação. Sem dinheiro real — só pontos.
      </p>
    </div>
  );
}
