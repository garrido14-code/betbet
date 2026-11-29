/**
 * Probability / odds maths used by the app.
 *
 * Pregame prices come straight from the market (DraftKings via ESPN). Everything
 * else — the 2,5 goal line when the market quotes another line, and all in-play
 * prices — is derived from those market prices with a Poisson goal model, so the
 * numbers stay anchored to real information instead of being invented.
 */

const MAX_K = 40;
const LOG_FACT: number[] = [0];
for (let i = 1; i <= MAX_K; i += 1) LOG_FACT[i] = LOG_FACT[i - 1] + Math.log(i);

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Poisson probability mass function. */
export function pmf(k: number, lambda: number): number {
  if (k < 0) return 0;
  const l = Math.max(lambda, 1e-9);
  return Math.exp(-l + k * Math.log(l) - LOG_FACT[k]);
}

/** P(X <= k) for X ~ Poisson(lambda) */
export function cdf(k: number, lambda: number): number {
  const kk = clamp(Math.floor(k), 0, MAX_K);
  let sum = 0;
  for (let i = 0; i <= kk; i += 1) sum += pmf(i, lambda);
  return clamp(sum, 0, 1);
}

/** P(total goals > line) for a Poisson total. */
export function overProb(line: number, lambda: number): number {
  return clamp(1 - cdf(Math.floor(line), lambda), 0, 1);
}

/** American price ("+160", "-1400", 240) to decimal odds. */
export function americanToDecimal(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!isFinite(value) || value === 0) return null;
    return value > 0 ? 1 + value / 100 : 1 + 100 / Math.abs(value);
  }
  const raw = value.trim().toUpperCase();
  if (!raw) return null;
  if (raw === 'EV' || raw === 'EVEN') return 2;
  const n = Number(raw.replace(/[^0-9.+-]/g, ''));
  if (!isFinite(n) || n === 0) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
}

/** Turns a decimal price into a probability. */
export const implied = (dec: number | null): number | null =>
  dec && dec > 1 ? 1 / dec : null;

/** Removes the bookmaker margin from a set of probabilities. */
export function normalize(probs: Array<number | null>): number[] | null {
  if (probs.some((p) => p === null || !isFinite(p) || p <= 0)) return null;
  const list = probs as number[];
  const total = list.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  return list.map((p) => p / total);
}

/** Decimal price for a probability, with a margin applied. */
export function price(prob: number, margin: number): number {
  const p = clamp(prob, 0.004, 0.996);
  return clamp(1 / (p * (1 + margin)), 1.01, 60);
}

/** Total goals implied by a market's over/under line and prices. */
export function totalFromLine(line: number, overDec: number, underDec: number): number | null {
  const fair = normalize([implied(overDec), implied(underDec)]);
  if (!fair) return null;
  const target = fair[0];
  let lo = 0.15;
  let hi = 9;
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    if (overProb(line, mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Rough total-goals estimate when only the 1X2 market is quoted. */
export function totalFromDraw(drawProb: number): number {
  return clamp(1.55 + 4.4 * drawProb, 2.05, 4.2);
}

/** 1X2 probabilities for two independent Poisson scoring rates. */
export function resultProbs(lh: number, la: number): { home: number; draw: number; away: number } {
  const ph: number[] = [];
  const pa: number[] = [];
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

/** In-play 1X2 probabilities given the current lead and remaining goal rates. */
export function liveResultProbs(
  lh: number,
  la: number,
  lead: number,
): { home: number; draw: number; away: number } {
  const ph: number[] = [];
  const pa: number[] = [];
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
      const diff = lead + i - j;
      if (diff > 0) home += p;
      else if (diff === 0) draw += p;
      else away += p;
    }
  }
  const sum = home + draw + away || 1;
  return { home: home / sum, draw: draw / sum, away: away / sum };
}

/**
 * Splits a total goal expectation into home/away rates that reproduce the
 * market's home-win probability.
 */
export function splitLambdas(total: number, homeProb: number): [number, number] {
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

/**
 * Full distribution of the remaining outcomes.
 *
 * `lh`/`la` are the goal rates still expected in the match, while `gh`/`ga` are
 * the goals already on the board — so the same function prices every market
 * both before kick-off (0–0) and in play.
 */
export interface MatchModel {
  oneXtwo: { home: number; draw: number; away: number };
  btts: number;
  hcpHome: number;
  home2: number;
  away2: number;
}

export function matchModel(lh: number, la: number, gh = 0, ga = 0): MatchModel {
  const ph: number[] = [];
  const pa: number[] = [];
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
      // Handicap −1 na casa / +1 no fora: um golo de diferença conta para o fora.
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

