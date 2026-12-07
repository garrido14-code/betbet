/**
 * The ranking screen: where each participant stands and what is left to climb.
 */

import { Fragment, useCallback, useEffect, useState } from 'react';
import { useAccount } from '../lib/account';
import { pts } from '../lib/format';
import { IconRefresh } from './Icons';
import { PlayerCard } from './PlayerCard';
import {
  loadLeaderboard,
  type Leaderboard,
  type LeaderRow,
} from '../lib/ranking';

const MEDALS = ['🥇', '🥈', '🥉'];

function DivChip({ division }: { division: number }) {
  return <span className={`div-chip div-${division}`}>Divisão {division}</span>;
}

function Row({ row, open, onOpen }: { row: LeaderRow; open: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={`rank-row ${row.you ? 'me' : ''}`}
      onClick={onOpen}
      aria-expanded={open}
      style={{
        width: '100%',
        textAlign: 'left',
        background: 'transparent',
        border: 0,
        font: 'inherit',
        color: 'inherit',
        cursor: 'pointer',
      }}
    >
      <span className="rank-pos">
        {row.rank <= MEDALS.length ? MEDALS[row.rank - 1] : row.rank}
      </span>
      <span className="rank-who">
        <b>{row.nickname}</b>
        <small>{row.name}</small>
      </span>
      <DivChip division={row.division} />
      <span className="rank-wins">
        <b>{row.wins}</b>
        <small>VIT</small>
      </span>
      <span className="rank-xp">
        <b>{pts(row.xp)}</b>
        <small>XP</small>
      </span>
    </button>
  );
}

export function Ranking() {
  const session = useAccount();
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openNick, setOpenNick] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setBoard(await loadLeaderboard());
      setError('');
    } catch {
      setError('Sem ligação ao ranking. Tenta outra vez.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const you = board?.you ?? null;
  const xp = you?.xp ?? session?.player.xp ?? 0;
  const team = board?.total ?? (you ? 1 : 0);
  const division = you?.division ?? session?.player.division ?? 1;
  const weeklyXp = you?.weeklyXp ?? session?.player.weeklyXp ?? 0;
  const monthlyXp = you?.monthlyXp ?? session?.player.monthlyXp ?? 0;
  const trophies = you?.trophies ?? session?.player.trophies ?? 0;

  return (
    <div>
      <section className="hero" style={{ marginTop: 4 }}>
        <div className="hero__top">
          <span className="kicker">A TUA POSIÇÃO</span>
          <span className={`div-chip div-${division}`}>Divisão {division}</span>
        </div>
        <div className="rank-me">
          <span className="rank-me__pos">{you ? `#${you.rank}` : '—'}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <b className="rank-me__nick">@{session?.player.nickname ?? '—'}</b>
            <span className="muted" style={{ display: 'block', marginTop: 2 }}>
              {you
                ? `${you.wins} vitórias em ${you.settled} bilhetes · ${team} participantes`
                : `Ainda sem posição · ${team} participantes`}
            </span>
            {you && (
              <span className="muted" style={{ display: 'block', marginTop: 2 }}>
                Semana: {pts(weeklyXp)} XP · Mês: {pts(monthlyXp)} XP · Troféus: {trophies}
              </span>
            )}
          </div>
          <span className="rank-me__xp">
            <b>{pts(xp)}</b>
            <small>XP</small>
          </span>
        </div>
        <div className="hero__bar">
          <i style={{ width: '100%' }} />
        </div>
        <div className="hero__foot">
          <span>
            DIVISÃO <b>{division}</b>
          </span>
          <span>
            XP TOTAL <b>{pts(xp)}</b>
          </span>
          <span>
            VITÓRIAS <b>{you?.wins ?? 0}</b>
          </span>
        </div>
      </section>

      <div className="row kicker" style={{ marginTop: 14 }}>
        <span>RANKING DA LIGA</span>
        <span className="spacer" />
        <button type="button" className="kicker__btn" onClick={() => void load()} disabled={loading}>
          <IconRefresh /> {loading ? 'A ATUALIZAR' : 'ATUALIZAR'}
        </button>
      </div>

      {error && <p className="muted">{error}</p>}

      {loading && !board && (
        <div className="list" style={{ marginTop: 10 }}>
          <div className="sk" />
          <div className="sk" />
          <div className="sk" />
        </div>
      )}

      {board && board.players.length === 0 && (
        <div className="empty">
          <h3>Ainda só tu</h3>
          <p>Partilha a app com os amigos: cada um cria conta com nome, nickname e PIN e aparece aqui.</p>
        </div>
      )}

      {board && board.players.length > 0 && (
        <div className="rank-list">
          {board.players.map((row) => (
            <Fragment key={row.nickname}>
              <Row
                row={row}
                open={openNick === row.nickname}
                onOpen={() => setOpenNick(openNick === row.nickname ? '' : row.nickname)}
              />
              {openNick === row.nickname && <PlayerCard nickname={row.nickname} />}
            </Fragment>
          ))}
        </div>
      )}

      <div className="sec">
        <h2>Como se ganha XP</h2>
        <span className="line" />
      </div>
      <div className="tbl">
        <div className="tbl__row">
          <b>Bilhete fechado</b>
          <span>+10 XP</span>
        </div>
        <div className="tbl__row">
          <b>Todas as pernas ganharam</b>
          <span>+25 XP</span>
        </div>
      </div>

      <div className="sec">
        <h2>Divisão</h2>
        <span className="line" />
      </div>
      <p className="muted" style={{ marginTop: 10 }}>
        Estás na <b>Divisão {division}</b>. As divisões são definidas pelo ranking global de XP: posições 1–10 na 1.ª divisão, 11–20 na 2.ª, e assim sucessivamente. No fim de cada semana os primeiros sobem e os últimos descem (se a divisão tiver 10 ou mais jogadores).
      </p>
      <p className="muted" style={{ marginTop: 10 }}>
        O XP só conta os bilhetes que o servidor fecha com o resultado oficial, por isso não se
        escreve à mão: editar a banca no dispositivo não mexe no ranking. O horário é confirmado no
        calendário da ESPN: um bilhete que chega mais de dez minutos depois do apito inicial real, ou
        que o calendário não mostra, não conta. Uma perna anulada fecha o bilhete mas não dá os 25 XP
        de vitória.
      </p>
    </div>
  );
}
