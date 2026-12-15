/**
 * Prices and results shared by the app and the Worker.
 *
 * The app uses these to show markets and the server uses the same rules to
 * price a cash-out, so the value the player accepts is the value the server
 * pays. Plain JavaScript so the Worker loads it with no build step. The app's
 * own copy in src/lib/espn.ts is checked against this file by a parity test.
 */

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const MAX_K = 40;
const LOG_FACT = [0];
for (let i = 1; i <= MAX_K; i += 1) LOG_FACT[i] = LOG_FACT[i - 1] + Math.log(i);

export function pmf(k, lambda) {
  if (k < 0) return 0;
  const l = Math.max(lambda, 1e-9);
  return Math.exp(-l + k * Math.log(l) - LOG_FACT[k]);
}

export function cdf(k, lambda) {
  const kk = clamp(Math.floor(k), 0, MAX_K);
  let sum = 0;
  for (let i = 0; i <= kk; i += 1) sum += pmf(i, lambda);
  return clamp(sum, 0, 1);
}

export function americanToDecimal(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!isFinite(value) || value === 0) return null;
    return value > 0 ? 1 + value / 100 : 1 + 100 / Math.abs(value);
  }
  const raw = String(value).trim().toUpperCase();
  if (!raw) return null;
  if (raw === 'EV' || raw === 'EVEN') return 2;
  const n = Number(raw.replace(/[^0-9.+-]/g, ''));
  if (!isFinite(n) || n === 0) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
}

export const implied = (dec) => (dec && dec > 1 ? 1 / dec : null);

export function normalize(probs) {
  if (probs.some((p) => p === null || !isFinite(p) || p <= 0)) return null;
  const total = probs.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  return probs.map((p) => p / total);
}

export function price(prob, margin) {
  const p = clamp(prob, 0.004, 0.996);
  return clamp(1 / (p * (1 + margin)), 1.01, 60);
}

export function totalFromLine(line, overDec, underDec) {
  const fair = normalize([implied(overDec), implied(underDec)]);
  if (!fair) return null;
  const target = fair[0];
  let lo = 0.15;
  let hi = 9;
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    if (1 - cdf(Math.floor(line), mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function totalFromDraw(drawProb) {
  return clamp(1.55 + 4.4 * drawProb, 2.05, 4.2);
}

export function resultProbs(lh, la) {
  const ph = [];
  const pa = [];
  for (let i = 0; i <= 10; i += 1) {
    ph[i] = pmf(i, lh);
    pa[i] = pmf(i, la);
  }
  let home = 0;
  let draw = 0;
  let away = 0;
  for (let i = 0; i <= 10; i += 1) {
    for (let j = 0; j <= 10; j += 1) {
      const p = ph[i] * pa[j];
      if (i > j) home += p;
      else if (i === j) draw += p;
      else away += p;
    }
  }
  const sum = home + draw + away || 1;
  return { home: home / sum, draw: draw / sum, away: away / sum };
}

export function splitLambdas(total, homeProb) {
  let lo = 0.12;
  let hi = 0.88;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    const p = resultProbs(total * mid, total * (1 - mid)).home;
    if (p < homeProb) lo = mid;
    else hi = mid;
  }
  const share = (lo + hi) / 2;
  return [total * share, total * (1 - share)];
}

export function matchModel(lh, la, gh = 0, ga = 0) {
  const ph = [];
  const pa = [];
  for (let i = 0; i <= 12; i += 1) {
    ph[i] = pmf(i, lh);
    pa[i] = pmf(i, la);
  }
  let home = 0;
  let draw = 0;
  let away = 0;
  let btts = 0;
  let hcpHome = 0;
  let home2 = 0;
  let away2 = 0;
  for (let i = 0; i <= 12; i += 1) {
    for (let j = 0; j <= 12; j += 1) {
      const p = ph[i] * pa[j];
      if (p === 0) continue;
      const h = gh + i;
      const a = ga + j;
      if (h > a) home += p;
      else if (h === a) draw += p;
      else away += p;
      if (h > 0 && a > 0) btts += p;
      if (h - a >= 2) hcpHome += p;
      if (h >= 2) home2 += p;
      if (a >= 2) away2 += p;
    }
  }
  const sum = home + draw + away || 1;
  return {
    oneXtwo: { home: home / sum, draw: draw / sum, away: away / sum },
    btts: btts / sum,
    hcpHome: hcpHome / sum,
    home2: home2 / sum,
    away2: away2 / sum,
  };
}

// ------------------------------------------------------------ the market

const LISBON = 'Europe/Lisbon';
const MARGIN_DERIVED = 0.045;
const MARGIN_LIVE = 0.06;

export function localDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: LISBON,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function pickScore(value) {
  if (typeof value === 'number' && isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value.replace(/[^0-9-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (value && typeof value === 'object') {
    const v = value.value;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTeam(raw) {
  const team = raw?.team ?? {};
  return {
    name: team.displayName ?? team.name ?? 'Equipa',
    short: team.shortDisplayName ?? team.name ?? team.displayName ?? 'Equipa',
    abbr: String(team.abbreviation ?? team.shortDisplayName ?? team.displayName ?? '???')
      .slice(0, 4)
      .toUpperCase(),
    logo: typeof team.logo === 'string' ? team.logo : null,
    score: pickScore(raw?.score),
    form: typeof raw?.form === 'string' ? raw.form : null,
    id: team.id ? String(team.id) : null,
  };
}

function lineValue(line) {
  if (typeof line === 'number' && isFinite(line)) return line;
  if (typeof line === 'string') {
    const n = Number(line.replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseOdds(comp) {
  const list = comp?.odds;
  if (!Array.isArray(list) || list.length === 0) return null;
  const o = list[0];
  if (!o) return null;
  const ml = o.moneyline ?? {};
  const home =
    americanToDecimal(ml.home?.close?.odds ?? ml.home?.open?.odds) ??
    americanToDecimal(o.homeTeamOdds?.moneyLine) ??
    null;
  const away =
    americanToDecimal(ml.away?.close?.odds ?? ml.away?.open?.odds) ??
    americanToDecimal(o.awayTeamOdds?.moneyLine) ??
    null;
  const draw =
    americanToDecimal(ml.draw?.close?.odds ?? ml.draw?.open?.odds) ??
    americanToDecimal(o.drawOdds?.moneyLine) ??
    null;
  const over =
    americanToDecimal(o.total?.over?.close?.odds ?? o.total?.over?.open?.odds) ??
    americanToDecimal(o.overOdds) ??
    null;
  const under =
    americanToDecimal(o.total?.under?.close?.odds ?? o.total?.under?.open?.odds) ??
    americanToDecimal(o.underOdds) ??
    null;
  const totalLine =
    lineValue(o.overUnder) ??
    lineValue(o.total?.over?.close?.line) ??
    lineValue(o.total?.over?.open?.line) ??
    lineValue(o.total?.under?.close?.line) ??
    null;
  if (home === null && away === null && over === null && under === null) return null;
  return {
    home,
    draw,
    away,
    totalLine,
    over,
    under,
    provider: o.provider?.displayName ?? o.provider?.name ?? 'ESPN',
  };
}

const POSTPONED = /POSTPON|CANCEL|ABANDON/i;

function parseState(raw) {
  if (raw?.type?.completed === true) return 'post';
  const state = raw?.type?.state;
  if (state === 'in' || state === 'post') return state;
  return 'pre';
}

export function parseEvent(event, league) {
  const comp = event?.competitions?.[0];
  if (!comp) return null;
  const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
  const homeRaw = competitors.find((c) => c.homeAway === 'home');
  const awayRaw = competitors.find((c) => c.homeAway === 'away');
  if (!homeRaw || !awayRaw) return null;
  const status = event.status ?? comp.status ?? {};
  const state = parseState(status);
  const period = Number(status.period ?? 0);
  const clockSec = Number(status.clock ?? 0);
  const clockMinute = clockSec > 0 ? Math.ceil(clockSec / 60) : 0;
  const displayMinute = Number(String(status.displayClock ?? '').replace(/[^0-9]/g, '')) || 0;
  let minute = 0;
  if (state === 'in') minute = clockMinute > 0 ? clockMinute : displayMinute || period * 45;
  else if (state === 'post') minute = 90;
  minute = clamp(minute, 0, 120);
  const kickoff = event.date ?? comp.date ?? '';
  const clockText =
    state === 'in'
      ? String(status.displayClock ?? `${minute}'`)
      : state === 'post'
        ? String(status.type?.detail ?? 'FT')
        : '';
  const postponed = POSTPONED.test(`${status.type?.name ?? ''} ${status.type?.description ?? ''}`);
  const home = parseTeam(homeRaw);
  const away = parseTeam(awayRaw);
  if (postponed) {
    home.score = null;
    away.score = null;
  }
  return {
    id: String(event.id ?? comp.id),
    league: league.slug,
    leagueName: league.name ?? league.slug,
    leagueAbbr: league.abbr ?? '',
    kickoff,
    day: localDay(kickoff),
    state,
    minute,
    clockText,
    detail: String(status.type?.detail ?? ''),
    postponed,
    home,
    away,
    venue: comp.venue?.fullName ?? null,
    raw: parseOdds(comp),
  };
}

function emptyMarkets() {
  return {
    home: null,
    draw: null,
    away: null,
    over25: null,
    under25: null,
    btts: null,
    bttsNo: null,
    dc1x: null,
    dc12: null,
    dcx2: null,
    hcpHome: null,
    hcpAway: null,
    homeOver15: null,
    awayOver15: null,
  };
}

export function buildMarkets(match, now = Date.now()) {
  const base = {
    ...emptyMarkets(),
    probs: null,
    oneXtwo: null,
    totals: null,
    totalLine: match?.raw?.totalLine ?? null,
    closed: true,
    closedReason: 'Sem mercado',
    accepting: false,
    value: {},
  };
  const raw = match?.raw;
  if (!raw) return base;
  const modelled = raw.provider === 'MODELO';
  if (match.state === 'post') return { ...base, closedReason: 'Jogo terminado' };
  const kickoff = Date.parse(match.kickoff);
  const accepting =
    match.state !== 'in' && !match.postponed && Number.isFinite(kickoff) ? now < kickoff : false;

  const fair = normalize([implied(raw.home), implied(raw.draw), implied(raw.away)]);
  const totalLine = raw.totalLine;
  const marketTotal =
    totalLine !== null && raw.over && raw.under ? totalFromLine(totalLine, raw.over, raw.under) : null;
  const expectedTotal = marketTotal ?? (fair ? totalFromDraw(fair[1]) : 2.65);
  const [lamHome, lamAway] = splitLambdas(clamp(expectedTotal, 1.6, 5), fair ? fair[0] : 0.45);

  if (match.state === 'pre') {
    let over25 = null;
    let under25 = null;
    let totalsTag = null;
    let overP = null;
    if (totalLine === 2.5 && raw.over && raw.under) {
      over25 = raw.over;
      under25 = raw.under;
      const t = normalize([implied(raw.over), implied(raw.under)]);
      overP = t ? t[0] : null;
      totalsTag = 'REAL';
    } else {
      overP = clamp(1 - cdf(2, expectedTotal), 0.01, 0.99);
      over25 = price(overP, MARGIN_DERIVED);
      under25 = price(1 - overP, MARGIN_DERIVED);
      totalsTag = 'DERIVADO';
    }
    const model = matchModel(lamHome, lamAway, 0, 0);
    const d = (p) => price(p, MARGIN_DERIVED);
    const hasOneXtwo = raw.home !== null && raw.away !== null;
    return {
      ...base,
      home: hasOneXtwo ? raw.home : null,
      draw: hasOneXtwo ? raw.draw : null,
      away: hasOneXtwo ? raw.away : null,
      over25,
      under25,
      btts: d(model.btts),
      bttsNo: d(1 - model.btts),
      dc1x: d(model.oneXtwo.home + model.oneXtwo.draw),
      dc12: d(model.oneXtwo.home + model.oneXtwo.away),
      dcx2: d(model.oneXtwo.draw + model.oneXtwo.away),
      hcpHome: d(model.hcpHome),
      hcpAway: d(1 - model.hcpHome),
      homeOver15: d(model.home2),
      awayOver15: d(model.away2),
      probs: fair ? { home: fair[0], draw: fair[1], away: fair[2] } : { ...model.oneXtwo },
      oneXtwo: hasOneXtwo ? (modelled ? 'DERIVADO' : 'REAL') : null,
      totals: modelled ? 'DERIVADO' : totalsTag,
      totalLine,
      closed: false,
      closedReason: accepting ? null : 'Jogo já começou',
      accepting,
      value: {},
    };
  }

  const goalsHome = match.home.score ?? 0;
  const goalsAway = match.away.score ?? 0;
  const lead = goalsHome - goalsAway;
  const goals = goalsHome + goalsAway;
  const minutesLeft = clamp(90 - match.minute, 0, 90);
  const remain = minutesLeft / 90;
  const late = 1 + 0.4 * (1 - remain);
  const chase = 1.15;
  const lh = lamHome * remain * late * (lead < 0 ? chase : 1);
  const la = lamAway * remain * late * (lead > 0 ? chase : 1);
  const model = matchModel(lh, la, goalsHome, goalsAway);
  const probs = model.oneXtwo;
  const totalRemaining = lh + la;
  let over25 = null;
  let under25 = null;
  let closedReason = null;
  if (goals >= 3) {
    closedReason = 'Linha de golos resolvida';
  } else {
    const pOver = clamp(1 - cdf(2 - goals, totalRemaining), 0.005, 0.995);
    over25 = price(pOver, MARGIN_LIVE);
    under25 = price(1 - pOver, MARGIN_LIVE);
  }
  const live = (p) => (p > 0.005 && p < 0.995 ? price(p, MARGIN_LIVE) : null);
  if (!accepting) closedReason = 'Jogo já começou';
  return {
    ...base,
    home: live(probs.home),
    draw: live(probs.draw),
    away: live(probs.away),
    over25,
    under25,
    btts: live(model.btts),
    bttsNo: live(1 - model.btts),
    dc1x: live(probs.home + probs.draw),
    dc12: live(probs.home + probs.away),
    dcx2: live(probs.draw + probs.away),
    hcpHome: live(model.hcpHome),
    hcpAway: live(1 - model.hcpHome),
    homeOver15: live(model.home2),
    awayOver15: live(model.away2),
    probs,
    oneXtwo: 'AO VIVO',
    totals: goals >= 3 ? null : 'AO VIVO',
    totalLine: 2.5,
    closed: false,
    closedReason,
    accepting,
    value: {},
  };
}

/** Settlement rules for every market the app offers: true when the bet wins. */
export function wins(market, gh, ga) {
  switch (market) {
    case 'home':
      return gh > ga;
    case 'draw':
      return gh === ga;
    case 'away':
      return ga > gh;
    case 'over25':
      return gh + ga >= 3;
    case 'under25':
      return gh + ga <= 2;
    case 'btts':
      return gh > 0 && ga > 0;
    case 'bttsNo':
      return gh === 0 || ga === 0;
    case 'dc1x':
      return gh >= ga;
    case 'dcx2':
      return ga >= gh;
    case 'dc12':
      return gh !== ga;
    case 'hcpHome':
      return gh - ga >= 2;
    case 'hcpAway':
      return gh - ga <= 1;
    case 'homeOver15':
      return gh >= 2;
    case 'awayOver15':
      return ga >= 2;
    default:
      return false;
  }
}

export const CASH_OUT_RATE = 0.9;

/**
 * The value the house pays to close a pending ticket now: the potential
 * return times the probability left, with the cash-out cut, capped below the
 * potential. `probabilityOf(leg, match)` returns 1/price for an open leg,
 * 1 for a decided win, 0 for a lost leg, and null when it cannot be priced.
 */
export function cashOutValue(potential, probability) {
  const value = Math.min(potential * probability * CASH_OUT_RATE, potential * 0.97);
  if (!isFinite(value) || value < 1) return null;
  return Math.round(value);
}
