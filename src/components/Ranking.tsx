/**
 * The ranking screen: where each participant stands and what is left to climb.
 */

import { Fragment, useCallback, useEffect, useState } from 'react';
import { useAccount } from '../lib/account';
import { xpFmt } from '../lib/format';
import { IconRefresh } from './Icons';
import { PlayerCard } from './PlayerCard';
import {
  loadLeaderboard,
  weekCutIndexes,
  weekDestinations,
  weekZoneLines,
  zoneOf,
  type Leaderboard,
  type LeaderRow,
  type WeekCuts,
  type WeekMove,
} from '../lib/ranking';

const MEDALS = ['🥇', '🥈', '🥉'];
const MOVE_LABEL: Record<WeekMove, string> = { up: 'Sobe', down: 'Desce', stay: 'Fica' };

type View = 'weekly' | 'monthly' | 'overall';

function DivChip({ division }: { division: number }) {
  return <span className={`div-chip div-${division}`}>Divisão {division}</span>;
}

/** The rule under a weekly list, drawn where the zone changes. */
function CutLine({ tone, places }: { tone: 'up' | 'down'; places: number }) {
  return (
    <div className={`rank-cut ${tone}`} role="separator">
      {places} lugares de {tone === 'up' ? 'subida' : 'descida'}
    </div>
  );
}

function Row({
  row,
  open,
  onOpen,
  score,
  scoreLabel,
  move = null,
}: {
  row: LeaderRow;
  open: boolean;
  onOpen: () => void;
  score: number;
  scoreLabel: string;
  move?: WeekMove | null;
}) {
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
        <span className="rank-who__top">
          <b>{row.nickname}</b>
          {move && <span className={`rank-move ${move}`}>{MOVE_LABEL[move]}</span>}
        </span>
        <small>{row.name}</small>
      </span>
      <DivChip division={row.division} />
      <span className="rank-wins">
        <b>{row.wins}</b>
        <small>VIT</small>
      </span>
      <span className="rank-xp">
        <b>{xpFmt(score)}</b>
        <small>{scoreLabel}</small>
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
  const [view, setView] = useState<View>('weekly');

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

  // Derived views
  const overallRows = board ? [...board.players].sort((a, b) => (b.xp || 0) - (a.xp || 0)) : [];
  const monthlyRows = board ? [...board.players].sort((a, b) => (b.monthlyXp || 0) - (a.monthlyXp || 0)) : [];
  const weeklyByDiv = new Map<number, LeaderRow[]>();
  if (board) {
    for (const p of board.players) {
      const d = p.division || 1;
      if (!weeklyByDiv.has(d)) weeklyByDiv.set(d, []);
      weeklyByDiv.get(d)!.push(p);
    }
  }
  const weeklyDivs = [...weeklyByDiv.keys()].sort((a, b) => a - b);
  // The same order the week end moves on: active players first, then weekly XP,
  // wins and nickname. Inactive players stay at the bottom and can go down.
  for (const d of weeklyDivs) {
    weeklyByDiv.get(d)!.sort(
      (a, b) =>
        Number((b.weeklySettled || 0) >= 1) - Number((a.weeklySettled || 0) >= 1) ||
        (b.weeklyXp || 0) - (a.weeklyXp || 0) ||
        (b.wins || 0) - (a.wins || 0) ||
        a.nickname.localeCompare(b.nickname),
    );
  }
  const zoneLines = weekZoneLines(you, zoneOf(board, division));

  const renderRows = (
    rows: LeaderRow[],
    score: (r: LeaderRow) => number,
    label: string,
    cuts: WeekCuts | null = null,
    moves: WeekMove[] | null = null,
  ) =>
    rows.map((row, i) => {
      const r = { ...row, rank: i + 1 };
      return (
        <Fragment key={row.nickname}>
          {cuts?.down?.before === i && <CutLine tone="down" places={cuts.down.places} />}
          <Row
            row={r}
            open={openNick === row.nickname}
            onOpen={() => setOpenNick(openNick === row.nickname ? '' : row.nickname)}
            score={score(row)}
            scoreLabel={label}
            move={moves?.[i] ?? null}
          />
          {cuts?.up?.after === i && <CutLine tone="up" places={cuts.up.places} />}
          {openNick === row.nickname && <PlayerCard nickname={row.nickname} />}
        </Fragment>
      );
    });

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
                Semana: {xpFmt(weeklyXp)} XP · Mês: {xpFmt(monthlyXp)} XP · Troféus: {trophies}
              </span>
            )}
          </div>
          <span className="rank-me__xp">
            <b>{xpFmt(xp)}</b>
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
            XP TOTAL <b>{xpFmt(xp)}</b>
          </span>
          <span>
            VITÓRIAS <b>{you?.wins ?? 0}</b>
          </span>
        </div>
        {zoneLines.length > 0 && (
          <div className="zone-lines">
            {zoneLines.map((line) => (
              <span key={line.text} className={`zone-line ${line.tone}`}>
                {line.text}
              </span>
            ))}
            {zoneLines.some((line) => line.tone !== 'idle') && (
              <span className="zone-line when">Fecho: domingo às 23:59, hora de Lisboa.</span>
            )}
          </div>
        )}
      </section>

      <div className="row kicker" style={{ marginTop: 14 }}>
        <span>RANKING DA LIGA</span>
        <span className="spacer" />
        <button type="button" className="kicker__btn" onClick={() => void load()} disabled={loading}>
          <IconRefresh /> {loading ? 'A ATUALIZAR' : 'ATUALIZAR'}
        </button>
      </div>

      <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
        {(['weekly', 'monthly', 'overall'] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            className={`kicker__btn ${view === v ? 'active' : ''}`}
            onClick={() => setView(v)}
            style={{ opacity: view === v ? 1 : 0.6 }}
          >
            {v === 'weekly' ? 'SEMANAL' : v === 'monthly' ? 'MENSAL' : 'GERAL'}
          </button>
        ))}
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

      {board && board.players.length > 0 && view === 'weekly' && (
        <div style={{ marginTop: 10 }}>
          {weeklyDivs.map((d) => {
            const list = weeklyByDiv.get(d)!;
            const zone = zoneOf(board, d);
            return (
              <div key={d} style={{ marginBottom: 14 }}>
                <div className="row kicker" style={{ marginTop: 8 }}>
                  <span>DIVISÃO {d}</span>
                  <span className="spacer" />
                  <span className="muted" style={{ fontSize: 11 }}>
                    {list.length} jogadores
                  </span>
                </div>
                <div className="rank-list">
                  {renderRows(
                    list,
                    (r) => r.weeklyXp,
                    'XP SEM',
                    // The server sends the cuts of every division, read with the
                    // same rule the week end applies.
                    weekCutIndexes(list, zone),
                    weekDestinations(list, zone),
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {board && board.players.length > 0 && view === 'monthly' && (
        <div className="rank-list" style={{ marginTop: 10 }}>
          {renderRows(monthlyRows, (r) => r.monthlyXp, 'XP MÊS')}
        </div>
      )}

      {board && board.players.length > 0 && view === 'overall' && (
        <div className="rank-list" style={{ marginTop: 10 }}>
          {renderRows(overallRows, (r) => r.xp, 'XP')}
        </div>
      )}

      <div className="sec">
        <h2>Como se ganha XP</h2>
        <span className="line" />
      </div>
      <div className="tbl">
        <div className="tbl__row">
          <b>Bilhete ganho</b>
          <span>(prémio − aposta) ÷ 10</span>
        </div>
        <div className="tbl__row">
          <b>Bilhete perdido</b>
          <span>−(aposta ÷ 10)</span>
        </div>
        <div className="tbl__row">
          <b>Bilhete anulado</b>
          <span>0 XP</span>
        </div>
        <div className="tbl__row">
          <b>Quando conta</b>
          <span>Só quando o servidor fecha com o resultado oficial</span>
        </div>
      </div>
      <p className="muted" style={{ marginTop: 10 }}>
        Sem cap nem arredondamento: o XP é o lucro do bilhete dividido por 10. O lucro pode ser negativo.
        Uma perna anulada conta como odd 1. Editar a banca no dispositivo não mexe no ranking. A regra
        do lucro conta a partir de 21 de dezembro de 2026; as semanas anteriores mantêm o XP antigo.
      </p>

      <div className="sec">
        <h2>Divisão</h2>
        <span className="line" />
      </div>
      <p className="muted" style={{ marginTop: 10 }}>
        Estás na <b>Divisão {division}</b>. As divisões são definidas pelo ranking global de XP: posições 1–10 na 1.ª divisão, 11–20 na 2.ª, e assim sucessivamente.
      </p>
      <p className="muted" style={{ marginTop: 10 }}>
        <b>Liga semanal (Seg 00:00 → Dom 23:59, hora de Lisboa):</b> no fim de cada semana os primeiros de
        cada divisão sobem e os últimos descem (só se a divisão tiver 10 ou mais jogadores). A 1.ª divisão não
        sobe, porque não há nenhuma acima. A última divisão não desce, porque não há nenhuma abaixo. Precisas
        de ter liquidado pelo menos 1 bilhete para subir; jogadores inativos ficam no fundo e descem, e o número
        de descidas é limitado aos ativos disponíveis na divisão de baixo. Os primeiros de cada
        divisão recebem prémio mesmo com XP negativo (1.ª divisão 100/50/25 pts, 2.ª divisão 25/12 pts,
        restantes 12/6 pts).
      </p>
      <p className="muted" style={{ marginTop: 10 }}>
        <b>Liga mensal (dia 1 → último dia do mês):</b> o XP conta ponderado pela divisão — quanto maior a
        divisão, menor o peso (peso = max(0,1 ; 1 − (divisão − 1) × 0,1)). Assim, jogar em divisões altas vale
        mais para o mês. No fim do mês os 3 primeiros do ranking mensal ganham 200/100/50 pts de prémio e um
        troféu. Os prémios são creditados na banca.
      </p>
      <p className="muted" style={{ marginTop: 10 }}>
        O XP só conta os bilhetes que o servidor fecha com o resultado oficial, por isso não se
        escreve à mão: editar a banca no dispositivo não mexe no ranking. O horário é confirmado no
        calendário da ESPN: um bilhete que chega mais de dez minutos depois do apito inicial real, ou
        que o calendário não mostra, não conta. Uma perna anulada fecha o bilhete e conta como odd 1.
      </p>
    </div>
  );
}