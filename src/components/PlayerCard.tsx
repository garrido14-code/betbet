/**
 * Another player's card, opened from a row of the ranking: where they stand,
 * the tickets still running and the ones already closed.
 *
 * It asks the server for the card, never for the bank: the balance and the
 * backup stay with their owner, and what comes back is trimmed to what the
 * league may see — the picks and the results.
 */

import { useEffect, useState } from 'react';
import { legLabel } from '../lib/espn';
import { decimal, oddText, pts, xpFmt } from '../lib/format';
import { t } from '../lib/i18n';
import { loadPlayer, type PlayerCard as Card, type PublicBet } from '../lib/ranking';

const STATUS: Record<PublicBet['status'], string> = {
  pending: 'EM ABERTO',
  won: 'GANHO',
  lost: 'PERDIDO',
  void: 'ANULADO',
};

const THIN = '1px solid rgba(255,255,255,.08)';

/** Points with the cents a stake or a payout actually has: 18,50, not 19. */
const cash = (n: number) => (Number.isInteger(n) ? pts(n) : decimal(n.toFixed(2)));

function Bet({ bet }: { bet: PublicBet }) {
  const potential = Math.round(bet.stake * bet.odds * 100) / 100;
  return (
    <div style={{ padding: '8px 0', borderTop: THIN }}>
      <div className="row" style={{ gap: 8 }}>
        <b style={{ fontSize: 13 }}>
          {bet.type === 'multiple' ? t('Múltipla · {n} jogos', { n: bet.legs.length }) : t('Simples')}
        </b>
        <span className="spacer" />
        <span className="muted" style={{ fontSize: 12 }}>
          {t(STATUS[bet.status])} · {cash(bet.stake)} → {cash(bet.status === 'pending' ? potential : bet.payout)}
        </span>
      </div>
      {bet.legs.map((leg, index) => (
        <div key={`${bet.id}-${index}`} style={{ marginTop: 3, fontSize: 12 }}>
          {leg.league && <span className="muted">{leg.league} · </span>}
          {leg.homeName} – {leg.awayName}
          <span className="muted">
            {' '}
            · {legLabel(leg)} @ {oddText(leg.odds)}
          </span>
        </div>
      ))}
      {bet.finalScore && (
        <div className="muted" style={{ marginTop: 3, fontSize: 12 }}>
          {t('Resultado final: {score}', { score: bet.finalScore })}
        </div>
      )}
      {bet.status !== 'pending' && bet.xp !== null && (
        <div className="muted" style={{ marginTop: 3, fontSize: 12 }}>
          {bet.xp !== 0
            ? t('{xp} XP no ranking', { xp: `${bet.xp > 0 ? '+' : ''}${xpFmt(bet.xp)}` })
            : t('Não contou para o ranking')}
        </div>
      )}
    </div>
  );
}

function Line({ label, bets, empty }: { label: string; bets: PublicBet[]; empty: string }) {
  return (
    <>
      <div className="row kicker" style={{ marginTop: 12 }}>
        <span>
          {label} ({bets.length})
        </span>
      </div>
      {bets.length === 0 ? (
        <p className="muted" style={{ margin: '6px 0' }}>
          {empty}
        </p>
      ) : (
        bets.map((bet) => <Bet key={bet.id} bet={bet} />)
      )}
    </>
  );
}

export function PlayerCard({ nickname }: { nickname: string }) {
  const [card, setCard] = useState<Card | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setCard(null);
    loadPlayer(nickname)
      .then((next) => {
        if (alive) setCard(next);
      })
      .catch(() => {
        if (alive) setError(t('Não foi possível abrir este perfil.'));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [nickname]);

  if (loading) return <p className="muted" style={{ margin: '8px 0' }}>{t('A abrir o perfil…')}</p>;
  if (error || !card) return <p className="muted" style={{ margin: '8px 0' }}>{error || t('Perfil indisponível.')}</p>;

  return (
    <div style={{ padding: '10px 12px 12px', marginBottom: 8, background: 'rgba(255,255,255,.03)', borderRadius: 12 }}>
      <div className="row" style={{ gap: 8 }}>
        <b>@{card.player.nickname}</b>
        <span className="muted">{card.player.name}</span>
        <span className="spacer" />
        <span className={`div-chip div-${card.player.division}`}>{t('Divisão {n}', { n: card.player.division })}</span>
      </div>
      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
        {t('{n} vitórias em {settled} bilhetes · {trophies} troféus', {
          n: card.player.wins,
          settled: card.player.settled,
          trophies: card.player.trophies,
        })}{' '}
        · {xpFmt(card.player.xp)} XP
      </div>

      <Line label={t('APOSTAS EM ABERTO')} bets={card.open} empty={t('Sem apostas em aberto.')} />
      <Line label={t('HISTÓRICO')} bets={card.settled} empty={t('Ainda sem bilhetes fechados.')} />
    </div>
  );
}
