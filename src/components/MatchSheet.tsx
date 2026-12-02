import { useEffect, useState } from 'react';
import { MARKET_GROUPS, buildMarkets, fetchMatchEvents, fetchStandings, leagueLabel, marketShort, standingFor } from '../lib/espn';
import { kickoffRelative, timeOfDay } from '../lib/format';
import { UNCONFIRMED_ODDS_TAG } from '../lib/freshness';
import type { MarketKey, Match, MatchEvent, Standing } from '../lib/types';
import { IconClose } from './Icons';
import { Crest, FormPills, OddButton, ProbBar, SourceTag } from './ui';

export function MatchSheet({
  match,
  isSelected,
  onPick,
  onClose,
  unconfirmed,
}: {
  match: Match;
  isSelected: (market: MarketKey) => boolean;
  onPick: (market: MarketKey) => void;
  onClose: () => void;
  /** Odds come from a feed that has not confirmed for a while. */
  unconfirmed?: boolean;
}) {
  const mk = buildMarkets(match);
  const live = match.state === 'in';
  const post = match.state === 'post';
  const goals = (match.home.score ?? 0) + (match.away.score ?? 0);

  const [table, setTable] = useState<Map<string, Standing> | null>(null);
  const [events, setEvents] = useState<MatchEvent[]>([]);

  const kickoff = new Date(match.kickoff || Date.now());
  const season = kickoff.getUTCMonth() >= 6 ? kickoff.getUTCFullYear() : kickoff.getUTCFullYear() - 1;

  useEffect(() => {
    let alive = true;
    setTable(null);
    fetchStandings(match.league, season)
      .then((data) => {
        if (alive) setTable(data);
      })
      .catch(() => {
        /* standings are a nice-to-have */
      });
    return () => {
      alive = false;
    };
  }, [match.league, season]);

  useEffect(() => {
    if (match.state === 'pre') {
      setEvents([]);
      return undefined;
    }
    let alive = true;
    fetchMatchEvents(match)
      .then((list) => {
        if (alive) setEvents(list);
      })
      .catch(() => {
        /* the timeline is optional */
      });
    return () => {
      alive = false;
    };
  }, [match]);

  const homeRow = table ? standingFor(table, match.home) : null;
  const awayRow = table ? standingFor(table, match.away) : null;

  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="backdrop" onClick={onClose} />
      <div className="sheet">
        <div className="grab" />
        <div className="sheet-head">
          <div>
            <div className="kicker">{leagueLabel(match)}</div>
            <div className="kicker" style={{ marginTop: 4, color: '#5f6d7a' }}>
              {match.venue ?? 'Estádio'}
            </div>
          </div>
          <button type="button" className="x-btn" onClick={onClose} aria-label="Fechar">
            <IconClose />
          </button>
        </div>

        <div className="sheet-score">
          <div className="sheet-score__side">
            <Crest team={match.home} size={40} />
            <span>{match.home.short}</span>
            <FormPills form={match.home.form} />
            {homeRow && (
              <small className="row-pos">
                {homeRow.rank}.º{homeRow.points !== null ? ` · ${homeRow.points} pts` : ''}
              </small>
            )}
          </div>
          <div className="sheet-score__mid">
            {match.postponed
              ? '—'
              : post || live
                ? `${match.home.score ?? 0}–${match.away.score ?? 0}`
                : timeOfDay(match.kickoff)}
            <small>
              {match.postponed
                ? 'ADIADO'
                : live
                  ? match.clockText || `${match.minute}'`
                  : post
                    ? 'FINAL'
                    : kickoffRelative(match.kickoff)}
            </small>
          </div>
          <div className="sheet-score__side">
            <Crest team={match.away} size={40} />
            <span>{match.away.short}</span>
            <FormPills form={match.away.form} />
            {awayRow && (
              <small className="row-pos">
                {awayRow.rank}.º{awayRow.points !== null ? ` · ${awayRow.points} pts` : ''}
              </small>
            )}
          </div>
        </div>

        {mk.probs && (
          <div style={{ marginTop: 12 }}>
            <ProbBar probs={mk.probs} showLegend />
          </div>
        )}

        <div className="meta-grid">
          <div className="meta">
            <b>{live ? match.clockText || `${match.minute}'` : post ? 'FT' : timeOfDay(match.kickoff)}</b>
            <span>{live ? 'Ao minuto' : post ? 'Final' : 'Início'}</span>
          </div>
          <div className="meta">
            <b>{live || post ? goals : '—'}</b>
            <span>{goals === 1 ? 'Golo' : 'Golos'}</span>
          </div>
          <div className="meta">
            <b>{mk.over25 !== null ? '2,5' : '—'}</b>
            <span>Linha</span>
          </div>
        </div>

        {unconfirmed && !post && <p className="odds-unco">{UNCONFIRMED_ODDS_TAG}</p>}

        {events.length > 0 && (
          <div className="evts">
            <div className="mkts-label">
              <span>Eventos</span>
            </div>
            {events.map((ev) => (
              <div className={`evt ${ev.kind}`} key={ev.id}>
                <b>{ev.minute}</b>
                <i />
                <span>{ev.text}</span>
              </div>
            ))}
          </div>
        )}

        {MARKET_GROUPS.map((group) => {
          const tag = group.source === 'oneXtwo' ? mk.oneXtwo : group.source === 'totals' ? mk.totals : null;
          return (
            <div key={group.title}>
              <div className="mkts-label">
                <span>
                  {group.title}
                  {group.sub ? ` · ${group.sub}` : ''}
                </span>
                <SourceTag tag={tag} />
              </div>
              <div className={`mkts ${group.keys.length === 3 ? 'three' : 'two'}`}>
                {group.keys.map((market) => (
                  <OddButton
                    key={market}
                    label={marketShort(market)}
                    value={mk[market]}
                    selected={isSelected(market)}
                    disabled={mk[market] === null || post || !mk.accepting}
                    onPick={() => onPick(market)}
                    edge={mk.value[market] ?? null}
                    unconfirmed={unconfirmed}
                    big
                  />
                ))}
              </div>
            </div>
          );
        })}

        {mk.closedReason && <p className="note">{mk.closedReason}.</p>}

        <p className="note">
          {live ? (
            <>
              <b>Odds ao vivo</b> calculadas a cada atualização a partir das expectativas do mercado
              pré-jogo (DraftKings via ESPN), do resultado atual e do tempo de jogo.
            </>
          ) : (
            <>
              <b>1X2</b> e <b>golos</b> reais do mercado (DraftKings via ESPN). Dupla chance, ambas
              marcam, handicap e golos por equipa são derivados desses preços com um modelo de Poisson.
            </>
          )}
        </p>
      </div>
    </div>
  );
}
