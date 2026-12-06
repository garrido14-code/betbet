import { buildMarkets, leagueLabel, marketShort } from '../lib/espn';
import { kickoffRelative, timeOfDay } from '../lib/format';
import type { MarketKey, Match } from '../lib/types';
import { UNCONFIRMED_ODDS_TAG } from '../lib/freshness';
import { Crest, OddButton } from './ui';

interface Props {
  match: Match;
  isSelected: (market: MarketKey) => boolean;
  onPick: (match: Match, market: MarketKey) => void;
  onOpen: (id: string) => void;
  /** Odds come from a feed that has not confirmed for a while. */
  unconfirmed?: boolean;
  /** The live screen: a match being played shows its score and clock there. */
  liveDetail?: boolean;
}

function TeamRow({ match, side, score = true }: { match: Match; side: 'home' | 'away'; score?: boolean }) {
  const team = match[side];
  const other = side === 'home' ? match.away : match.home;
  const showScore = score && match.state !== 'pre' && !match.postponed;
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

export function MatchCard({ match, isSelected, onPick, onOpen, unconfirmed, liveDetail }: Props) {
  const mk = buildMarkets(match);
  const live = match.state === 'in';
  const post = match.state === 'post';
  const hasAny = mk.home !== null || mk.over25 !== null;
  const closed = (market: MarketKey) => post || !mk.accepting || mk[market] === null;

  return (
    <article
      className={`match ${live ? 'is-live' : ''}`}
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
        {post && !live && <span className="chip-ft">{match.detail || 'FT'}</span>}
        {live && liveDetail && (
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
        <TeamRow match={match} side="home" score={!live || liveDetail} />
        <TeamRow match={match} side="away" score={!live || liveDetail} />
      </div>

      {/* On the games list a match being played says only that; the live screen
          asks for it, and there the score and clock are the point. */}
      {live && !liveDetail && <p className="m-live">Jogo a decorrer.</p>}

      {!live && !mk.accepting && !post && <p className="odds-unco">{mk.closedReason}.</p>}

      {!live && unconfirmed && !post && <p className="odds-unco">{UNCONFIRMED_ODDS_TAG}</p>}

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
            {post ? 'Jogo terminado.' : 'Sem mercado disponível para este jogo.'}
          </p>
        ))}
    </article>
  );
}
