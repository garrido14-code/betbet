import type { ReactNode } from 'react';
import { buildMarkets } from '../lib/espn';
import { oddText } from '../lib/format';
import { tickerIdle } from '../lib/filters';import type { DayView } from '../lib/filters';import type { Match } from '../lib/types';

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
          <span>{tickerIdle(view, matches.length > 0 && matches.every((m) => m.state === 'post'))}</span>
        </>
      ),
    });
  }

  const doubled = [...items, ...items.map((i) => ({ ...i, key: `${i.key}-dup` }))];

  return (
    <div className="ticker" aria-hidden="true">
      <div className="ticker__track">
        {doubled.map((item) => (
          <span className="ticker__item" key={item.key}>
            {item.node}
          </span>
        ))}
      </div>
    </div>
  );
}
