import { beforeEach, describe, expect, it } from 'vitest';
import { buildMarkets, parseEvent } from '../src/lib/espn';
import {
  ODDS_LEAGUES,
  american,
  fetchOddsBoard,
  matchOdds,
  overlap,
  quotedOdds,
  tokens,
} from './oddssafari.js';
import { PORTUGAL_LEAGUES, fetchPortugalEvents, resetPortugalCache } from './portugal.js';

const ok = (body) => ({ ok: true, json: async () => body });
const decimal = (value) => (value > 0 ? 1 + value / 100 : 1 - 100 / value);

const LEAGUE = PORTUGAL_LEAGUES[0];

function calendar(overrides = {}) {
  return {
    fixtureCode: '21408',
    matchweekNumber: 14,
    matchDate: '2026-12-12T14:00:00Z',
    fixtureStateTypeId: 0,
    fixtureSubStateTypeId: 0,
    homeTeam: { name: 'Futebol Clube de Penafiel, SAD', fullName: 'Futebol Clube de Penafiel, SAD' },
    awayTeam: { name: 'Leixões Sport Clube - Futebol, SAD', fullName: 'Leixões Sport Clube - Futebol, SAD' },
    ...overrides,
  };
}

const MONEYLINE = {
  EventsGroupDate: {
    '2026-12-12': {
      Events: [
        {
          EventID: 29680155,
          EventDate: '2026-12-12 14:00:00',
          EventParticipant1_Name: 'Penafiel',
          EventParticipant2_Name: 'Leixoes',
          Bets: [
            { Outcome: '1', Quote: 2.55, NumOfBookmakers: 7 },
            { Outcome: 'X', Quote: 3.25, NumOfBookmakers: 7 },
            { Outcome: '2', Quote: 2.7, NumOfBookmakers: 7 },
          ],
        },
      ],
    },
  },
};

const TOTALS = {
  EventsGroupDate: {
    '2026-12-12': {
      Events: [
        {
          EventID: 29680155,
          EventDate: '2026-12-12 14:00:00',
          EventParticipant1_Name: 'Penafiel',
          EventParticipant2_Name: 'Leixoes',
          ParamName: '2.5',
          Bets: [
            { Outcome: 'O', Quote: 1.8, NumOfBookmakers: 6 },
            { Outcome: 'U', Quote: 2, NumOfBookmakers: 6 },
          ],
        },
      ],
    },
  },
};

/** Both providers of a Portuguese day, answering as the real ones do. */
function providers({ odds = true } = {}) {
  const calls = [];
  const impl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/v2/competition/standings')) return ok({ standingsTable: [] });
    if (href.includes('/v1/calendar/matches/month/')) {
      const competition = new URL(href).searchParams.get('competition');
      return ok([{ date: '2026-12-12', fixtures: competition === 'ligaportugalmeusuper' ? [calendar()] : [] }]);
    }
    if (href.includes('MarketTypeID=101')) {
      if (!odds) throw new Error('OddSafari indisponível');
      return ok(MONEYLINE);
    }
    if (href.includes('MarketTypeID=103')) {
      if (!odds) throw new Error('OddSafari indisponível');
      return ok(TOTALS);
    }
    throw new Error(`pedido inesperado: ${href}`);
  };
  return { calls, impl };
}

beforeEach(() => {
  resetPortugalCache();
});

describe('american', () => {
  it('turns a decimal average into the American number the app stores', () => {
    expect(american(2.55)).toBe(155);
    expect(american(1.9)).toBe(-111);
    expect(american(2)).toBe(100);
  });

  it('refuses a price it cannot hold', () => {
    expect(american(1)).toBeNull();
    expect(american(0.5)).toBeNull();
    expect(american('x')).toBeNull();
  });
});

describe('name matching', () => {
  it('ignores the words the calendar adds and the ones it drops', () => {
    expect([...tokens('Futebol Clube de Penafiel, SAD')]).toEqual(['penafiel']);
    expect([...tokens('Sporting Lisbon B')]).toEqual(['sporting', 'lisbon', 'b']);
  });

  it('counts a reserve side by its own words', () => {
    const calendarNames = tokens('Sporting Clube de Portugal - B');
    expect(overlap(calendarNames, tokens('Sporting Lisbon B'))).toBe(2);
    expect(overlap(calendarNames, tokens('Benfica B'))).toBe(1);
  });
});

describe('fetchOddsBoard', () => {
  it('merges the 1X2 and the goals line of one fixture', async () => {
    const { impl } = providers();
    const board = await fetchOddsBoard(impl, ODDS_LEAGUES['por.2']);

    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject({
      id: '29680155',
      home: 'Penafiel',
      away: 'Leixoes',
      oneXtwo: { home: 2.55, draw: 3.25, away: 2.7 },
      total: { over: 1.8, under: 2 },
      books: 7,
    });
  });

  it('keeps the quarter lines out of the 2.5 market', async () => {
    const { impl } = providers();
    const withExtras = async (url) => {
      if (!String(url).includes('MarketTypeID=103')) return impl(url);
      return ok({
        EventsGroupDate: {
          '2026-12-12': {
            Events: [
              ...TOTALS.EventsGroupDate['2026-12-12'].Events,
              {
                EventID: 29680155,
                ParamName: '2.25',
                Bets: [
                  { Outcome: 'O', Quote: 1.95, NumOfBookmakers: 3 },
                  { Outcome: 'U', Quote: 1.85, NumOfBookmakers: 3 },
                ],
              },
            ],
          },
        },
      });
    };
    const board = await fetchOddsBoard(withExtras, ODDS_LEAGUES['por.2']);

    expect(board[0].total).toEqual({ over: 1.8, under: 2 });
  });

  it('still answers when only one of the two markets comes back', async () => {
    const { impl } = providers();
    const totalsDown = async (url) => {
      if (String(url).includes('MarketTypeID=103')) throw new Error('sem linha');
      return impl(url);
    };
    const board = await fetchOddsBoard(totalsDown, ODDS_LEAGUES['por.2']);

    expect(board[0].oneXtwo).not.toBeNull();
    expect(board[0].total).toBeNull();
  });

  it('throws when both markets are down, so the caller falls back', async () => {
    const { impl } = providers({ odds: false });
    await expect(fetchOddsBoard(impl, ODDS_LEAGUES['por.2'])).rejects.toThrow();
  });
});

describe('matchOdds', () => {
  const board = [
    {
      id: '1',
      home: 'Penafiel',
      away: 'Leixoes',
      at: Date.parse('2026-12-12T14:00:00Z'),
      oneXtwo: { home: 2.55, draw: 3.25, away: 2.7 },
      total: { over: 1.8, under: 2 },
      books: 7,
    },
    {
      id: '2',
      home: 'Benfica B',
      away: 'Lusitania FC',
      at: Date.parse('2026-12-06T18:00:00Z'),
      oneXtwo: { home: 1.5, draw: 3.9, away: 5.2 },
      total: { over: 1.7, under: 2.1 },
      books: 9,
    },
  ];

  it('joins the calendar name to the provider name', () => {
    const entry = matchOdds(
      board,
      'Futebol Clube de Penafiel, SAD',
      'Leixões Sport Clube - Futebol, SAD',
      '2026-12-12T14:00:00Z',
    );
    expect(entry?.id).toBe('1');
  });

  it('does not take another club that shares a letter', () => {
    const entry = matchOdds(board, 'Sporting Clube de Portugal - B', 'Académica', '2026-12-13T11:00:00Z');
    expect(entry).toBeNull();
  });

  it('refuses a fixture the provider lists weeks away', () => {
    const entry = matchOdds(board, 'Penafiel', 'Leixoes', '2027-02-02T14:00:00Z');
    expect(entry).toBeNull();
  });
});

describe('quotedOdds', () => {
  it('writes the three-way and the 2.5 line the app reads', () => {
    const odds = quotedOdds({
      oneXtwo: { home: 2.55, draw: 3.25, away: 2.7 },
      total: { over: 1.8, under: 2 },
      books: 7,
    });

    expect(odds.moneyline.home.close.odds).toBe(155);
    expect(odds.moneyline.draw.close.odds).toBe(225);
    expect(odds.moneyline.away.close.odds).toBe(170);
    expect(odds.total.over.close).toEqual({ odds: -125, line: 2.5 });
    expect(odds.total.under.close).toEqual({ odds: 100, line: 2.5 });
    expect(odds.provider.name).toBe('CASAS');
  });

  it('leaves the total out when the line is missing, so the app derives it', () => {
    const odds = quotedOdds({ oneXtwo: { home: 2, draw: 3.4, away: 3.8 }, total: null, books: 4 });
    expect(odds.total).toBeUndefined();
  });

  it('has nothing to say about a row with no three-way', () => {
    expect(quotedOdds({ oneXtwo: null, total: { over: 1.9, under: 1.9 }, books: 2 })).toBeNull();
  });
});

describe('the Portuguese feed with real odds', () => {
  it('prices a Liga Portugal 2 fixture from the bookmakers', async () => {
    const { impl, calls } = providers();
    const events = await fetchPortugalEvents(impl, LEAGUE, '20261212', Date.parse('2026-12-12T10:00:00Z'));
    const match = parseEvent(events[0], LEAGUE);
    const markets = buildMarkets(match, Date.parse('2026-12-12T10:00:00Z'));

    expect(match.raw.provider).toBe('CASAS');
    expect(match.raw.home).toBeCloseTo(2.55, 2);
    expect(match.raw.draw).toBeCloseTo(3.25, 2);
    expect(match.raw.away).toBeCloseTo(2.7, 2);
    expect(match.raw.over).toBeCloseTo(1.8, 2);
    expect(match.raw.totalLine).toBe(2.5);
    expect(markets.oneXtwo).toBe('REAL');
    expect(markets.totals).toBe('REAL');
    // O board da Liga 2 é pedido uma vez: a calibração reusa-o e só acrescenta
    // o da Primeira, cujos preços passam a ser amostras da jornada.
    const boards = calls.filter((href) => href.includes('oddssafari'));
    expect(boards.filter((href) => href.includes('LeagueID=894'))).toHaveLength(2);
    expect(boards.filter((href) => href.includes('LeagueID=771'))).toHaveLength(2);
  });

  it('prices with the model, and says so, when the provider is down', async () => {
    const { impl } = providers({ odds: false });
    const events = await fetchPortugalEvents(impl, LEAGUE, '20261212', Date.parse('2026-12-12T10:00:00Z'));
    const match = parseEvent(events[0], LEAGUE);
    const markets = buildMarkets(match, Date.parse('2026-12-12T10:00:00Z'));

    expect(match.raw.provider).toBe('MODELO');
    expect(markets.oneXtwo).toBe('DERIVADO');
    expect(markets.totals).toBe('DERIVADO');
    expect(markets.accepting).toBe(true);
  });

  it('asks for no price once the match is in play', async () => {
    const { impl, calls } = providers();
    const live = async (url) => {
      if (!String(url).includes('/v1/calendar/matches/month/')) return impl(url);
      return ok([{ date: '2026-12-12', fixtures: [calendar({ fixtureStateTypeId: 3, fixtureSubStateTypeId: 4 })] }]);
    };
    await fetchPortugalEvents(live, LEAGUE, '20261212', Date.parse('2026-12-12T14:30:00Z'));

    expect(calls.filter((href) => href.includes('oddssafari'))).toHaveLength(0);
  });

  it('serves the Taça da Liga from the model: it has no league page', async () => {
    const { impl, calls } = providers();
    const cup = PORTUGAL_LEAGUES[1];
    const withCup = async (url) => {
      if (!String(url).includes('/v1/calendar/matches/month/')) return impl(url);
      const competition = new URL(url).searchParams.get('competition');
      return ok([{ date: '2026-12-12', fixtures: competition === 'allianzcup' ? [calendar()] : [] }]);
    };
    const events = await fetchPortugalEvents(withCup, cup, '20261212', Date.parse('2026-12-12T10:00:00Z'));
    const match = parseEvent(events[0], cup);

    expect(ODDS_LEAGUES[cup.slug]).toBeUndefined();
    expect(match.raw.provider).toBe('MODELO');
    expect(match.raw.totalLine).toBe(2.5);
    // No league page for the cup itself; the calls are the two Portuguese
    // boards the model is calibrated against.
    const asked = calls.filter((href) => href.includes('get_league_page_market_type_markets'));
    expect(asked.every((href) => /LeagueID=(894|771)\b/.test(href))).toBe(true);
  });
});

describe('a fixture nobody has priced yet', () => {
  it('travels with no odds instead of a guess', async () => {
    const { impl } = providers();
    const other = async (url) => {
      if (!String(url).includes('/v1/calendar/matches/month/')) return impl(url);
      return ok([{ date: '2027-02-02', fixtures: [calendar({ matchDate: '2027-02-02T18:00:00Z' })] }]);
    };
    const events = await fetchPortugalEvents(other, LEAGUE, '20270202', Date.parse('2027-02-02T10:00:00Z'));
    const match = parseEvent(events[0], LEAGUE);

    expect(events[0].competitions[0].odds).toEqual([]);
    expect(match.raw).toBeNull();
  });

  it('keeps the model object for a match already being played', async () => {
    const { impl } = providers();
    const live = async (url) => {
      if (!String(url).includes('/v1/calendar/matches/month/')) return impl(url);
      return ok([{ date: '2026-12-12', fixtures: [calendar({ fixtureStateTypeId: 3, fixtureSubStateTypeId: 4 })] }]);
    };
    const events = await fetchPortugalEvents(live, LEAGUE, '20261212', Date.parse('2026-12-12T14:30:00Z'));
    const match = parseEvent(events[0], LEAGUE);

    expect(match.raw?.provider).toBe('MODELO');
  });
});
