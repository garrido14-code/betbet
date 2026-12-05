import type { ReactNode } from 'react';
import { buildMarkets } from '../lib/espn';
import { oddText } from '../lib/format';
import { tickerIdle, tickerTrack } from '../lib/filters';
import type { DayView } from '../lib/filters';
import type { Match } from '../lib/types';

export function Ticker({ matches, view }: { matches: Match[]; view: DayView }) {
  const live = matches.filter((m) => m.state === 'in');
  const upcoming = matches
    .filter((m) => m.state === 'pre' && m.raw)
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))
    .slice(0, 14);

  const items: Array<{ key: string; node: ReactNode }> = [];

  for (const m of live.slice(0, 10)) {
    items.push({
      key: `l-${m.id}`,
      node: (
        <>
          <i className="ticker__dot" />
          <b>{m.home.abbr}</b>
          <b className="up">
            {m.home.score ?? 0}–{m.away.score ?? 0}
          </b>
          <b>{m.away.abbr}</b>
          <span>{m.clockText || `${m.minute}'`}</span>
        </>
      ),
    });
  }

  for (const m of upcoming) {
    const mk = buildMarkets(m);
    items.push({
      key: `p-${m.id}`,
      node: (
        <>
          <span>{m.leagueAbbr}</span>
          <b>
            {m.home.abbr}–{m.away.abbr}
          </b>
          <span className="up">{oddText(mk.home)}</span>
          <span>{oddText(mk.draw)}</span>
          <span className="down">{oddText(mk.away)}</span>
          <span>+2,5 {oddText(mk.over25)}</span>
        </>
      ),
    });
  }

  if (items.length === 0) {
    items.push({
      key: 'idle',
      node: (
        <>
          <i className="ticker__dot" />
          <b>BETBET</b>
          <span>{tickerIdle(view, matches.length)}</span>
        </>
      ),
    });
  }

  // A day with a couple of fixtures repeats them until a pass fills the bar;
  // a strip with nothing to scroll stands still and is read once.
  const { copies, seconds } = tickerTrack(items.length);
  const half =
    copies > 1
      ? Array.from({ length: copies }, (_, c) => items.map((i) => ({ ...i, key: `${i.key}-c${c}` }))).flat()
      : items;
  const doubled =
    copies === 0 ? half : [...half, ...half.map((i) => ({ ...i, key: `${i.key}-dup` }))];

  return (
    <div className={`ticker${copies === 0 ? ' ticker--still' : ''}`} aria-hidden="true">
      <div
        className="ticker__track"
        style={copies === 0 ? undefined : { animationDuration: `${seconds}s` }}
      >
        {doubled.map((item) => (
          <span className="ticker__item" key={item.key}>
            {item.node}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The bar without its content.
 *
 * The strip only exists on the games page; the other tabs get this same bar,
 * held empty, so the content below starts at the same height and nothing jumps
 * when the player changes tab.
 */
export function TickerGap() {
  return (
    <div className="ticker ticker--gap" aria-hidden="true">
      <div className="ticker__track">
        <span className="ticker__item">&nbsp;</span>
      </div>
    </div>
  );
}
