import { beforeEach, describe, expect, it } from 'vitest';
import { parseEvent, buildMarkets } from '../src/lib/espn';
import {
  CALIBRATION_SAMPLES,
  DAMPING,
  DAMPING_RANGE,
  DAMPING_WIDEN_AT,
  PORTUGAL_LEAGUES,
  fetchPortugalEvents,
  handleCalibrationReport,
  handlePortugalFeed,
  calibrationSamples,
  fitDamping,
  leaveOneOutError,
  mergeCalibrationSamples,
  modelOdds,
  modelProbs,
  portugalSeason,
  resetPortugalCache,
  sampleFromStored,
  standingFrom,
  storedSample,
  trimPortugalEvent,
} from './portugal.js';

const LEAGUE = PORTUGAL_LEAGUES[0];
const T0 = Date.parse('2026-12-07T12:00:00Z');
const decimal = (american) => (american > 0 ? 1 + american / 100 : 1 - 100 / american);
const ok = (body) => ({ ok: true, json: async () => body });

const TABLE = [
  {
    team_id: 1,
    external_id: '10',
    team_name: 'Casa',
    played: 10,
    total_goals_for: 30,
    total_goals_against: 5,
    home_goals_for: 18,
    away_goals_for: 12,
  },
  {
    team_id: 2,
    external_id: '20',
    team_name: 'Fora',
    played: 10,
    total_goals_for: 5,
    total_goals_against: 25,
    home_goals_for: 3,
    away_goals_for: 2,
  },
];

function fixture(overrides = {}) {
  return {
    fixtureCode: '21102',
    matchweekNumber: 11,
    fixtureNumber: 2,
    matchDate: '2026-12-07T18:00:00Z',
    fixtureStateTypeId: 0,
    fixtureSubStateTypeId: 0,
    homeTeam: { id: 1, external_id: '10', name: 'Casa', fullName: 'Casa FC', abbreviation: 'CAS' },
    awayTeam: { id: 2, external_id: '20', name: 'Fora', fullName: 'Fora FC', abbreviation: 'FOR' },
    homeTeamGoals: 0,
    awayTeamGoals: 0,
    ...overrides,
  };
}

function memoryStore() {
  const days = new Map();
  return {
    writes: 0,
    async read(day) {
      return days.get(day) ?? { at: 0, leagues: {} };
    },
    async write(day, entries) {
      this.writes += 1;
      const current = days.get(day) ?? { at: 0, leagues: {} };
      const at = Math.max(current.at, ...Object.values(entries).map((entry) => entry.at));
      days.set(day, { at, leagues: { ...current.leagues, ...entries } });
    },
  };
}

/** The feed store plus the season's calibration row, as D1 keeps it. */
function calibrationStore() {
  const store = memoryStore();
  store.calibration = new Map();
  store.readCalibration = async function readCalibration(season) {
    return this.calibration.get(season) ?? [];
  };
  store.calibrationWrites = 0;
  store.calibrationHistory = new Map();
  store.readCalibrationHistory = async function readCalibrationHistory(season) {
    return this.calibrationHistory.get(season) ?? [];
  };
  store.writeCalibration = async function writeCalibration(season, samples, at, entry) {
    this.calibrationWrites += 1;
    this.calibration.set(season, samples);
    if (!entry) return;
    const kept = this.calibrationHistory.get(season) ?? [];
    this.calibrationHistory.set(season, [...kept, entry]);
  };
  return store;
}

/** One 1X2 row the odds provider would answer. */
const oddsEvent = (id, home, away, [h, d, a]) => ({
  EventID: id,
  EventDate: '2026-12-07 18:00:00',
  EventParticipant1_Name: home,
  EventParticipant2_Name: away,
  Bets: [
    { Outcome: '1', Quote: h, NumOfBookmakers: 5 },
    { Outcome: 'X', Quote: d, NumOfBookmakers: 5 },
    { Outcome: '2', Quote: a, NumOfBookmakers: 5 },
  ],
});

function board({ fail = () => false } = {}) {
  const calls = [];
  const impl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (fail(href)) throw new Error('Liga Portugal indisponível');
    if (href.includes('/v2/competition/standings')) return ok({ standingsTable: TABLE });
    if (href.includes('/v1/calendar/matches/month/')) {
      const competition = new URL(href).searchParams.get('competition');
      const fixtures = competition === 'ligaportugalmeusuper' ? [fixture()] : [];
      return ok([{ date: '2026-12-07', fixtures }]);
    }
    throw new Error(`pedido inesperado: ${href}`);
  };
  return { calls, impl };
}

beforeEach(() => {
  resetPortugalCache();
});

describe('portugalSeason', () => {
  it('uses the season that starts in August', () => {
    expect(portugalSeason('20261207')).toBe('20262027');
    expect(portugalSeason('20270115')).toBe('20262027');
    expect(portugalSeason('20260630')).toBe('20252026');
  });

  it('refuses a day it cannot read', () => {
    expect(portugalSeason('2026')).toBeNull();
    expect(portugalSeason('20261301')).toBeNull();
  });
});

describe('modelOdds', () => {
  it('prices a neutral match with a three-way and a 2.5 line', () => {
    const odds = modelOdds({ name: 'Casa' }, { name: 'Fora' });

    expect(decimal(odds.moneyline.home.close.odds)).toBeGreaterThan(1);
    expect(decimal(odds.moneyline.draw.close.odds)).toBeGreaterThan(1);
    expect(decimal(odds.moneyline.away.close.odds)).toBeGreaterThan(1);
    expect(odds.total.over.close.line).toBe(2.5);
    expect(odds.total.under.close.line).toBe(2.5);
    expect(odds.provider.name).toBe('MODELO');
  });

  it('makes the stronger attack the favourite without ever pricing below even money', () => {
    const standing = {
      byId: new Map(),
      byExternalId: new Map(TABLE.map((row) => [row.external_id, {
        played: row.played,
        goalsFor: row.total_goals_for,
        goalsAgainst: row.total_goals_against,
      }])),
      byName: new Map(),
      average: 1.75,
      homeAverage: 1.8,
      awayAverage: 0.2,
    };
    const odds = modelOdds(TABLE[0], TABLE[1], standing);
    const home = decimal(odds.moneyline.home.close.odds);
    const away = decimal(odds.moneyline.away.close.odds);

    expect(home).toBeLessThan(away);
    expect(home).toBeGreaterThanOrEqual(1.01);
    expect(decimal(odds.total.over.close.odds)).toBeGreaterThanOrEqual(1.01);
  });
});

describe('a tabela que o modelo lê', () => {
  // A tabela real da Liga Portugal 2 ao fim de 13 jornadas, com os dois nomes
  // que as fontes usam: a classificação escreve "U. Leiria" e o calendário
  // "UDL - União de Leiria - Futebol, SAD".
  const REAL_TABLE = [
    { team_id: 629, external_id: '311', team_name: 'U. Leiria', played: 13, total_goals_for: 24, total_goals_against: 12, home_goals_for: 15, away_goals_for: 9 },
    { team_id: 631, external_id: '11', team_name: 'GD Chaves', played: 13, total_goals_for: 11, total_goals_against: 23, home_goals_for: 7, away_goals_for: 4 },
    { team_id: 624, external_id: '100', team_name: 'CD Tondela', played: 13, total_goals_for: 18, total_goals_against: 15, home_goals_for: 11, away_goals_for: 7 },
    { team_id: 628, external_id: '81', team_name: 'CD Feirense', played: 13, total_goals_for: 14, total_goals_against: 18, home_goals_for: 9, away_goals_for: 5 },
  ];
  const LEIRIA = { id: 629, external_id: '311', name: 'U. Leiria', fullName: 'UDL - União de Leiria - Futebol, SAD' };
  const CHAVES = { id: 631, external_id: '11', name: 'GD Chaves', fullName: 'Grupo Desportivo de Chaves - Futebol, SAD' };

  it('lê as médias por jogo, não por jogo-equipa', () => {
    const standing = standingFrom(REAL_TABLE);

    // 67 golos em 26 jogos; 42 em casa e 25 fora.
    expect(standing.average).toBeCloseTo(67 / 52, 4);
    expect(standing.homeAverage).toBeCloseTo(42 / 26, 4);
    expect(standing.awayAverage).toBeCloseTo(25 / 26, 4);
  });

  it('dá como favorita a equipa que está melhor na tabela', () => {
    const odds = modelOdds(LEIRIA, CHAVES, standingFrom(REAL_TABLE));
    const home = decimal(odds.moneyline.home.close.odds);
    const draw = decimal(odds.moneyline.draw.close.odds);
    const away = decimal(odds.moneyline.away.close.odds);

    expect(home).toBeLessThan(away);
    expect(home).toBeGreaterThan(1.01);
    // O empate era preçado a 1.6 quando a tabela tinha um jogo por clube.
    expect(draw).toBeGreaterThan(3);
  });

  it('não casa a equipa do calendário com a linha de outro espaço de ids', () => {
    // O `team_id` de um clube e o `external_id` de outro podem ser o mesmo
    // número; a tabela guarda-os em separado.
    const rows = [
      { team_id: 656, external_id: '40', team_name: 'Sporting CP B', played: 13, total_goals_for: 26, total_goals_against: 10, home_goals_for: 15, away_goals_for: 11 },
      { team_id: 40, external_id: '999', team_name: 'CD Mafra', played: 13, total_goals_for: 8, total_goals_against: 30, home_goals_for: 5, away_goals_for: 3 },
      ...REAL_TABLE.slice(1),
    ];
    const sporting = { id: 656, external_id: '40', name: 'Sporting CP B', fullName: 'Sporting Clube de Portugal - Futebol, SAD' };
    const odds = modelOdds(sporting, CHAVES, standingFrom(rows));
    const home = decimal(odds.moneyline.home.close.odds);

    // Com a linha do Mafra (8 golos marcados, 30 sofridos) o Sporting seria
    // outsider em casa; com a sua própria é favorito.
    expect(home).toBeLessThan(2);
  });

  it('não empresta à Académica a linha do Académico', () => {
    const rows = [
      { team_id: 626, external_id: '60', team_name: 'Académico', played: 13, total_goals_for: 45, total_goals_against: 3, home_goals_for: 24, away_goals_for: 21 },
      ...REAL_TABLE,
    ];
    const academica = { id: 647, external_id: '59', name: 'Académica', fullName: 'Associação Académica de Coimbra/OAF, SDUQ, Lda' };
    const odds = modelOdds(academica, CHAVES, standingFrom(rows));
    const home = decimal(odds.moneyline.home.close.odds);

    // Nenhuma linha é dela: o preço é o neutro, não o de um clube com 45 golos.
    expect(home).toBeGreaterThan(1.5);
  });
});

describe('a tabela de cada competição', () => {
  it('pede a classificação da época e nunca a da primeira jornada', async () => {
    const feed = board();
    await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0);
    const url = feed.calls.find((href) => href.includes('/v2/competition/standings'));

    expect(url).toContain('competition=ligaportugalmeusuper');
    expect(url).not.toContain('round=');
  });

  it('preça a Taça da Liga pela tabela da Primeira', async () => {
    const cup = PORTUGAL_LEAGUES[1];
    const calls = [];
    const primeira = [
      { team_id: 605, external_id: '157', team_name: 'FC Porto', played: 13, total_goals_for: 31, total_goals_against: 9, home_goals_for: 19, away_goals_for: 12 },
      { team_id: 631, external_id: '125', team_name: 'Marítimo M.', played: 13, total_goals_for: 9, total_goals_against: 26, home_goals_for: 6, away_goals_for: 3 },
      { team_id: 606, external_id: '278', team_name: 'SL Benfica', played: 13, total_goals_for: 28, total_goals_against: 11, home_goals_for: 17, away_goals_for: 11 },
      { team_id: 610, external_id: '141', team_name: 'FC Famalicão', played: 13, total_goals_for: 16, total_goals_against: 18, home_goals_for: 10, away_goals_for: 6 },
    ];
    const impl = async (url) => {
      const href = String(url);
      calls.push(href);
      if (href.includes('/v2/competition/standings')) return ok({ standingsTable: primeira });
      if (href.includes('/v1/calendar/matches/month/')) {
        return ok([{ date: '2026-12-16', fixtures: [{
          fixtureCode: '30001',
          matchDate: '2026-12-16T20:15:00Z',
          fixtureStateTypeId: 0,
          fixtureSubStateTypeId: 0,
          homeTeam: { id: 605, external_id: '157', name: 'FC Porto', fullName: 'Futebol Clube do Porto - Futebol, SAD' },
          awayTeam: { id: 631, external_id: '125', name: 'Marítimo M.', fullName: 'Club Sport Marítimo - Futebol, SAD' },
        }] }]);
      }
      throw new Error(`pedido inesperado: ${href}`);
    };

    const events = await fetchPortugalEvents(impl, cup, '20261216', T0);
    const match = parseEvent(events[0], cup);

    expect(calls.find((href) => href.includes('standings'))).toContain('competition=ligaportugalbetclic');
    expect(match.raw.provider).toBe('MODELO');
    expect(match.raw.home).toBeLessThan(match.raw.away);
  });
});

describe('a calibração do modelo', () => {
  const LEIRIA = { id: 629, external_id: '311', name: 'U. Leiria', fullName: 'UDL - União de Leiria - Futebol, SAD' };
  const CHAVES = { id: 631, external_id: '11', name: 'GD Chaves', fullName: 'Grupo Desportivo de Chaves - Futebol, SAD' };
  const REAL_TABLE = [
    { team_id: 629, external_id: '311', team_name: 'U. Leiria', played: 13, total_goals_for: 24, total_goals_against: 12, home_goals_for: 15, away_goals_for: 9 },
    { team_id: 631, external_id: '11', team_name: 'GD Chaves', played: 13, total_goals_for: 11, total_goals_against: 23, home_goals_for: 7, away_goals_for: 4 },
    { team_id: 624, external_id: '100', team_name: 'CD Tondela', played: 13, total_goals_for: 18, total_goals_against: 15, home_goals_for: 11, away_goals_for: 7 },
    { team_id: 628, external_id: '81', team_name: 'CD Feirense', played: 13, total_goals_for: 14, total_goals_against: 18, home_goals_for: 9, away_goals_for: 5 },
  ];

  it('lê a linha de 2.5 como probabilidade sem margem', () => {
    const standing = standingFrom(REAL_TABLE);
    const samples = calibrationSamples(
      [{ home: 'U. Leiria', away: 'GD Chaves', oneXtwo: { home: 1.9, draw: 3.7, away: 4.1 }, total: { over: 1.8, under: 2 } }],
      standing,
    );

    expect(samples).toHaveLength(1);
    expect(samples[0].probs[0] + samples[0].probs[1] + samples[0].probs[2]).toBeCloseTo(1, 6);
    expect(samples[0].over).toBeCloseTo(1 / 1.8 / (1 / 1.8 + 1 / 2), 6);
  });

  it('encontra o amortecimento que gerou os preços', () => {
    const standing = standingFrom(REAL_TABLE);
    const homeStats = standing.byExternalId.get('311');
    const awayStats = standing.byExternalId.get('11');
    const p = modelProbs(homeStats, awayStats, standing, DAMPING);
    const samples = [{
      standing,
      homeStats,
      awayStats,
      probs: [p.home, p.draw, p.away],
      over: p.over,
    }];

    // Uma amostra só não separa os três números, mas o ajuste tem de a
    // reproduzir: o erro zero é a prova de que o formato a que chegou é o que
    // gerou os preços.
    const fit = fitDamping(samples);
    expect(fit.error).toBeLessThan(1e-12);
    const refit = modelProbs(homeStats, awayStats, standing, fit);
    expect(refit.home).toBeCloseTo(p.home, 6);
    expect(refit.over).toBeCloseTo(p.over, 6);

    // Um mercado que concordasse com a tabela pura pediria k0 = 1; a âncora
    // não deixa, e o ajuste fica no topo da vizinhança a pagar o erro.
    const raw = modelProbs(homeStats, awayStats, standing, 1);
    const rawFit = fitDamping([
      { ...samples[0], probs: [raw.home, raw.draw, raw.away], over: null },
    ]);
    expect(rawFit.k0).toBe(DAMPING_RANGE.k0[1]);
    expect(rawFit.error).toBeGreaterThan(0);
    expect(fitDamping([])).toBeNull();
  });

  it('amortece menos o lado muito desequilibrado e não toca no nivelado', () => {
    const standing = {
      byId: new Map(),
      byExternalId: new Map(),
      byName: new Map(),
      average: 1.3,
      homeAverage: 1.4,
      awayAverage: 1.1,
    };
    // 2.0 golos por jogo contra uma defesa de 1.69: o produto dá 3.38, bem
    // acima do limiar, e é aqui que o amortecimento tem de sair da frente.
    const strong = { name: 'Forte', played: 10, goalsFor: 26, goalsAgainst: 8 };
    const leaky = { name: 'Frágil', played: 10, goalsFor: 7, goalsAgainst: 22 };
    const flat = { k0: 0.2, m0: 99, w: 0.4 };
    const lopsided = modelProbs(strong, leaky, standing, DAMPING);
    const damped = modelProbs(strong, leaky, standing, flat);

    expect(lopsided.home).toBeGreaterThan(damped.home);
    expect(lopsided.away).toBeLessThan(damped.away);

    // Um clube exatamente na média tem m = 1.0: fica com o k0 de sempre.
    const level = { name: 'Médio', played: 10, goalsFor: 13, goalsAgainst: 13 };
    expect(modelProbs(level, level, standing, DAMPING).home).toBeCloseTo(
      modelProbs(level, level, standing, flat).home,
      12,
    );
  });

  it('não deixa o ajuste horário sair da vizinhança do trio medido', () => {
    const standing = standingFrom(REAL_TABLE);
    // Doze jogos gerados por um mercado que pede a tabela inteira: um ajuste
    // livre responderia k0 = 1, fora da âncora. É esta a tentação que a grelha
    // ancorada tem de recusar, mesmo pagando erro — enquanto não houver
    // amostras para a dispensar.
    const pairs = [];
    for (const home of standing.named) {
      for (const away of standing.named) {
        if (home !== away) pairs.push({ home, away });
      }
    }
    const wild = Array.from({ length: DAMPING_WIDEN_AT - 1 }, (_, i) => {
      const { home, away } = pairs[i % pairs.length];
      const p = modelProbs(home, away, standing, { k0: 1, m0: 1.4, w: 0.1 });
      return { standing, homeStats: home, awayStats: away, probs: [p.home, p.draw, p.away], over: null };
    });
    const fit = fitDamping(wild);

    expect(fit.k0).toBeGreaterThanOrEqual(DAMPING_RANGE.k0[0]);
    expect(fit.k0).toBeLessThanOrEqual(DAMPING_RANGE.k0[1]);
    expect(fit.m0).toBeGreaterThanOrEqual(DAMPING_RANGE.m0[0]);
    expect(fit.m0).toBeLessThanOrEqual(DAMPING_RANGE.m0[1]);
    expect(fit.w).toBeGreaterThanOrEqual(DAMPING_RANGE.w[0]);
    expect(fit.w).toBeLessThanOrEqual(DAMPING_RANGE.w[1]);
    // Recusar o extremo custa erro: a âncora não é um ajuste disfarçado.
    expect(fit.error).toBeGreaterThan(0);

    // A âncora contém a verdade, por isso um mercado gerado por ela continua a
    // ser reproduzido exatamente.
    const own = wild.map((sample) => {
      const p = modelProbs(sample.homeStats, sample.awayStats, standing, DAMPING);
      return { ...sample, probs: [p.home, p.draw, p.away], over: p.over };
    });
    const anchored = fitDamping(own);
    expect(anchored.error).toBeLessThan(1e-12);
    expect(anchored.k0).toBeGreaterThanOrEqual(DAMPING_RANGE.k0[0]);
    expect(anchored.k0).toBeLessThanOrEqual(DAMPING_RANGE.k0[1]);
    expect(anchored.m0).toBeGreaterThanOrEqual(DAMPING_RANGE.m0[0]);
    expect(anchored.m0).toBeLessThanOrEqual(DAMPING_RANGE.m0[1]);
    expect(anchored.w).toBeGreaterThanOrEqual(DAMPING_RANGE.w[0]);
    expect(anchored.w).toBeLessThanOrEqual(DAMPING_RANGE.w[1]);
  });

  it('larga a âncora quando a calibração já tem amostras para a dispensar', () => {
    const standing = standingFrom(REAL_TABLE);
    const pairs = [];
    for (const home of standing.named) {
      for (const away of standing.named) {
        if (home !== away) pairs.push({ home, away });
      }
    }
    // Um mercado com o trio fora da janela (0.5/1.7/0.8), gerado sem ruído.
    const outside = { k0: 0.5, m0: 1.7, w: 0.8 };
    const at = (count) =>
      Array.from({ length: count }, (_, i) => {
        const { home, away } = pairs[i % pairs.length];
        const p = modelProbs(home, away, standing, outside);
        return {
          standing,
          homeStats: home,
          awayStats: away,
          probs: [p.home, p.draw, p.away],
          over: p.over,
        };
      });

    // Um jogo abaixo do limiar e a âncora ainda manda.
    const below = fitDamping(at(DAMPING_WIDEN_AT - 1));
    expect(below.k0).toBeLessThanOrEqual(DAMPING_RANGE.k0[1]);
    expect(below.w).toBeGreaterThanOrEqual(DAMPING_RANGE.w[0]);

    // No limiar a grelha alarga e o ajuste recupera o trio inteiro.
    const wide = fitDamping(at(DAMPING_WIDEN_AT));
    expect(wide.k0).toBeGreaterThan(DAMPING_RANGE.k0[1]);
    expect(wide.w).toBeGreaterThan(DAMPING_RANGE.w[1]);
    expect(wide.error).toBeLessThan(1e-12);
  });

  it('guarda uma amostra por jogo e junta as jornadas na mesma época', () => {
    const standing = standingFrom(REAL_TABLE);
    const [sample] = calibrationSamples(
      [{ id: 9001, home: 'U. Leiria', away: 'GD Chaves', oneXtwo: { home: 1.9, draw: 3.7, away: 4.1 }, total: { over: 1.8, under: 2 } }],
      standing,
    );
    expect(sample.key).toBe('9001');

    // O que vai para D1 volta a preçar como antes.
    const row = storedSample({ ...sample, at: T0 });
    expect(JSON.parse(JSON.stringify(row))).toEqual(row);
    const back = sampleFromStored(row);
    expect(back.homeStats.name).toBe('U. Leiria');
    expect(back.standing.average).toBeCloseTo(standing.average, 5);
    const before = modelProbs(sample.homeStats, sample.awayStats, standing, DAMPING);
    const after = modelProbs(back.homeStats, back.awayStats, back.standing, DAMPING);
    expect(after.home).toBeCloseTo(before.home, 4);
    expect(after.over).toBeCloseTo(before.over, 4);
    expect(sampleFromStored({ ...row, probs: [0.5, 0.5] })).toBeNull();

    // O mesmo evento substitui a sua amostra; um jogo novo soma-se.
    const again = mergeCalibrationSamples([row], [
      { ...sample, at: T0 + 1, probs: [0.5, 0.3, 0.2] },
    ]);
    expect(again).toHaveLength(1);
    expect(again[0].probs[0]).toBe(0.5);
    expect(mergeCalibrationSamples([row], [{ ...sample, key: '9002', at: T0 + 2 }])).toHaveLength(2);

    // Um limite só: a época guarda exatamente o que o ajuste lê, e esse limite
    // tem de deixar o ajuste sair da âncora.
    expect(CALIBRATION_SAMPLES).toBeGreaterThanOrEqual(DAMPING_WIDEN_AT);
    const many = Array.from({ length: CALIBRATION_SAMPLES + 12 }, (_, i) => ({
      ...sample,
      key: `k${i}`,
      at: i + 1,
    }));
    const kept = mergeCalibrationSamples([], many);
    expect(kept).toHaveLength(CALIBRATION_SAMPLES);
    expect(kept[0].key).toBe('k12');
    expect(kept[kept.length - 1].key).toBe(`k${CALIBRATION_SAMPLES + 11}`);
  });

  it('guarda a calibração em D1 para as jornadas seguintes', async () => {
    const store = calibrationStore();
    const primeira = [
      { team_id: 605, external_id: '157', team_name: 'FC Porto', played: 13, total_goals_for: 31, total_goals_against: 9, home_goals_for: 19, away_goals_for: 12 },
      { team_id: 606, external_id: '278', team_name: 'SL Benfica', played: 13, total_goals_for: 28, total_goals_against: 11, home_goals_for: 17, away_goals_for: 11 },
      { team_id: 610, external_id: '141', team_name: 'FC Famalicão', played: 13, total_goals_for: 16, total_goals_against: 18, home_goals_for: 10, away_goals_for: 6 },
      { team_id: 631, external_id: '125', team_name: 'Marítimo M.', played: 13, total_goals_for: 9, total_goals_against: 26, home_goals_for: 6, away_goals_for: 3 },
    ];
    let secondRound = false;
    const impl = async (url) => {
      const href = String(url);
      if (href.includes('standings?competition=ligaportugalmeusuper')) return ok({ standingsTable: REAL_TABLE });
      if (href.includes('standings?competition=ligaportugalbetclic')) return ok({ standingsTable: primeira });
      if (href.includes('MarketTypeID=101')) {
        const events = [
          oddsEvent(9001, 'U. Leiria', 'GD Chaves', [1.9, 3.7, 4.1]),
          oddsEvent(9002, 'FC Porto', 'SL Benfica', [2.1, 3.5, 3.4]),
        ];
        if (secondRound) events.push(oddsEvent(9003, 'CD Tondela', 'CD Feirense', [2.5, 3.2, 2.9]));
        return ok({ EventsGroupDate: { d: { Events: events } } });
      }
      if (href.includes('MarketTypeID=103')) return ok({ EventsGroupDate: {} });
      if (href.includes('/v1/calendar/matches/month/')) {
        return ok([{ date: '2026-12-07', fixtures: [fixture()] }]);
      }
      throw new Error(`pedido inesperado: ${href}`);
    };

    await fetchPortugalEvents(impl, LEAGUE, '20261207', T0, store);
    expect(store.calibration.get('20262027')).toHaveLength(2);

    // Duas horas depois, sem as caches, outra jornada: as amostras somam.
    secondRound = true;
    resetPortugalCache();
    await fetchPortugalEvents(impl, LEAGUE, '20261207', T0 + 2 * 60 * 60 * 1000, store);
    const rows = store.calibration.get('20262027');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.key).sort()).toEqual(['9001', '9002', '9003']);

    // Cada escrita deixa um ponto com o trio e os dois erros daquele momento.
    const history = store.calibrationHistory.get('20262027');
    expect(history).toHaveLength(2);
    const latest = history[1];
    const chosen = fitDamping(rows.map(sampleFromStored));
    // O ponto é o ajuste que preçou a jornada, sobre as mesmas amostras que a
    // linha guarda: reler a linha dá exactamente o mesmo trio e os mesmos erros.
    expect(latest.samples).toBe(3);
    expect(latest.error).toBe(chosen.error);
    expect(latest.looError).toBe(leaveOneOutError(rows.map(sampleFromStored)));
    expect([latest.k0, latest.m0, latest.w]).toEqual([chosen.k0, chosen.m0, chosen.w]);
  });

  it('só reescreve a linha quando as amostras mudam de facto', async () => {
    const store = calibrationStore();
    let moved = false;
    const impl = async (url) => {
      const href = String(url);
      if (href.includes('standings?competition=ligaportugalmeusuper')) return ok({ standingsTable: REAL_TABLE });
      if (href.includes('standings?competition=ligaportugalbetclic')) return ok({ standingsTable: [] });
      if (href.includes('MarketTypeID=101')) {
        // O mesmo cartaz ora com o preço do primeiro dia, ora com um preço novo.
        const home = moved ? 2.4 : 1.9;
        return ok({ EventsGroupDate: { d: { Events: [oddsEvent(9001, 'U. Leiria', 'GD Chaves', [home, 3.7, 4.1])] } } });
      }
      if (href.includes('MarketTypeID=103')) return ok({ EventsGroupDate: {} });
      if (href.includes('/v1/calendar/matches/month/')) {
        return ok([{ date: '2026-12-07', fixtures: [fixture()] }]);
      }
      throw new Error(`pedido inesperado: ${href}`);
    };

    await fetchPortugalEvents(impl, LEAGUE, '20261207', T0, store);
    expect(store.calibrationWrites).toBe(1);
    expect(store.calibrationHistory.get('20262027')).toHaveLength(1);
    // A amostra guardada sabe de que board veio.
    expect(store.calibration.get('20262027')[0].competition).toBe(LEAGUE.competition);
    const first = JSON.stringify(store.calibration.get('20262027'));

    // Uma hora depois o mesmo board: nada muda, e a linha não volta a ser escrita.
    resetPortugalCache();
    await fetchPortugalEvents(impl, LEAGUE, '20261207', T0 + 60 * 60 * 1000, store);
    expect(store.calibrationWrites).toBe(1);
    expect(JSON.stringify(store.calibration.get('20262027'))).toBe(first);
    // Sem amostras novas não há ponto novo: o histórico só cresce quando muda.
    expect(store.calibrationHistory.get('20262027')).toHaveLength(1);

    // Um preço diferente é uma amostra diferente, e a linha é reescrita.
    moved = true;
    resetPortugalCache();
    await fetchPortugalEvents(impl, LEAGUE, '20261207', T0 + 2 * 60 * 60 * 1000, store);
    expect(store.calibrationWrites).toBe(2);
    expect(JSON.stringify(store.calibration.get('20262027'))).not.toBe(first);
    const history = store.calibrationHistory.get('20262027');
    expect(history).toHaveLength(2);
    expect(history[1].at).toBe(T0 + 2 * 60 * 60 * 1000);
    expect(history[1].samples).toBe(1);
  });

  it('mede o fora da amostra refitando sem cada jogo', () => {
    const standing = standingFrom(REAL_TABLE);
    const truth = { k0: 0.35, m0: 1.9, w: 0.3 };
    const samples = [];
    let n = 0;
    for (const home of standing.named) {
      for (const away of standing.named) {
        if (home === away) continue;
        const p = modelProbs(home, away, standing, truth);
        const id = (n += 1);
        // Um desvio por jogo, para nenhum fold ter a resposta exata à mão.
        samples.push({
          key: `f${id}`,
          at: T0 + id,
          homeStats: home,
          awayStats: away,
          standing,
          probs: [p.home + 0.01 * id, p.draw, p.away],
          over: p.over,
        });
      }
    }

    // O caminho caro: um ajuste por fold, avaliado no jogo que ficou de fora.
    let held = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const fit = fitDamping(samples.filter((_, j) => j !== i));
      const p = modelProbs(samples[i].homeStats, samples[i].awayStats, standing, fit);
      held += (p.home - samples[i].probs[0]) ** 2 + (p.draw - samples[i].probs[1]) ** 2;
      held += (p.away - samples[i].probs[2]) ** 2 + (p.over - samples[i].over) ** 2;
    }

    expect(leaveOneOutError(samples)).toBeCloseTo(held / samples.length, 9);
    // Com um jogo só não há fold que deixe outro de fora.
    expect(leaveOneOutError(samples.slice(0, 1))).toBeNull();
  });

  it('dá o número de amostras e o trio escolhido a quem tem o ADMIN_TOKEN', async () => {
    const primeira = [
      { team_id: 605, external_id: '157', team_name: 'FC Porto', played: 13, total_goals_for: 31, total_goals_against: 9, home_goals_for: 19, away_goals_for: 12 },
      { team_id: 606, external_id: '278', team_name: 'SL Benfica', played: 13, total_goals_for: 28, total_goals_against: 11, home_goals_for: 17, away_goals_for: 11 },
      { team_id: 610, external_id: '141', team_name: 'FC Famalicão', played: 13, total_goals_for: 16, total_goals_against: 18, home_goals_for: 10, away_goals_for: 6 },
      { team_id: 631, external_id: '125', team_name: 'Marítimo M.', played: 13, total_goals_for: 9, total_goals_against: 26, home_goals_for: 6, away_goals_for: 3 },
    ];
    const standing = standingFrom(primeira);
    // Vinte e quatro amostras, a partir do trio ancorado: já largam a âncora.
    const rows = [];
    let n = 0;
    for (const home of standing.named) {
      for (const away of standing.named) {
        if (home === away) continue;
        for (let copy = 0; copy < 2; copy += 1) {
          const p = modelProbs(home, away, standing, DAMPING);
          const id = (n += 1);
          rows.push(storedSample({
            key: `k${id}`,
            // A mais antiga veio de uma versão que ainda não marcava o board.
            competition: id === 1 ? '' : 'ligaportugalbetclic',
            at: T0 + id,
            homeStats: home,
            awayStats: away,
            standing,
            probs: [p.home, p.draw, p.away],
            over: p.over,
          }));
        }
      }
    }
    const store = calibrationStore();
    store.calibration.set('20262027', rows);
    store.calibrationHistory.set('20262027', [
      { at: T0, samples: 2, k0: 0.2, m0: 2, w: 0.4, error: 0.001, looError: 0.002 },
    ]);

    const url = 'https://betbet.test/api/admin/calibration';
    const closed = await handleCalibrationReport(new Request(url), { store, adminToken: 'segredo' });
    expect(closed.status).toBe(401);
    const wrong = await handleCalibrationReport(
      new Request(url, { headers: { 'x-admin-token': 'outro' } }),
      { store, adminToken: 'segredo' },
    );
    expect(wrong.status).toBe(401);
    const viaQuery = await handleCalibrationReport(new Request(`${url}?token=segredo`), {
      store,
      adminToken: 'segredo',
      now: T0 + 1000,
    });
    expect(viaQuery.status).toBe(401);

    const res = await handleCalibrationReport(
      new Request(url, { headers: { 'x-admin-token': 'segredo' } }),
      {
        store,
        adminToken: 'segredo',
        now: T0 + 1000,
      },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      season: portugalSeason('20261207'),
      stored: rows.length,
      samples: rows.length,
      widened: true,
    });
    expect(body.at).toBe(T0 + rows.length);
    // De onde vêm as amostras: por competição e as pontas da época.
    expect(body.competitions).toEqual({
      ligaportugalbetclic: rows.length - 1,
      'sem-competicao': 1,
    });
    expect(body.oldest).toEqual({ key: 'k1', at: T0 + 1, competition: 'sem-competicao' });
    expect(body.newest).toEqual({ key: `k${rows.length}`, at: T0 + rows.length, competition: 'ligaportugalbetclic' });
    // O trio é o mesmo que o ajuste tira da linha guardada.
    const chosen = fitDamping(rows.map(sampleFromStored));
    expect(body.damping).toEqual({ k0: chosen.k0, m0: chosen.m0, w: chosen.w });
    // O erro médio do ajuste, o mesmo que o torno deixa no trio escolhido, e o
    // erro deixando um jogo de fora de cada vez.
    expect(body.error).toBe(chosen.error);
    expect(body.error).toBeGreaterThan(0);
    expect(body.looError).toBe(leaveOneOutError(rows.map(sampleFromStored)));
    expect(body.looError).toBeGreaterThan(0);
    // O histórico da linha: um ponto por escrita, com o trio e os dois erros.
    expect(body.history).toEqual([
      { at: T0, samples: 2, k0: 0.2, m0: 2, w: 0.4, error: 0.001, looError: 0.002 },
    ]);
    expect(body.damping.k0).toBeGreaterThanOrEqual(DAMPING_RANGE.k0[0]);
    expect(body.damping.k0).toBeLessThanOrEqual(DAMPING_RANGE.k0[1]);

    // Sem época guardada, o diagnóstico diz zero e um trio nulo.
    const empty = calibrationStore();
    const none = await handleCalibrationReport(
      new Request(url, { headers: { 'x-admin-token': 'segredo' } }),
      {
        store: empty,
        adminToken: 'segredo',
        now: T0,
      },
    );
    expect(await none.json()).toMatchObject({
      stored: 0,
      samples: 0,
      at: null,
      damping: null,
      error: null,
      looError: null,
      history: [],
      competitions: {},
      oldest: null,
      newest: null,
    });
  });

  it('preça a Taça com as amostras guardadas das jornadas anteriores', async () => {
    const cup = PORTUGAL_LEAGUES[1];
    const primeira = [
      { team_id: 605, external_id: '157', team_name: 'FC Porto', played: 13, total_goals_for: 31, total_goals_against: 9, home_goals_for: 19, away_goals_for: 12 },
      { team_id: 606, external_id: '278', team_name: 'SL Benfica', played: 13, total_goals_for: 28, total_goals_against: 11, home_goals_for: 17, away_goals_for: 11 },
      { team_id: 610, external_id: '141', team_name: 'FC Famalicão', played: 13, total_goals_for: 16, total_goals_against: 18, home_goals_for: 10, away_goals_for: 6 },
      { team_id: 631, external_id: '125', team_name: 'Marítimo M.', played: 13, total_goals_for: 9, total_goals_against: 26, home_goals_for: 6, away_goals_for: 3 },
    ];
    const standing = standingFrom(primeira);
    const outside = { k0: 0.5, m0: 1.7, w: 0.8 };
    // Vinte e quatro preços de jornadas passadas, todos fora da janela.
    const rows = [];
    let n = 0;
    for (const home of standing.named) {
      for (const away of standing.named) {
        if (home === away) continue;
        for (let copy = 0; copy < 2; copy += 1) {
          const p = modelProbs(home, away, standing, outside);
          rows.push(storedSample({
            key: `seed-${n += 1}`,
            at: T0 + n,
            homeStats: home,
            awayStats: away,
            standing,
            probs: [p.home, p.draw, p.away],
            over: p.over,
          }));
        }
      }
    }
    const store = calibrationStore();
    store.calibration.set('20262027', rows);

    const impl = async (url) => {
      const href = String(url);
      if (href.includes('standings?competition=ligaportugalbetclic')) return ok({ standingsTable: primeira });
      if (href.includes('/v1/calendar/matches/month/')) {
        return ok([{ date: '2027-01-05', fixtures: [{
          fixtureCode: '30001',
          matchDate: '2027-01-05T20:15:00Z',
          fixtureStateTypeId: 0,
          fixtureSubStateTypeId: 0,
          homeTeam: { id: 605, external_id: '157', name: 'FC Porto', fullName: 'Futebol Clube do Porto - Futebol, SAD' },
          awayTeam: { id: 606, external_id: '278', name: 'SL Benfica', fullName: 'Sport Lisboa e Benfica - Futebol, SAD' },
        }] }]);
      }
      throw new Error(`pedido inesperado: ${href}`);
    };

    const events = await fetchPortugalEvents(impl, cup, '20270105', T0, store);
    const priced = events[0].competitions[0].odds[0];
    const home = { id: 605, external_id: '157', name: 'FC Porto' };
    const away = { id: 606, external_id: '278', name: 'SL Benfica' };
    const anchored = modelOdds(home, away, standing, DAMPING);
    const fitted = modelOdds(home, away, standing, fitDamping(rows.map(sampleFromStored)));

    expect(priced.provider.name).toBe('MODELO');
    // Fora da janela a grelha completa responde: o preço é o do ajuste, não o
    // que o trio de dezembro daria.
    expect(priced.moneyline.home.close.odds).not.toBe(anchored.moneyline.home.close.odds);
    expect(priced).toEqual(fitted);
  });

  it('amortece as forças sem trocar o favorito', () => {
    const standing = standingFrom(REAL_TABLE);
    const full = modelOdds(LEIRIA, CHAVES, standing, 1);
    const damped = modelOdds(LEIRIA, CHAVES, standing, DAMPING);
    const dec = (odds) => decimal(odds.moneyline.draw.close.odds);

    // O empate era o sintoma: 5.3 onde o mercado tinha 3.7.
    expect(dec(damped)).toBeLessThan(dec(full));
    expect(decimal(damped.moneyline.home.close.odds)).toBeLessThan(
      decimal(damped.moneyline.away.close.odds),
    );
  });

  it('preça a Taça com o amortecimento que o mercado suporta', async () => {
    const cup = PORTUGAL_LEAGUES[1];
    const liga2 = REAL_TABLE;
    const primeira = [
      { team_id: 605, external_id: '157', team_name: 'FC Porto', played: 13, total_goals_for: 31, total_goals_against: 9, home_goals_for: 19, away_goals_for: 12 },
      { team_id: 631, external_id: '125', team_name: 'Marítimo M.', played: 13, total_goals_for: 9, total_goals_against: 26, home_goals_for: 6, away_goals_for: 3 },
      { team_id: 606, external_id: '278', team_name: 'SL Benfica', played: 13, total_goals_for: 28, total_goals_against: 11, home_goals_for: 17, away_goals_for: 11 },
      { team_id: 610, external_id: '141', team_name: 'FC Famalicão', played: 13, total_goals_for: 16, total_goals_against: 18, home_goals_for: 10, away_goals_for: 6 },
    ];
    // Leiria é muito mais forte na tabela, mas o mercado dá o jogo nivelado:
    // é esta a informação que ensina o modelo a não exagerar.
    const flat = {
      EventsGroupDate: {
        '2026-12-12': {
          Events: [{
            EventID: 1,
            EventDate: '2026-12-12 14:00:00',
            EventParticipant1_Name: 'U. Leiria',
            EventParticipant2_Name: 'GD Chaves',
            Bets: [
              { Outcome: '1', Quote: 2, NumOfBookmakers: 5 },
              { Outcome: 'X', Quote: 3.4, NumOfBookmakers: 5 },
              { Outcome: '2', Quote: 4, NumOfBookmakers: 5 },
            ],
          }],
        },
      },
    };
    const impl = async (url) => {
      const href = String(url);
      if (href.includes('standings?competition=ligaportugalbetclic')) return ok({ standingsTable: primeira });
      if (href.includes('standings?competition=ligaportugalmeusuper')) return ok({ standingsTable: liga2 });
      if (href.includes('MarketTypeID=101')) return ok(flat);
      if (href.includes('MarketTypeID=103')) return ok({ EventsGroupDate: {} });
      if (href.includes('/v1/calendar/matches/month/')) {
        return ok([{ date: '2026-12-16', fixtures: [{
          fixtureCode: '30001',
          matchDate: '2026-12-16T20:15:00Z',
          fixtureStateTypeId: 0,
          fixtureSubStateTypeId: 0,
          homeTeam: { id: 605, external_id: '157', name: 'FC Porto', fullName: 'Futebol Clube do Porto - Futebol, SAD' },
          awayTeam: { id: 631, external_id: '125', name: 'Marítimo M.', fullName: 'Club Sport Marítimo - Futebol, SAD' },
        }] }]);
      }
      throw new Error(`pedido inesperado: ${href}`);
    };

    const events = await fetchPortugalEvents(impl, cup, '20261216', T0);
    const match = parseEvent(events[0], cup);
    const full = modelOdds(
      { id: 605, external_id: '157', name: 'FC Porto' },
      { id: 631, external_id: '125', name: 'Marítimo M.' },
      standingFrom(primeira),
      1,
    );

    expect(match.raw.provider).toBe('MODELO');
    expect(match.raw.draw).toBeLessThan(decimal(full.moneyline.draw.close.odds));
  });
});

describe('trimPortugalEvent', () => {
  it('maps a future fixture to the same contract the app reads from ESPN', () => {
    const match = parseEvent(trimPortugalEvent(fixture(), LEAGUE, undefined, T0), LEAGUE);

    expect(match.id).toBe('pt-21102');
    expect(match.league).toBe('por.2');
    expect(match.leagueAbbr).toBe('POR2');
    expect(match.state).toBe('pre');
    expect(match.kickoff).toBe('2026-12-07T18:00:00Z');
    // Liga Portugal 2 is priced by the bookmakers now: without a quote there is
    // no market, rather than the model's guess.
    expect(match.raw).toBeNull();
  });

  it('carries the live score and the minute', () => {
    const event = trimPortugalEvent(
      fixture({
        fixtureStateTypeId: 3,
        fixtureSubStateTypeId: 4,
        homeTeamGoals: 1,
        awayTeamGoals: 0,
        liveHomeTeamGoals: 2,
      }),
      LEAGUE,
      undefined,
      Date.parse('2026-12-07T18:30:00Z'),
    );
    const match = parseEvent(event, LEAGUE);

    expect(match.state).toBe('in');
    expect(match.minute).toBe(30);
    expect(match.home.score).toBe(2);
    expect(match.away.score).toBe(0);
    expect(match.clockText).toBe("30'");
  });

  it('keeps the final score after the whistle', () => {
    const event = trimPortugalEvent(
      fixture({ fixtureStateTypeId: 5, fixtureSubStateTypeId: 11, homeTeamGoals: 2, awayTeamGoals: 1 }),
      LEAGUE,
    );
    const match = parseEvent(event, LEAGUE);

    expect(match.state).toBe('post');
    expect(match.home.score).toBe(2);
    expect(match.away.score).toBe(1);
    expect(match.postponed).toBe(false);
  });

  it('annuls a postponed or cancelled fixture instead of reading 0-0', () => {
    const postponed = parseEvent(
      trimPortugalEvent(fixture({ fixtureSubStateTypeId: 14 }), LEAGUE),
      LEAGUE,
    );
    const cancelled = parseEvent(
      trimPortugalEvent(fixture({ fixtureSubStateTypeId: 15 }), LEAGUE),
      LEAGUE,
    );

    expect(postponed.postponed).toBe(true);
    expect(postponed.home.score).toBeNull();
    expect(cancelled.postponed).toBe(true);
    expect(cancelled.home.score).toBeNull();
  });

  it('shows a model market as derived, with no value edge', () => {
    // The Taça da Liga has no bookmaker page, so this is where the model still
    // prices a match.
    const cup = PORTUGAL_LEAGUES[1];
    const match = parseEvent(trimPortugalEvent(fixture(), cup, undefined, T0), cup);
    const markets = buildMarkets(match, T0);

    expect(markets.oneXtwo).toBe('DERIVADO');
    expect(markets.totals).toBe('DERIVADO');
    expect(markets.value).toEqual({});
  });

  it('leaves a fixture without a quote out of the market entirely', () => {
    const match = parseEvent(trimPortugalEvent(fixture(), LEAGUE, undefined, T0), LEAGUE);
    const markets = buildMarkets(match, T0);

    expect(markets.accepting).toBe(false);
    expect(markets.closedReason).toBe('Sem mercado');
  });
});

describe('fetchPortugalEvents', () => {
  it('asks the month and the table, and keeps only that day', async () => {
    const feed = board();
    const events = await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0);

    expect(events).toHaveLength(1);
    expect(events[0].id).toBe('pt-21102');
    expect(feed.calls.some((url) => url.includes('/month/12?season=20262027&competition=ligaportugalmeusuper'))).toBe(true);
    expect(
      feed.calls.filter((url) => url.includes('standings?competition=ligaportugalmeusuper')),
    ).toHaveLength(1);
  });

  it('reuses the table for an hour', async () => {
    const feed = board();
    await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0);
    await fetchPortugalEvents(feed.impl, LEAGUE, '20261207', T0 + 5 * 60 * 1000);

    expect(
      feed.calls.filter((url) => url.includes('standings?competition=ligaportugalmeusuper')),
    ).toHaveLength(1);
    expect(feed.calls.filter((url) => url.includes('/v1/calendar/'))).toHaveLength(2);
  });
});

describe('handlePortugalFeed', () => {
  it('answers both competitions and keeps them in the store', async () => {
    const store = memoryStore();
    const feed = board();
    const request = new Request('https://betbet.example/api/portugal?day=20261207');

    const response = await handlePortugalFeed(request, {}, { store, fetchImpl: feed.impl, now: T0 });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.leagues['por.2']).toHaveLength(1);
    expect(body.leagues['por.taca.liga']).toHaveLength(0);
    expect(body.missing).toEqual([]);
    expect(body.stale).toBe(false);
    expect(store.writes).toBeGreaterThan(0);
  });

  it('answers a cold day from the store without asking again inside the TTL', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=20261207'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    const body = await (await ask(T0 + 5000)).json();

    expect(feed.calls).toHaveLength(calls);
    expect(body.leagues['por.2']).toHaveLength(1);
  });

  it('refreshes a day once the ten minutes are up', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=20261207'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    await ask(T0 + 11 * 60 * 1000);

    expect(feed.calls.length).toBeGreaterThan(calls);
    expect(
      feed.calls.filter((url) => url.includes('standings?competition=ligaportugalmeusuper')),
    ).toHaveLength(1);
  });

  it('keeps the last board, flagged stale, when the provider is down', async () => {
    const store = memoryStore();
    let down = false;
    const feed = board({ fail: () => down });
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=20261207'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    down = true;
    const body = await (await ask(T0 + 11 * 60 * 1000)).json();

    expect(body.stale).toBe(true);
    expect(body.leagues['por.2']).toHaveLength(1);
    expect(body.missing).toEqual([]);
  });

  it('refuses a day it cannot key a cache on', async () => {
    const response = await handlePortugalFeed(
      new Request('https://betbet.example/api/portugal?day=ontem'),
      {},
      { store: memoryStore(), fetchImpl: board().impl, now: T0 },
    );

    expect(response.status).toBe(400);
  });

  it('keeps a live board for half a minute, like the ESPN feed', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now) =>
      handlePortugalFeed(
        new Request('https://betbet.example/api/portugal?day=live'),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    await ask(T0 + 25_000);
    expect(feed.calls).toHaveLength(calls);

    await ask(T0 + 31_000);
    expect(feed.calls.length).toBeGreaterThan(calls);
  });

  it('asks both boards again when the button is pressed, unless the guard closed the day', async () => {
    const store = memoryStore();
    const feed = board();
    const ask = (now, force) =>
      handlePortugalFeed(
        new Request(`https://betbet.example/api/portugal?day=live${force ? '&force=1' : ''}`),
        {},
        { store, fetchImpl: feed.impl, now },
      );

    await ask(T0);
    const calls = feed.calls.length;
    // Five seconds in, a poll would still get the copy. The button does not.
    await ask(T0 + 5000, true);
    const pressed = feed.calls.length;
    expect(pressed).toBeGreaterThan(calls);

    // The day is past its hard step: the guard answers with what is stored.
    store.spend = async () => ({ dayTotal: 9000, liveTotal: 0, liveBase: 0 });
    const response = await ask(T0 + 10_000, true);

    expect(feed.calls).toHaveLength(pressed);
    expect(await response.json()).toMatchObject({ stale: true, throttled: true });
  });
});
