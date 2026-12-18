import { buildMarkets, leagueLabel, marketShort, unplayedLabel } from '../lib/espn';
import { t } from '../lib/i18n';
import { kickoffRelative, timeOfDay } from '../lib/format';
import type { MarketKey, Match } from '../lib/types';
import type { Bet } from '../lib/wallet';
import { betLine } from '../lib/cardbet';
import { UNCONFIRMED_ODDS_TAG } from '../lib/freshness';
import { Crest, OddButton } from './ui';

interface Props {
  match: Match;
  isSelected: (market: MarketKey) => boolean;
  onPick: (match: Match, market: MarketKey) => void;
  onOpen: (id: string) => void;
  /** Odds come from a feed that has not confirmed for a while. */
  unconfirmed?: boolean;
  /** Set for a few seconds when this match scored since the last update. */
  goal?: string | null;
  /** The player's own tickets on this match, newest first. */
  bets?: Bet[];
  /** Opening one shows its receipt instead of the match sheet. */
  onOpenBet?: (bet: Bet) => void;
  /** People holding an open ticket here, once there are enough to be a crowd. */
  people?: number;
}

function TeamRow({ match, side }: { match: Match; side: 'home' | 'away' }) {
  const team = match[side];
  const other = side === 'home' ? match.away : match.home;
  // A match being played only reaches a card on the live screen, so its result
  // always belongs there; a fixture still to start has no result to show.
  const showScore = match.state !== 'pre' && !match.postponed;
  const cls =
    showScore && team.score !== null && other.score !== null
      ? team.score > other.score
        ? 'win'
        : team.score < other.score
          ? 'lose'
          : ''
      : '';
  return (
    <div className={`team ${cls}`}>
      <Crest team={team} />
      <span className="team__n">{team.short}</span>
      {showScore && <span className="team__s">{team.score ?? 0}</span>}
    </div>
  );
}

export function MatchCard({
  match,
  isSelected,
  onPick,
  onOpen,
  unconfirmed,
  goal,
  bets,
  onOpenBet,
  people,
}: Props) {
  const mk = buildMarkets(match);
  const live = match.state === 'in';
  const post = match.state === 'post';
  const hasAny = mk.home !== null || mk.over25 !== null;
  const closed = (market: MarketKey) => post || !mk.accepting || mk[market] === null;

  return (
    <article
      className={`match ${live ? 'is-live' : ''} ${goal ? 'is-goal' : ''}`}
      onClick={() => onOpen(match.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen(match.id);
      }}
    >
      <div className="m-top">
        <span className="lg">{leagueLabel(match)}</span>
        <span className="grow" />
        {post && !live && (
          <span className="chip-ft">
            {match.postponed ? t(unplayedLabel(match.detail)) : match.detail || 'FT'}
          </span>
        )}
        {goal && (
          <span className="chip-goal" role="status" aria-live="polite">
            {goal}
          </span>
        )}
        {/* The badge already names the minute: a second clock beside it repeats
            the same `45'+4'` and reads as two different things. */}
        {live && !goal && (
          <span className="chip-live">
            <i className="dot" />
            {match.clockText || `${match.minute}'`}
          </span>
        )}
        {!live && !post && (
          <span className="chip-time">
            {timeOfDay(match.kickoff)} · {kickoffRelative(match.kickoff)}
          </span>
        )}
      </div>

      <div className="m-teams">
        <TeamRow match={match} side="home" />
        <TeamRow match={match} side="away" />
      </div>

      {!live && !mk.accepting && !post && <p className="odds-unco">{t(mk.closedReason ?? '')}.</p>}

      {!live && unconfirmed && !post && <p className="odds-unco">{t(UNCONFIRMED_ODDS_TAG)}</p>}

      {!live &&
        (hasAny ? (
          <div className="mkts">
            {(['home', 'draw', 'away', 'over25', 'under25'] as MarketKey[]).map((market) => (
              <OddButton
                key={market}
                label={marketShort(market)}
                value={mk[market]}
                selected={isSelected(market)}
                disabled={closed(market)}
                onPick={() => onPick(match, market)}
                unconfirmed={unconfirmed}
              />
            ))}
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 4 }}>
            {match.postponed
              ? t('Este jogo não se realizou.')
              : post
                ? t('Jogo terminado.')
                : t('Sem mercado disponível para este jogo.')}
          </p>
        ))}

      {(bets?.length || people) && (
        <div className="m-mine">
          {bets?.map((bet) => {
            const line = betLine(bet);
            return (
              <button
                key={bet.id}
                type="button"
                className="m-mine__row"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenBet?.(bet);
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <span className="m-mine__label">{line.label}</span>
                <span className="m-mine__money">{line.money}</span>
              </button>
            );
          })}
          {people ? (
            <p className="m-mine__people">{t('{n} pessoas com aposta em aberto', { n: people })}</p>
          ) : null}
        </div>
      )}
    </article>
  );
}
