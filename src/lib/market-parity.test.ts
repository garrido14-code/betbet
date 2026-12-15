import { describe, expect, it } from 'vitest';
import { buildMarkets as jsBuildMarkets, parseEvent as jsParseEvent } from '../../shared/market.js';
import { buildMarkets, parseEvent } from './espn';
import { LEAGUES } from './leagues';

// The worker prices a cash-out with shared/market.js; the app still prices its
// own screens with src/lib/espn.ts. Both must read the same board the same way,
// or a quote would differ from the value the player saw.
const NOW = Date.parse('2026-12-23T10:00:00Z');
const KICKOFF = new Date(NOW + 60 * 60 * 1000).toISOString();
const league = LEAGUES.find((l) => l.slug === 'por.1') ?? LEAGUES[0];

function event(state: 'pre' | 'in' | 'post', home = 0, away = 0) {
  return {
    id: '401',
    date: KICKOFF,
    status: {
      clock: state === 'in' ? 1800 : 0,
      displayClock: state === 'in' ? "30'" : "0'",
      period: state === 'in' ? 1 : state === 'post' ? 2 : 0,
      type: { state, completed: state === 'post', detail: state === 'in' ? '1H' : '' },
    },
    competitions: [
      {
        competitors: [
          { homeAway: 'home', score: String(home), team: { displayName: 'A', abbreviation: 'A' } },
          { homeAway: 'away', score: String(away), team: { displayName: 'B', abbreviation: 'B' } },
        ],
        odds: [
          {
            moneyline: {
              home: { close: { odds: '+100' } },
              draw: { close: { odds: '+220' } },
              away: { close: { odds: '+260' } },
            },
            total: {
              over: { close: { odds: '-110', line: '2.5' } },
              under: { close: { odds: '-110', line: '2.5' } },
            },
            provider: { name: 'ESPN' },
          },
        ],
      },
    ],
  };
}

describe('shared market model', () => {
  it.each([
    ['pre', 0, 0],
    ['in', 1, 0],
    ['post', 2, 0],
  ] as const)('reads a %s board exactly like the app', (state, home, away) => {
    const raw = event(state, home, away);
    const jsMatch = jsParseEvent(raw, league);
    const tsMatch = parseEvent(raw, league);
    expect(jsMatch).toEqual(tsMatch);
    expect(tsMatch).not.toBeNull();
    expect(jsBuildMarkets(jsMatch, NOW)).toEqual(buildMarkets(tsMatch!, NOW));
  });
});
