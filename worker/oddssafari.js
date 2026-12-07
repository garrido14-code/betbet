/**
 * Real bookmaker odds for the Portuguese competitions.
 *
 * The Liga Portugal calendar carries no prices, so the Worker used to guess
 * them with a Poisson model over a league table it could not always match to
 * the fixtures. The guesses were sometimes plainly wrong — a side priced at
 * 12.88 while the market had it at 1.90.
 *
 * OddSafari publishes, without a key, the average price of the bookmakers it
 * tracks, and its pages read their data from plain JSON endpoints. Two calls
 * cover a whole round: one for the 1X2 (`MarketTypeID=101`) and one for the
 * goals line (`MarketTypeID=103`, `ParamID=3` is the 2.5 line). Each quote
 * comes with the number of houses behind it, so the screen can say how solid
 * the price is.
 *
 * The app's contract wants American odds, so the decimal averages are
 * converted here. Nothing in this module throws into the feed: a lookup that
 * fails leaves the model prices in place, exactly as before.
 */

const BASE = 'https://www.oddssafari.com/api';
/** Full time. The provider also quotes halves, which the app does not price. */
const SCOPE_FULL_TIME = 103;
const MARKET_1X2 = 101;
const MARKET_TOTALS = 103;
/** ParamID 3 is the 2.5 goal line: the only total the app offers. */
const LINE_2_5 = 3;
export const TOTAL_LINE = 2.5;

/** The competitions with a league page on the provider. */
export const ODDS_LEAGUES = { 'por.2': 894 };

const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

/** Decimal odds as the American number the app stores. */
export function american(decimal) {
  const value = Number(decimal);
  if (!Number.isFinite(value) || value <= 1) return null;
  if (value >= 2) return Math.round((value - 1) * 100);
  return Math.round(-100 / (value - 1));
}

const quote = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 1 ? number : null;
};

// ------------------------------------------------------------ name matching

/**
 * Words that say nothing about which club it is. The official calendar calls
 * a team "Futebol Clube de Penafiel, SAD" where the odds provider writes
 * "Penafiel", so the matching happens on the tokens that survive this list.
 */
const NOISE = new Set([
  'clube',
  'futebol',
  'sad',
  'sa',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'e',
  'fc',
  'cd',
  'cf',
  'ud',
  'sc',
  'gd',
  'grupo',
  'desportivo',
  'sociedade',
  'anonima',
  'sport',
  'fpf',
]);

export function tokens(name) {
  const out = new Set();
  const text = String(name ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  for (const word of text.split(/[^a-z0-9]+/)) {
    if (!word) continue;
    if (word.length < 2) {
      // A lone "B" is how both sources write a reserve side.
      if (word === 'b') out.add(word);
      continue;
    }
    if (NOISE.has(word)) continue;
    out.add(word);
  }
  return out;
}

const alike = (left, right) =>
  left === right ||
  (left.length >= 4 && right.length >= 4 && (left.startsWith(right) || right.startsWith(left)));

/** How many of the first name's meaningful words the second one also has. */
export function overlap(left, right) {
  let score = 0;
  for (const word of left) {
    for (const other of right) {
      if (alike(word, other)) {
        score += 1;
        break;
      }
    }
  }
  return score;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const when = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(' ', 'T')}Z`
    : text;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

// ------------------------------------------------------------- the provider

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`OddSafari ${res.status}`);
  return res.json();
}

/** The events of one market on a league page, flat across the grouped dates. */
async function marketEvents(fetchImpl, leagueId, marketTypeId, paramId) {
  const url =
    `${BASE}/get_league_page_market_type_markets?LeagueID=${leagueId}` +
    `&MarketTypeID=${marketTypeId}&ScopeID=${SCOPE_FULL_TIME}&ParamID=${paramId}&Lang=en`;
  const json = await getJson(fetchImpl, url);
  const groups = json?.EventsGroupDate;
  if (!groups || typeof groups !== 'object') return [];
  return Object.values(groups).flatMap((group) =>
    Array.isArray(group?.Events) ? group.Events : [],
  );
}

const sideOf = (bets, wanted) => {
  const wantedSet = new Set(wanted);
  const found = (Array.isArray(bets) ? bets : []).find((bet) =>
    wantedSet.has(String(bet?.Outcome ?? '').toUpperCase()),
  );
  return found ? quote(found.Quote) : null;
};

const booksOf = (bets) => {
  const values = (Array.isArray(bets) ? bets : [])
    .map((bet) => Number(bet?.NumOfBookmakers))
    .filter((value) => Number.isFinite(value) && value > 0);
  return values.length > 0 ? Math.max(...values) : 0;
};

/**
 * A whole league's prices, one entry per fixture, merged by event id so the
 * 1X2 and the goals line end up on the same row.
 */
export async function fetchOddsBoard(fetchImpl, leagueId) {
  const [moneyline, totals] = await Promise.allSettled([
    marketEvents(fetchImpl, leagueId, MARKET_1X2, 0),
    marketEvents(fetchImpl, leagueId, MARKET_TOTALS, LINE_2_5),
  ]);
  if (moneyline.status === 'rejected' && totals.status === 'rejected') {
    throw moneyline.reason;
  }

  const board = new Map();
  const row = (event) => {
    const id = String(event?.EventID ?? '');
    if (!id) return null;
    if (!board.has(id)) {
      board.set(id, {
        id,
        home: String(event?.EventParticipant1_Name ?? ''),
        away: String(event?.EventParticipant2_Name ?? ''),
        at: when(event?.EventDate),
        oneXtwo: null,
        total: null,
        books: 0,
      });
    }
    return board.get(id);
  };

  if (moneyline.status === 'fulfilled') {
    for (const event of moneyline.value) {
      const entry = row(event);
      if (!entry) continue;
      const home = sideOf(event.Bets, ['1', 'Home']);
      const draw = sideOf(event.Bets, ['X', 'Draw']);
      const away = sideOf(event.Bets, ['2', 'Away']);
      if (home === null || draw === null || away === null) continue;
      entry.oneXtwo = { home, draw, away };
      entry.books = Math.max(entry.books, booksOf(event.Bets));
    }
  }

  if (totals.status === 'fulfilled') {
    for (const event of totals.value) {
      if (String(event?.ParamName ?? '') !== TOTAL_LINE.toFixed(1)) continue;
      const entry = row(event);
      if (!entry) continue;
      const over = sideOf(event.Bets, ['O', 'Over', '1']);
      const under = sideOf(event.Bets, ['U', 'Under', '2']);
      if (over === null || under === null) continue;
      entry.total = { over, under };
      entry.books = Math.max(entry.books, booksOf(event.Bets));
    }
  }

  return [...board.values()];
}

/**
 * The board row that belongs to a fixture, by the teams and the day.
 *
 * Names differ between the two sources and nothing joins them by id, so both
 * sides of the fixture must share at least one meaningful word and the dates
 * must be within two days. The best-scoring row wins, so a reserve side that
 * shares a "B" with another club cannot take a match it does not own.
 */
export function matchOdds(board, home, away, kickoff) {
  if (!Array.isArray(board) || board.length === 0) return null;
  const homeTokens = tokens(home);
  const awayTokens = tokens(away);
  const at = when(kickoff);
  let best = null;
  let bestScore = 0;

  for (const entry of board) {
    const homeScore = overlap(homeTokens, tokens(entry.home));
    const awayScore = overlap(awayTokens, tokens(entry.away));
    if (homeScore < 1 || awayScore < 1) continue;
    if (at !== null && entry.at !== null && Math.abs(entry.at - at) > 2 * DAY_MS) continue;
    const sameDay = at !== null && entry.at !== null && Math.abs(entry.at - at) < DAY_MS;
    const score = homeScore + awayScore + (sameDay ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return best;
}

/**
 * A board row cut to the odds object the app reads, or null when the market
 * has nothing for this fixture.
 *
 * Only what is really quoted travels: a row with a 1X2 and no goals line
 * leaves the total out, and the app then derives it from the draw and says so.
 */
export function quotedOdds(entry) {
  if (!entry || !entry.oneXtwo) return null;
  const home = american(entry.oneXtwo.home);
  const draw = american(entry.oneXtwo.draw);
  const away = american(entry.oneXtwo.away);
  if (home === null || draw === null || away === null) return null;

  const odds = {
    moneyline: {
      home: { close: { odds: home } },
      draw: { close: { odds: draw } },
      away: { close: { odds: away } },
    },
    provider: { name: 'CASAS', books: entry.books },
  };

  if (entry.total) {
    const over = american(entry.total.over);
    const under = american(entry.total.under);
    if (over !== null && under !== null) {
      odds.total = {
        over: { close: { odds: over, line: TOTAL_LINE } },
        under: { close: { odds: under, line: TOTAL_LINE } },
      };
    }
  }

  return odds;
}

/** Decimal view of a row, for the tests and for logging. */
export const decimalRow = (entry) =>
  entry
    ? {
        home: round(entry.oneXtwo?.home ?? 0),
        draw: round(entry.oneXtwo?.draw ?? 0),
        away: round(entry.oneXtwo?.away ?? 0),
        over: round(entry.total?.over ?? 0),
        under: round(entry.total?.under ?? 0),
      }
    : null;
