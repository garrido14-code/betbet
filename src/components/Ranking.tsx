/**
 * The ranking screen: where each participant stands and what is left to climb.
 */

import { Fragment, useCallback, useEffect, useState } from 'react';
import { useAccount } from '../lib/account';
import { pts } from '../lib/format';
import { IconRefresh } from './Icons';
import { PlayerCard } from './PlayerCard';
import {
  DIVISIONS,
  divisionOf,
  divisionProgress,
  loadLeaderboard,
  nextDivision,
  type Leaderboard,
  type LeaderRow,
} from '../lib/ranking';

const MEDALS = ['🥇', '🥈', '🥉'];

function DivChip({ xp }: { xp: number }) {
  const division = divisionOf(xp);
  return <span className={`div-chip div-${division.id}`}>{division.label}</span>;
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
      <DivChip xp={row.xp} />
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
  const division = divisionOf(xp);
  const next = nextDivision(xp);
  const progress = Math.round(divisionProgress(xp) * 100);

  return (
    <div>
      <section className="hero" style={{ marginTop: 4 }}>
        <div className="hero__top">
          <span className="kicker">A TUA POSIÇÃO</span>
          <span className={`div-chip div-${division.id}`}>{division.label}</span>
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
          </div>
          <span className="rank-me__xp">
            <b>{pts(xp)}</b>
            <small>XP</small>
          </span>
        </div>
        <div className="hero__bar">
          <i style={{ width: `${progress}%` }} />
        </div>
        <div className="hero__foot">
          <span>
            DIVISÃO <b>{division.label}</b>
          </span>
          <span>
            {next ? (
              <>
                FALTAM <b>{pts(Math.max(0, next.min - xp))} XP</b>
              </>
            ) : (
              <>
                TOPO <b>Lenda</b>
              </>
            )}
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
        <h2>Divisões</h2>
        <span className="line" />
      </div>
      <div className="div-grid">
        {DIVISIONS.map((item) => (
          <div className={`div-card ${item.id === division.id ? 'on' : ''}`} key={item.id}>
            <span className={`div-chip div-${item.id}`}>{item.label}</span>
            <small>{pts(item.min)} XP</small>
          </div>
        ))}
      </div>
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
